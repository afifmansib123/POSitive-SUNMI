import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gte, isNull, lt } from 'drizzle-orm';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { AuditService } from '../../platform/audit/audit.service.js';
import { salePayments, sales } from '../../sales/sale/schemas/sale.schema.js';
import { paymentMethods } from '../method/schemas/payment-method.schema.js';
import { PAYMENT_PROVIDER, type PaymentProvider, type SettlementRecord } from '../provider/payment-provider.js';
import { providerPayments } from '../provider/schemas/provider-payment.schema.js';
import { type ReconciliationDifference, reconciliations } from './schemas/reconciliation.schema.js';
import { parseStatement } from './statement.js';

const key = (reference: string) => reference.trim().toUpperCase();

@Injectable()
export class ReconciliationService {
  constructor(
    @InjectDb() private readonly db: Db,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider | null,
    private readonly audit: AuditService,
  ) {}

  // Compare one method's payments of one day with the provider's records (PAY-08).
  //   csv given     the provider's statement, uploaded in the back office
  //   csv absent    the records are fetched from the provider through the adapter
  // Matching is by reference: what the cashier typed (record), the approval code (card),
  // or the provider's own id (dynamic QR, integrated card).
  async run(ctx: RequestContext, dto: { methodId: string; day: string; csv?: string }) {
    const shopId = ctx.shopId!;
    const [method] = await this.db.select().from(paymentMethods).where(and(eq(paymentMethods.id, dto.methodId), eq(paymentMethods.shopId, shopId)));
    if (!method) throw new AppError('NOT_FOUND');
    if (method.type === 'cash') throw new AppError('VALIDATION', [{ path: 'methodId', message: 'cash is counted at shift close, not reconciled' }]);

    // The day is a calendar day in Dhaka.
    const from = new Date(`${dto.day}T00:00:00+06:00`);
    const to = new Date(from.getTime() + 86_400_000);

    // Our side
    const ours = await this.db
      .select({ payment: salePayments, invoiceNo: sales.invoiceNo, providerRef: providerPayments.providerRef })
      .from(salePayments)
      .innerJoin(sales, eq(sales.id, salePayments.saleId))
      .leftJoin(providerPayments, eq(providerPayments.id, salePayments.providerPaymentId))
      .where(and(eq(salePayments.shopId, shopId), eq(salePayments.methodId, method.id), gte(sales.soldAt, from), lt(sales.soldAt, to)))
      .orderBy(sales.soldAt, sales.serial, salePayments.id); // differences come out in the order of the day
    const referenceOf = (o: (typeof ours)[number]) => o.providerRef ?? o.payment.reference ?? o.payment.approvalCode ?? '';
    const unattached = await this.db.select().from(providerPayments).where(and(
      eq(providerPayments.shopId, shopId), eq(providerPayments.methodId, method.id), eq(providerPayments.status, 'paid'),
      isNull(providerPayments.attachedAt), gte(providerPayments.paidAt, from), lt(providerPayments.paidAt, to),
    ));

    // Their side
    let records: SettlementRecord[];
    if (dto.csv !== undefined) records = parseStatement(dto.csv);
    else {
      if (!this.provider) throw new AppError('PAYMENT_PROVIDER_UNAVAILABLE');
      const all = await this.provider.settlementRecords(dto.day).catch(() => { throw new AppError('PAYMENT_PROVIDER_UNAVAILABLE'); });
      // The provider's list covers everything it collected; keep what belongs to this shop and method.
      const mine = new Set([...ours.map(referenceOf), ...unattached.map((u) => u.providerRef)].map(key));
      records = all.filter((r) => mine.has(key(r.reference)));
    }

    // Match. A reference that appears twice on one side cannot be matched safely: it is listed instead.
    const differences: ReconciliationDifference[] = [];
    const group = <T>(items: T[], ref: (t: T) => string) => {
      const map = new Map<string, T[]>();
      for (const item of items) map.set(key(ref(item)), [...(map.get(key(ref(item))) ?? []), item]);
      return map;
    };
    const posByRef = group(ours, referenceOf);
    const providerByRef = group(records, (r) => r.reference);
    const settle: { id: string; fee: number; net: number }[] = [];

    for (const [ref, list] of posByRef) {
      const theirs = providerByRef.get(ref) ?? [];
      const o = list[0]!;
      if (list.length > 1 || theirs.length > 1) {
        differences.push({ type: 'duplicate', reference: ref, invoiceNo: list.map((l) => l.invoiceNo).join(', '), pos: list.length, provider: theirs.length });
      } else if (!theirs.length) {
        differences.push({ type: 'not_at_provider', reference: ref, invoiceNo: o.invoiceNo, pos: o.payment.amount });
      } else if (theirs[0]!.amount !== o.payment.amount) {
        differences.push({ type: 'amount_differs', reference: ref, invoiceNo: o.invoiceNo, pos: o.payment.amount, provider: theirs[0]!.amount });
      } else {
        // Matched. The provider's fee replaces the expected one; a difference is listed, not hidden.
        const fee = theirs[0]!.fee;
        settle.push({ id: o.payment.id, fee, net: o.payment.amount - fee });
        if (fee !== o.payment.expectedFee) differences.push({ type: 'fee_differs', reference: ref, invoiceNo: o.invoiceNo, pos: o.payment.expectedFee, provider: fee });
      }
    }
    for (const [ref, theirs] of providerByRef) {
      if (posByRef.has(ref)) continue;
      const paidNoSale = unattached.find((u) => key(u.providerRef) === ref);
      if (paidNoSale) continue; // listed below, with its better name
      differences.push(theirs.length > 1 ? { type: 'duplicate', reference: ref, pos: 0, provider: theirs.length } : { type: 'not_at_pos', reference: ref, provider: theirs[0]!.amount });
    }
    for (const u of unattached) differences.push({ type: 'paid_without_sale', reference: u.providerRef, provider: u.amount });

    const sum = <T>(items: T[], pick: (t: T) => number) => items.reduce((a, t) => a + pick(t), 0);
    return this.db.transaction(async (tx) => {
      // Doing a day again starts it clean: yesterday's upload of the same day is undone first.
      const [old] = await tx.delete(reconciliations).where(and(eq(reconciliations.shopId, shopId), eq(reconciliations.methodId, method.id), eq(reconciliations.day, dto.day))).returning({ id: reconciliations.id });
      if (old) {
        const before = await tx.select({ id: salePayments.id, amount: salePayments.amount, expectedFee: salePayments.expectedFee }).from(salePayments).where(eq(salePayments.reconciliationId, old.id));
        for (const p of before) await tx.update(salePayments).set({ actualFee: null, settledAt: null, reconciliationId: null, net: p.amount - p.expectedFee }).where(eq(salePayments.id, p.id));
      }
      const [reconciliation] = await tx.insert(reconciliations).values({
        shopId, methodId: method.id, day: dto.day, source: dto.csv !== undefined ? 'file' : 'provider', createdBy: ctx.employeeId ?? null,
        posPayments: ours.length, providerRecords: records.length, matched: settle.length,
        posGross: sum(ours, (o) => o.payment.amount), providerGross: sum(records, (r) => r.amount),
        expectedFee: sum(ours, (o) => o.payment.expectedFee), actualFee: sum(records, (r) => r.fee), differences,
      }).returning();
      for (const s of settle) await tx.update(salePayments).set({ actualFee: s.fee, net: s.net, settledAt: new Date(), reconciliationId: reconciliation!.id }).where(eq(salePayments.id, s.id));
      await this.audit.record(ctx, { action: 'reconciliation.run', entity: 'reconciliation', entityId: reconciliation!.id, after: { method: method.name, day: dto.day, matched: settle.length, differences: differences.length } }, tx);
      return { ...reconciliation!, methodName: method.name };
    });
  }

  list(shopId: string, q: { day?: string; methodId?: string }) {
    return this.db
      .select()
      .from(reconciliations)
      .where(and(eq(reconciliations.shopId, shopId), q.day ? eq(reconciliations.day, q.day) : undefined, q.methodId ? eq(reconciliations.methodId, q.methodId) : undefined))
      .orderBy(desc(reconciliations.day), reconciliations.methodId)
      .limit(200);
  }
}

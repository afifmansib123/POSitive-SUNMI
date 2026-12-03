import { Injectable } from '@nestjs/common';
import { and, count, desc, eq, exists, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { ErrorKey } from '@positive/error-codes';
import { cashRounding, expectedFee, refundLine, refundTotals, type RefundAmounts } from '@positive/pricing';
import { createHash } from 'node:crypto';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { uniqueViolation } from '../../catalogue/catalogue-writer.js';
import { customers, storeCreditEntries } from '../../customers/schemas/customer.schema.js';
import { StoreCreditService } from '../../customers/store-credit.service.js';
import { shops } from '../../organization/shop/schemas/shop.schema.js';
import { employees } from '../../organization/employee/schemas/employee.schema.js';
import { type Terminal, terminals } from '../../organization/terminal/schemas/terminal.schema.js';
import { paymentMethods, PROVIDER_TYPES } from '../../payments/method/schemas/payment-method.schema.js';
import { ProviderPaymentService } from '../../payments/provider/provider-payment.service.js';
import { AuditService } from '../../platform/audit/audit.service.js';
import { SettingsService } from '../../platform/settings/settings.service.js';
import { StockService } from '../../stock/stock.service.js';
import { ActorService } from '../actor.js';
import { creditNoteNoFits, fiscalYearOf, parseCreditNoteNo } from '../sale/invoice-number.js';
import { type SaleFlag, saleLines, salePayments, sales } from '../sale/schemas/sale.schema.js';
import { sequenceReport } from '../sequence.js';
import { shifts } from '../shift/schemas/shift.schema.js';
import type { RefundDto } from './dto/refund.dto.js';
import { refundLines, refundPayments, refunds } from './schemas/refund.schema.js';

const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
const AMOUNT_KEYS = ['gross', 'promotionDiscount', 'manualDiscount', 'orderDiscount', 'amount', 'base', 'sd', 'vat', 'total'] as const;
const same = (a: RefundAmounts, b: RefundAmounts) => AMOUNT_KEYS.every((k) => a[k] === b[k]);

@Injectable()
export class RefundService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly actor: ActorService,
    private readonly settings: SettingsService,
    private readonly provider: ProviderPaymentService,
    private readonly audit: AuditService,
    private readonly stock: StockService,
    private readonly storeCredit: StoreCreditService,
  ) {}

  // PUT /refunds/:id - the terminal hands over a refund it made: a credit note.
  //
  // It is chapter 5's submit() again, with one new difficulty. A sale stands alone; a refund
  // depends on what has ALREADY been returned of its sale, and two refunds of the same line can
  // arrive at the same moment. So the part that counts and stores runs with the sale's row locked.
  async submit(ctx: RequestContext, id: string, dto: RefundDto) {
    const terminal = await this.actor.terminal(ctx);
    const shopId = ctx.shopId!;
    const requestHash = createHash('sha256').update(JSON.stringify(dto)).digest('hex');
    const repeat = await this.repeatOf(shopId, id, requestHash);
    if (repeat) return repeat;
    try {
      return await this.checkAndStore(ctx, id, dto, terminal, requestHash);
    } catch (e) {
      // The same refund may have been sent twice at the same moment. While this request was still
      // checking, the other one stored it - and then a check here can fail BECAUSE it is stored
      // (its payment is used, its goods are returned). So before refusing, look once more.
      const stored = await this.repeatOf(shopId, id, requestHash).catch(() => null);
      if (stored) return stored;
      throw e;
    }
  }

  private async checkAndStore(ctx: RequestContext, id: string, dto: RefundDto, terminal: Terminal, requestHash: string) {
    const shopId = ctx.shopId!;

    const flags: SaleFlag[] = [];
    // The same choice as for a sale: refuse while it can still be stopped, record once it has happened.
    const wrongInto = (list: SaleFlag[]) => (error: ErrorKey, flag: SaleFlag) => {
      if (!dto.offline) throw new AppError(error, flag.detail ?? { reason: flag.code });
      list.push(flag);
    };
    const wrong = wrongInto(flags);
    const refundedAt = new Date(dto.refundedAt);

    // 1. The sale and the shift. Both are uploaded before a refund that names them; if one is
    //    missing the order was wrong, and the terminal tries again after sending it.
    const [sale] = await this.db.select().from(sales).where(and(eq(sales.id, dto.saleId), eq(sales.shopId, shopId)));
    if (!sale) throw new AppError('SALE_NOT_FOUND');
    const [shift] = await this.db.select().from(shifts).where(and(eq(shifts.id, dto.shiftId), eq(shifts.shopId, shopId), eq(shifts.terminalId, terminal.id)));
    if (!shift) throw new AppError('SHIFT_NOT_FOUND');
    if (!dto.offline && shift.closedAt) throw new AppError('SHIFT_CLOSED');
    if (!dto.offline && Math.abs(refundedAt.getTime() - Date.now()) > MAX_CLOCK_SKEW_MS) throw new AppError('PRICING_CLOCK_SKEW', { serverTime: new Date().toISOString() });

    // 2. The credit note number: this shop, this terminal, the fiscal year of the refund
    const [shop] = await this.db.select().from(shops).where(eq(shops.id, shopId));
    const number = parseCreditNoteNo(dto.creditNoteNo);
    if (!number) throw new AppError('VALIDATION', [{ path: 'creditNoteNo', message: 'not a credit note number' }]);
    if (!creditNoteNoFits(dto.creditNoteNo, shop!.code, terminal.code, refundedAt)) {
      wrong('CREDIT_NOTE_NUMBER_INVALID', { code: 'credit_note_number_invalid', detail: { creditNoteNo: dto.creditNoteNo, expected: `${shop!.code}-${terminal.code}-${fiscalYearOf(refundedAt)}-CN` } });
    }

    // 3. The totals are the sums of the lines, and the money going back is the total.
    const sums = refundTotals(dto.lines.map((l) => l.amounts));
    for (const k of ['amount', 'base', 'sd', 'vat', 'total'] as const) {
      if (sums[k] !== dto.totals[k]) { wrong('REFUND_DOES_NOT_ADD_UP', { code: 'does_not_add_up', detail: { field: `totals.${k}`, expected: sums[k], actual: dto.totals[k] } }); break; }
    }
    const paidBack = dto.payments.reduce((a, p) => a + p.amount, 0);
    if (paidBack !== dto.totals.total) wrong('REFUND_PAYMENT_MISMATCH', { code: 'payment_mismatch', detail: { total: dto.totals.total, paidBack } });
    const payments = await this.preparePayments(shopId, sale, dto, wrong);

    // 4. May this employee refund? Last of the checks, because an online approval is used up here.
    for (const code of await this.actor.allowed(ctx, dto, 'REFUND')) flags.push({ code, detail: { employeeId: dto.employeeId } });
    const employeeId = flags.some((f) => f.code === 'employee_unknown') ? null : dto.employeeId;

    // 5. Count what is left of the sale, and store - as one step.
    const store = (numberRepeat: boolean) =>
      this.db.transaction(async (tx) => {
        const found: SaleFlag[] = numberRepeat ? [{ code: 'credit_note_repeat', detail: { creditNoteNo: dto.creditNoteNo } }] : [];
        const wrongHere = wrongInto(found);
        // Lock the SALE's row until this transaction ends. A second refund of the same sale waits
        // here, and then counts with this one included. Refunds of other sales are not held up.
        await tx.execute(sql`select 1 from sales where id = ${sale.id} for update`);
        const sold = await tx.select().from(saleLines).where(eq(saleLines.saleId, sale.id));
        const returned = new Map(
          (await tx.select({ saleLineId: refundLines.saleLineId, quantity: sql<number>`sum(${refundLines.quantity})::int` }).from(refundLines).where(eq(refundLines.saleId, sale.id)).groupBy(refundLines.saleLineId))
            .map((r) => [r.saleLineId, r.quantity]),
        );

        const lines = dto.lines.map((l, i) => {
          const line = sold.find((s) => s.lineId === l.lineId);
          if (!line) wrongHere('REFUND_DOES_NOT_ADD_UP', { code: 'line_unknown', lineId: l.lineId });
          else {
            const before = returned.get(line.id) ?? 0;
            if (before + l.quantity > line.quantity) {
              wrongHere('REFUND_EXCEEDS_SALE', { code: 'over_refund', lineId: l.lineId, detail: { lineId: l.lineId, sold: line.quantity, returnedBefore: before, returning: l.quantity } });
            } else {
              // The amounts are not negotiable: they follow from what the sale recorded.
              const expected = refundLine(line, before, l.quantity, sale.pricesIncludeVat);
              if (!same(expected, l.amounts)) wrongHere('REFUND_DOES_NOT_ADD_UP', { code: 'does_not_add_up', lineId: l.lineId, detail: { lineId: l.lineId, expected, actual: l.amounts } });
            }
          }
          return { shopId, refundId: id, saleId: sale.id, saleLineId: line?.id ?? null, lineNo: i + 1, lineId: l.lineId, quantity: l.quantity, stock: l.stock, amounts: l.amounts, vat: l.amounts.vat, total: l.amounts.total };
        });

        // A payment of the sale cannot give back more than it took.
        for (const p of payments.filter((x) => x.originalPaymentId)) {
          const [{ back }] = (await tx.select({ back: sql<number>`coalesce(sum(${refundPayments.amount}), 0)::bigint`.mapWith(Number) }).from(refundPayments).where(eq(refundPayments.originalPaymentId, p.originalPaymentId!))) as [{ back: number }];
          if (back + p.amount > p.originalAmount!) wrongHere('REFUND_EXCEEDS_SALE', { code: 'over_refund_payment', detail: { originalPaymentId: p.originalPaymentId, paid: p.originalAmount, returnedBefore: back, returning: p.amount } });
        }

        const all = [...flags, ...found];
        await tx.insert(refunds).values({
          id, shopId, terminalId: terminal.id, shiftId: shift.id, employeeId, saleId: sale.id, kind: dto.kind,
          creditNoteNo: dto.creditNoteNo, fiscalYear: number.fiscalYear, serial: number.serial, numberRepeat,
          refundedAt, offline: dto.offline, reason: dto.reason, ...dto.totals,
          approvals: dto.approvals, flagged: all.length > 0, flags: all, requestHash,
        });
        await tx.insert(refundLines).values(lines);
        if (payments.length) await tx.insert(refundPayments).values(payments.map((p) => ({ ...p, originalAmount: undefined, shopId, refundId: id, shiftId: shift.id })));
        // Stock (chapter 8), in this same transaction. Returned goods come back at the current
        // average cost. Goods marked write_off come back and leave again as a loss, so the
        // ledger shows both what was returned and what was thrown away.
        const back = lines.filter((l) => l.saleLineId && sold.find((s) => s.id === l.saleLineId)?.variantId);
        const variantOf = (l: (typeof lines)[number]) => sold.find((s) => s.id === l.saleLineId)!.variantId!;
        await this.stock.move(tx, shopId, id, refundedAt, back.flatMap((l) => [
          { variantId: variantOf(l), quantity: l.quantity, type: 'refund' as const },
          ...(l.stock === 'write_off' ? [{ variantId: variantOf(l), quantity: -l.quantity, type: 'loss' as const, note: `returned damaged: ${dto.reason}` }] : []),
        ]));
        // Store credit (chapter 35): issued here, with the credit note, or not at all. After the
        // sale's row and the stock rows, so the customer's row is the last one locked.
        const credit = payments.filter((p) => p.method === 'store_credit').reduce((a, p) => a + p.amount, 0);
        if (credit && sale.customerId) await this.storeCredit.change(tx, { shopId, groupId: shop!.groupId, customerId: sale.customerId, type: 'refund', amount: credit, at: refundedAt, refundId: id, employeeId });
        await this.audit.record({ ...ctx, employeeId: employeeId ?? undefined }, {
          action: 'refund.create', entity: 'refund', entityId: id,
          after: { creditNoteNo: dto.creditNoteNo, invoiceNo: sale.invoiceNo, total: dto.totals.total, reason: dto.reason, offline: dto.offline, flags: all.map((f) => f.code) },
        }, tx);
      });

    try {
      await store(false);
    } catch (e) {
      const index = uniqueViolation(e);
      if (index === 'refunds_pkey') {
        const first = await this.repeatOf(shopId, id, requestHash);
        if (first) return first;
        throw e;
      }
      if (index !== 'refunds_shop_number') throw e;
      if (!dto.offline) throw new AppError('CREDIT_NOTE_NUMBER_TAKEN', { creditNoteNo: dto.creditNoteNo });
      await store(true);
    }

    // 6. The credit note exists. Now send what goes back through the provider. If the provider
    //    does not answer, the refund stands and that payment stays 'pending' until it is retried.
    await this.sendPending(shopId, id);
    return this.stored(shopId, id);
  }

  private async repeatOf(shopId: string, id: string, requestHash: string) {
    const [existing] = await this.db.select({ shopId: refunds.shopId, requestHash: refunds.requestHash }).from(refunds).where(eq(refunds.id, id));
    if (!existing) return null;
    if (existing.shopId !== shopId || existing.requestHash !== requestHash) throw new AppError('IDEMPOTENCY_KEY_REUSED');
    return this.stored(shopId, id);
  }

  // Check each route the money takes back, and turn it into the row to store.
  private async preparePayments(shopId: string, sale: { id: string; customerId: string | null }, dto: RefundDto, wrong: (error: ErrorKey, flag: SaleFlag) => void) {
    const methodIds = [...new Set(dto.payments.flatMap((p) => (p.methodId ? [p.methodId] : [])))];
    const methods = methodIds.length ? await this.db.select().from(paymentMethods).where(and(eq(paymentMethods.shopId, shopId), inArray(paymentMethods.id, methodIds))) : [];
    const originals = await this.db.select().from(salePayments).where(eq(salePayments.saleId, sale.id));
    const unit = (await this.settings.all(shopId)).find((s) => s.key === 'payment.cash_rounding_unit')!.value as number;

    return dto.payments.map((p, i) => {
      const base = { amount: p.amount, rounding: p.rounding, reference: p.reference ?? null, originalPaymentId: null as string | null, originalAmount: null as number | null, feeReturned: 0, status: 'done', exchangeSaleId: null as string | null };
      if (p.exchangeSaleId) {
        // Not paid out: a credit that the new sale of an exchange will take up.
        if (dto.kind !== 'exchange') wrong('REFUND_PAYMENT_MISMATCH', { code: 'payment_mismatch', detail: { payment: i + 1, reason: 'only an exchange has an exchange credit' } });
        return { ...base, methodId: null, method: 'exchange', methodName: 'Exchange', exchangeSaleId: p.exchangeSaleId };
      }
      const method = methods.find((m) => m.id === p.methodId);
      const where = { payment: i + 1, method: method?.name ?? p.methodId };
      if (!method || method.deletedAt || !method.enabled) wrong('PAYMENT_METHOD_INVALID', { code: 'payment_method_invalid', detail: where });
      const type = method?.type ?? 'unknown';

      if (type === 'cash') {
        if (p.rounding !== cashRounding(p.amount, unit)) wrong('REFUND_PAYMENT_MISMATCH', { code: 'payment_mismatch', detail: { ...where, rounding: cashRounding(p.amount, unit), roundingUnit: unit } });
      } else if (p.rounding !== 0) wrong('REFUND_PAYMENT_MISMATCH', { code: 'payment_mismatch', detail: { ...where, reason: 'only cash is rounded' } });
      if ((type === 'card_manual' || (type === 'record' && method!.requiresReference)) && !p.reference) wrong('PAYMENT_DETAILS_MISSING', { code: 'payment_details_missing', detail: { ...where, missing: 'reference' } });

      // POS-132: store credit instead of money. The credit is given to the customer of the SALE,
      // so the sale must have one. (Giving credit needs no balance, so it works offline too.)
      if (type === 'store_credit' && !sale.customerId) wrong('STORE_CREDIT_NEEDS_CUSTOMER', { code: 'store_credit_no_customer', detail: where });

      // Which payment of the sale this gives back. Needed when it goes back through the provider.
      const original = p.originalPaymentId ? originals.find((o) => o.id === p.originalPaymentId) : undefined;
      if (p.originalPaymentId && !original) wrong('REFUND_PAYMENT_MISMATCH', { code: 'payment_mismatch', detail: { ...where, reason: 'not a payment of this sale' } });
      let status = 'done';
      if (method && PROVIDER_TYPES.includes(method.type)) {
        if (dto.offline) wrong('PAYMENT_NEEDS_CONNECTION', { code: 'payment_needs_connection', detail: where });
        else if (!original?.providerPaymentId || original.methodId !== method.id) throw new AppError('REFUND_PAYMENT_MISMATCH', { ...where, reason: 'name the payment of the sale that this method collected' });
        else status = 'pending'; // sent after the refund is stored
      }
      // PAY-12: does this method give its fee back on a refund? Then that share is expected back.
      const feeReturned = original && method?.feeReturnedOnRefund ? expectedFee(p.amount, original.feeRate) : 0;
      return { ...base, methodId: method?.id ?? null, method: type, methodName: method?.name ?? '(unknown method)', originalPaymentId: original?.id ?? null, originalAmount: original?.amount ?? null, feeReturned, status };
    });
  }

  // Try every pending provider refund of one refund. Safe to call any number of times: the
  // provider is given the payment row's id as its key, so it pays back once whatever happens.
  private async sendPending(shopId: string, refundId: string, only?: string) {
    const pending = await this.db.select().from(refundPayments).where(and(eq(refundPayments.refundId, refundId), eq(refundPayments.status, 'pending'), only ? eq(refundPayments.id, only) : undefined));
    for (const p of pending) {
      const [original] = await this.db.select().from(salePayments).where(eq(salePayments.id, p.originalPaymentId!));
      const sent = await this.provider.refund(shopId, original!.providerPaymentId!, p.amount, p.id).catch(() => null);
      await this.db
        .update(refundPayments)
        .set(sent ? { status: 'done', providerRefundRef: sent.refundRef, attempts: p.attempts + 1 } : { attempts: p.attempts + 1 })
        .where(and(eq(refundPayments.id, p.id), eq(refundPayments.status, 'pending')));
    }
  }

  // POST /refunds/:id/payments/:paymentId/retry
  async retry(ctx: RequestContext, id: string, paymentId: string) {
    const refund = await this.get(ctx.shopId!, id);
    const payment = refund.payments.find((p) => p.id === paymentId);
    if (!payment) throw new AppError('NOT_FOUND');
    if (payment.status !== 'pending') throw new AppError('REFUND_PAYMENT_NOT_PENDING');
    await this.sendPending(ctx.shopId!, id, paymentId);
    const after = await this.get(ctx.shopId!, id);
    await this.audit.record(ctx, { action: 'refund.retry', entity: 'refund', entityId: id, after: { paymentId, status: after.payments.find((p) => p.id === paymentId)!.status } });
    return after;
  }

  // ----- reading -----

  // What a terminal is answered when it hands a refund over: the refund as stored, and no more.
  private async stored(shopId: string, id: string) {
    const [refund] = await this.db.select().from(refunds).where(and(eq(refunds.id, id), eq(refunds.shopId, shopId)));
    if (!refund) throw new AppError('NOT_FOUND');
    const { requestHash: _, ...rest } = refund;
    const lines = await this.db.select().from(refundLines).where(eq(refundLines.refundId, id)).orderBy(refundLines.lineNo);
    const payments = await this.db.select().from(refundPayments).where(eq(refundPayments.refundId, id));
    const [sale] = await this.db.select({ invoiceNo: sales.invoiceNo }).from(sales).where(eq(sales.id, refund.saleId));
    const credit = await this.creditOf(refund.id, payments);
    return { ...rest, invoiceNo: sale!.invoiceNo, lines, payments, ...credit };
  }

  // What a refund did to a customer's store credit: the slip prints the new balance (WS-081).
  // Asked only for a refund that gave store credit.
  private async creditOf(refundId: string, payments: { method: string }[]) {
    if (!payments.some((p) => p.method === 'store_credit')) return { customer: null, storeCredit: null };
    const [entry] = await this.db
      .select({ amount: storeCreditEntries.amount, balanceAfter: storeCreditEntries.balanceAfter, id: customers.id, code: customers.code, name: customers.name, phone: customers.phone })
      .from(storeCreditEntries).innerJoin(customers, eq(customers.id, storeCreditEntries.customerId)).where(eq(storeCreditEntries.refundId, refundId));
    if (!entry) return { customer: null, storeCredit: null }; // an offline refund that named no customer: flagged, nothing issued
    return { customer: { id: entry.id, code: entry.code, name: entry.name, phone: entry.phone }, storeCredit: { issued: entry.amount, balanceAfter: entry.balanceAfter } };
  }

  // The same for a person to read (the back office, chapter 28).
  async get(shopId: string, id: string) {
    const [refund] = await this.db.select().from(refunds).where(and(eq(refunds.id, id), eq(refunds.shopId, shopId)));
    if (!refund) throw new AppError('NOT_FOUND');
    const { requestHash: _, ...rest } = refund;
    // Each line with what the sale called the thing that came back (chapter 28): a credit note
    // has no names of its own, it points at lines of the sale.
    const lines = await this.db
      .select({ line: refundLines, name: saleLines.name, nameBn: saleLines.nameBn, variantName: saleLines.variantName })
      .from(refundLines).leftJoin(saleLines, eq(saleLines.id, refundLines.saleLineId)).where(eq(refundLines.refundId, id)).orderBy(refundLines.lineNo);
    const payments = await this.db.select().from(refundPayments).where(eq(refundPayments.refundId, id));
    const [sale] = await this.db.select({ invoiceNo: sales.invoiceNo }).from(sales).where(eq(sales.id, refund.saleId));
    const credit = await this.creditOf(refund.id, payments);
    const [terminal] = await this.db.select({ code: terminals.code, name: terminals.name }).from(terminals).where(eq(terminals.id, refund.terminalId));
    const [employee] = refund.employeeId ? await this.db.select({ name: employees.name }).from(employees).where(eq(employees.id, refund.employeeId)) : [];
    return {
      ...rest, invoiceNo: sale!.invoiceNo, terminalCode: terminal?.code ?? null, terminalName: terminal?.name ?? null, employeeName: employee?.name ?? null,
      lines: lines.map((l) => ({ ...l.line, name: l.name, nameBn: l.nameBn, variantName: l.variantName })), payments, ...credit,
    };
  }

  async list(shopId: string, q: { saleId?: string; shiftId?: string; flagged?: 'open' | 'reviewed' | 'all'; pending?: 'true'; page: number; pageSize: number }) {
    const where = and(
      eq(refunds.shopId, shopId),
      q.saleId ? eq(refunds.saleId, q.saleId) : undefined,
      q.shiftId ? eq(refunds.shiftId, q.shiftId) : undefined,
      q.flagged ? eq(refunds.flagged, true) : undefined,
      q.flagged === 'open' ? isNull(refunds.reviewedAt) : q.flagged === 'reviewed' ? isNotNull(refunds.reviewedAt) : undefined,
      q.pending ? exists(this.db.select({ one: sql`1` }).from(refundPayments).where(and(eq(refundPayments.refundId, refunds.id), eq(refundPayments.status, 'pending')))) : undefined,
    );
    const [{ total }] = (await this.db.select({ total: count() }).from(refunds).where(where)) as [{ total: number }];
    const items = await this.db
      .select({ id: refunds.id, creditNoteNo: refunds.creditNoteNo, saleId: refunds.saleId, kind: refunds.kind, refundedAt: refunds.refundedAt, total: refunds.total, vat: refunds.vat, reason: refunds.reason, offline: refunds.offline, flagged: refunds.flagged, flags: refunds.flags, reviewedAt: refunds.reviewedAt, invoiceNo: sales.invoiceNo, terminalCode: terminals.code })
      .from(refunds).leftJoin(sales, eq(sales.id, refunds.saleId)).leftJoin(terminals, eq(terminals.id, refunds.terminalId)).where(where).orderBy(desc(refunds.refundedAt), desc(refunds.serial)).limit(q.pageSize).offset((q.page - 1) * q.pageSize);
    return { items, total, page: q.page, pageSize: q.pageSize };
  }

  async review(ctx: RequestContext, id: string, note: string) {
    const [refund] = await this.db
      .update(refunds)
      .set({ reviewedAt: new Date(), reviewedBy: ctx.employeeId ?? null, reviewNote: note })
      .where(and(eq(refunds.id, id), eq(refunds.shopId, ctx.shopId!), eq(refunds.flagged, true), isNull(refunds.reviewedAt)))
      .returning();
    if (!refund) {
      const existing = await this.get(ctx.shopId!, id);
      if (!existing.flagged) throw new AppError('VALIDATION', [{ path: 'id', message: 'this refund is not flagged' }]);
      return existing;
    }
    await this.audit.record(ctx, { action: 'refund.review', entity: 'refund', entityId: id, after: { note, flags: refund.flags.map((f) => f.code) } });
    return this.get(ctx.shopId!, id);
  }

  // TAX-06: credit notes have their own sequence per terminal, checked like the invoices'.
  sequences(shopId: string) {
    return sequenceReport(this.db, shopId, 'creditNotes');
  }
}

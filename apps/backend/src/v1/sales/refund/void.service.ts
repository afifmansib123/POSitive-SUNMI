import { Injectable } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { shops } from '../../organization/shop/schemas/shop.schema.js';
import { AuditService } from '../../platform/audit/audit.service.js';
import { ActorService } from '../actor.js';
import { invoiceNoFits, parseInvoiceNo } from '../sale/invoice-number.js';
import { type SaleFlag, sales } from '../sale/schemas/sale.schema.js';
import type { AbandonedDto, VoidDto } from './dto/refund.dto.js';
import { auditLog } from '../../platform/audit/schemas/audit-log.schema.js';
import { voids } from './schemas/refund.schema.js';

// What "void" means here. The backend only ever stores FINISHED sales, so there is no stored
// unpaid sale to cancel. What can happen is that a terminal takes its next invoice number at
// settlement and the sale then does not complete. The number is used up (TAX-05: never reused,
// never skipped), so the terminal reports it: "number N was issued and not used, because ...".
// In the sequence report the number then counts as accounted for, not as a gap.
@Injectable()
export class VoidService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly actor: ActorService,
    private readonly audit: AuditService,
  ) {}

  // PUT /voids/:id
  async report(ctx: RequestContext, id: string, dto: VoidDto) {
    const terminal = await this.actor.terminal(ctx);
    const shopId = ctx.shopId!;
    const [existing] = await this.db.select().from(voids).where(eq(voids.id, id));
    if (existing) {
      if (existing.shopId !== shopId) throw new AppError('NOT_FOUND');
      return existing;
    }
    const flags: SaleFlag[] = [];
    const number = parseInvoiceNo(dto.invoiceNo);
    if (!number) throw new AppError('VALIDATION', [{ path: 'invoiceNo', message: 'not an invoice number' }]);
    const [shop] = await this.db.select().from(shops).where(eq(shops.id, shopId));
    if (!invoiceNoFits(dto.invoiceNo, shop!.code, terminal.code, new Date(dto.voidedAt))) {
      if (!dto.offline) throw new AppError('INVOICE_NUMBER_INVALID', { invoiceNo: dto.invoiceNo });
      flags.push({ code: 'invoice_number_invalid' });
    }
    // A number that became a sale cannot also be void.
    const [sold] = await this.db.select({ id: sales.id }).from(sales).where(and(eq(sales.shopId, shopId), eq(sales.invoiceNo, dto.invoiceNo)));
    if (sold) {
      if (!dto.offline) throw new AppError('INVOICE_NUMBER_TAKEN', { invoiceNo: dto.invoiceNo, saleId: sold.id });
      flags.push({ code: 'number_was_sold', detail: { saleId: sold.id } });
    }
    for (const code of await this.actor.allowed(ctx, dto, 'VOID')) flags.push({ code });

    const [row] = await this.db
      .insert(voids)
      .values({
        id, shopId, terminalId: terminal.id, employeeId: flags.some((f) => f.code === 'employee_unknown') ? null : dto.employeeId,
        invoiceNo: dto.invoiceNo, fiscalYear: number.fiscalYear, serial: number.serial, reason: dto.reason, total: dto.total,
        voidedAt: new Date(dto.voidedAt), offline: dto.offline, flags,
      })
      .onConflictDoNothing() // the same id again, or this number already reported void: one fact, stored once
      .returning();
    if (!row) return (await this.db.select().from(voids).where(and(eq(voids.shopId, shopId), eq(voids.invoiceNo, dto.invoiceNo))))[0]!;
    await this.audit.record(ctx, { action: 'invoice.void', entity: 'void', entityId: id, after: { invoiceNo: dto.invoiceNo, reason: dto.reason, flags: flags.map((f) => f.code) } });
    return row;
  }

  // PUT /sales/abandoned/:id
  // A sale that was being paid in parts and was cancelled after some of the money was taken
  // (chapter 22). Nothing was sold and no number was used: there is no row to write in any
  // table of sales. What must not be lost is that money was taken and by whose word it went
  // back, so it is written where "who did what" is kept: the audit log, once per id.
  async abandon(ctx: RequestContext, id: string, dto: AbandonedDto) {
    await this.actor.terminal(ctx);
    const shopId = ctx.shopId!;
    const before = await this.db.select({ after: auditLog.after }).from(auditLog).where(and(eq(auditLog.shopId, shopId), eq(auditLog.action, 'sale.payment_abandoned'), eq(auditLog.entityId, id)));
    if (before.length) return { id, ...(before[0]!.after as object) };
    // Whoever cancels after money was taken needs the right to void, or a manager's go-ahead.
    const problems = await this.actor.allowed(ctx, dto, 'VOID');
    const record = { at: dto.at, reason: dto.reason, total: dto.total, taken: dto.payments.reduce((a, p) => a + p.amount, 0), payments: dto.payments, employeeId: dto.employeeId, approvals: dto.approvals, problems };
    await this.audit.record(ctx, { action: 'sale.payment_abandoned', entity: 'abandoned_payment', entityId: id, after: record });
    return { id, ...record };
  }

  list(shopId: string) {
    return this.db.select().from(voids).where(eq(voids.shopId, shopId)).orderBy(desc(voids.voidedAt)).limit(200);
  }
}

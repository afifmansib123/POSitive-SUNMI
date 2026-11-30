import { Injectable } from '@nestjs/common';
import { and, count, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { uniqueViolation } from '../../catalogue/catalogue-writer.js';
import { AuditService } from '../../platform/audit/audit.service.js';
import { ActorService } from '../actor.js';
import { refundPayments, refunds } from '../refund/schemas/refund.schema.js';
import { salePayments, sales } from '../sale/schemas/sale.schema.js';
import type { CashMovementDto, CloseShiftDto, OpenShiftDto } from './dto/shift.dto.js';
import { shiftCashMovements, shifts } from './schemas/shift.schema.js';

@Injectable()
export class ShiftService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly actor: ActorService,
    private readonly audit: AuditService,
  ) {}

  // The shift, if it is this shop's. `terminalId` narrows it to the terminal that owns it.
  private async find(shopId: string, id: string, terminalId?: string) {
    const [shift] = await this.db.select().from(shifts).where(and(eq(shifts.id, id), eq(shifts.shopId, shopId)));
    if (!shift || (terminalId && shift.terminalId !== terminalId)) return undefined;
    return shift;
  }

  // PUT /shifts/:id. The id comes from the terminal, so sending the same request again
  // finds the shift it already made and answers with it.
  async open(ctx: RequestContext, id: string, dto: OpenShiftDto) {
    const terminal = await this.actor.terminal(ctx);
    const [existing] = await this.db.select().from(shifts).where(eq(shifts.id, id));
    if (existing) {
      if (existing.shopId !== ctx.shopId || existing.terminalId !== terminal.id) throw new AppError('NOT_FOUND');
      return this.summary(ctx.shopId!, id);
    }
    const problems = await this.actor.check(ctx, dto, 'SELL');
    try {
      await this.db.transaction(async (tx) => {
        const [shift] = await tx
          .insert(shifts)
          .values({
            id, shopId: ctx.shopId!, terminalId: terminal.id, openedAt: new Date(dto.openedAt), openingFloat: dto.openingFloat, offline: dto.offline,
            openedBy: problems.includes('employee_unknown') ? null : dto.employeeId,
          })
          .onConflictDoNothing({ target: shifts.id }) // the same request arriving twice at once
          .returning();
        if (shift) await this.audit.record(ctx, { action: 'shift.open', entity: 'shift', entityId: id, after: { ...shift, problems } }, tx);
      });
    } catch (e) {
      if (uniqueViolation(e) === 'shifts_one_open') throw new AppError('SHIFT_ALREADY_OPEN');
      throw e;
    }
    return this.summary(ctx.shopId!, id);
  }

  // PUT /shifts/:id/movements/:movementId
  async move(ctx: RequestContext, shiftId: string, movementId: string, dto: CashMovementDto) {
    const terminal = await this.actor.terminal(ctx);
    const shift = await this.find(ctx.shopId!, shiftId, terminal.id);
    if (!shift) throw new AppError('SHIFT_NOT_FOUND');
    const [existing] = await this.db.select().from(shiftCashMovements).where(eq(shiftCashMovements.id, movementId));
    if (existing) {
      if (existing.shiftId !== shiftId) throw new AppError('NOT_FOUND');
      return existing;
    }
    if (!dto.offline && shift.closedAt) throw new AppError('SHIFT_CLOSED');
    // Whoever may open the drawer may put cash in and take it out. There is no drawer on a handheld.
    // An employee without the permission needs a manager's go-ahead (a PIN typed at the terminal).
    const problems = await this.actor.allowed(ctx, dto, 'OPEN_DRAWER');
    return this.db.transaction(async (tx) => {
      const [movement] = await tx
        .insert(shiftCashMovements)
        .values({
          id: movementId, shopId: ctx.shopId!, shiftId, type: dto.type, amount: dto.amount, reason: dto.reason, at: new Date(dto.at), offline: dto.offline,
          employeeId: problems.includes('employee_unknown') ? null : dto.employeeId,
        })
        .onConflictDoNothing({ target: shiftCashMovements.id })
        .returning();
      if (!movement) return (await tx.select().from(shiftCashMovements).where(eq(shiftCashMovements.id, movementId)))[0]!;
      await this.audit.record(ctx, { action: `shift.cash_${dto.type}`, entity: 'shift', entityId: shiftId, after: { ...movement, problems, approvals: dto.approvals } }, tx);
      return movement;
    });
  }

  // PUT /shifts/:id/close. Closing a closed shift changes nothing and answers with the summary.
  async close(ctx: RequestContext, id: string, dto: CloseShiftDto) {
    const terminal = await this.actor.terminal(ctx);
    const shift = await this.find(ctx.shopId!, id, terminal.id);
    if (!shift) throw new AppError('SHIFT_NOT_FOUND');
    if (!shift.closedAt) {
      const problems = await this.actor.allowed(ctx, dto, 'SHIFT_CLOSE');
      await this.db.transaction(async (tx) => {
        const [closed] = await tx
          .update(shifts)
          .set({
            closedAt: new Date(dto.closedAt), countedCash: dto.countedCash, closeNote: dto.note ?? null,
            closedBy: problems.includes('employee_unknown') ? null : dto.employeeId,
            version: sql`${shifts.version} + 1`, updatedAt: new Date(),
          })
          .where(and(eq(shifts.id, id), isNull(shifts.closedAt))) // only the first of two closes does anything
          .returning();
        if (closed) await this.audit.record(ctx, { action: 'shift.close', entity: 'shift', entityId: id, before: shift, after: { ...closed, problems } }, tx);
      });
    }
    return this.summary(ctx.shopId!, id);
  }

  // The shift with its money, worked out from the sales and movements that have arrived so far.
  // Nothing here is stored: a sale uploaded after the shift was closed still lands in its shift,
  // and the next look at the summary includes it.
  async summary(shopId: string, id: string) {
    const shift = await this.find(shopId, id);
    if (!shift) throw new AppError('NOT_FOUND');
    const n = (column: unknown) => sql<number>`coalesce(sum(${column}), 0)::bigint`.mapWith(Number);

    const [sold] = await this.db
      .select({ sales: count(), total: n(sales.total), vat: n(sales.vat), flagged: sql<number>`count(*) filter (where ${sales.flagged})`.mapWith(Number) })
      .from(sales)
      .where(eq(sales.shiftId, id));
    // Per method: what was taken (gross), the provider's fee (the actual one once known, the
    // expected one until then) and what reaches the bank (net). PAY-10.
    const byMethod = await this.db
      .select({
        methodId: salePayments.methodId, method: salePayments.method, name: salePayments.methodName, payments: count(),
        gross: n(salePayments.amount), fee: n(sql`coalesce(${salePayments.actualFee}, ${salePayments.expectedFee})`), net: n(salePayments.net),
        rounding: n(salePayments.rounding),
      })
      .from(salePayments)
      .where(eq(salePayments.shiftId, id))
      .groupBy(salePayments.methodId, salePayments.method, salePayments.methodName)
      .orderBy(salePayments.method, salePayments.methodName);
    const movements = await this.db.select().from(shiftCashMovements).where(eq(shiftCashMovements.shiftId, id)).orderBy(shiftCashMovements.at);

    // What the cash sales put in the drawer: their amounts, as cash rounding changed them.
    const cash = byMethod.filter((m) => m.method === 'cash');
    const cashSales = cash.reduce((a, m) => a + m.gross + m.rounding, 0);
    // Refunds made in this shift, by the route the money took. Cash refunds left the drawer.
    const refundsByMethod = await this.db
      .select({ method: refundPayments.method, name: refundPayments.methodName, payments: count(), amount: n(refundPayments.amount), rounding: n(refundPayments.rounding), feeReturned: n(refundPayments.feeReturned) })
      .from(refundPayments)
      .where(eq(refundPayments.shiftId, id))
      .groupBy(refundPayments.method, refundPayments.methodName)
      .orderBy(refundPayments.method, refundPayments.methodName);
    const [refunded] = await this.db.select({ refunds: count(), total: n(refunds.total) }).from(refunds).where(eq(refunds.shiftId, id));
    const cashRefunds = refundsByMethod.filter((m) => m.method === 'cash').reduce((a, m) => a + m.amount + m.rounding, 0);

    const cashIn = movements.filter((m) => m.type === 'in').reduce((a, m) => a + m.amount, 0);
    const cashOut = movements.filter((m) => m.type === 'out').reduce((a, m) => a + m.amount, 0);
    const expectedCash = shift.openingFloat + cashSales - cashRefunds + cashIn - cashOut;
    return {
      ...shift,
      state: shift.closedAt ? ('closed' as const) : ('open' as const),
      sales: sold!.sales, total: sold!.total, vat: sold!.vat, flagged: sold!.flagged,
      byMethod,
      refunds: refunded!.refunds, refundTotal: refunded!.total, refundsByMethod,
      cashSales, cashRefunds, cashIn, cashOut, expectedCash,
      // Over (+) or short (-). Known only once the cash has been counted.
      difference: shift.countedCash === null ? null : shift.countedCash - expectedCash,
      movements,
    };
  }

  // The open shift of the calling terminal, or null. A terminal asks this when it starts.
  async current(ctx: RequestContext) {
    const terminal = await this.actor.terminal(ctx);
    const [open] = await this.db.select({ id: shifts.id }).from(shifts).where(and(eq(shifts.terminalId, terminal.id), isNull(shifts.closedAt)));
    return open ? this.summary(ctx.shopId!, open.id) : null;
  }

  async list(shopId: string, q: { terminalId?: string; state?: 'open' | 'closed'; page: number; pageSize: number }) {
    const where = and(
      eq(shifts.shopId, shopId),
      q.terminalId ? eq(shifts.terminalId, q.terminalId) : undefined,
      q.state === 'open' ? isNull(shifts.closedAt) : q.state === 'closed' ? isNotNull(shifts.closedAt) : undefined,
    );
    const [{ total }] = (await this.db.select({ total: count() }).from(shifts).where(where)) as [{ total: number }];
    const items = await this.db.select().from(shifts).where(where).orderBy(desc(shifts.openedAt)).limit(q.pageSize).offset((q.page - 1) * q.pageSize);
    return { items, total, page: q.page, pageSize: q.pageSize };
  }
}

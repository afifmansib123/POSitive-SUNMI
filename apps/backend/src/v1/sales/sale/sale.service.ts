import { Injectable } from '@nestjs/common';
import { and, count, desc, eq, gte, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import { type Cart, checkDiscountLimits, comparePricing, type PricingResult, verifyResult } from '@positive/pricing';
import type { ErrorKey } from '@positive/error-codes';
import { createHash } from 'node:crypto';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { uniqueViolation } from '../../catalogue/catalogue-writer.js';
import { products, variants } from '../../catalogue/product/schemas/product.schema.js';
import { permissionCode } from '../../identity/permission/permissions.js';
import { PinService } from '../../identity/pin/pin.service.js';
import { employees } from '../../organization/employee/schemas/employee.schema.js';
import { shops } from '../../organization/shop/schemas/shop.schema.js';
import { terminals } from '../../organization/terminal/schemas/terminal.schema.js';
import { ProviderPaymentService } from '../../payments/provider/provider-payment.service.js';
import { SalePaymentService } from '../../payments/sale-payment.service.js';
import { AuditService } from '../../platform/audit/audit.service.js';
import { SettingsService } from '../../platform/settings/settings.service.js';
import { PricingService } from '../../pricing/check/pricing.service.js';
import { ActorService } from '../actor.js';
import { shifts } from '../shift/schemas/shift.schema.js';
import type { SaleDto } from './dto/sale.dto.js';
import { fiscalYearOf, invoiceNoFits, parseInvoiceNo } from './invoice-number.js';
import { type SaleFlag, saleLines, salePayments, sales } from './schemas/sale.schema.js';

const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

@Injectable()
export class SaleService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly actor: ActorService,
    private readonly pricing: PricingService,
    private readonly pins: PinService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly salePayments: SalePaymentService,
    private readonly providerPayments: ProviderPaymentService,
  ) {}

  // PUT /sales/:id - the terminal hands over a sale it priced, numbered and took payment for.
  //
  // The backend does not make the sale; it CHECKS it and stores it. What a failed check leads to
  // depends on one field, `offline`:
  //   offline: false   the cashier is waiting, the customer has not left. Refuse, with the reason.
  //   offline: true    the receipt was printed hours ago. Store the sale exactly as sold and flag
  //                    it for the manager. It is never dropped and never changed.
  // In the code below that choice is the one function `wrong()`.
  async submit(ctx: RequestContext, id: string, dto: SaleDto) {
    const terminal = await this.actor.terminal(ctx);
    const shopId = ctx.shopId!;
    const requestHash = createHash('sha256').update(JSON.stringify(dto)).digest('hex');

    // 1. Sent before? The id is the terminal's own, so a repeat finds the first one.
    const repeat = await this.repeatOf(shopId, id, requestHash);
    if (repeat) return repeat;

    const flags: SaleFlag[] = [];
    const wrong = (error: ErrorKey, flag: SaleFlag) => {
      if (!dto.offline) throw new AppError(error, flag.detail ?? { reason: flag.code });
      flags.push(flag);
    };
    const cart = dto.cart as Cart;
    const result = dto.result as PricingResult;
    const soldAt = new Date(cart.at);

    // 2. The shift. A terminal uploads a shift before its sales, so an unknown shift is an
    //    upload in the wrong order: refused in both modes, and the terminal tries again.
    const [shift] = await this.db.select().from(shifts).where(and(eq(shifts.id, dto.shiftId), eq(shifts.shopId, shopId), eq(shifts.terminalId, terminal.id)));
    if (!shift) throw new AppError('SHIFT_NOT_FOUND');
    if (!dto.offline && shift.closedAt) throw new AppError('SHIFT_CLOSED');

    // 3. Who sold it
    const actorProblems = await this.actor.check(ctx, dto, 'SELL');
    for (const code of actorProblems) flags.push({ code, detail: { employeeId: dto.employeeId } });
    const employeeId = actorProblems.includes('employee_unknown') ? null : dto.employeeId;
    let salespersonId = dto.salespersonId ?? null;
    if (salespersonId && !(await this.actor.grantsOf(shopId, salespersonId))) {
      wrong('VALIDATION', { code: 'salesperson_unknown', detail: [{ path: 'salespersonId', message: 'unknown employee' }] });
      salespersonId = null;
    }

    // 4. The clock
    const skew = soldAt.getTime() - Date.now();
    if (!dto.offline && Math.abs(skew) > MAX_CLOCK_SKEW_MS) throw new AppError('PRICING_CLOCK_SKEW', { serverTime: new Date().toISOString() });
    if (dto.offline && skew > MAX_CLOCK_SKEW_MS) flags.push({ code: 'clock_ahead', detail: { soldAt: cart.at } });

    // 5. The invoice number: this shop, this terminal, the fiscal year of the sale
    const [shop] = await this.db.select().from(shops).where(eq(shops.id, shopId));
    const number = parseInvoiceNo(dto.invoiceNo);
    if (!number) throw new AppError('VALIDATION', [{ path: 'invoiceNo', message: 'not an invoice number' }]);
    if (!invoiceNoFits(dto.invoiceNo, shop!.code, terminal.code, soldAt)) {
      wrong('INVOICE_NUMBER_INVALID', { code: 'invoice_number_invalid', detail: { invoiceNo: dto.invoiceNo, expected: `${shop!.code}-${terminal.code}-${fiscalYearOf(soldAt)}-` } });
    }

    // 6. Does it add up? Every number is redone from the prices and rates the sale itself states.
    const issues = verifyResult(cart, result);
    if (issues.length) wrong('SALE_DOES_NOT_ADD_UP', { code: 'does_not_add_up', detail: { issues } });

    // 7. Do the payments settle exactly the total? A sale of nothing has no payment line.
    //    Their amounts must add up to it; what each one needs beyond that depends on its method.
    const paid = dto.payments.reduce((a, p) => a + p.amount, 0);
    if (paid !== result.totals.total) wrong('SALE_PAYMENT_MISMATCH', { code: 'payment_mismatch', detail: { total: result.totals.total, paid } });
    const payments = await this.salePayments.prepare(shopId, { id, offline: dto.offline }, dto.payments, wrong);

    // 8. Are the prices the current ones? The same engine, on the backend's own data.
    const current = await this.pricing.price(shopId, cart).catch((e) => {
      if (!dto.offline) throw e;
      return null; // an offline cart the engine refuses outright
    });
    if (!current) flags.push({ code: 'cannot_reprice' });
    const differences = current ? comparePricing(result, current) : [];
    if (current && (differences.length || current.problems.length)) {
      if (!dto.offline) throw new AppError('SALE_PRICES_CHANGED', { differences, problems: current.problems, rev: shop!.catalogueRev });
      // Offline this is no fault of anyone: the price changed after the terminal last synced.
      // A line the backend could not price at all (off sale, unknown) is named by that reason.
      for (const p of current.problems) flags.push({ code: p.code, lineId: p.lineId });
      for (const d of differences) {
        if (current.problems.some((p) => p.lineId === d.lineId)) continue;
        flags.push({ code: d.reason, ...(d.lineId ? { lineId: d.lineId } : {}), detail: { submitted: d.submitted ?? null, current: d.current ?? null } });
      }
    }

    // 9. Buyer details above the threshold (TAX-04)
    const threshold = (await this.settings.all(shopId)).find((s) => s.key === 'tax.buyer_details_threshold')!.value as number;
    if (result.totals.total > threshold && !dto.buyer) wrong('BUYER_DETAILS_REQUIRED', { code: 'buyer_details_missing', detail: { threshold } });

    // 10. Things a cashier may not do alone. Last, because an online approval is used up here.
    await this.checkApprovals(ctx, dto, cart, result, employeeId, flags);

    // 11. Store it. Inserts only: no row that another sale needs is locked, so two terminals
    //     of one shop never wait for each other.
    const names = await this.namesFor(shopId, cart);
    const store = (invoiceRepeat: boolean) =>
      this.db.transaction(async (tx) => {
        const t = result.totals;
        const all = invoiceRepeat ? [...flags, { code: 'invoice_repeat', detail: { invoiceNo: dto.invoiceNo } }] : flags;
        await tx.insert(sales).values({
          id, shopId, terminalId: terminal.id, shiftId: shift.id, employeeId, salespersonId,
          invoiceNo: dto.invoiceNo, fiscalYear: number.fiscalYear, serial: number.serial, invoiceRepeat,
          soldAt, offline: dto.offline, priceRev: dto.priceRev, engine: result.engine, pricesIncludeVat: result.pricesIncludeVat,
          gross: t.gross, promotionDiscount: t.promotionDiscount, manualDiscount: t.manualDiscount, orderDiscount: t.orderDiscount,
          orderPromotionDiscount: t.orderPromotionDiscount, orderManualDiscount: t.orderManualDiscount, orderPromotionId: t.orderPromotionId,
          amount: t.amount, base: t.base, sd: t.sd, vat: t.vat, total: t.total, vatSummary: t.byVat, orderDiscountGiven: cart.discount ?? null,
          buyerName: dto.buyer?.name ?? null, buyerBin: dto.buyer?.bin ?? null, note: dto.note ?? null, approvals: dto.approvals,
          flagged: all.length > 0, flags: all, requestHash,
        });
        await tx.insert(saleLines).values(
          result.lines.map((l, i) => {
            const line = cart.lines.find((c) => c.id === l.id);
            const name = names.get(l.variantId ?? '');
            return {
              shopId, saleId: id, lineNo: i + 1, lineId: l.id, variantId: l.variantId, productId: name?.productId ?? null,
              name: line?.open?.name ?? name?.name ?? '(unknown item)', nameBn: name?.nameBn ?? null, variantName: name?.variantName ?? '',
              open: Boolean(line?.open), packBarcodeId: line?.packBarcodeId ?? null, discountGiven: line?.discount ?? null,
              quantity: l.quantity, price: l.price, per: l.per, priceChanged: l.priceChanged, gross: l.gross,
              promotionId: l.promotionId, promotionDiscount: l.promotionDiscount, manualDiscount: l.manualDiscount, orderDiscount: l.orderDiscount, amount: l.amount,
              vatItemId: l.vatItemId, vatRate: l.vatRate, sdRate: l.sdRate, exempt: l.exempt, base: l.base, sd: l.sd, vat: l.vat, total: l.total,
            };
          }),
        );
        if (payments.rows.length) await tx.insert(salePayments).values(payments.rows.map((p) => ({ ...p, shopId, saleId: id, shiftId: shift.id })));
        // A payment the provider collected is used up by this sale, and by no other.
        for (const providerPaymentId of payments.attach) await this.providerPayments.attach(tx, providerPaymentId);
        // STOCK (chapter 8): deduct the lines of this sale here, inside this transaction.
        await this.audit.record({ ...ctx, employeeId: employeeId ?? undefined }, {
          action: 'sale.create', entity: 'sale', entityId: id,
          after: { invoiceNo: dto.invoiceNo, total: t.total, offline: dto.offline, flags: all.map((f) => f.code) },
        }, tx);
      });

    try {
      await store(false);
    } catch (e) {
      const index = uniqueViolation(e);
      if (index === 'sales_pkey') {
        // The same sale arrived twice at the same moment and the other request won.
        const first = await this.repeatOf(shopId, id, requestHash);
        if (first) return first;
        throw e;
      }
      if (index !== 'sales_shop_invoice') throw e;
      // Another sale already has this number.
      if (!dto.offline) throw new AppError('INVOICE_NUMBER_TAKEN', { invoiceNo: dto.invoiceNo });
      await store(true);
    }
    return this.get(shopId, id);
  }

  // The stored sale, if this exact request was stored before. Another body under the same id is refused.
  private async repeatOf(shopId: string, id: string, requestHash: string) {
    const [existing] = await this.db.select({ shopId: sales.shopId, requestHash: sales.requestHash }).from(sales).where(eq(sales.id, id));
    if (!existing) return null;
    if (existing.shopId !== shopId || existing.requestHash !== requestHash) throw new AppError('IDEMPOTENCY_KEY_REUSED');
    return this.get(shopId, id);
  }

  // A discount above the cashier's limits needs DISCOUNT_OVER_LIMIT, a typed price PRICE_CHANGE:
  // held by the cashier, or lent by a manager for this one sale.
  private async checkApprovals(ctx: RequestContext, dto: SaleDto, cart: Cart, result: PricingResult, employeeId: string | null, flags: SaleFlag[]) {
    const grants = employeeId ? await this.pins.grants(employeeId) : null;
    if (!grants) return; // unknown employee: already flagged, and there are no limits to measure against
    const needed: ('DISCOUNT_OVER_LIMIT' | 'PRICE_CHANGE')[] = [];
    const overLimit = checkDiscountLimits(cart, result, grants.discountLimits);
    if (overLimit.length) needed.push('DISCOUNT_OVER_LIMIT');
    if (result.lines.some((l) => l.priceChanged)) needed.push('PRICE_CHANGE');

    for (const permission of needed) {
      const code = permissionCode(ctx.client, permission);
      if (grants.permissions.includes(code)) continue;
      const approval = dto.approvals.find((a) => a.permission === permission);
      const detail = { permission: code, ...(permission === 'DISCOUNT_OVER_LIMIT' ? { overLimit } : {}) };
      if (!dto.offline) {
        if (!approval?.authorisationId || !(await this.pins.consume(ctx.shopId!, approval.authorisationId, code))) throw new AppError('APPROVAL_REQUIRED', detail);
      } else {
        const approver = approval?.approvedBy ? await this.actor.grantsOf(ctx.shopId!, approval.approvedBy) : null;
        if (!approver?.permissions.includes(code)) flags.push({ code: 'approval_missing', detail });
      }
    }
  }

  // The names to store on the lines: as they are now, which for an online sale is as sold.
  private async namesFor(shopId: string, cart: Cart) {
    const ids = [...new Set(cart.lines.flatMap((l) => (l.variantId ? [l.variantId] : [])))];
    if (!ids.length) return new Map<string, { productId: string; name: string; nameBn: string | null; variantName: string }>();
    const rows = await this.db
      .select({ id: variants.id, productId: products.id, name: products.name, nameBn: products.nameBn, variantName: variants.name })
      .from(variants)
      .innerJoin(products, eq(products.id, variants.productId))
      .where(and(eq(variants.shopId, shopId), inArray(variants.id, ids)));
    return new Map(rows.map((r) => [r.id, r]));
  }

  // ----- reading -----

  private async view(sale: typeof sales.$inferSelect) {
    const { requestHash: _, ...rest } = sale;
    const lines = await this.db.select().from(saleLines).where(eq(saleLines.saleId, sale.id)).orderBy(saleLines.lineNo);
    const payments = await this.db.select().from(salePayments).where(eq(salePayments.saleId, sale.id));
    return { ...rest, lines, payments };
  }

  async get(shopId: string, id: string) {
    const [sale] = await this.db.select().from(sales).where(and(eq(sales.id, id), eq(sales.shopId, shopId)));
    if (!sale) throw new AppError('NOT_FOUND');
    return this.view(sale);
  }

  async byInvoiceNo(shopId: string, invoiceNo: string) {
    // The original first; a flagged repeat of the number comes after it.
    const found = await this.db.select().from(sales).where(and(eq(sales.shopId, shopId), eq(sales.invoiceNo, invoiceNo))).orderBy(sales.invoiceRepeat, sales.receivedAt);
    if (!found.length) throw new AppError('NOT_FOUND');
    return this.view(found[0]!);
  }

  async list(shopId: string, q: { shiftId?: string; terminalId?: string; flagged?: 'open' | 'reviewed' | 'all'; offline?: 'true' | 'false'; from?: string; to?: string; page: number; pageSize: number }) {
    const where = and(
      eq(sales.shopId, shopId),
      q.shiftId ? eq(sales.shiftId, q.shiftId) : undefined,
      q.terminalId ? eq(sales.terminalId, q.terminalId) : undefined,
      q.flagged ? eq(sales.flagged, true) : undefined,
      q.flagged === 'open' ? isNull(sales.reviewedAt) : q.flagged === 'reviewed' ? isNotNull(sales.reviewedAt) : undefined,
      q.offline ? eq(sales.offline, q.offline === 'true') : undefined,
      q.from ? gte(sales.soldAt, new Date(q.from)) : undefined,
      q.to ? lt(sales.soldAt, new Date(q.to)) : undefined,
    );
    const [{ total }] = (await this.db.select({ total: count() }).from(sales).where(where)) as [{ total: number }];
    const items = await this.db
      .select({
        id: sales.id, invoiceNo: sales.invoiceNo, soldAt: sales.soldAt, receivedAt: sales.receivedAt, terminalId: sales.terminalId, shiftId: sales.shiftId,
        employeeId: sales.employeeId, total: sales.total, vat: sales.vat, offline: sales.offline, status: sales.status,
        flagged: sales.flagged, flags: sales.flags, reviewedAt: sales.reviewedAt,
      })
      .from(sales).where(where).orderBy(desc(sales.soldAt), desc(sales.serial)).limit(q.pageSize).offset((q.page - 1) * q.pageSize);
    return { items, total, page: q.page, pageSize: q.pageSize };
  }

  // The manager has looked at a flagged sale. The sale itself does not change; the note is kept.
  async review(ctx: RequestContext, id: string, note: string) {
    const [sale] = await this.db
      .update(sales)
      .set({ reviewedAt: new Date(), reviewedBy: ctx.employeeId ?? null, reviewNote: note })
      .where(and(eq(sales.id, id), eq(sales.shopId, ctx.shopId!), eq(sales.flagged, true), isNull(sales.reviewedAt)))
      .returning();
    if (!sale) {
      const existing = await this.get(ctx.shopId!, id); // NOT_FOUND if it is not this shop's
      if (!existing.flagged) throw new AppError('VALIDATION', [{ path: 'id', message: 'this sale is not flagged' }]);
      return existing; // already reviewed: the first note stands
    }
    await this.audit.record(ctx, { action: 'sale.review', entity: 'sale', entityId: id, after: { note, flags: sale.flags.map((f) => f.code) } });
    return this.view(sale);
  }

  // TAX-05: each terminal's numbers must arrive with no gap and no repeat. This lists, per
  // terminal and fiscal year, the last number received, the gaps and the repeats.
  // A gap right after an outage is normal - those sales are still on the terminal - and closes
  // when it syncs. A gap that stays, or any repeat, is something the manager must look at.
  async sequences(shopId: string) {
    const groups = await this.db
      .select({
        terminalId: sales.terminalId, terminalCode: terminals.code, fiscalYear: sales.fiscalYear,
        sales: count(), first: sql<number>`min(${sales.serial})`.mapWith(Number), last: sql<number>`max(${sales.serial})`.mapWith(Number),
      })
      .from(sales).innerJoin(terminals, eq(terminals.id, sales.terminalId))
      .where(eq(sales.shopId, shopId))
      .groupBy(sales.terminalId, terminals.code, sales.fiscalYear)
      .orderBy(terminals.code, sales.fiscalYear);
    // A gap is where a serial is not its predecessor plus one. lag() looks one row back.
    const gaps = (await this.db.execute(sql`
      select terminal_id, fiscal_year, previous + 1 as "from", serial - 1 as "to" from (
        select distinct terminal_id, fiscal_year, serial,
               coalesce(lag(serial) over (partition by terminal_id, fiscal_year order by serial), 0) as previous
        from (select distinct terminal_id, fiscal_year, serial from sales where shop_id = ${shopId}) s
      ) t where serial - previous > 1 order by 1, 2, 3`)).rows as { terminal_id: string; fiscal_year: string; from: number; to: number }[];
    const repeats = (await this.db.execute(sql`
      select terminal_id, fiscal_year, serial, count(*)::int as times from sales where shop_id = ${shopId}
      group by 1, 2, 3 having count(*) > 1 order by 1, 2, 3`)).rows as { terminal_id: string; fiscal_year: string; serial: number; times: number }[];
    const mine = <T extends { terminal_id: string; fiscal_year: string }>(rows: T[], g: { terminalId: string; fiscalYear: string }) =>
      rows.filter((r) => r.terminal_id === g.terminalId && r.fiscal_year === g.fiscalYear);
    return groups.map((g) => ({
      ...g,
      gaps: mine(gaps, g).map((r) => ({ from: Number(r.from), to: Number(r.to) })),
      repeats: mine(repeats, g).map((r) => ({ serial: r.serial, times: r.times })),
    }));
  }
}

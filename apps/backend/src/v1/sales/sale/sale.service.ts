import { Injectable } from '@nestjs/common';
import { and, count, desc, eq, gte, inArray, isNotNull, isNull, lt, ne, sql } from 'drizzle-orm';
import { type Cart, checkDiscountLimits, comparePricing, type PricingResult, verifyResult } from '@positive/pricing';
import type { ErrorKey } from '@positive/error-codes';
import { createHash } from 'node:crypto';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { uniqueViolation } from '../../catalogue/catalogue-writer.js';
import { products, variants } from '../../catalogue/product/schemas/product.schema.js';
import { customers, storeCreditEntries } from '../../customers/schemas/customer.schema.js';
import { StoreCreditService } from '../../customers/store-credit.service.js';
import { permissionCode } from '../../identity/permission/permissions.js';
import { PinService } from '../../identity/pin/pin.service.js';
import { shops } from '../../organization/shop/schemas/shop.schema.js';
import { employees } from '../../organization/employee/schemas/employee.schema.js';
import { type Terminal, terminals } from '../../organization/terminal/schemas/terminal.schema.js';
import { ProviderPaymentService } from '../../payments/provider/provider-payment.service.js';
import { SalePaymentService } from '../../payments/sale-payment.service.js';
import { AuditService } from '../../platform/audit/audit.service.js';
import { SettingsService } from '../../platform/settings/settings.service.js';
import { PricingService } from '../../pricing/check/pricing.service.js';
import { counterparts } from '../../stock/counterpart.js';
import { costOf, StockService } from '../../stock/stock.service.js';
import { ActorService } from '../actor.js';
import { refundLines, refunds, voids } from '../refund/schemas/refund.schema.js';
import { sequenceReport } from '../sequence.js';
import { shifts } from '../shift/schemas/shift.schema.js';
import type { SaleDto } from './dto/sale.dto.js';
import { fiscalYearOf, invoiceNoFits, parseInvoiceNo } from './invoice-number.js';
import { type SaleFlag, saleLines, salePayments, sales } from './schemas/sale.schema.js';

const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

// Thrown inside the sale's transaction to undo it and ask for an approval outside it.
class OversellNeedsApproval extends Error {
  constructor(readonly short: { variantId: string; quantity: number }[]) { super('oversell needs approval'); }
}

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
    private readonly stock: StockService,
    private readonly storeCredit: StoreCreditService,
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
    // The fingerprint of the sale, by which a repeat is told from a different sale under the same
    // id. `offline` is left out of it (OFF-16): a terminal that asked while the customer waited and
    // got no answer in time sells the sale as an offline one and uploads it later. If the first
    // attempt did arrive, that upload is the same sale, and must get the first result.
    const { offline: _mode, ...fingerprint } = dto;
    const requestHash = createHash('sha256').update(JSON.stringify(fingerprint)).digest('hex');

    // 1. Sent before? The id is the terminal's own, so a repeat finds the first one.
    const repeat = await this.repeatOf(shopId, id, requestHash);
    if (repeat) return repeat;
    try {
      return await this.checkAndStore(ctx, id, dto, terminal, requestHash);
    } catch (e) {
      // The same sale may have been sent twice at the same moment. While this request was still
      // checking, the other one stored it - and then a check here can fail BECAUSE it is stored
      // (its payment is used, its goods are returned). So before refusing, look once more.
      const stored = await this.repeatOf(shopId, id, requestHash).catch(() => null);
      if (stored) return stored;
      throw e;
    }
  }

  private async checkAndStore(ctx: RequestContext, id: string, dto: SaleDto, terminal: Terminal, requestHash: string) {
    const shopId = ctx.shopId!;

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

    // The customer, if one was attached (chapter 35). An offline sale that names a customer the
    // backend does not know is stored without one, and says so.
    // A customer is the group's (chapter 37): one of the owner's other shop is a customer here.
    const [shop] = await this.db.select().from(shops).where(eq(shops.id, shopId));
    let customerId = dto.customerId ?? null;
    if (customerId) {
      const [customer] = await this.db.select({ id: customers.id }).from(customers).where(and(eq(customers.id, customerId), eq(customers.groupId, shop!.groupId), isNull(customers.deletedAt)));
      if (!customer) {
        wrong('CUSTOMER_NOT_FOUND', { code: 'customer_unknown', detail: { customerId } });
        customerId = null;
      }
    }

    // 4. The clock
    const skew = soldAt.getTime() - Date.now();
    if (!dto.offline && Math.abs(skew) > MAX_CLOCK_SKEW_MS) throw new AppError('PRICING_CLOCK_SKEW', { serverTime: new Date().toISOString() });
    if (dto.offline && skew > MAX_CLOCK_SKEW_MS) flags.push({ code: 'clock_ahead', detail: { soldAt: cart.at } });

    // 5. The invoice number: this shop, this terminal, the fiscal year of the sale
    const number = parseInvoiceNo(dto.invoiceNo);
    if (!number) throw new AppError('VALIDATION', [{ path: 'invoiceNo', message: 'not an invoice number' }]);
    if (!invoiceNoFits(dto.invoiceNo, shop!.code, terminal.code, soldAt)) {
      wrong('INVOICE_NUMBER_INVALID', { code: 'invoice_number_invalid', detail: { invoiceNo: dto.invoiceNo, expected: `${shop!.code}-${terminal.code}-${fiscalYearOf(soldAt)}-` } });
    }

    // A number the terminal itself reported as void (chapter 7) cannot come back as a sale.
    const [voided] = await this.db.select({ id: voids.id }).from(voids).where(and(eq(voids.shopId, shopId), eq(voids.invoiceNo, dto.invoiceNo)));
    if (voided) wrong('INVOICE_NUMBER_TAKEN', { code: 'number_was_voided', detail: { invoiceNo: dto.invoiceNo, voidId: voided.id } });

    // 6. Does it add up? Every number is redone from the prices and rates the sale itself states.
    const issues = verifyResult(cart, result);
    if (issues.length) wrong('SALE_DOES_NOT_ADD_UP', { code: 'does_not_add_up', detail: { issues } });

    // 7. Do the payments settle exactly the total? A sale of nothing has no payment line.
    //    Their amounts must add up to it; what each one needs beyond that depends on its method.
    const paid = dto.payments.reduce((a, p) => a + p.amount, 0);
    if (paid !== result.totals.total) wrong('SALE_PAYMENT_MISMATCH', { code: 'payment_mismatch', detail: { total: result.totals.total, paid } });
    const payments = await this.salePayments.prepare(shopId, { id, offline: dto.offline, customerId }, dto.payments, wrong);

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
    // What to do if the sale takes stock below zero (POS-036, setting stock.oversell_policy):
    // allow and warn let it through (the warning is the terminal's job), pin wants someone who
    // may oversell, block refuses. Read NOW, before the transaction: see the note on store().
    const oversell = {
      policy: (await this.settings.all(shopId)).find((s) => s.key === 'stock.oversell_policy')!.value as string,
      allowed: Boolean(employeeId && (await this.pins.grants(employeeId)).permissions.includes(permissionCode(ctx.client, 'OVERSELL'))),
    };
    // Inside the transaction below, every query goes through `tx`. A query through `this.db`
    // would ask the pool for a SECOND connection while holding the first; twenty sales doing that
    // at once take every connection and wait for each other for ever.
    const store = (invoiceRepeat: boolean) =>
      this.db.transaction(async (tx) => {
        const t = result.totals;
        const all = invoiceRepeat ? [...flags, { code: 'invoice_repeat', detail: { invoiceNo: dto.invoiceNo } }] : [...flags];
        // Stock falls here, in the sale's own transaction (WS-049): a sale that is not stored
        // deducts nothing, and one that is stored has deducted everything. Open-price lines and
        // items the catalogue does not know have no stock.
        const stocked = result.lines.filter((l) => l.variantId && names.has(l.variantId));
        const moved = await this.stock.move(tx, shopId, id, soldAt, stocked.map((l) => ({ variantId: l.variantId!, quantity: -l.quantity, type: 'sale' as const })));
        const costs = new Map(stocked.map((l, i) => [l.id, costOf(l.quantity, moved[i]!.unitCost)]));
        const short = [...new Map(moved.filter((m) => m.wentNegative).map((m) => [m.variantId, m.quantity])).entries()].map(([variantId, quantity]) => ({ variantId, quantity }));
        if (short.length) {
          // The sale took a variant below zero. An OFFLINE sale is past choosing: it is stored
          // and listed for the manager (OFF-07, OFF-08). Online the shop's policy decides.
          if (dto.offline) all.push({ code: 'stock_negative', detail: { short } });
          else if (oversell.policy === 'block') throw new AppError('STOCK_INSUFFICIENT', { short });
          else if (oversell.policy === 'pin' && !oversell.allowed) throw new OversellNeedsApproval(short);
        }
        // Store credit (chapter 35): taken here, with the sale, or not at all. Online the one
        // statement in change() refuses when the balance does not cover it, and the whole sale
        // is undone. A sale that was already paid offline is stored as sold: the credit is taken
        // even below zero, and the manager is told. The customer's row is the last one locked.
        if (payments.storeCredit) {
          const balance = await this.storeCredit.change(tx, { shopId, groupId: shop!.groupId, customerId: customerId!, type: 'sale', amount: -payments.storeCredit, at: soldAt, saleId: id, employeeId, mayGoBelowZero: dto.offline });
          if (balance < 0) all.push({ code: 'store_credit_overdrawn', detail: { balance } });
        }
        await tx.insert(sales).values({
          id, shopId, terminalId: terminal.id, shiftId: shift.id, employeeId, salespersonId,
          invoiceNo: dto.invoiceNo, fiscalYear: number.fiscalYear, serial: number.serial, invoiceRepeat,
          soldAt, offline: dto.offline, priceRev: dto.priceRev, engine: result.engine, pricesIncludeVat: result.pricesIncludeVat,
          gross: t.gross, promotionDiscount: t.promotionDiscount, manualDiscount: t.manualDiscount, orderDiscount: t.orderDiscount,
          orderPromotionDiscount: t.orderPromotionDiscount, orderManualDiscount: t.orderManualDiscount, orderPromotionId: t.orderPromotionId,
          amount: t.amount, base: t.base, sd: t.sd, vat: t.vat, total: t.total, vatSummary: t.byVat, orderDiscountGiven: cart.discount ?? null,
          customerId, buyerName: dto.buyer?.name ?? null, buyerBin: dto.buyer?.bin ?? null, note: dto.note ?? null, approvals: dto.approvals,
          flagged: all.length > 0, flags: all, requestHash,
        });
        await tx.insert(saleLines).values(
          result.lines.map((l, i) => {
            const line = cart.lines.find((c) => c.id === l.id);
            const name = names.get(l.variantId ?? '');
            const printed = dto.names?.[l.id]; // as the terminal's receipt said it
            return {
              shopId, saleId: id, lineNo: i + 1, lineId: l.id, variantId: l.variantId, productId: name?.productId ?? null,
              name: line?.open?.name ?? printed?.name ?? name?.name ?? '(unknown item)', nameBn: printed ? printed.nameBn ?? null : name?.nameBn ?? null, variantName: name?.variantName ?? '',
              open: Boolean(line?.open), packBarcodeId: line?.packBarcodeId ?? null, discountGiven: line?.discount ?? null,
              quantity: l.quantity, price: l.price, per: l.per, priceChanged: l.priceChanged, gross: l.gross,
              promotionId: l.promotionId, promotionDiscount: l.promotionDiscount, manualDiscount: l.manualDiscount, orderDiscount: l.orderDiscount, amount: l.amount,
              vatItemId: l.vatItemId, vatRate: l.vatRate, sdRate: l.sdRate, exempt: l.exempt, base: l.base, sd: l.sd, vat: l.vat, total: l.total,
              cost: costs.get(l.id) ?? null,
            };
          }),
        );
        if (payments.rows.length) await tx.insert(salePayments).values(payments.rows.map((p) => ({ ...p, shopId, saleId: id, shiftId: shift.id })));
        // A payment the provider collected is used up by this sale, and by no other.
        for (const providerPaymentId of payments.attach) await this.providerPayments.attach(tx, providerPaymentId);
        for (const credit of payments.credits) await this.salePayments.useCredit(tx, credit);
        await this.audit.record({ ...ctx, employeeId: employeeId ?? undefined }, {
          action: 'sale.create', entity: 'sale', entityId: id,
          after: { invoiceNo: dto.invoiceNo, total: t.total, offline: dto.offline, flags: all.map((f) => f.code) },
        }, tx);
      });

    try {
      await store(false).catch(async (e) => {
        if (!(e instanceof OversellNeedsApproval)) throw e;
        // Only inside the transaction do we learn that stock went below zero, and the approval
        // cannot be used up in there (it needs its own connection). So: the transaction was undone,
        // the approval is used up here, and the sale is stored again with the go-ahead.
        const code = permissionCode(ctx.client, 'OVERSELL');
        const approval = dto.approvals.find((a) => a.permission === 'OVERSELL');
        if (!approval?.authorisationId || !(await this.pins.consume(shopId, approval.authorisationId, code))) throw new AppError('APPROVAL_REQUIRED', { permission: code, short: e.short });
        oversell.allowed = true;
        await store(false);
      });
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
    return this.stored(shopId, id);
  }

  // The stored sale, if this exact request was stored before. Another body under the same id is refused.
  private async repeatOf(shopId: string, id: string, requestHash: string) {
    const [existing] = await this.db.select({ shopId: sales.shopId, requestHash: sales.requestHash }).from(sales).where(eq(sales.id, id));
    if (!existing) return null;
    if (existing.shopId !== shopId || existing.requestHash !== requestHash) throw new AppError('IDEMPOTENCY_KEY_REUSED');
    return this.stored(shopId, id);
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
    // What has come back (chapter 7). The sale's own rows never change; this is added up from its refunds.
    const back = await this.db
      .select({ saleLineId: refundLines.saleLineId, quantity: sql<number>`sum(${refundLines.quantity})::int`, total: sql<number>`sum(${refundLines.total})::bigint`.mapWith(Number) })
      .from(refundLines).where(eq(refundLines.saleId, sale.id)).groupBy(refundLines.saleLineId);
    const returned = (lineId: string) => back.find((b) => b.saleLineId === lineId)?.quantity ?? 0;
    // The customer, and what this sale did to their store credit (chapter 35): the receipt
    // prints the balance that was left. Asked only for a sale that has a customer.
    const [customer] = sale.customerId ? await this.db.select({ id: customers.id, code: customers.code, name: customers.name, phone: customers.phone }).from(customers).where(eq(customers.id, sale.customerId)) : [];
    const [credit] = sale.customerId ? await this.db.select({ amount: storeCreditEntries.amount, balanceAfter: storeCreditEntries.balanceAfter }).from(storeCreditEntries).where(eq(storeCreditEntries.saleId, sale.id)) : [];
    return {
      ...rest,
      refunded: back.reduce((a, b) => a + b.total, 0),
      lines: lines.map((l) => ({ ...l, returned: returned(l.id) })),
      payments,
      customer: customer ?? null,
      storeCredit: credit ? { used: -credit.amount, balanceAfter: credit.balanceAfter } : null,
    };
  }

  // A sale for a person to read (the back office, chapter 28): with the terminal it was made on,
  // who sold it, and the credit notes written against it. A terminal that hands a sale over is
  // answered with `view` alone; these are names for a page, looked up when a page asks.
  private async forReading(sale: typeof sales.$inferSelect) {
    const [terminal] = await this.db.select({ code: terminals.code, name: terminals.name }).from(terminals).where(eq(terminals.id, sale.terminalId));
    const [employee] = sale.employeeId ? await this.db.select({ name: employees.name, staffNo: employees.staffNo }).from(employees).where(eq(employees.id, sale.employeeId)) : [];
    // A credit note may be another shop's (POS-134, chapter 40): then, and only then, it carries
    // `takenBackAt`, so that the page can say where the goods came back and not link to a
    // document it may not open. A credit note of this shop is answered as it always was.
    const creditNotes = (await this.db
      .select({ id: refunds.id, creditNoteNo: refunds.creditNoteNo, refundedAt: refunds.refundedAt, total: refunds.total, reason: refunds.reason, shopId: refunds.shopId, shopCode: shops.code, shopName: shops.name })
      .from(refunds).innerJoin(shops, eq(shops.id, refunds.shopId)).where(eq(refunds.saleId, sale.id)).orderBy(refunds.refundedAt))
      .map(({ shopId, shopCode, shopName, ...note }) => (shopId === sale.shopId ? note : { ...note, takenBackAt: { id: shopId, code: shopCode, name: shopName } }));
    // an offline sale may name an employee the backend does not know: then there is no name
    return { ...(await this.view(sale)), terminalCode: terminal?.code ?? null, terminalName: terminal?.name ?? null, employeeName: employee?.name ?? null, staffNo: employee?.staffNo ?? null, creditNotes };
  }

  // What a terminal is answered when it hands a sale over: the sale as stored, and no more.
  // Handing over must stay as cheap as it was; the names above cost three more queries.
  private async stored(shopId: string, id: string) {
    const [sale] = await this.db.select().from(sales).where(and(eq(sales.id, id), eq(sales.shopId, shopId)));
    if (!sale) throw new AppError('NOT_FOUND');
    return this.view(sale);
  }

  async get(shopId: string, id: string) {
    const [sale] = await this.db.select().from(sales).where(and(eq(sales.id, id), eq(sales.shopId, shopId)));
    if (!sale) throw new AppError('NOT_FOUND');
    return this.forReading(sale);
  }

  async byInvoiceNo(shopId: string, invoiceNo: string) {
    // The original first; a flagged repeat of the number comes after it.
    const found = await this.db.select().from(sales).where(and(eq(sales.shopId, shopId), eq(sales.invoiceNo, invoiceNo))).orderBy(sales.invoiceRepeat, sales.receivedAt);
    if (found.length) return this.forReading(found[0]!);
    return this.ofAnotherShop(shopId, invoiceNo);
  }

  // POS-134: a sale of another shop of the same owner, asked for by its number at a till that
  // is about to take its goods back. The same shape as a sale of this shop, and three things
  // that make it usable here:
  //   otherShop  who sold it
  //   payments   without their method ids: the methods are the other shop's, and money for
  //              this sale goes back in cash, as store credit or into an exchange
  //   notHere    on a line whose product this shop does not have from the owner's list: it
  //              cannot be put on a shelf here
  // Built from `view` (what a terminal knows of a sale), not from `forReading`: the other
  // shop's terminal, cashier and credit notes are that shop's to show.
  private async ofAnotherShop(shopId: string, invoiceNo: string) {
    const [me] = await this.db.select({ groupId: shops.groupId }).from(shops).where(eq(shops.id, shopId));
    const others = me ? await this.db.select({ id: shops.id, code: shops.code, name: shops.name }).from(shops).where(and(eq(shops.groupId, me.groupId), ne(shops.id, shopId))) : [];
    if (!others.length) throw new AppError('NOT_FOUND');
    const [sale] = await this.db.select().from(sales).where(and(inArray(sales.shopId, others.map((s) => s.id)), eq(sales.invoiceNo, invoiceNo))).orderBy(sales.invoiceRepeat, sales.receivedAt);
    if (!sale) throw new AppError('NOT_FOUND');
    const seen = await this.view(sale);
    const here = await counterparts(this.db, seen.lines.flatMap((l) => (l.variantId ? [l.variantId] : [])), shopId);
    return {
      ...seen,
      otherShop: others.find((s) => s.id === sale.shopId)!,
      payments: seen.payments.map((p) => ({ ...p, methodId: null })),
      lines: seen.lines.map((l) => ({ ...l, notHere: Boolean(l.variantId) && !here.has(l.variantId!) })),
    };
  }

  async list(shopId: string, q: { shiftId?: string; terminalId?: string; customerId?: string; flagged?: 'open' | 'reviewed' | 'all'; offline?: 'true' | 'false'; from?: string; to?: string; page: number; pageSize: number }) {
    const where = and(
      eq(sales.shopId, shopId),
      q.shiftId ? eq(sales.shiftId, q.shiftId) : undefined,
      q.terminalId ? eq(sales.terminalId, q.terminalId) : undefined,
      q.customerId ? eq(sales.customerId, q.customerId) : undefined,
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
        // for the invoice list of the back office: names beside the ids
        terminalCode: terminals.code, employeeName: employees.name, buyerName: sales.buyerName,
      })
      .from(sales).leftJoin(terminals, eq(terminals.id, sales.terminalId)).leftJoin(employees, eq(employees.id, sales.employeeId)).where(where).orderBy(desc(sales.soldAt), desc(sales.serial)).limit(q.pageSize).offset((q.page - 1) * q.pageSize);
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

  // TAX-05: each terminal's invoice numbers, checked for gaps and repeats (see sequence.ts).
  async sequences(shopId: string) {
    return (await sequenceReport(this.db, shopId, 'invoices')).map(({ documents, ...rest }) => ({ ...rest, sales: documents }));
  }
}

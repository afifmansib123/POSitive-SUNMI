import { allocate, MAX_AMOUNT, mulDiv, percentOf } from './money.js';
import type {
  Cart, CartLine, Discount, PriceData, PricedLine, PricingResult, Problem, PromotionData, Totals, VatItemData, VatSummary,
} from './types.js';
import { splitTax } from './vat.js';

export const ENGINE_VERSION = 1;

export class PricingError extends Error {}

// ---------- the order of calculation ----------
//
// For each line:
//   1. gross              quantity x list price (or the pack price, or the price the cashier typed)
//   2. promotion          the ONE automatic promotion that is best for the customer
//   3. manual discount    what the cashier gave on this line, on what is left
// For the order:
//   4. order promotion    the best whole-order percentage, spread over the lines
//   5. manual discount    what the cashier gave on the order, on what is left, spread over the lines
// For each line again:
//   6. tax                value, supplementary duty and VAT of what the line now costs
// Totals are the sums of the lines. Nothing is ever recomputed from a total, so a refund of
// any line can give back exactly what that line recorded.

// Times are compared as moments, not as text: "12:00+06:00" and "06:00Z" are the same moment.
function isRunning(p: PromotionData, at: number): boolean {
  return Date.parse(p.startsAt) <= at && (p.endsAt === null || at < Date.parse(p.endsAt));
}

// What a cashier's discount takes off `amount`: a percentage of it, or a fixed sum that is never more than it.
export function discountOn(amount: number, d: Discount | undefined): number {
  if (!d) return 0;
  return d.type === 'percent' ? percentOf(amount, d.value) : Math.min(d.value, amount);
}

function validate(cart: Cart) {
  const seen = new Set<string>();
  const checkDiscount = (d: Discount | undefined, where: string) => {
    if (!d) return;
    if (!Number.isSafeInteger(d.value) || d.value < 0) throw new PricingError(`${where}: discount must be a whole number, zero or more`);
    if (d.type === 'percent' && d.value > 100) throw new PricingError(`${where}: a percentage discount cannot be more than 100`);
  };
  if (Number.isNaN(Date.parse(cart.at))) throw new PricingError('cart.at is not a time');
  for (const line of cart.lines) {
    if (seen.has(line.id)) throw new PricingError(`line id ${line.id} is used twice`);
    seen.add(line.id);
    if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0) throw new PricingError(`line ${line.id}: quantity must be a whole number above zero`);
    if (Boolean(line.variantId) === Boolean(line.open)) throw new PricingError(`line ${line.id}: give either variantId or open`);
    for (const price of [line.manualPrice, line.open?.price]) {
      if (price !== undefined && (!Number.isSafeInteger(price) || price < 0 || price > MAX_AMOUNT)) throw new PricingError(`line ${line.id}: price out of range`);
    }
    checkDiscount(line.discount, `line ${line.id}`);
  }
  checkDiscount(cart.discount, 'order');
}

// A draft is a line on its way through the steps above.
interface Draft {
  line: CartLine;
  price: number;
  per: number;
  priceChanged: boolean;
  gross: number;
  promotionId: string | null;
  promotionDiscount: number;
  manualDiscount: number;
  orderDiscount: number;
  vat: VatItemData;
  open: boolean;
}

function vatFor(data: PriceData, categoryId: string | undefined, explicitId: string | undefined): VatItemData | undefined {
  const id = explicitId ?? (categoryId ? data.categories[categoryId]?.vatItemId : null);
  if (id) return data.vatItems[id];
  // No VAT item named: the shop's regime decides.
  return Object.values(data.vatItems).find((v) => v.key === data.settings.regime);
}

// The best automatic promotion for one line: the one that takes the most off.
// Equal savings: the lower priority number wins, then the lower id, so every device picks the same one.
function bestLinePromotion(running: PromotionData[], variantId: string, productId: string, categoryId: string, quantity: number, listGross: number) {
  let best: { id: string; discount: number; priority: number } | null = null;
  for (const p of running) {
    let discount = 0;
    if (p.type === 'special_price' && p.prices?.[variantId] !== undefined) {
      discount = Math.max(0, listGross - mulDiv(quantity, p.prices[variantId]!, 1000));
    } else if (p.type === 'product_percent' && p.productIds?.includes(productId)) {
      discount = percentOf(listGross, p.percent ?? 0);
    } else if (p.type === 'category_percent' && p.categoryIds?.includes(categoryId)) {
      discount = percentOf(listGross, p.percent ?? 0);
    }
    if (discount <= 0) continue;
    const better =
      !best || discount > best.discount || (discount === best.discount && (p.priority < best.priority || (p.priority === best.priority && p.id < best.id)));
    if (better) best = { id: p.id, discount, priority: p.priority };
  }
  return best;
}

export function priceCart(cart: Cart, data: PriceData): PricingResult {
  validate(cart);
  const at = Date.parse(cart.at);
  const running = data.promotions.filter((p) => isRunning(p, at));
  const problems: Problem[] = [];
  const drafts: Draft[] = [];

  // ----- steps 1 to 3, line by line -----
  for (const line of cart.lines) {
    const problem = (code: Problem['code']) => problems.push({ lineId: line.id, code });

    if (line.open) {
      const vat = vatFor(data, undefined, line.open.vatItemId);
      if (!vat) { problem('vat_missing'); continue; }
      // An open-price item is never discounted: the cashier typed the price they wanted.
      if (line.discount) problem('open_discount');
      drafts.push({
        line, price: line.open.price, per: 1000, priceChanged: false, gross: mulDiv(line.quantity, line.open.price, 1000),
        promotionId: null, promotionDiscount: 0, manualDiscount: 0, orderDiscount: 0, vat, open: true,
      });
      continue;
    }

    const variant = data.variants[line.variantId!];
    if (!variant) { problem('not_found'); continue; }
    if (variant.status !== 'on_sale') { problem('off_sale'); continue; }
    const vat = vatFor(data, variant.categoryId, undefined);
    if (!vat) { problem('vat_missing'); continue; }

    // 1. gross
    let price = variant.price;
    let per = 1000;
    if (line.packBarcodeId) {
      const pack = data.barcodes[line.packBarcodeId];
      const fits = pack && pack.variantId === variant.id && line.quantity % pack.quantity === 0;
      if (!fits) problem('pack_mismatch');
      else if (pack.packPrice !== null) { price = pack.packPrice; per = pack.quantity; }
    }
    const priceChanged = line.manualPrice !== undefined;
    if (priceChanged) { price = line.manualPrice!; per = 1000; }
    const gross = mulDiv(line.quantity, price, per);

    // 2. promotion. Not on a line whose price the cashier set by hand.
    const promotion = priceChanged ? null : bestLinePromotion(running, variant.id, variant.productId, variant.categoryId, line.quantity, gross);
    const promotionDiscount = promotion?.discount ?? 0;

    // 3. manual line discount
    const manualDiscount = discountOn(gross - promotionDiscount, line.discount);

    drafts.push({
      line, price, per, priceChanged, gross, promotionId: promotion?.id ?? null, promotionDiscount, manualDiscount, orderDiscount: 0, vat, open: false,
    });
  }

  // ----- steps 4 and 5: order-level discounts, over every line that is not open-price -----
  const eligible = drafts.filter((d) => !d.open);
  const left = () => eligible.map((d) => d.gross - d.promotionDiscount - d.manualDiscount - d.orderDiscount);
  const spread = (total: number) => {
    allocate(total, left()).forEach((share, i) => { eligible[i]!.orderDiscount += share; });
  };

  // 4. the best whole-order promotion
  const orderPromotion = running
    .filter((p) => p.type === 'order_percent' && (p.percent ?? 0) > 0)
    .sort((a, b) => (b.percent ?? 0) - (a.percent ?? 0) || a.priority - b.priority || (a.id < b.id ? -1 : 1))[0];
  let orderPromotionId: string | null = null;
  let orderPromotionDiscount = 0;
  if (orderPromotion && eligible.length) {
    orderPromotionDiscount = percentOf(left().reduce((a, b) => a + b, 0), orderPromotion.percent!);
    if (orderPromotionDiscount > 0) { spread(orderPromotionDiscount); orderPromotionId = orderPromotion.id; }
  }
  // 5. the cashier's order discount
  const orderManualDiscount = cart.discount && eligible.length ? discountOn(left().reduce((a, b) => a + b, 0), cart.discount) : 0;
  spread(orderManualDiscount);

  // ----- step 6: tax, and the finished lines -----
  const lines: PricedLine[] = drafts.map((d) => {
    const amount = d.gross - d.promotionDiscount - d.manualDiscount - d.orderDiscount;
    const tax = splitTax(amount, d.vat.rate, d.vat.sdRate, data.settings.pricesIncludeVat);
    if (tax.total > MAX_AMOUNT) throw new PricingError(`line ${d.line.id}: amount too large`);
    return {
      id: d.line.id, variantId: d.line.variantId ?? null, quantity: d.line.quantity,
      price: d.price, per: d.per, priceChanged: d.priceChanged, gross: d.gross,
      promotionId: d.promotionId, promotionDiscount: d.promotionDiscount, manualDiscount: d.manualDiscount, orderDiscount: d.orderDiscount,
      amount, vatItemId: d.vat.id, vatRate: d.vat.rate, sdRate: d.vat.sdRate, exempt: d.vat.exempt,
      base: tax.base, sd: tax.sd, vat: tax.vat, total: tax.total,
    };
  });

  // ----- totals: sums of the lines, nothing else -----
  const sum = (pick: (l: PricedLine) => number) => lines.reduce((a, l) => a + pick(l), 0);
  const byVatMap = new Map<string, VatSummary>();
  for (const l of lines) {
    const key = `${l.vatItemId}|${l.vatRate}|${l.sdRate}|${l.exempt}`;
    const s = byVatMap.get(key) ?? { vatItemId: l.vatItemId, vatRate: l.vatRate, sdRate: l.sdRate, exempt: l.exempt, base: 0, sd: 0, vat: 0 };
    s.base += l.base; s.sd += l.sd; s.vat += l.vat;
    byVatMap.set(key, s);
  }
  const totals: Totals = {
    gross: sum((l) => l.gross),
    promotionDiscount: sum((l) => l.promotionDiscount),
    manualDiscount: sum((l) => l.manualDiscount),
    orderDiscount: sum((l) => l.orderDiscount),
    orderPromotionDiscount,
    orderManualDiscount,
    orderPromotionId,
    amount: sum((l) => l.amount),
    base: sum((l) => l.base),
    sd: sum((l) => l.sd),
    vat: sum((l) => l.vat),
    total: sum((l) => l.total),
    byVat: [...byVatMap.values()].sort((a, b) => b.vatRate - a.vatRate || b.sdRate - a.sdRate || String(a.vatItemId).localeCompare(String(b.vatItemId))),
  };
  if (totals.total > MAX_AMOUNT) throw new PricingError('order total too large');

  return { engine: ENGINE_VERSION, pricesIncludeVat: data.settings.pricesIncludeVat, lines, totals, problems };
}

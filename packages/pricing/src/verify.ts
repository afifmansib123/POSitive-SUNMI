import { discountOn, ENGINE_VERSION } from './engine.js';
import { mulDiv } from './money.js';
import type { Cart, PricingResult } from './types.js';
import { splitTax } from './vat.js';

export interface Issue {
  lineId?: string;
  field: string; // which number is wrong
  expected: number | string | null;
  actual: number | string | null;
}

// Does a priced sale add up?
//
// This is a different question from "are its prices the current ones" (comparePricing answers that
// one, and needs the shop's price data). verifyResult needs nothing but the sale itself: it takes
// the prices, promotions and VAT rates the result CLAIMS and redoes every calculation that follows
// from them. A result that came out of priceCart always passes. One that was edited afterwards,
// or produced by a broken build of the app, does not.
export function verifyResult(cart: Cart, result: PricingResult): Issue[] {
  const issues: Issue[] = [];
  const check = (field: string, expected: number | string | null, actual: number | string | null, lineId?: string) => {
    if (expected !== actual) issues.push({ ...(lineId ? { lineId } : {}), field, expected, actual });
  };

  check('engine', ENGINE_VERSION, result.engine);
  const cartLines = new Map(cart.lines.map((l) => [l.id, l]));
  const seen = new Set<string>();
  let eligibleLeft = 0; // what order-level discounts may be taken from: every line that is not open-price

  for (const l of result.lines) {
    const line = cartLines.get(l.id);
    if (!line || seen.has(l.id)) { issues.push({ lineId: l.id, field: 'line', expected: null, actual: l.id }); continue; }
    seen.add(l.id);
    const numbers = [l.price, l.per, l.gross, l.promotionDiscount, l.manualDiscount, l.orderDiscount, l.amount, l.vatRate, l.sdRate, l.base, l.sd, l.vat, l.total];
    if (numbers.some((n) => !Number.isSafeInteger(n) || n < 0) || l.per === 0) { issues.push({ lineId: l.id, field: 'numbers', expected: null, actual: null }); continue; }

    check('quantity', line.quantity, l.quantity, l.id);
    check('variantId', line.variantId ?? null, l.variantId, l.id);
    check('gross', mulDiv(l.quantity, l.price, l.per), l.gross, l.id);
    const open = Boolean(line.open);
    if (open) check('price', line.open!.price, l.price, l.id);
    if (line.manualPrice !== undefined) check('price', line.manualPrice, l.price, l.id);
    check('priceChanged', String(line.manualPrice !== undefined), String(l.priceChanged), l.id);
    // No promotion on an open-price line or on a price the cashier typed.
    if (open || l.priceChanged || l.promotionId === null) check('promotionDiscount', 0, l.promotionDiscount, l.id);
    if (l.promotionDiscount > l.gross) { issues.push({ lineId: l.id, field: 'promotionDiscount', expected: l.gross, actual: l.promotionDiscount }); continue; }
    const afterPromotion = l.gross - l.promotionDiscount;
    check('manualDiscount', open ? 0 : discountOn(afterPromotion, line.discount), l.manualDiscount, l.id);
    if (open) check('orderDiscount', 0, l.orderDiscount, l.id);
    else eligibleLeft += Math.max(0, afterPromotion - l.manualDiscount);

    const amount = afterPromotion - l.manualDiscount - l.orderDiscount;
    check('amount', amount, l.amount, l.id);
    if (amount < 0) continue;
    const tax = splitTax(amount, l.vatRate, l.sdRate, result.pricesIncludeVat);
    check('base', tax.base, l.base, l.id);
    check('sd', tax.sd, l.sd, l.id);
    check('vat', tax.vat, l.vat, l.id);
    check('total', tax.total, l.total, l.id);
    if (l.exempt) check('vatRate', 0, l.vatRate + l.sdRate, l.id);
  }
  // A sale holds every line of its cart: a line that could not be priced cannot be sold.
  for (const id of cartLines.keys()) if (!seen.has(id)) issues.push({ lineId: id, field: 'line', expected: id, actual: null });

  // Totals are sums of the lines and nothing else.
  const t = result.totals;
  const sum = (pick: (l: PricingResult['lines'][number]) => number) => result.lines.reduce((a, l) => a + pick(l), 0);
  check('totals.gross', sum((l) => l.gross), t.gross);
  check('totals.promotionDiscount', sum((l) => l.promotionDiscount), t.promotionDiscount);
  check('totals.manualDiscount', sum((l) => l.manualDiscount), t.manualDiscount);
  check('totals.orderDiscount', sum((l) => l.orderDiscount), t.orderDiscount);
  check('totals.amount', sum((l) => l.amount), t.amount);
  check('totals.base', sum((l) => l.base), t.base);
  check('totals.sd', sum((l) => l.sd), t.sd);
  check('totals.vat', sum((l) => l.vat), t.vat);
  check('totals.total', sum((l) => l.total), t.total);
  check('totals.byVat', t.total, t.byVat.reduce((a, v) => a + v.base + v.sd + v.vat, 0));

  // The order discount is the automatic part plus the cashier's part, and the cashier's part
  // is what their discount takes off whatever the automatic part left.
  check('totals.orderDiscount', t.orderPromotionDiscount + t.orderManualDiscount, t.orderDiscount);
  if (t.orderPromotionId === null) check('totals.orderPromotionDiscount', 0, t.orderPromotionDiscount);
  if (t.orderPromotionDiscount <= eligibleLeft) {
    check('totals.orderManualDiscount', discountOn(eligibleLeft - t.orderPromotionDiscount, cart.discount), t.orderManualDiscount);
  } else {
    issues.push({ field: 'totals.orderPromotionDiscount', expected: eligibleLeft, actual: t.orderPromotionDiscount });
  }
  return issues;
}

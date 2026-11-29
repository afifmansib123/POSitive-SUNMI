import { priceCart, verifyResult, type Cart, type PricingResult } from '../src/index.js';
import { AT, shop } from './fixtures.js';

const cart: Cart = {
  at: AT,
  lines: [
    { id: 'a', variantId: 'soap', quantity: 2000, discount: { type: 'percent', value: 10 } },
    { id: 'b', variantId: 'attar', quantity: 1000 },
    { id: 'c', quantity: 1000, open: { name: 'Bag', price: 500 } },
  ],
  discount: { type: 'amount', value: 1000 },
};
const good = priceCart(cart, shop());
const bend = (change: (r: PricingResult) => void) => {
  const r = structuredClone(good);
  change(r);
  return verifyResult(cart, r);
};

describe('verifyResult: does a priced sale add up?', () => {
  it('passes what the engine produced', () => {
    expect(verifyResult(cart, good)).toEqual([]);
  });

  it('names the number that is wrong, with what it should be', () => {
    expect(bend((r) => { r.lines[0]!.gross -= 100; })[0]).toEqual({ lineId: 'a', field: 'gross', expected: 11000, actual: 10900 });
    expect(bend((r) => { r.lines[1]!.vat += 1; }).map((i) => i.field)).toEqual(['vat', 'totals.vat']);
    expect(bend((r) => { r.totals.total -= 500; }).map((i) => i.field)).toEqual(['totals.total', 'totals.byVat']);
  });

  it('catches a discount larger than the cart asked for', () => {
    expect(bend((r) => { r.lines[0]!.manualDiscount += 500; }).map((i) => i.field)).toContain('manualDiscount');
    // an order discount nobody gave
    const fields = bend((r) => { r.lines[1]!.orderDiscount += 300; r.totals.orderDiscount += 300; r.totals.orderManualDiscount += 300; }).map((i) => i.field);
    expect(fields).toContain('totals.orderManualDiscount');
  });

  it('catches a promotion discount without a promotion, and any discount on an open-price line', () => {
    expect(bend((r) => { r.lines[1]!.promotionDiscount = 100; })[0]).toMatchObject({ lineId: 'b', field: 'promotionDiscount', expected: 0 });
    expect(bend((r) => { r.lines[2]!.orderDiscount = 100; }).map((i) => i.field)).toContain('orderDiscount');
  });

  it('catches a price that is not the one the cashier typed', () => {
    const typed: Cart = { at: AT, lines: [{ id: 'a', variantId: 'soap', quantity: 1000, manualPrice: 5000 }] };
    const r = priceCart(typed, shop());
    expect(verifyResult(typed, r)).toEqual([]);
    r.lines[0]!.price = 4000;
    expect(verifyResult(typed, r).map((i) => i.field)).toContain('price');
  });

  it('wants every line of the cart, once, and no others', () => {
    expect(bend((r) => { r.lines.pop(); }).some((i) => i.lineId === 'c' && i.field === 'line')).toBe(true);
    expect(bend((r) => { r.lines.push({ ...r.lines[0]!, id: 'zz' }); }).some((i) => i.lineId === 'zz')).toBe(true);
    expect(bend((r) => { r.lines.push({ ...r.lines[0]! }); }).some((i) => i.lineId === 'a' && i.field === 'line')).toBe(true);
    // a cart with an item that could not be priced cannot be a sale
    const withUnknown: Cart = { at: AT, lines: [{ id: 'x', variantId: 'gone', quantity: 1000 }] };
    expect(verifyResult(withUnknown, priceCart(withUnknown, shop()))).toEqual([{ lineId: 'x', field: 'line', expected: 'x', actual: null }]);
  });

  it('refuses numbers that are not whole or are negative, and an engine version it does not know', () => {
    expect(bend((r) => { r.lines[0]!.total = -1; })[0]).toMatchObject({ lineId: 'a', field: 'numbers' });
    expect(bend((r) => { r.lines[0]!.price = 55.5; })[0]).toMatchObject({ lineId: 'a', field: 'numbers' });
    expect(bend((r) => { r.engine = 99; })[0]).toMatchObject({ field: 'engine' });
  });

  it('does not judge whether the price is the right one: that is comparePricing', () => {
    // the same sale at a different list price still adds up
    const dear = shop();
    dear.variants.soap!.price = 9900;
    expect(verifyResult(cart, priceCart(cart, dear))).toEqual([]);
  });
});

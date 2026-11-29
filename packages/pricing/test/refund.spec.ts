import { priceCart, refundLine, refundTotals, type Cart, type RecordedLine, type RefundAmounts } from '../src/index.js';
import { AT, shop } from './fixtures.js';

const KEYS = ['gross', 'promotionDiscount', 'manualDiscount', 'orderDiscount', 'amount', 'base', 'sd', 'vat', 'total'] as const;
const adds = (parts: RefundAmounts[]) => refundTotals(parts);
const without = ({ quantity: _, ...rest }: RecordedLine): RefundAmounts => rest;

// three bars of soap for 100.00 after discounts: 33.33 each does not exist
const line: RecordedLine = { quantity: 3000, gross: 12000, promotionDiscount: 1000, manualDiscount: 500, orderDiscount: 500, amount: 10000, base: 8696, sd: 0, vat: 1304, total: 10000 };

describe('refundLine', () => {
  it('returning everything gives back exactly what the line recorded', () => {
    expect(refundLine(line, 0, 3000, true)).toEqual(without(line));
  });

  it('one unit at a time: the last unit takes the rounding remainder', () => {
    const units = [0, 1000, 2000].map((done) => refundLine(line, done, 1000, true));
    expect(units.map((u) => u.total)).toEqual([3333, 3333, 3334]);
    expect(units.map((u) => u.vat)).toEqual([434, 435, 435]);
    expect(adds(units)).toEqual(without(line));
  });

  it('it does not matter how a return is split up', () => {
    const twoThenOne = [refundLine(line, 0, 2000, true), refundLine(line, 2000, 1000, true)];
    const oneThenTwo = [refundLine(line, 0, 1000, true), refundLine(line, 1000, 2000, true)];
    expect(adds(twoThenOne)).toEqual(without(line));
    expect(adds(oneThenTwo)).toEqual(without(line));
    expect(twoThenOne[0]!.total).toBe(6666);
  });

  it('every partial refund adds up by itself', () => {
    for (const pricesIncludeVat of [true, false]) {
      const l: RecordedLine = pricesIncludeVat ? line : { ...line, base: 10000, sd: 1000, vat: 825, total: 11825 };
      for (let done = 0; done < 3000; done += 250) {
        const r = refundLine(l, done, 250, pricesIncludeVat);
        expect(r.base + r.sd + r.vat).toBe(r.total);
        expect(r.gross - r.promotionDiscount - r.manualDiscount - r.orderDiscount).toBe(r.amount);
        expect(pricesIncludeVat ? r.total : r.base).toBe(r.amount);
        for (const k of KEYS) expect(r[k]).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('refuses more than was sold, nothing, and nonsense', () => {
    expect(() => refundLine(line, 2000, 1001, true)).toThrow('more than was sold');
    expect(() => refundLine(line, 3000, 1, true)).toThrow('more than was sold');
    expect(() => refundLine(line, 0, 0, true)).toThrow(RangeError);
    expect(() => refundLine(line, 0, 0.5, true)).toThrow(RangeError);
    expect(() => refundLine(line, -1, 1000, true)).toThrow(RangeError);
  });

  it('for 2,000 priced lines, any way of returning them in pieces adds up to the sale', () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let run = 0; run < 2000; run++) {
      const data = shop({ regime: rnd(2) ? 'standard' : 'trading_stage', pricesIncludeVat: rnd(2) === 0 });
      const cart: Cart = {
        at: AT,
        lines: [
          { id: 'a', variantId: ['soap', 'cola', 'onion', 'attar'][rnd(4)]!, quantity: 1 + rnd(9000), ...(rnd(2) ? { discount: { type: 'percent' as const, value: rnd(60) } } : {}) },
          { id: 'b', variantId: 'rice', quantity: 1000 * (1 + rnd(5)) },
        ],
        ...(rnd(2) ? { discount: { type: 'amount' as const, value: rnd(5000) } } : {}),
      };
      const result = priceCart(cart, data);
      for (const sold of result.lines) {
        const parts: RefundAmounts[] = [];
        let done = 0;
        while (done < sold.quantity) {
          const q = Math.min(sold.quantity - done, 1 + rnd(sold.quantity));
          parts.push(refundLine(sold, done, q, result.pricesIncludeVat));
          done += q;
        }
        const back = adds(parts);
        for (const k of KEYS) expect(back[k]).toBe(sold[k]);
      }
    }
  });
});

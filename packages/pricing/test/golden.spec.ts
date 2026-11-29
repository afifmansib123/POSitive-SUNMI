import { readFileSync } from 'node:fs';
import { priceCart, type Cart, type PriceData, type PricingResult } from '../src/index.js';

// The same file will be replayed by the Android app. If this test and that one both pass,
// the terminal and the backend give the same answer for every case in it.
const cases: { name: string; data: PriceData; cart: Cart; expected: PricingResult }[] = JSON.parse(
  readFileSync(new URL('../golden/cases.json', import.meta.url), 'utf8'),
);

describe('golden cases', () => {
  it('has cases', () => expect(cases.length).toBeGreaterThanOrEqual(12));
  it.each(cases.map((c) => [c.name, c] as const))('%s', (_, c) => {
    expect(priceCart(c.cart, c.data)).toEqual(c.expected);
  });
});

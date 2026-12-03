import { describe, expect, it } from 'vitest';
import { creditCrossings, type CreditEntry } from './credit-crossings.js';

let n = 0;
const e = (shopId: string, type: CreditEntry['type'], amount: number, customerId = 'amina'): CreditEntry => ({ id: `e${++n}`, customerId, shopId, type, amount, at: new Date(2026, 11, 1, 0, n), saleId: type === 'sale' ? `s${n}` : null });
const short = (entries: CreditEntry[]) => creditCrossings(entries).map((c) => [c.issuedShopId, c.spentShopId, c.amount]);

describe('creditCrossings', () => {
  it('issued and spent in the same shop: nothing to settle', () => {
    expect(short([e('one', 'refund', 4000), e('one', 'sale', -3000)])).toEqual([]);
  });
  it('AC-36: 40.00 given in shop one, 30.00 of it spent in shop two', () => {
    expect(short([e('one', 'refund', 4000), e('two', 'sale', -3000)])).toEqual([['one', 'two', 3000]]);
  });
  it('the oldest credit is spent first, and a sale can use up two lots', () => {
    // 20.00 from shop two, then 40.00 from shop one; 50.00 spent in shop two: its own 20.00, then 30.00 of shop one's
    expect(short([e('two', 'refund', 2000), e('one', 'refund', 4000), e('two', 'sale', -5000)])).toEqual([['one', 'two', 3000]]);
    // spent in shop one instead: 20.00 of shop two's, then its own
    expect(short([e('two', 'refund', 2000), e('one', 'refund', 4000), e('one', 'sale', -5000)])).toEqual([['two', 'one', 2000]]);
  });
  it('credit taken away by hand uses up the oldest and crosses nothing', () => {
    expect(short([e('one', 'refund', 4000), e('two', 'adjustment', -4000), e('two', 'refund', 1000), e('two', 'sale', -1000)])).toEqual([]);
  });
  it('credit given by hand is issued where it was given', () => {
    expect(short([e('one', 'adjustment', 5000), e('two', 'sale', -5000)])).toEqual([['one', 'two', 5000]]);
  });
  it('spent below zero (an offline sale): matched to the credit that comes next', () => {
    expect(short([e('two', 'sale', -3000), e('one', 'refund', 4000), e('one', 'sale', -1000)])).toEqual([['one', 'two', 3000]]);
  });
  it('each customer by themselves', () => {
    expect(short([e('one', 'refund', 4000, 'amina'), e('two', 'refund', 4000, 'babul'), e('two', 'sale', -4000, 'babul'), e('two', 'sale', -4000, 'amina')])).toEqual([['one', 'two', 4000]]);
  });
});

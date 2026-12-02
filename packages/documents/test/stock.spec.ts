import { describe, expect, it } from 'vitest';
import { shelfLabel, stockSummaryReceipt, type Block, type ReceiptOptions, type StockSummaryData } from '../src/receipt.js';

// Chapter 34: what the handheld prints about stock (HH-015) and a label for a shelf (HH-007).
const options = (o: Partial<ReceiptOptions> = {}): ReceiptOptions => ({ paper: 58, language: 'en', numerals: 'western', grouping: 'lakh', ...o });
const words = (blocks: Block[]) => blocks.flatMap((b) => (b.t === 'text' ? [b.text] : b.t === 'cols' ? b.cells.map((c) => c.text) : [])).join(' | ');
const base: StockSummaryData = {
  shop: { name: 'Corner shop', nameBn: 'মোড়ের দোকান' }, kind: 'in', at: '2026-12-01T05:00:00.000Z', terminal: 'T4', person: 'Salma', value: 4_100_00,
  lines: [{ name: 'Rice', nameBn: 'চাল', quantity: 10_000, unit: 'pc', unitCost: 410_00 }],
};

describe('the summary of a stock document', () => {
  it('says what kind it is, who wrote it where and when, each line and the value at cost', () => {
    const text = words(stockSummaryReceipt(base, options()).blocks);
    for (const must of ['Corner shop', 'Stock in', 'T4', 'Salma', '01-12-2026 11:00', 'Rice', '10 pc x 410.00', 'Value at cost | 4,100.00', 'Signature']) expect(text).toContain(must);
    for (const absent of ['Supplier', 'Order', 'Reason', 'Owed', 'still to come']) expect(text).not.toContain(absent);
  });
  it('goods against an order: the order, the supplier, and what is still to come of each line', () => {
    const text = words(stockSummaryReceipt({ ...base, kind: 'receipt', number: 'PO-000007', party: 'Meghna Traders', lines: [{ ...base.lines[0]!, short: 2000 }, { name: 'Lentil', quantity: 0, unit: 'pc', unitCost: null, short: 24_000 }] }, options()).blocks);
    for (const must of ['Goods received', 'Order | PO-000007', 'Supplier | Meghna Traders', '10 pc x 410.00 | still to come 2', 'Lentil', '0 pc | still to come 24']) expect(text).toContain(must);
  });
  it('a line that arrived in full says nothing of a shortage', () => {
    expect(words(stockSummaryReceipt({ ...base, kind: 'receipt', number: 'PO-000007', lines: [{ ...base.lines[0]!, short: 0 }] }, options()).blocks)).not.toContain('still to come');
  });
  it('goods going back: the return number, the reason, and the amount as owed by the supplier', () => {
    const text = words(stockSummaryReceipt({ ...base, kind: 'supplier_return', number: 'SR-000003', party: 'Meghna Traders', reason: 'Torn bags', value: 820_00, lines: [{ name: 'Rice', quantity: 2000, unit: 'pc', unitCost: 410_00 }] }, options()).blocks);
    for (const must of ['Return to supplier', 'Number | SR-000003', 'Supplier | Meghna Traders', 'Reason | Torn bags', '2 pc x 410.00', 'Owed by the supplier | 820.00']) expect(text).toContain(must);
    expect(text).not.toContain('Value at cost');
  });
  it('a count: what was counted and how it differed from the books, with its sign', () => {
    const text = words(stockSummaryReceipt({ ...base, kind: 'stocktake', value: 410_00, lines: [{ name: 'Rice', quantity: 9000, unit: 'pc', difference: -1000 }, { name: 'Salt', quantity: 5000, unit: 'pc', difference: 2000 }, { name: 'Soap', quantity: 3000, unit: 'pc', difference: 0 }] }, options()).blocks);
    for (const must of ['Stocktake', '9 pc | difference -1', '5 pc | difference +2']) expect(text).toContain(must);
    expect(text).toContain('3 pc | ');
    expect(text).not.toContain('difference 0');
  });
  it('is in two languages when the shop prints both', () => {
    const text = words(stockSummaryReceipt({ ...base, kind: 'loss', reason: 'Broken' }, options({ language: 'both' })).blocks);
    for (const must of ['ক্ষতি / Loss', 'চাল', 'Rice', 'কারণ / Reason']) expect(text).toContain(must);
  });
});

describe('a shelf label', () => {
  it('has the name, what a customer pays, the unit, and the barcode with its digits under it', () => {
    const blocks = shelfLabel({ name: 'Rice', nameBn: 'চাল', price: 450_00, unit: 'pc', code: '8941100000017' }, options({ language: 'both' })).blocks;
    expect(words(blocks)).toContain('চাল');
    expect(words(blocks)).toContain('৳ 450.00');
    expect(words(blocks)).toContain('/ pc');
    expect(blocks).toContainEqual({ t: 'barcode', value: '8941100000017', height: 70 });
    expect(blocks).toContainEqual({ t: 'text', text: '8941100000017', align: 'center', size: 's' });
  });
  it('without a barcode it is a label all the same, with no bars', () => {
    const blocks = shelfLabel({ name: 'Onion', price: 85_50, unit: 'kg', code: null }, options()).blocks;
    expect(blocks.some((b) => b.t === 'barcode')).toBe(false);
    expect(words(blocks)).toContain('৳ 85.50');
  });
});

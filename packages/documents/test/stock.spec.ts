import { describe, expect, it } from 'vitest';
import { creditNoteReceipt, shelfLabel, stockSummaryReceipt, transferSlip, type Block, type ReceiptOptions, type StockSummaryData, type TransferSlipData } from '../src/receipt.js';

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

// Chapter 40: the slip of a transfer between two shops (HH-009), and the credit note of a sale
// that another shop of the owner made (POS-134).
const sent: TransferSlipData = {
  shop: { name: 'Corner shop', nameBn: 'মোড়ের দোকান' }, direction: 'out', number: 'TR-000007', from: 'Corner shop (DH01)', to: 'Second shop (DH02)',
  at: '2026-12-03T05:00:00.000Z', terminal: 'T4', person: 'Salma', value: 700_00,
  lines: [{ name: 'Soap', nameBn: 'সাবান', quantity: 20_000, unit: 'pc' }, { name: 'Onion', quantity: 1250, unit: 'kg' }],
};
describe('the slip of a transfer', () => {
  it('sent: the number, both shops, who and when, each line with how much, the value at cost, two signatures', () => {
    const text = words(transferSlip(sent, options()).blocks);
    for (const must of ['Corner shop', 'Sent to another shop', 'Transfer | TR-000007', 'From | Corner shop (DH01)', 'To | Second shop (DH02)', '03-12-2026 11:00', 'T4', 'Salma', 'Soap |   20 pc', 'Onion |   1.25 kg', 'Sent, at cost | 700.00', 'Handed over by', 'Taken over by']) expect(text).toContain(must);
    for (const absent of ['arrived', 'short', 'Arrived, at cost', 'Did not arrive']) expect(text).not.toContain(absent);
  });
  it('received short: beside what was sent, what arrived and what is short, and the two values', () => {
    const text = words(transferSlip({ ...sent, direction: 'in', receivedValue: 630_00, differenceValue: 70_00, lines: [{ name: 'Soap', quantity: 20_000, unit: 'pc', received: 18_000, short: 2000 }, { name: 'Onion', quantity: 1250, unit: 'kg', received: 1250, short: 0 }] }, options()).blocks);
    for (const must of ['Arrived from another shop', 'sent 20 pc | arrived 18 · short 2', 'sent 1.25 kg | arrived 1.25', 'Sent, at cost | 700.00', 'Arrived, at cost | 630.00', 'Did not arrive, at cost | 70.00']) expect(text).toContain(must);
    expect(text).not.toContain('arrived 1.25 ·');
  });
  it('received in full says nothing of a difference; nothing arrived of a line is said as 0', () => {
    const full = words(transferSlip({ ...sent, direction: 'in', receivedValue: 700_00, differenceValue: 0, lines: [{ name: 'Soap', quantity: 20_000, unit: 'pc', received: 20_000, short: 0 }] }, options()).blocks);
    expect(full).toContain('arrived 20');
    for (const absent of ['short', 'Did not arrive']) expect(full).not.toContain(absent);
    const none = words(transferSlip({ ...sent, direction: 'in', receivedValue: 0, differenceValue: 700_00, lines: [{ name: 'Soap', quantity: 20_000, unit: 'pc', received: 0, short: 20_000 }] }, options()).blocks);
    expect(none).toContain('arrived 0 · short 20');
  });
  it('is in two languages when the shop prints both, and the number stays as it is in Bangla numerals', () => {
    const text = words(transferSlip(sent, options({ language: 'both', numerals: 'bangla' })).blocks);
    for (const must of ['অন্য দোকানে পাঠানো / Sent to another shop', 'সাবান', 'Soap', 'TR-000007', 'থেকে / From']) expect(text).toContain(must);
  });
});

describe('a credit note for a sale of another shop', () => {
  const note = { shop: { name: 'Second shop' }, creditNoteNo: 'DH02-T1-2627-CN000001', invoiceNo: 'DH01-T1-2627-000012', at: '2026-12-03T05:00:00.000Z', reason: 'Wrong scent', exchange: false, lines: [{ name: 'Soap', quantity: 1000, total: 40_00 }], totals: { base: 34_78, sd: 0, vat: 5_22, total: 40_00 }, credit: 0, cash: 40_00, rounding: 0 };
  it('says where it was sold, on a line under the invoice number; an ordinary one says nothing', () => {
    const blocks = creditNoteReceipt({ ...note, soldAt: 'Corner shop (DH01)' }, options()).blocks;
    const at = blocks.findIndex((b) => b.t === 'text' && b.text === 'DH01-T1-2627-000012');
    expect(blocks.slice(at + 1, at + 3)).toEqual([{ t: 'text', text: 'Sold at', bold: true }, { t: 'text', text: 'Corner shop (DH01)', align: 'right' }]);
    expect(words(blocks)).toContain('Second shop'); // the head is the shop that took the goods back
    expect(words(creditNoteReceipt(note, options()).blocks)).not.toContain('Sold at');
  });
});

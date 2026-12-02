import { describe, expect, it } from 'vitest';
import { creditNoteReceipt, formatDhaka, formatMoney, formatQuantity, formatRate, saleReceipt, shiftReceipt, type Block, type CreditNoteData, type ReceiptOptions, type SaleReceiptData, type ShiftReceiptData } from '../src/receipt.js';
import { fiscalYearOf, formatCreditNoteNo, formatInvoiceNo, invoiceNoFits, parseInvoiceNo } from '../src/index.js';

const western = { numerals: 'western', grouping: 'lakh' } as const;

describe('numbers on paper', () => {
  it('groups by lakh and crore, or by thousands', () => {
    expect(formatMoney(123456789, western)).toBe('12,34,567.89');
    expect(formatMoney(123456789, { numerals: 'western', grouping: 'thousands' })).toBe('1,234,567.89');
    expect(formatMoney(10000000, western)).toBe('1,00,000.00');
    expect(formatMoney(99999, western)).toBe('999.99');
    expect(formatMoney(100000, western)).toBe('1,000.00');
    expect(formatMoney(5, western)).toBe('0.05');
    expect(formatMoney(0, western)).toBe('0.00');
    expect(formatMoney(-12345, western)).toBe('-123.45');
  });
  it('writes Bangla numerals when the shop asks for them', () => {
    expect(formatMoney(123456789, { numerals: 'bangla', grouping: 'lakh' })).toBe('১২,৩৪,৫৬৭.৮৯');
    expect(formatQuantity(1500, { numerals: 'bangla' })).toBe('১.৫');
  });
  it('writes quantities and rates without needless zeros', () => {
    expect(formatQuantity(1000, western)).toBe('1');
    expect(formatQuantity(1005, western)).toBe('1.005');
    expect(formatQuantity(250, western)).toBe('0.25');
    expect(formatRate(1500, western)).toBe('15%');
    expect(formatRate(750, western)).toBe('7.5%');
    expect(formatRate(0, western)).toBe('0%');
  });
  it('prints the time in Dhaka, whatever zone the machine is in', () => {
    expect(formatDhaka('2026-11-30T08:15:00.000Z', western)).toBe('30-11-2026 14:15');
    expect(formatDhaka('2026-06-30T18:30:00.000Z', western)).toBe('01-07-2026 00:30'); // already the next day in Dhaka
  });
});

describe('document numbers', () => {
  it('formats, parses and checks an invoice number', () => {
    const at = new Date('2026-11-30T08:15:00.000Z');
    expect(fiscalYearOf(at)).toBe('2627');
    const no = formatInvoiceNo('DH01', 'T2', '2627', 123);
    expect(no).toBe('DH01-T2-2627-000123');
    expect(parseInvoiceNo(no)).toEqual({ shopCode: 'DH01', terminalCode: 'T2', fiscalYear: '2627', serial: 123 });
    expect(invoiceNoFits(no, 'DH01', 'T2', at)).toBe(true);
    expect(invoiceNoFits(no, 'DH01', 'T1', at)).toBe(false);
    expect(formatCreditNoteNo('DH01', 'T1', '2627', 12)).toBe('DH01-T1-2627-CN000012');
  });
  it('starts a new fiscal year at midnight in Dhaka on 1 July', () => {
    expect(fiscalYearOf(new Date('2026-06-30T17:59:59.000Z'))).toBe('2526');
    expect(fiscalYearOf(new Date('2026-06-30T18:00:00.000Z'))).toBe('2627');
  });
});

const sale: SaleReceiptData = {
  shop: { name: 'Corner shop', nameBn: 'মোড়ের দোকান', address: 'Dhaka', bin: '0012345678901' },
  invoiceNo: 'DH01-T1-2627-000123', at: '2026-11-30T08:15:00.000Z', cashier: 'Rina', pricesIncludeVat: true,
  lines: [
    { name: 'Rice', nameBn: 'চাল', quantity: 2000, unit: 'kg', price: 7500, per: 1000, gross: 15000, discount: 1000, total: 14000 },
    { name: 'Salt', nameBn: null, quantity: 1000, price: 4200, per: 1000, gross: 4200, discount: 0, total: 4200 },
  ],
  totals: { gross: 19200, discount: 1000, base: 15826, sd: 0, vat: 2374, total: 18200 },
  byVat: [{ rate: 1500, exempt: false, base: 15826, vat: 2374 }],
  payments: [{ name: 'Cash', nameBn: 'নগদ', amount: 18200, rounding: 0, tendered: 20000, change: 1800 }],
  qr: 'DH01-T1-2627-000123',
};
const options = (o: Partial<ReceiptOptions> = {}): ReceiptOptions => ({ paper: 80, language: 'both', numerals: 'western', grouping: 'lakh', ...o });
const words = (blocks: Block[]) => blocks.flatMap((b) => (b.t === 'text' ? [b.text] : b.t === 'cols' ? b.cells.map((c) => c.text) : [])).join(' | ');

describe('the sales receipt', () => {
  it('carries what a VAT invoice must (TAX-01, TAX-03)', () => {
    const text = words(saleReceipt(sale, options()).blocks);
    for (const must of ['মোড়ের দোকান\nCorner shop', '0012345678901', 'DH01-T1-2627-000123', '30-11-2026 14:15', 'চাল\nRice', '2 kg', '150.00', '158.26', '23.74', '182.00', '200.00', '18.00']) expect(text).toContain(must);
  });
  it('has the same content on 58 mm, with the name on its own line', () => {
    const narrow = saleReceipt(sale, options({ paper: 58 }));
    const wide = saleReceipt(sale, options());
    expect(narrow.paper).toBe(58);
    expect(narrow.blocks).toContainEqual({ t: 'text', text: 'চাল\nRice' });
    expect(words(narrow.blocks)).toContain('2 kg x 75.00');
    expect(wide.blocks.some((b) => b.t === 'cols' && b.cells.length === 4 && b.cells[0]!.text === 'চাল\nRice')).toBe(true);
    for (const amount of ['150.00', '182.00', '23.74']) expect(words(narrow.blocks)).toContain(amount);
  });
  it('gives the invoice number a line of its own on 58 mm, so it cannot break in two', () => {
    const narrow = saleReceipt(sale, options({ paper: 58 })).blocks;
    expect(narrow).toContainEqual({ t: 'text', text: 'DH01-T1-2627-000123', bold: true, align: 'right' });
    expect(narrow.some((b) => b.t === 'cols' && b.cells.some((c) => c.text === 'DH01-T1-2627-000123'))).toBe(false);
  });
  it('follows the language the shop picked (LOC-01)', () => {
    const en = words(saleReceipt(sale, options({ language: 'en' })).blocks);
    const bn = words(saleReceipt(sale, options({ language: 'bn' })).blocks);
    expect(en).toContain('Total');
    expect(en).not.toMatch(/[ঀ-৿]/); // no Bangla letter anywhere
    expect(bn).toContain('সর্বমোট');
    expect(bn).toContain('চাল');
    expect(bn).toContain('Salt'); // a product with no Bangla name keeps its English one
  });
  it('never turns the invoice number into Bangla numerals', () => {
    const text = words(saleReceipt(sale, options({ numerals: 'bangla' })).blocks);
    expect(text).toContain('DH01-T1-2627-000123');
    expect(text).toContain('১৮২.০০');
  });
  it('shows a line discount, a reprint mark and the QR code', () => {
    const r = saleReceipt({ ...sale, reprint: true }, options({ language: 'en' }));
    expect(words(r.blocks)).toContain('-10.00');
    expect(words(r.blocks)).toContain('REPRINT');
    expect(r.blocks).toContainEqual({ t: 'qr', value: 'DH01-T1-2627-000123', px: 180 });
    expect(words(saleReceipt(sale, options({ language: 'en' })).blocks)).not.toContain('REPRINT');
  });
  it('leaves out received and change when the exact amount was paid', () => {
    const exact = saleReceipt({ ...sale, payments: [{ name: 'Cash', amount: 18200, rounding: 0, tendered: 18200, change: 0 }] }, options({ language: 'en' }));
    expect(words(exact.blocks)).not.toContain('Change');
  });
});

const shift: ShiftReceiptData = {
  shop: { name: 'Corner shop', nameBn: 'মোড়ের দোকান' }, terminal: 'T1', cashier: 'Rina', openedAt: '2026-11-30T03:00:00.000Z', closedAt: '2026-11-30T12:00:00.000Z',
  float: 100000, sales: 12, cashSales: 345600, cashIn: 200000, cashOut: 50000, drawerOpenedByHand: 2, expected: 595600, counted: 595600,
};

describe('the shift report', () => {
  it('shows every figure of the drawer and says when the count is exact', () => {
    const text = words(shiftReceipt(shift, options({ language: 'en' })).blocks);
    for (const must of ['Shift report', 'T1', 'Rina', '30-11-2026 09:00', '30-11-2026 18:00', '1,000.00', '12', '3,456.00', '2,000.00', '-500.00', '5,956.00', 'No difference']) expect(text).toContain(must);
  });
  it('says short or over, with the amount', () => {
    expect(words(shiftReceipt({ ...shift, counted: 590000 }, options({ language: 'en' })).blocks)).toContain('Short | 56.00');
    expect(words(shiftReceipt({ ...shift, counted: 600000 }, options({ language: 'bn' })).blocks)).toContain('বেশি | 44.00');
  });
  it('leaves out what the terminal does not know, and never guesses a difference', () => {
    const adopted = shiftReceipt({ ...shift, openedAt: null, float: null, sales: null, cashSales: null, cashIn: null, cashOut: null, drawerOpenedByHand: null, expected: null, counted: 12300 }, options({ language: 'en' }));
    const text = words(adopted.blocks);
    expect(text).toContain('Counted | 123.00');
    for (const absent of ['Opening float', 'Expected', 'Short', 'Over', 'No difference']) expect(text).not.toContain(absent);
  });
});

const note: CreditNoteData = {
  shop: { name: 'Corner shop', nameBn: 'মোড়ের দোকান', bin: '0012345678901' }, creditNoteNo: 'DH01-T1-2627-CN000007', invoiceNo: 'DH01-T1-2627-000123',
  at: '2026-12-01T05:00:00.000Z', cashier: 'Rina', reason: 'Faulty', exchange: false,
  lines: [{ name: 'Rice', nameBn: 'চাল', quantity: 1000, unit: 'kg', total: 7000 }],
  totals: { base: 6087, sd: 0, vat: 913, total: 7000 }, credit: 0, cash: 7000, rounding: 0,
};

describe('the credit note', () => {
  it('names the invoice it corrects and gives every figure back', () => {
    const blocks = creditNoteReceipt(note, options({ language: 'en' })).blocks;
    const text = words(blocks);
    for (const must of ['VAT Credit Note', 'DH01-T1-2627-CN000007', 'DH01-T1-2627-000123', '01-12-2026 11:00', 'Rina', 'Faulty', 'Rice', '1 kg', '-70.00', '-60.87', '-9.13', 'Total returned | 70.00', 'Paid back in cash | 70.00']) expect(text).toContain(must);
    // Both numbers on a line of their own, on either paper: they must not break in two.
    for (const paper of [58, 80] as const) for (const no of [note.creditNoteNo, note.invoiceNo]) expect(creditNoteReceipt(note, options({ paper })).blocks).toContainEqual({ t: 'text', text: no, bold: true, align: 'right' });
  });
  it('has the head of the invoice it corrects: the phone, and the BIN under both its names', () => {
    const blocks = creditNoteReceipt({ ...note, shop: { ...note.shop, phone: '01700000001' } }, options({ paper: 80 })).blocks;
    expect(blocks).toContainEqual({ t: 'text', text: '01700000001', align: 'center', size: 's' });
    expect(blocks).toContainEqual({ t: 'text', text: 'বিআইএন / BIN: 0012345678901', align: 'center' });
    expect(words(creditNoteReceipt(note, options({ language: 'en' })).blocks)).toContain('BIN: 0012345678901');
  });
  it('on 80 mm gives its bold labels the width for one line; on 58 mm they keep theirs', () => {
    const shares = (paper: 58 | 80) => creditNoteReceipt(note, options({ paper })).blocks.flatMap((b) => (b.t === 'cols' && b.cells[0]!.bold && b.cells.length === 2 && /Total returned|Paid back/.test(b.cells[0]!.text) ? [b.cells.map((c) => c.w)] : []));
    expect(shares(80)).toEqual([[74, 26], [74, 26]]);
    expect(shares(58)).toEqual([[58, 42], [58, 42]]);
  });
  it('shows what an exchange used, what was paid back, and the cash rounding', () => {
    const text = words(creditNoteReceipt({ ...note, exchange: true, credit: 4000, cash: 3026, rounding: -26, totals: { ...note.totals, total: 7026 } }, options({ language: 'en' })).blocks);
    expect(text).toContain('Used for the exchange | 40.00');
    expect(text).toContain('Paid back in cash | 30.00');
    expect(text).toContain('-0.26');
    const allCredit = words(creditNoteReceipt({ ...note, exchange: true, credit: 7000, cash: 0 }, options({ language: 'en' })).blocks);
    expect(allCredit).not.toContain('Paid back in cash');
  });
});

describe('the shift report with refunds', () => {
  it('shows cash refunds when there were some', () => {
    expect(words(shiftReceipt({ ...shift, cashRefunds: 7000 }, options({ language: 'en' })).blocks)).toContain('Cash refunds | -70.00');
    expect(words(shiftReceipt(shift, options({ language: 'en' })).blocks)).not.toContain('Cash refunds');
  });
});

describe('payments that are not cash (chapter 22)', () => {
  it('prints what identifies each payment under its name', () => {
    const r = saleReceipt({ ...sale, payments: [{ name: 'City Bank card', amount: 100000, detail: '**** 4821 · A1B2C3' }, { name: 'Cash', nameBn: 'নগদ', amount: 51037, rounding: -37, tendered: 60000, change: 9000 }] }, options({ language: 'en' }));
    const text = words(r.blocks);
    expect(text).toContain('City Bank card | 1,000.00');
    expect(text).toContain('**** 4821 · A1B2C3');
    expect(text).toContain('Cash | 510.37');
    expect(text).toContain('Change | 90.00');
  });

  it('a credit note paid back another way names the method and its reference, and no cash', () => {
    const r = creditNoteReceipt({ ...note, exchange: false, credit: 0, cash: 12000, rounding: 0, method: { name: 'Bank transfer', reference: 'TRX-99812' } }, options({ language: 'en' }));
    const text = words(r.blocks);
    expect(text).toContain('Paid back | 120.00');
    expect(text).toContain('Bank transfer · TRX-99812');
    expect(text).not.toContain('Paid back in cash');
  });

  it('the shift report lists what is not in the drawer, per method', () => {
    const r = shiftReceipt({ ...shift, others: [{ name: 'City Bank card', payments: 2, amount: 150000 }, { name: 'Bank transfer', nameBn: 'ব্যাংক ট্রান্সফার', payments: 1, amount: 12000 }] }, options({ language: 'en' }));
    const text = words(r.blocks);
    expect(text).toContain('Not in the drawer');
    expect(text).toContain('x 2 | 1,500.00');
    expect(text).toContain('x 1 | 120.00');
  });

  it('gives a method a line of its own on the shift report, the count and amount under it (58 mm)', () => {
    const r = shiftReceipt({ ...shift, others: [{ name: 'Bank transfer', nameBn: 'ব্যাংক ট্রান্সফার', payments: 1, amount: 12000 }] }, options({ paper: 58, language: 'both' }));
    const at = r.blocks.findIndex((b) => b.t === 'text' && b.text === 'ব্যাংক ট্রান্সফার / Bank transfer');
    expect(at).toBeGreaterThan(-1);
    const under = r.blocks[at + 1]!;
    expect(under.t === 'cols' && under.cells.map((c) => c.text)).toEqual(['  x 1', '120.00']);
    // No row holds a name beside an amount.
    expect(r.blocks.some((b) => b.t === 'cols' && b.cells[0]!.text.includes('Bank transfer'))).toBe(false);
  });

  it('prints 0.00, not -0.00, when no cash was taken out', () => {
    const none = words(shiftReceipt({ ...shift, cashOut: 0, cashRefunds: 0 }, options({ language: 'en' })).blocks);
    expect(none).toContain('Cash out | 0.00');
    expect(none).not.toContain('-0.00');
    expect(words(shiftReceipt(shift, options({ language: 'en' })).blocks)).toContain('Cash out | -500.00');
  });
});

// Chapter 36: a customer on the sale, and store credit on paper (WS-081).
describe('store credit on paper', () => {
  const amina = { name: 'Amina Begum', phone: '01712345678' };
  it('a receipt names the customer and, when credit was used, says what is left', () => {
    const r = saleReceipt({ ...sale, customer: amina, storeCredit: { used: 3000, balanceAfter: 1000 }, payments: [{ name: 'Store credit', nameBn: 'স্টোর ক্রেডিট', amount: 3000 }, ...sale.payments] }, options({ language: 'en' }));
    const text = words(r.blocks);
    expect(text).toContain('Customer | Amina Begum\n01712345678');
    expect(text).toContain('Store credit | 30.00');
    expect(text).toContain('Store credit left | 10.00');
  });
  it('a receipt printed before the backend answered says so, and prints no figure it does not know', () => {
    const text = words(saleReceipt({ ...sale, customer: amina, storeCredit: { used: 3000, balanceAfter: null } }, options({ language: 'en' })).blocks);
    expect(text).toContain('Store credit: the balance follows when the till is connected');
    expect(text).not.toContain('Store credit left');
  });
  it('a sale to a customer without store credit says nothing about credit; a sale without a customer names none', () => {
    expect(words(saleReceipt({ ...sale, customer: amina }, options({ language: 'en' })).blocks)).not.toContain('Store credit');
    expect(words(saleReceipt(sale, options({ language: 'en' })).blocks)).not.toContain('Customer');
  });
  it('a balance below zero is printed as it is', () => {
    expect(words(saleReceipt({ ...sale, storeCredit: { used: 1500, balanceAfter: -500 } }, options({ language: 'en' })).blocks)).toContain('Store credit left | -5.00');
  });
  it('a credit note given as store credit: no cash, the customer, and what they hold now, on both papers', () => {
    for (const paper of [80, 58] as const) {
      const text = words(creditNoteReceipt({ ...note, cash: 4000, rounding: 0, credit: 0, customer: amina, storeCredit: { issued: 4000, balanceAfter: 4000 } }, options({ paper, language: 'en' })).blocks);
      expect(text).toContain('Customer | Amina Begum\n01712345678');
      expect(text).toContain('Given as store credit | 40.00');
      expect(text).toContain('Store credit now | 40.00');
      expect(text).not.toContain('Paid back');
    }
  });
  it('a credit note printed before the backend answered gives the credit and no balance; in Bangla too', () => {
    const en = words(creditNoteReceipt({ ...note, cash: 4000, rounding: 0, credit: 0, customer: amina, storeCredit: { issued: 4000, balanceAfter: null } }, options({ language: 'en' })).blocks);
    expect(en).toContain('Given as store credit | 40.00');
    expect(en).toContain('The balance follows when the till is connected');
    expect(en).not.toContain('Store credit now');
    const bn = words(creditNoteReceipt({ ...note, cash: 4000, rounding: 0, credit: 0, customer: amina, storeCredit: { issued: 4000, balanceAfter: 4000 } }, options({ language: 'bn', numerals: 'bangla' })).blocks);
    expect(bn).toContain('স্টোর ক্রেডিট হিসেবে দেওয়া | ৪০.০০');
    expect(bn).toContain('০১৭১২৩৪৫৬৭৮');
  });
});

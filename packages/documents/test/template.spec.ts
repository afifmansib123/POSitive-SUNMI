import { describe, expect, it } from 'vitest';
import { creditNoteReceipt, saleReceipt, shiftReceipt, type Block, type ReceiptOptions } from '../src/receipt.js';
import { sampleCreditNote, sampleSale, sampleShift } from '../src/sample.js';
import { layoutOf, pictureInfo, SYSTEM_TEMPLATE, systemStation, TEMPLATE_FIELDS, type Layout } from '../src/template.js';

// Chapter 29: what a shop's template does to the three papers of the till.
const shop = { name: 'Test shop', nameBn: null, address: 'Road 1, Dhaka', phone: '01711111111', bin: '0001234567890' };
const on = (paper: 58 | 80, layout?: Layout): ReceiptOptions => ({ paper, language: 'en', numerals: 'western', grouping: 'lakh', layout });
const texts = (blocks: Block[]) => blocks.flatMap((b) => (b.t === 'text' ? [b.text] : b.t === 'cols' ? b.cells.map((c) => c.text) : []));
const kinds = (blocks: Block[]) => blocks.map((b) => b.t);
const papers = { sale: (o: ReceiptOptions) => saleReceipt(sampleSale(shop), o), credit_note: (o: ReceiptOptions) => creditNoteReceipt(sampleCreditNote(shop), o), shift: (o: ReceiptOptions) => shiftReceipt(sampleShift(shop), o) };

describe('a paper without a template of the shop', () => {
  it('is what it was before there were templates: no layout and an empty one give the same blocks', () => {
    for (const paper of [58, 80] as const) for (const make of Object.values(papers)) expect(make(on(paper, layoutOf(SYSTEM_TEMPLATE, () => null, null)))).toEqual(make(on(paper)));
  });
  it('the sample sale adds up, so that a test print shows a receipt that could be real', () => {
    const d = sampleSale(shop);
    expect(d.lines.reduce((a, l) => a + l.total, 0)).toBe(d.totals.total);
    expect(d.totals.base + d.totals.vat + d.totals.sd).toBe(d.totals.total);
    expect(d.byVat.reduce((a, v) => a + v.base, 0)).toBe(d.totals.base);
    expect(d.payments[0]!.tendered! - d.payments[0]!.change!).toBe(d.totals.total);
  });
});

describe('the logo and the shop\'s own lines', () => {
  it('the logo is the first thing on each of the three papers, narrower on 80 mm than the paper', () => {
    for (const make of Object.values(papers)) {
      expect(make(on(58, { logo: 'file:///logo.png' })).blocks[0]).toEqual({ t: 'picture', src: 'file:///logo.png', width: 60 });
      expect(make(on(80, { logo: 'file:///logo.png' })).blocks[0]).toEqual({ t: 'picture', src: 'file:///logo.png', width: 50 });
    }
  });
  it('a template that wants the logo prints none while the shop has none', () => {
    expect(layoutOf(SYSTEM_TEMPLATE, (id) => `file:///${id}`, null).logo).toBeNull();
    expect(layoutOf(SYSTEM_TEMPLATE, (id) => `file:///${id}`, 'L1').logo).toBe('file:///L1');
    expect(layoutOf({ ...SYSTEM_TEMPLATE, logo: false }, (id) => `file:///${id}`, 'L1').logo).toBeNull();
    // a picture the device does not hold (not fetched yet) is left out, not printed as a hole
    expect(layoutOf({ ...SYSTEM_TEMPLATE, footPictureId: 'P1' }, () => undefined, 'L1')).toMatchObject({ logo: null, footPicture: null });
  });
  it('the header stands under the BIN and above the title of the document', () => {
    const b = saleReceipt(sampleSale(shop), on(58, { header: 'Open 9 to 9\nHome delivery' })).blocks;
    const t = texts(b);
    expect(t.indexOf('Open 9 to 9\nHome delivery')).toBe(t.indexOf('BIN: 0001234567890') + 1);
    expect(t.indexOf('VAT Invoice (Mushak 6.3)')).toBe(t.indexOf('Open 9 to 9\nHome delivery') + 1);
    expect(texts(creditNoteReceipt(sampleCreditNote(shop), on(58, { header: 'H' })).blocks)).toContain('H');
    expect(texts(shiftReceipt(sampleShift(shop), on(58, { header: 'H' })).blocks).slice(0, 3)).toEqual(['Test shop', 'H', 'Shift report']);
  });
});

describe('lines switched off', () => {
  it('each field of the list takes its line off the sale receipt, and nothing else', () => {
    const whole = texts(saleReceipt(sampleSale(shop), on(58)).blocks);
    const without = (field: string) => saleReceipt(sampleSale(shop), on(58, { hidden: [field] })).blocks;
    expect(whole.filter((x) => !texts(without('phone')).includes(x))).toEqual(['01711111111']);
    expect(whole.filter((x) => !texts(without('cashier')).includes(x))).toEqual(['Cashier', 'Cashier']); // the label and the name
    expect(whole.filter((x) => !texts(without('customer')).includes(x))).toEqual(['Customer', 'Customer\n01700000000']);
    expect(whole.filter((x) => !texts(without('thanks')).includes(x))).toEqual(['Thank you']);
    expect(kinds(saleReceipt(sampleSale(shop), on(58)).blocks)).toContain('qr');
    expect(kinds(without('code'))).not.toContain('qr');
    expect(texts(without('code'))).toEqual(whole);
  });
  it('what makes the paper an invoice cannot be named: an unknown field changes nothing', () => {
    for (const field of ['bin', 'address', 'invoice', 'total', 'vat']) expect(saleReceipt(sampleSale(shop), on(80, { hidden: [field] }))).toEqual(saleReceipt(sampleSale(shop), on(80)));
    expect(TEMPLATE_FIELDS.sale).toEqual(['phone', 'cashier', 'customer', 'code', 'thanks']);
  });
  it('the credit note: phone, cashier, customer and the line to sign on', () => {
    const whole = texts(creditNoteReceipt(sampleCreditNote(shop), on(80)).blocks);
    const b = creditNoteReceipt(sampleCreditNote(shop), on(80, { hidden: [...TEMPLATE_FIELDS.credit_note] })).blocks;
    expect(whole.filter((x) => !texts(b).includes(x))).toEqual(['01711111111', 'Cashier', 'Cashier', 'Customer', 'Customer\n01700000000', 'Customer signature: ______________']);
    expect(b.at(-1)).toMatchObject({ t: 'cols' }); // the paper ends with what was paid back, with no empty feed after it
  });
  it('the shift report: the cashier, what is not in the drawer, the signature', () => {
    const whole = texts(shiftReceipt(sampleShift(shop), on(58)).blocks);
    const b = shiftReceipt(sampleShift(shop), on(58, { hidden: [...TEMPLATE_FIELDS.shift] })).blocks;
    expect(whole.filter((x) => !texts(b).includes(x))).toEqual(['Cashier', 'Cashier', 'Not in the drawer', 'Card', '  x 6', '4,800.00', 'Signature: ______________________']);
    expect(texts(b)).toContain('12,885.00'); // the figures stay
  });
});

describe('the foot of the paper', () => {
  it('after the receipt\'s own code: the shop\'s picture, its code, its words; and then no "Thank you"', () => {
    const b = saleReceipt(sampleSale(shop), on(80, { footPicture: 'file:///offer.png', footQr: 'https://example.test/page', footer: 'See you again' })).blocks;
    expect(b.slice(-6)).toEqual([
      { t: 'feed', lines: 1 }, { t: 'qr', value: 'TEST-T0-2627-000000', px: 180 },
      { t: 'picture', src: 'file:///offer.png', width: 80 },
      { t: 'feed', lines: 1 }, { t: 'qr', value: 'https://example.test/page', px: 180 },
      { t: 'text', text: 'See you again', align: 'center' },
    ]);
    expect(texts(b)).not.toContain('Thank you');
  });
  it('on 58 mm a code at the foot is smaller', () => {
    expect(saleReceipt(sampleSale(shop), on(58, { footQr: 'x' })).blocks.find((x) => x.t === 'qr' && x.value === 'x')).toEqual({ t: 'qr', value: 'x', px: 150 });
  });
  it('on a credit note and a shift report the foot comes after the signature', () => {
    for (const make of [papers.credit_note, papers.shift]) {
      const b = make(on(58, { footer: 'Kept for 6 years' })).blocks;
      expect(b.at(-1)).toEqual({ t: 'text', text: 'Kept for 6 years', align: 'center' });
      expect((b.at(-2) as { text: string }).text).toMatch(/ignature/);
    }
  });
});

describe('stations and pictures', () => {
  it('a terminal with no station prints one of each, the receipt by itself unless the shop says not', () => {
    expect(systemStation()).toEqual({ sale: { auto: true, copies: 1 }, credit_note: { copies: 1 }, shift: { copies: 1 } });
    expect(systemStation(false).sale).toEqual({ auto: false, copies: 1 });
  });
  it('reads what a file is from its bytes: a PNG, a JPEG, and neither', () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 1, 0x80, 0, 0, 0, 0x60, 8, 2, 0, 0, 0]);
    expect(pictureInfo(png)).toEqual({ type: 'image/png', width: 384, height: 96 });
    // SOI, an APP0 segment of 16 bytes, then a baseline frame of 1920 x 1080
    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, ...new Array(14).fill(0), 0xff, 0xc0, 0, 17, 8, 0x04, 0x38, 0x07, 0x80, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
    expect(pictureInfo(jpeg)).toEqual({ type: 'image/jpeg', width: 1920, height: 1080 });
    expect(pictureInfo(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'))).toBeNull();
    expect(pictureInfo(Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0]))).toBeNull(); // a GIF
    expect(pictureInfo(png.slice(0, 10))).toBeNull();
    expect(pictureInfo(new Uint8Array(0))).toBeNull();
  });
});

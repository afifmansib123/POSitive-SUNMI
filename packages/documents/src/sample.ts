import type { CreditNoteData, SaleReceiptData, ShiftReceiptData } from './receipt.js';

// One made-up sale, credit note and shift, for showing a template before anything real is
// printed with it: the back office draws them beside the editor, a terminal prints them as a
// test (WS-103, POS-205). Made up once, here, so both show the same paper. The head is the shop's own.
// Figures: two things at 15% VAT inside the price and one exempt, as a real receipt mixes them.
type Shop = SaleReceiptData['shop'];
const AT = '2026-07-01T05:30:00.000Z'; // 11:30 in Dhaka

export const sampleSale = (shop: Shop): SaleReceiptData => ({
  shop, invoiceNo: 'TEST-T0-2627-000000', at: AT, cashier: 'Cashier', customer: { name: 'Customer', phone: '01700000000' },
  pricesIncludeVat: true,
  lines: [
    { name: 'Rice 1 kg', nameBn: 'চাল ১ কেজি', quantity: 2000, unit: 'pc', price: 11500, per: 1000, gross: 23000, discount: 0, total: 23000 },
    { name: 'Soybean oil 1 L', nameBn: 'সয়াবিন তেল ১ লি', quantity: 1000, unit: 'pc', price: 23000, per: 1000, gross: 23000, discount: 2300, total: 20700 },
    { name: 'Onion (loose)', nameBn: 'পেঁয়াজ (খোলা)', quantity: 1250, unit: 'kg', price: 8000, per: 1000, gross: 10000, discount: 0, total: 10000 },
  ],
  totals: { gross: 56000, discount: 2300, base: 48000, sd: 0, vat: 5700, total: 53700 },
  byVat: [{ rate: 1500, exempt: false, base: 38000, vat: 5700 }, { rate: 0, exempt: true, base: 10000, vat: 0 }],
  payments: [{ name: 'Cash', nameBn: 'নগদ', amount: 53700, rounding: 0, tendered: 60000, change: 6300 }],
  qr: 'TEST-T0-2627-000000',
});

export const sampleCreditNote = (shop: Shop): CreditNoteData => ({
  shop, creditNoteNo: 'TEST-T0-2627-CN000000', invoiceNo: 'TEST-T0-2627-000000', at: AT, cashier: 'Cashier', reason: 'Damaged', exchange: false,
  customer: { name: 'Customer', phone: '01700000000' },
  lines: [{ name: 'Rice 1 kg', nameBn: 'চাল ১ কেজি', quantity: 1000, unit: 'pc', total: 11500 }],
  totals: { base: 10000, sd: 0, vat: 1500, total: 11500 }, credit: 0, cash: 11500, rounding: 0,
});

export const sampleShift = (shop: Shop): ShiftReceiptData => ({
  shop, terminal: 'T0', cashier: 'Cashier', openedAt: '2026-07-01T03:00:00.000Z', closedAt: '2026-07-01T11:00:00.000Z',
  float: 100000, sales: 42, cashSales: 1250000, cashRefunds: 11500, cashIn: 0, cashOut: 50000, drawerOpenedByHand: 1, expected: 1288500, counted: 1288500,
  others: [{ name: 'Card', nameBn: 'কার্ড', payments: 6, amount: 480000 }],
});

import { saleReceipt, type SaleReceiptData } from '@positive/documents';
import { one } from './db';
import { clearCustomer, customerDisplay, preview, print, printerInfo, showCustomer } from './hardware';
import { receiptOf } from './receipt';
import { markPrinted } from './terminal';

// Gate G2 of the requirements (section 12.1): a 20-line receipt in Bangla and English, printed
// as graphics. It passes when printing starts within 2 seconds and the paper is legible; the
// time to finish is measured, to be agreed as the target.
//
// The receipt is a fixed one, so the same paper comes out of every device and can be compared.
// It names no real shop. Its twenty names are chosen to be hard to print: conjuncts (ক্ষ, ষ্ট, ন্ড),
// vowel signs that stand before, above and below their letter (ি, ী, ু, ূ, ৃ, ে, ৈ, ো, ৌ), the
// reph (র্ক) and the ya-phala (ব্য).
const ITEMS: [string, string, number, number][] = [ // English, Bangla, quantity in thousandths, price in poisha
  ['Miniket rice 5 kg', 'মিনিকেট চাল ৫ কেজি', 1000, 42500], ['Red lentils', 'মসুর ডাল', 2000, 13500], ['Soybean oil 1 L', 'সয়াবিন তেল ১ লিটার', 1000, 18500],
  ['Sugar', 'চিনি', 1500, 13000], ['Iodised salt', 'আয়োডিনযুক্ত লবণ', 1000, 4200], ['Onion', 'পেঁয়াজ', 2250, 9000],
  ['Potato', 'আলু', 3000, 3500], ['Green chilli', 'কাঁচা মরিচ', 250, 16000], ['Turmeric powder', 'হলুদের গুঁড়া', 1000, 6500],
  ['Mustard oil 500 ml', 'সরিষার তেল ৫০০ মিলি', 1000, 14500], ['Powdered milk', 'গুঁড়ো দুধ', 1000, 42000], ['Tea leaves', 'চা পাতা', 1000, 12000],
  ['Toast biscuit', 'টোস্ট বিস্কুট', 2000, 4500], ['Laundry soap', 'কাপড় কাচার সাবান', 3000, 2500], ['Toothpaste', 'টুথপেস্ট', 1000, 9500],
  ['Shampoo', 'শ্যাম্পু', 1000, 22000], ['Eggs, dozen', 'ডিম (এক ডজন)', 1000, 15000], ['Chicken', 'ব্রয়লার মুরগি', 1750, 21000],
  ['Hilsa fish', 'ইলিশ মাছ', 1200, 140000], ['Drinking water 2 L', 'খাবার পানি ২ লিটার', 2000, 3500],
];

export function sample(): SaleReceiptData {
  const lines = ITEMS.map(([name, nameBn, quantity, price]) => { const gross = Math.round((quantity * price) / 1000); return { name, nameBn, quantity, price, per: 1000, gross, discount: 0, total: gross }; });
  const total = lines.reduce((sum, l) => sum + l.gross, 0);
  const vat = Math.round((total * 1500) / 11500); // 15% inside the price, as in the standard regime
  const tendered = Math.ceil(total / 100000) * 100000;
  return {
    shop: { name: 'Test shop', nameBn: 'পরীক্ষামূলক দোকান', address: 'Test print · পরীক্ষামূলক ছাপা', bin: '0000000000000' },
    invoiceNo: 'TEST-T1-2627-000001', at: '2026-11-30T08:15:00.000Z', cashier: 'Test', pricesIncludeVat: true,
    lines, totals: { gross: total, discount: 0, base: total - vat, sd: 0, vat, total },
    byVat: [{ rate: 1500, exempt: false, base: total - vat, vat }],
    payments: [{ name: 'Cash', nameBn: 'নগদ', amount: total, rounding: 0, tendered, change: tendered - total }],
    qr: 'TEST-T1-2627-000001',
  };
}

type Say = (tag: string, value: unknown) => void;

// What is this device's printer, and is it ready?
export async function hardware(say: Say) {
  say('PRINTER', await printerInfo());
  say('CUSTOMER_DISPLAY', await customerDisplay());
}

// The test receipt as a picture only: nothing is printed. `paper` may be forced, to see the
// 58 mm layout on a device whose printer is 80 mm.
export async function drawTest(say: Say, paper?: 58 | 80, language: 'bn' | 'en' | 'both' = 'both') {
  const p = paper ?? (await printerInfo()).paper ?? 80;
  say('G2_DRAWN', { paper: p, language, ...(await preview(saleReceipt(sample(), { paper: p, language, numerals: 'western', grouping: 'lakh' }))) });
}

// The gate: print it, three times, and report the times of each.
export async function printTest(say: Say, times = 3) {
  const info = await printerInfo();
  if (!info.present || info.state !== 'ready') return say('G2', { printed: 0, why: info.present ? info.state : 'no printer' });
  const receipt = saleReceipt(sample(), { paper: info.paper ?? 80, language: 'both', numerals: 'western', grouping: 'lakh' });
  for (let i = 1; i <= times; i++) say('G2_PRINT', { run: i, paper: info.paper, lines: 20, ...(await print(receipt)) });
}

// A sale made in chapter 12, printed from its stored document, and marked printed only when the
// printer says the paper is out. A failed print leaves it unmarked: it stays in the list of
// receipts still to print.
export async function printLastSale(say: Say) {
  const doc = one<{ id: string; number: string; printed: number }>("select id, number, printed from documents where kind = 'sale' order by seq desc limit 1");
  if (!doc) return say('RECEIPT', 'no sale on this terminal yet');
  const r = await print(await receiptOf(doc.id, doc.printed === 1));
  if (r.ok) markPrinted(doc.id);
  say('RECEIPT', { invoiceNo: doc.number, reprint: doc.printed === 1, ...r });
}

// The customer's screen: a cart, then cleared.
export async function customerTest(say: Say) {
  const shown = await showCustomer({
    title: 'পরীক্ষা · Test',
    rows: ITEMS.slice(0, 6).map(([en, bn, q, price]) => ({ left: `${bn} · ${en}`, right: (Math.round((q * price) / 1000) / 100).toFixed(2) })),
    totalLabel: 'সর্বমোট · Total', total: '৳ 1,264.50',
  });
  say('CUSTOMER_SHOWN', shown);
}
export const customerClear = async (say: Say) => say('CUSTOMER_CLEARED', await clearCustomer());

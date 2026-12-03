// A receipt, as data. Not text for a printer and not a picture: a list of blocks that says WHAT
// is on the paper. The device turns it into dots (apps/pos/android/.../ReceiptRenderer.kt); a
// test can read it; the back office can show the same blocks on a screen.
//
// One function makes the sales receipt for both paper widths. The content is the same; only
// the arrangement of an item line differs (section 7.1 of the requirements).

import type { Layout } from './template.js';

export type Align = 'left' | 'center' | 'right';
export type Size = 's' | 'm' | 'l' | 'xl';
export type Block =
  | { t: 'text'; text: string; align?: Align; bold?: boolean; size?: Size }
  | { t: 'cols'; cells: { text: string; w: number; align?: Align; bold?: boolean }[]; size?: Size }
  | { t: 'rule'; dashed?: boolean }
  | { t: 'qr'; value: string; px?: number }
  | { t: 'barcode'; value: string; height?: number } // bars a scanner reads (Code 128), as wide as whole dots allow
  // A picture (chapter 29): `src` is whatever the drawing side can open, `width` the share of
  // the paper it may take, in percent. Drawn in black and white, centred, never enlarged.
  | { t: 'picture'; src: string; width?: number }
  | { t: 'feed'; lines: number };
export interface Receipt { paper: 58 | 80; blocks: Block[] }

// How many dots wide a printer prints: 8 dots per millimetre on 48 mm or 72 mm of the paper.
export const PAPER_DOTS = { 58: 384, 80: 576 } as const;

export interface ReceiptOptions {
  paper: 58 | 80;
  language: 'bn' | 'en' | 'both'; // LOC-01: the shop picks
  numerals: 'western' | 'bangla'; // LOC-04
  grouping: 'thousands' | 'lakh'; // LOC-05: 100,000 or 1,00,000
  layout?: Layout; // the shop's own template for this document and paper (chapter 29); none: the system's
}

// What a template adds at the head and at the foot of a paper, the same for every document.
const shown = (o: ReceiptOptions, field: string) => !o.layout?.hidden?.includes(field);
const logo = (o: ReceiptOptions): Block[] => (o.layout?.logo ? [{ t: 'picture', src: o.layout.logo, width: o.paper === 80 ? 50 : 60 }] : []);
const header = (o: ReceiptOptions): Block[] => (o.layout?.header ? [{ t: 'text', text: o.layout.header, align: 'center', size: 's' }] : []);
function foot(o: ReceiptOptions): Block[] {
  const b: Block[] = [];
  if (o.layout?.footPicture) b.push({ t: 'picture', src: o.layout.footPicture, width: 80 });
  if (o.layout?.footQr) { b.push({ t: 'feed', lines: 1 }); b.push({ t: 'qr', value: o.layout.footQr, px: o.paper === 80 ? 180 : 150 }); }
  if (o.layout?.footer) b.push({ t: 'text', text: o.layout.footer, align: 'center' });
  return b;
}

// ---------- numbers and dates ----------

const BANGLA_DIGITS = '০১২৩৪৫৬৭৮৯';
const digits = (s: string, o: Pick<ReceiptOptions, 'numerals'>) => (o.numerals === 'bangla' ? s.replace(/\d/g, (d) => BANGLA_DIGITS[Number(d)]!) : s);

function group(whole: string, grouping: ReceiptOptions['grouping']): string {
  if (grouping === 'thousands' || whole.length <= 3) return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  // lakh and crore: the last three digits, then groups of two
  return whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + whole.slice(-3);
}

// 123456789 poisha -> "12,34,567.89". Whole-number arithmetic only: no float ever holds money.
export function formatMoney(poisha: number, o: Pick<ReceiptOptions, 'numerals' | 'grouping'>): string {
  const sign = poisha < 0 ? '-' : '';
  const abs = Math.abs(poisha);
  const whole = String(Math.trunc(abs / 100));
  return digits(`${sign}${group(whole, o.grouping)}.${String(abs % 100).padStart(2, '0')}`, o);
}

// 1500 thousandths -> "1.5", 2000 -> "2", 1005 -> "1.005"
export function formatQuantity(thousandths: number, o: Pick<ReceiptOptions, 'numerals'>): string {
  const whole = Math.trunc(thousandths / 1000);
  const rest = String(thousandths % 1000).padStart(3, '0').replace(/0+$/, '');
  return digits(rest ? `${whole}.${rest}` : String(whole), o);
}

// 1500 basis points -> "15%", 750 -> "7.5%"
export function formatRate(basisPoints: number, o: Pick<ReceiptOptions, 'numerals'>): string {
  const rest = String(basisPoints % 100).padStart(2, '0').replace(/0+$/, '');
  return digits(`${Math.trunc(basisPoints / 100)}${rest ? '.' + rest : ''}%`, o);
}

// Day-month-year and the time in Bangladesh (LOC-06), whatever zone the device is set to.
export function formatDhaka(iso: string, o: Pick<ReceiptOptions, 'numerals'>): string {
  const d = new Date(new Date(iso).getTime() + 6 * 60 * 60 * 1000);
  const two = (n: number) => String(n).padStart(2, '0');
  return digits(`${two(d.getUTCDate())}-${two(d.getUTCMonth() + 1)}-${d.getUTCFullYear()} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`, o);
}

// ---------- words ----------

const WORDS = {
  title: ['VAT Invoice (Mushak 6.3)', 'মূসক চালান (মূসক-৬.৩)'],
  bin: ['BIN', 'বিআইএন'],
  invoice: ['Invoice', 'চালান নং'],
  date: ['Date', 'তারিখ'],
  cashier: ['Cashier', 'ক্যাশিয়ার'],
  buyer: ['Buyer', 'ক্রেতা'],
  item: ['Item', 'পণ্য'],
  qty: ['Qty', 'পরিমাণ'],
  price: ['Price', 'দর'],
  amount: ['Amount', 'মূল্য'],
  subtotal: ['Subtotal', 'উপমোট'],
  discount: ['Discount', 'ছাড়'],
  base: ['Excl. VAT', 'ভ্যাট ছাড়া মূল্য'],
  sd: ['Supplementary duty', 'সম্পূরক শুল্ক'],
  vat: ['VAT', 'ভ্যাট'],
  exempt: ['VAT exempt', 'ভ্যাট অব্যাহতি'],
  total: ['Total', 'সর্বমোট'],
  included: ['Prices include VAT', 'মূল্যে ভ্যাট অন্তর্ভুক্ত'],
  rounding: ['Rounding', 'রাউন্ডিং'],
  received: ['Received', 'গৃহীত'],
  change: ['Change', 'ফেরত'],
  reprint: ['REPRINT', 'পুনর্মুদ্রণ'],
  thanks: ['Thank you', 'ধন্যবাদ'],
  customer: ['Customer', 'গ্রাহক'],
  creditLeft: ['Store credit left', 'বাকি স্টোর ক্রেডিট'],
  creditLater: ['Store credit: the balance follows when the till is connected', 'স্টোর ক্রেডিট: সংযোগ এলে ব্যালেন্স জানা যাবে'],
} as const;
type Word = keyof typeof WORDS;

// ---------- the sales receipt ----------

export interface SaleReceiptData {
  shop: { name: string; nameBn?: string | null; address?: string | null; bin?: string | null; phone?: string | null };
  invoiceNo: string;
  at: string; // ISO time of the sale
  cashier?: string | null;
  buyer?: { name: string; bin?: string | null } | null;
  // The customer the sale was made to (chapter 36), and what it did to their store credit.
  // `balanceAfter` is what the backend answered; null when it has not answered yet.
  customer?: { name: string; phone?: string | null } | null;
  storeCredit?: { used: number; balanceAfter: number | null } | null;
  pricesIncludeVat: boolean;
  lines: { name: string; nameBn?: string | null; quantity: number; unit?: string | null; price: number; per: number; gross: number; discount: number; total: number }[];
  totals: { gross: number; discount: number; base: number; sd: number; vat: number; total: number };
  byVat: { rate: number; exempt: boolean; base: number; vat: number }[];
  // `detail`: what identifies a payment that is not cash: a transfer's reference, a card's last four digits and approval code.
  payments: { name: string; nameBn?: string | null; amount: number; rounding?: number; tendered?: number; change?: number; detail?: string | null }[];
  reprint?: boolean;
  qr?: string | null; // what the code at the foot holds: the invoice number, or a link to the receipt page
  footer?: string | null;
}

export function saleReceipt(d: SaleReceiptData, o: ReceiptOptions): Receipt {
  const wide = o.paper === 80;
  const w = (key: Word) => (o.language === 'en' ? WORDS[key][0] : o.language === 'bn' ? WORDS[key][1] : `${WORDS[key][1]} / ${WORDS[key][0]}`);
  // A name that exists in both languages: the shop's choice, and on "both" each on its own line.
  const named = (en: string, bn?: string | null) => (o.language === 'en' || !bn ? en : o.language === 'bn' ? bn : `${bn}\n${en}`);
  const money = (n: number) => formatMoney(n, o);
  const pair = (left: string, right: string, bold = false, size?: Size, leftShare = 58): Block => ({ t: 'cols', size, cells: [{ text: left, w: leftShare, bold }, { text: right, w: 100 - leftShare, align: 'right', bold }] });
  const b: Block[] = [];

  // Who sold (TAX-01, TAX-03): name, address, BIN. Above them the shop's logo, under them its
  // own lines, when its template has them.
  b.push(...logo(o));
  b.push({ t: 'text', text: named(d.shop.name, d.shop.nameBn), align: 'center', bold: true, size: 'l' });
  if (d.shop.address) b.push({ t: 'text', text: d.shop.address, align: 'center', size: 's' });
  if (d.shop.phone && shown(o, 'phone')) b.push({ t: 'text', text: digits(d.shop.phone, o), align: 'center', size: 's' });
  if (d.shop.bin) b.push({ t: 'text', text: `${w('bin')}: ${digits(d.shop.bin, o)}`, align: 'center' });
  b.push(...header(o));
  b.push({ t: 'text', text: w('title'), align: 'center', bold: true });
  if (d.reprint) b.push({ t: 'text', text: w('reprint'), align: 'center', bold: true });
  b.push({ t: 'rule' });

  // The invoice number is never put into Bangla numerals: it is a code, matched character by
  // character with the VAT report (TAX-05).
  // The number must not break in two: on 80 mm it gets most of the line, on 58 mm a line of its own.
  if (wide) b.push(pair(w('invoice'), d.invoiceNo, true, undefined, 36));
  else { b.push({ t: 'text', text: w('invoice'), bold: true }); b.push({ t: 'text', text: d.invoiceNo, bold: true, align: 'right' }); }
  b.push(pair(w('date'), formatDhaka(d.at, o), false, undefined, 36));
  if (d.cashier && shown(o, 'cashier')) b.push(pair(w('cashier'), d.cashier, false, undefined, 36));
  if (d.buyer) b.push(pair(w('buyer'), d.buyer.bin ? `${d.buyer.name}\n${w('bin')}: ${d.buyer.bin}` : d.buyer.name, false, undefined, 36));
  if (d.customer && shown(o, 'customer')) b.push(pair(w('customer'), d.customer.phone ? `${d.customer.name}\n${digits(d.customer.phone, o)}` : d.customer.name, false, undefined, 36));
  b.push({ t: 'rule' });

  // The lines (TAX-03): description, quantity, value.
  if (wide) b.push({ t: 'cols', size: 's', cells: [{ text: w('item'), w: 44, bold: true }, { text: w('qty'), w: 16, align: 'right', bold: true }, { text: w('price'), w: 18, align: 'right', bold: true }, { text: w('amount'), w: 22, align: 'right', bold: true }] });
  else b.push({ t: 'cols', size: 's', cells: [{ text: `${w('item')}`, w: 60, bold: true }, { text: w('amount'), w: 40, align: 'right', bold: true }] });
  b.push({ t: 'rule', dashed: true });
  for (const l of d.lines) {
    const qty = `${formatQuantity(l.quantity, o)}${l.unit ? ' ' + l.unit : ''}`;
    const each = l.per === 1000 ? money(l.price) : `${money(l.price)}/${formatQuantity(l.per, o)}`;
    const name = named(l.name, l.nameBn);
    if (wide) {
      b.push({ t: 'cols', cells: [{ text: name, w: 44 }, { text: qty, w: 16, align: 'right' }, { text: each, w: 18, align: 'right' }, { text: money(l.gross), w: 22, align: 'right' }] });
    } else {
      // 58 mm: the name on its own line, quantity x price and the amount under it.
      b.push({ t: 'text', text: name });
      b.push({ t: 'cols', cells: [{ text: `  ${qty} x ${each}`, w: 60 }, { text: money(l.gross), w: 40, align: 'right' }] });
    }
    if (l.discount) b.push(pair(`  ${w('discount')}`, `-${money(l.discount)}`, false, 's'));
  }
  b.push({ t: 'rule' });

  // The totals (TAX-03): VAT and supplementary duty as amounts, and the total including VAT.
  if (d.totals.discount) { b.push(pair(w('subtotal'), money(d.totals.gross))); b.push(pair(w('discount'), `-${money(d.totals.discount)}`)); }
  b.push(pair(w('base'), money(d.totals.base)));
  if (d.totals.sd) b.push(pair(w('sd'), money(d.totals.sd)));
  for (const v of d.byVat) b.push(pair(v.exempt ? w('exempt') : `${w('vat')} ${formatRate(v.rate, o)}`, v.exempt ? money(v.base) : money(v.vat)));
  b.push({ t: 'rule', dashed: true });
  b.push(pair(w('total'), money(d.totals.total), true, 'l'));
  if (d.pricesIncludeVat) b.push({ t: 'text', text: w('included'), size: 's' });
  b.push({ t: 'rule' });

  // How it was paid. Cash rounding belongs to the cash payment, not to the invoice (chapter 6).
  for (const p of d.payments) {
    b.push(pair(named(p.name, p.nameBn).replace('\n', ' / '), money(p.amount)));
    if (p.detail) b.push({ t: 'text', text: `  ${p.detail}`, size: 's' });
    if (p.rounding) b.push(pair(`  ${w('rounding')}`, `${p.rounding > 0 ? '+' : '-'}${money(Math.abs(p.rounding))}`, false, 's'));
    if (p.tendered !== undefined && p.tendered !== p.amount + (p.rounding ?? 0)) { b.push(pair(`  ${w('received')}`, money(p.tendered))); b.push(pair(`  ${w('change')}`, money(p.change ?? 0))); }
  }

  // WS-081: when store credit was used, the receipt says what is left. The figure is the
  // backend's; a receipt printed before the backend answered says so instead of guessing.
  if (d.storeCredit) {
    b.push({ t: 'rule', dashed: true });
    if (d.storeCredit.balanceAfter === null) b.push({ t: 'text', text: w('creditLater'), size: 's' });
    else b.push(pair(w('creditLeft'), money(d.storeCredit.balanceAfter), true));
  }

  // The receipt's own code (a return is found by it), then what the shop's template puts at the
  // foot, then the last words: the shop's, or "Thank you" unless the shop took it off.
  if (d.qr && shown(o, 'code')) { b.push({ t: 'feed', lines: 1 }); b.push({ t: 'qr', value: d.qr, px: wide ? 180 : 150 }); }
  b.push(...foot(o));
  if (!o.layout?.footer && (d.footer || shown(o, 'thanks'))) b.push({ t: 'text', text: d.footer ?? w('thanks'), align: 'center' });
  return { paper: o.paper, blocks: b };
}

// ---------- the credit note ----------
// Printed when goods come back (section 7.2, TAX-06). It names the invoice it corrects.
export interface CreditNoteData {
  shop: SaleReceiptData['shop'];
  creditNoteNo: string;
  invoiceNo: string; // the sale the goods were bought on
  at: string;
  cashier?: string | null;
  reason: string;
  exchange: boolean;
  lines: { name: string; nameBn?: string | null; quantity: number; unit?: string | null; total: number }[];
  totals: { base: number; sd: number; vat: number; total: number };
  credit: number; // taken up by the new sale of an exchange, not paid out
  cash: number; // paid out in cash, before rounding
  rounding: number;
  // Paid back another way than from the drawer (chapter 22): the method, and the reference of the transfer or reversal.
  method?: { name: string; nameBn?: string | null; reference?: string | null } | null;
  // Given as store credit instead of money (chapter 36): to whom, and the balance the backend
  // answered (null: it has not answered yet).
  customer?: { name: string; phone?: string | null } | null;
  storeCredit?: { issued: number; balanceAfter: number | null } | null;
  // The goods were bought at another shop of the same owner (POS-134, chapter 40): that shop,
  // as it is called. The head of the paper is the shop that took them back.
  soldAt?: string | null;
  reprint?: boolean;
}

const CN_WORDS = {
  title: ['VAT Credit Note', 'ভ্যাট ক্রেডিট নোট'],
  bin: ['BIN', 'বিআইএন'],
  number: ['Credit note', 'ক্রেডিট নোট নং'],
  against: ['For invoice', 'চালান নং'],
  date: ['Date', 'তারিখ'],
  cashier: ['Cashier', 'ক্যাশিয়ার'],
  reason: ['Reason', 'কারণ'],
  item: ['Returned', 'ফেরত পণ্য'],
  amount: ['Amount', 'মূল্য'],
  base: ['Excl. VAT', 'ভ্যাট ছাড়া মূল্য'],
  sd: ['Supplementary duty', 'সম্পূরক শুল্ক'],
  vat: ['VAT', 'ভ্যাট'],
  total: ['Total returned', 'মোট ফেরত'],
  credit: ['Used for the exchange', 'বদলে ব্যবহৃত'],
  cash: ['Paid back in cash', 'নগদে ফেরত'],
  paidBack: ['Paid back', 'ফেরত দেওয়া হয়েছে'],
  rounding: ['Rounding', 'রাউন্ডিং'],
  reprint: ['REPRINT', 'পুনর্মুদ্রণ'],
  signature: ['Customer signature', 'ক্রেতার স্বাক্ষর'],
  customer: ['Customer', 'গ্রাহক'],
  asCredit: ['Given as store credit', 'স্টোর ক্রেডিট হিসেবে দেওয়া'],
  creditNow: ['Store credit now', 'এখন স্টোর ক্রেডিট'],
  creditLater: ['The balance follows when the till is connected', 'সংযোগ এলে ব্যালেন্স জানা যাবে'],
  soldAt: ['Sold at', 'বিক্রয়ের দোকান'],
} as const;

export function creditNoteReceipt(d: CreditNoteData, o: ReceiptOptions): Receipt {
  const w = (key: keyof typeof CN_WORDS) => (o.language === 'en' ? CN_WORDS[key][0] : o.language === 'bn' ? CN_WORDS[key][1] : `${CN_WORDS[key][1]} / ${CN_WORDS[key][0]}`);
  const named = (en: string, bn?: string | null) => (o.language === 'en' || !bn ? en : o.language === 'bn' ? bn : `${bn}\n${en}`);
  const money = (n: number) => formatMoney(n, o);
  const pair = (left: string, right: string, bold = false, size?: Size, leftShare = 58): Block => ({ t: 'cols', size, cells: [{ text: left, w: leftShare, bold }, { text: right, w: 100 - leftShare, align: 'right', bold }] });
  // On 80 mm a bold label in two languages has room for one line when the amount beside it gets
  // less of the width (seen on paper, 2026-12-02: "Total returned" and "Paid back in cash" broke in two).
  const wideLabel = o.paper === 80 ? 74 : 58;
  // A number never breaks in two: a line of its own (as on the 58 mm sales receipt).
  const numbered = (label: string, no: string): Block[] => [{ t: 'text', text: label, bold: true }, { t: 'text', text: no, bold: true, align: 'right' }];
  const b: Block[] = [...logo(o)];
  b.push({ t: 'text', text: named(d.shop.name, d.shop.nameBn), align: 'center', bold: true, size: 'l' });
  if (d.shop.address) b.push({ t: 'text', text: d.shop.address, align: 'center', size: 's' });
  // the same head as the invoice it corrects: phone, and the BIN under its two names
  if (d.shop.phone && shown(o, 'phone')) b.push({ t: 'text', text: digits(d.shop.phone, o), align: 'center', size: 's' });
  if (d.shop.bin) b.push({ t: 'text', text: `${w('bin')}: ${digits(d.shop.bin, o)}`, align: 'center' });
  b.push(...header(o));
  b.push({ t: 'text', text: w('title'), align: 'center', bold: true });
  if (d.reprint) b.push({ t: 'text', text: w('reprint'), align: 'center', bold: true });
  b.push({ t: 'rule' });
  b.push(...numbered(w('number'), d.creditNoteNo));
  b.push(...numbered(w('against'), d.invoiceNo));
  // a line of its own under the invoice it belongs to: a shop's name is as long as it likes
  if (d.soldAt) { b.push({ t: 'text', text: w('soldAt'), bold: true }); b.push({ t: 'text', text: d.soldAt, align: 'right' }); }
  b.push(pair(w('date'), formatDhaka(d.at, o)));
  if (d.cashier && shown(o, 'cashier')) b.push(pair(w('cashier'), d.cashier));
  b.push(pair(w('reason'), d.reason));
  if (d.customer && shown(o, 'customer')) b.push(pair(w('customer'), d.customer.phone ? `${d.customer.name}\n${digits(d.customer.phone, o)}` : d.customer.name));
  b.push({ t: 'rule' });
  b.push({ t: 'cols', size: 's', cells: [{ text: w('item'), w: 60, bold: true }, { text: w('amount'), w: 40, align: 'right', bold: true }] });
  b.push({ t: 'rule', dashed: true });
  for (const l of d.lines) {
    b.push({ t: 'text', text: named(l.name, l.nameBn) });
    b.push(pair(`  ${formatQuantity(l.quantity, o)}${l.unit ? ' ' + l.unit : ''}`, `-${money(l.total)}`));
  }
  b.push({ t: 'rule' });
  b.push(pair(w('base'), `-${money(d.totals.base)}`));
  if (d.totals.sd) b.push(pair(w('sd'), `-${money(d.totals.sd)}`));
  b.push(pair(w('vat'), `-${money(d.totals.vat)}`));
  b.push({ t: 'rule', dashed: true });
  b.push(pair(w('total'), money(d.totals.total), true, 'l', wideLabel));
  b.push({ t: 'rule' });
  if (d.credit) b.push(pair(w('credit'), money(d.credit)));
  if (d.storeCredit) {
    // Nothing is paid out: the customer holds it as credit, and the slip says how much they hold now.
    b.push(pair(w('asCredit'), money(d.storeCredit.issued), true, undefined, wideLabel));
    if (d.storeCredit.balanceAfter === null) b.push({ t: 'text', text: `  ${w('creditLater')}`, size: 's' });
    else b.push(pair(w('creditNow'), money(d.storeCredit.balanceAfter), true, undefined, wideLabel));
  } else if (d.cash && d.method) {
    // The method on a line of its own: its two names beside the amount do not fit 58 mm.
    b.push(pair(w('paidBack'), money(d.cash), true, undefined, wideLabel));
    b.push({ t: 'text', text: `  ${named(d.method.name, d.method.nameBn).replace('\n', ' / ')}${d.method.reference ? ` · ${d.method.reference}` : ''}`, size: 's' });
  } else if (d.cash) {
    b.push(pair(w('cash'), money(d.cash + d.rounding), true, undefined, wideLabel));
    if (d.rounding) b.push(pair(`  ${w('rounding')}`, `${d.rounding > 0 ? '+' : '-'}${money(Math.abs(d.rounding))}`, false, 's'));
  }
  if (shown(o, 'signature')) { b.push({ t: 'feed', lines: 2 }); b.push({ t: 'text', text: `${w('signature')}: ______________` }); }
  b.push(...foot(o));
  return { paper: o.paper, blocks: b };
}

// ---------- the shift report ----------
// Printed when a shift is closed (section 7.2). A figure the terminal does not have (a shift it
// did not open itself) is null and its line is left out: a wrong figure would be worse than none.
export interface ShiftReceiptData {
  shop: { name?: string; nameBn?: string | null };
  terminal: string;
  cashier?: string | null;
  openedAt: string | null;
  closedAt: string;
  float: number | null;
  sales: number | null;
  cashSales: number | null;
  cashRefunds?: number | null;
  cashIn: number | null;
  cashOut: number | null;
  drawerOpenedByHand: number | null;
  expected: number | null;
  counted: number;
  // What was taken other than cash, per method (chapter 22). Not in the drawer: listed so the
  // slips and transfers of the shift can be counted against it.
  others?: { name: string; nameBn?: string | null; payments: number; amount: number }[];
}

const SHIFT_WORDS = {
  title: ['Shift report', 'শিফট রিপোর্ট'],
  terminal: ['Terminal', 'টার্মিনাল'],
  cashier: ['Cashier', 'ক্যাশিয়ার'],
  opened: ['Opened', 'শুরু'],
  closed: ['Closed', 'শেষ'],
  float: ['Opening float', 'শুরুর নগদ'],
  sales: ['Sales', 'বিক্রয় সংখ্যা'],
  cashSales: ['Cash sales', 'নগদ বিক্রয়'],
  cashRefunds: ['Cash refunds', 'নগদ ফেরত'],
  cashIn: ['Cash in', 'নগদ জমা'],
  cashOut: ['Cash out', 'নগদ উত্তোলন'],
  byHand: ['Drawer opened, no sale', 'বিক্রয় ছাড়া ড্রয়ার খোলা'],
  expected: ['Expected in drawer', 'ড্রয়ারে থাকার কথা'],
  counted: ['Counted', 'গণনা'],
  over: ['Over', 'বেশি'],
  short: ['Short', 'কম'],
  exact: ['No difference', 'কোনো পার্থক্য নেই'],
  others: ['Not in the drawer', 'ড্রয়ারের বাইরে'],
  signature: ['Signature', 'স্বাক্ষর'],
} as const;

export function shiftReceipt(d: ShiftReceiptData, o: ReceiptOptions): Receipt {
  const w = (key: keyof typeof SHIFT_WORDS) => (o.language === 'en' ? SHIFT_WORDS[key][0] : o.language === 'bn' ? SHIFT_WORDS[key][1] : `${SHIFT_WORDS[key][1]} / ${SHIFT_WORDS[key][0]}`);
  const money = (n: number) => formatMoney(n, o);
  const pair = (left: string, right: string, bold = false, size?: Size): Block => ({ t: 'cols', size, cells: [{ text: left, w: 60, bold }, { text: right, w: 40, align: 'right', bold }] });
  const b: Block[] = [...logo(o)];
  const name = o.language === 'en' || !d.shop.nameBn ? d.shop.name : o.language === 'bn' ? d.shop.nameBn : `${d.shop.nameBn}\n${d.shop.name}`;
  if (name) b.push({ t: 'text', text: name, align: 'center', bold: true, size: 'l' });
  b.push(...header(o));
  b.push({ t: 'text', text: w('title'), align: 'center', bold: true });
  b.push({ t: 'rule' });
  b.push(pair(w('terminal'), d.terminal));
  if (d.cashier && shown(o, 'cashier')) b.push(pair(w('cashier'), d.cashier));
  if (d.openedAt) b.push(pair(w('opened'), formatDhaka(d.openedAt, o)));
  b.push(pair(w('closed'), formatDhaka(d.closedAt, o)));
  b.push({ t: 'rule' });
  if (d.float !== null) b.push(pair(w('float'), money(d.float)));
  if (d.sales !== null) b.push(pair(w('sales'), digits(String(d.sales), o)));
  if (d.cashSales !== null) b.push(pair(w('cashSales'), money(d.cashSales)));
  if (d.cashRefunds) b.push(pair(w('cashRefunds'), `-${money(d.cashRefunds)}`));
  if (d.cashIn !== null) b.push(pair(w('cashIn'), money(d.cashIn)));
  // Nothing taken out is 0.00, not -0.00.
  if (d.cashOut !== null) b.push(pair(w('cashOut'), d.cashOut ? `-${money(d.cashOut)}` : money(0)));
  if (d.drawerOpenedByHand !== null) b.push(pair(w('byHand'), digits(String(d.drawerOpenedByHand), o)));
  b.push({ t: 'rule', dashed: true });
  if (d.expected !== null) b.push(pair(w('expected'), money(d.expected), true));
  b.push(pair(w('counted'), money(d.counted), true));
  if (d.expected !== null) {
    const diff = d.counted - d.expected;
    b.push(diff === 0 ? { t: 'text', text: w('exact'), bold: true } : pair(w(diff > 0 ? 'over' : 'short'), money(Math.abs(diff)), true, 'l'));
  }
  if (d.others?.length && shown(o, 'others')) {
    b.push({ t: 'rule' });
    b.push({ t: 'text', text: w('others'), bold: true });
    for (const m of d.others) {
      // The method on a line of its own, as on the credit note: its two names, the count and the
      // amount in one row wrap over four lines on 58 mm.
      b.push({ t: 'text', text: o.language === 'en' || !m.nameBn ? m.name : o.language === 'bn' ? m.nameBn : `${m.nameBn} / ${m.name}` });
      b.push(pair(`  x ${digits(String(m.payments), o)}`, money(m.amount)));
    }
  }
  b.push({ t: 'rule' });
  if (shown(o, 'signature')) { b.push({ t: 'feed', lines: 2 }); b.push({ t: 'text', text: `${w('signature')}: ______________________` }); }
  b.push(...foot(o));
  return { paper: o.paper, blocks: b };
}

// ---------- stock, on the handheld's paper (chapter 34) ----------

// The summary of a document about stock (HH-015; section 7.2: "summary on the handheld"): what
// kind, who wrote it where and when, each line, the value at cost. It formats and arranges what
// the backend answered; it adds nothing up.
export interface StockSummaryData {
  shop: { name: string; nameBn?: string | null };
  kind: 'in' | 'out' | 'loss' | 'stocktake' | 'receipt' | 'supplier_return';
  number?: string | null; // the order's number, or the return's
  party?: string | null; // the supplier
  at: string; terminal: string; person: string; reason?: string | null;
  // difference: a count's correction. short: what an order still waits for of that line.
  lines: { name: string; nameBn?: string | null; quantity: number; unit: string; unitCost?: number | null; difference?: number | null; short?: number | null }[];
  value: number; // at cost; for goods going back, what the supplier owes
}
const STOCK_WORDS = {
  in: ['Stock in', 'স্টক ইন'], out: ['Stock out', 'স্টক আউট'], loss: ['Loss', 'ক্ষতি'], stocktake: ['Stocktake', 'স্টক গণনা'],
  receipt: ['Goods received', 'পণ্য গ্রহণ'], supplier_return: ['Return to supplier', 'সরবরাহকারীকে ফেরত'],
  order: ['Order', 'অর্ডার'], number: ['Number', 'নম্বর'], supplier: ['Supplier', 'সরবরাহকারী'],
  date: ['Date', 'তারিখ'], terminal: ['Terminal', 'টার্মিনাল'], by: ['By', 'কর্মী'], reason: ['Reason', 'কারণ'],
  value: ['Value at cost', 'ক্রয়মূল্যে মূল্য'], owed: ['Owed by the supplier', 'সরবরাহকারীর কাছে পাওনা'],
  short: ['still to come', 'এখনও বাকি'], difference: ['difference', 'পার্থক্য'], signature: ['Signature', 'স্বাক্ষর'],
} as const;

export function stockSummaryReceipt(d: StockSummaryData, o: ReceiptOptions): Receipt {
  const w = (key: keyof typeof STOCK_WORDS) => (o.language === 'en' ? STOCK_WORDS[key][0] : o.language === 'bn' ? STOCK_WORDS[key][1] : `${STOCK_WORDS[key][1]} / ${STOCK_WORDS[key][0]}`);
  const named = (en: string, bn?: string | null) => (o.language === 'en' || !bn ? en : o.language === 'bn' ? bn : `${bn}\n${en}`);
  const money = (n: number) => formatMoney(n, o);
  const pair = (left: string, right: string, bold = false, size?: Size, leftShare = 50): Block => ({ t: 'cols', size, cells: [{ text: left, w: leftShare, bold }, { text: right, w: 100 - leftShare, align: 'right', bold }] });
  const b: Block[] = [];
  b.push({ t: 'text', text: named(d.shop.name, d.shop.nameBn), align: 'center', bold: true, size: 'l' });
  b.push({ t: 'text', text: w(d.kind), align: 'center', bold: true });
  b.push({ t: 'rule' });
  if (d.number) b.push(pair(w(d.kind === 'receipt' ? 'order' : 'number'), d.number, true, undefined, 40));
  if (d.party) b.push(pair(w('supplier'), d.party, false, undefined, 40));
  b.push(pair(w('date'), formatDhaka(d.at, o), false, undefined, 40));
  b.push(pair(w('terminal'), d.terminal, false, undefined, 40));
  b.push(pair(w('by'), d.person, false, undefined, 40));
  if (d.reason) b.push(pair(w('reason'), d.reason, false, undefined, 40));
  b.push({ t: 'rule', dashed: true });
  for (const l of d.lines) {
    b.push({ t: 'text', text: named(l.name, l.nameBn) });
    const amount = `  ${formatQuantity(l.quantity, o)} ${l.unit}${l.unitCost != null ? ` x ${money(l.unitCost)}` : ''}`;
    const note = l.short ? `${w('short')} ${formatQuantity(l.short, o)}` : l.difference ? `${w('difference')} ${l.difference > 0 ? '+' : '-'}${formatQuantity(Math.abs(l.difference), o)}` : '';
    b.push(pair(amount, note, false, 's'));
  }
  b.push({ t: 'rule' });
  b.push(pair(w(d.kind === 'supplier_return' ? 'owed' : 'value'), money(d.value), true, undefined, 60));
  b.push({ t: 'feed', lines: 2 });
  b.push({ t: 'text', text: `${w('signature')}: ______________` });
  return { paper: o.paper, blocks: b };
}

// ---------- goods between the shops, on the handheld's paper (chapter 40) ----------

// The slip of a transfer (HH-009, WS-061): what left for another shop, or what arrived from one.
// Sent: every line and the value at cost, for whoever carries the goods. Received: beside what
// was sent, what arrived and what did not, as the backend recorded it. Nothing is added up here.
export interface TransferSlipData {
  shop: { name: string; nameBn?: string | null }; // the shop this handheld is in
  direction: 'out' | 'in';
  number: string; from: string; to: string; // the two shops, as they are called
  at: string; terminal: string; person: string;
  // received and short: only on what arrived
  lines: { name: string; nameBn?: string | null; quantity: number; unit: string; received?: number | null; short?: number | null }[];
  value: number; // what was sent, at the sending shop's cost
  receivedValue?: number | null; differenceValue?: number | null;
}
const TRANSFER_WORDS = {
  out: ['Sent to another shop', 'অন্য দোকানে পাঠানো'], in: ['Arrived from another shop', 'অন্য দোকান থেকে এসেছে'],
  number: ['Transfer', 'ট্রান্সফার'], from: ['From', 'থেকে'], to: ['To', 'প্রতি'],
  date: ['Date', 'তারিখ'], terminal: ['Terminal', 'টার্মিনাল'], by: ['By', 'কর্মী'],
  sent: ['sent', 'পাঠানো'], arrived: ['arrived', 'পৌঁছেছে'], short: ['short', 'কম'],
  value: ['Sent, at cost', 'পাঠানো, ক্রয়মূল্যে'], receivedValue: ['Arrived, at cost', 'পৌঁছেছে, ক্রয়মূল্যে'], differenceValue: ['Did not arrive, at cost', 'পৌঁছায়নি, ক্রয়মূল্যে'],
  handed: ['Handed over by', 'হস্তান্তরকারী'], taken: ['Taken over by', 'গ্রহণকারী'],
} as const;

export function transferSlip(d: TransferSlipData, o: ReceiptOptions): Receipt {
  const w = (key: keyof typeof TRANSFER_WORDS) => (o.language === 'en' ? TRANSFER_WORDS[key][0] : o.language === 'bn' ? TRANSFER_WORDS[key][1] : `${TRANSFER_WORDS[key][1]} / ${TRANSFER_WORDS[key][0]}`);
  const named = (en: string, bn?: string | null) => (o.language === 'en' || !bn ? en : o.language === 'bn' ? bn : `${bn}\n${en}`);
  const money = (n: number) => formatMoney(n, o);
  const pair = (left: string, right: string, bold = false, size?: Size, leftShare = 50): Block => ({ t: 'cols', size, cells: [{ text: left, w: leftShare, bold }, { text: right, w: 100 - leftShare, align: 'right', bold }] });
  const b: Block[] = [];
  b.push({ t: 'text', text: named(d.shop.name, d.shop.nameBn), align: 'center', bold: true, size: 'l' });
  b.push({ t: 'text', text: w(d.direction), align: 'center', bold: true });
  b.push({ t: 'rule' });
  b.push(pair(w('number'), d.number, true, undefined, 40));
  // a shop's name on a line of its own: it does not fit beside its label on 58 mm
  for (const side of ['from', 'to'] as const) { b.push({ t: 'text', text: w(side), bold: true }); b.push({ t: 'text', text: d[side], align: 'right' }); }
  b.push(pair(w('date'), formatDhaka(d.at, o), false, undefined, 40));
  b.push(pair(w('terminal'), d.terminal, false, undefined, 40));
  b.push(pair(w('by'), d.person, false, undefined, 40));
  b.push({ t: 'rule', dashed: true });
  for (const l of d.lines) {
    b.push({ t: 'text', text: named(l.name, l.nameBn) });
    if (d.direction === 'out') b.push({ t: 'text', text: `  ${formatQuantity(l.quantity, o)} ${l.unit}`, size: 's' });
    else b.push(pair(`  ${w('sent')} ${formatQuantity(l.quantity, o)} ${l.unit}`, `${w('arrived')} ${formatQuantity(l.received ?? 0, o)}${l.short ? ` · ${w('short')} ${formatQuantity(l.short, o)}` : ''}`, false, 's', 40));
  }
  b.push({ t: 'rule' });
  b.push(pair(w('value'), money(d.value), d.direction === 'out', undefined, 60));
  if (d.direction === 'in') {
    b.push(pair(w('receivedValue'), money(d.receivedValue ?? 0), true, undefined, 60));
    if (d.differenceValue) b.push(pair(w('differenceValue'), money(d.differenceValue), true, undefined, 60));
  }
  b.push({ t: 'feed', lines: 2 });
  b.push({ t: 'text', text: `${w('handed')}: ____________` });
  b.push({ t: 'feed', lines: 2 });
  b.push({ t: 'text', text: `${w('taken')}: ____________` });
  return { paper: o.paper, blocks: b };
}

// A label for a shelf (HH-007, WS-029): the name, what a customer pays, and the barcode. Blocks,
// like everything printed: a label printer prints the same picture on its own roll.
export interface LabelData { name: string; nameBn?: string | null; price: number; unit?: string | null; code: string | null }
export function shelfLabel(d: LabelData, o: ReceiptOptions): Receipt {
  const b: Block[] = [];
  b.push({ t: 'text', text: o.language === 'en' || !d.nameBn ? d.name : o.language === 'bn' ? d.nameBn : `${d.nameBn}\n${d.name}`, align: 'center', bold: true, size: 'l' });
  b.push({ t: 'text', text: `৳ ${formatMoney(d.price, o)}`, align: 'center', bold: true, size: 'xl' });
  if (d.unit) b.push({ t: 'text', text: `/ ${d.unit}`, align: 'center', size: 's' });
  if (d.code) { b.push({ t: 'barcode', value: d.code, height: 70 }); b.push({ t: 'text', text: d.code, align: 'center', size: 's' }); }
  b.push({ t: 'feed', lines: 2 });
  return { paper: o.paper, blocks: b };
}

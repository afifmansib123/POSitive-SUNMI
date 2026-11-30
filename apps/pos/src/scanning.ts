import { formatMoney, formatQuantity } from '@positive/documents';
import type { CartLine } from '@positive/pricing';
import { byBarcode, priceLocally, type Found } from './catalogue';
import { one } from './db';
import { clearCustomer, openDrawer, print, showCustomer, type Scan } from './hardware';
import { receiptOf } from './receipt';
import { makeCashSale, markPrinted, openShift } from './terminal';
import { meta } from './db';

// From a scan to a line of the sale. This is the heart of the selling screen that chapter 15
// builds; here it has no screen of its own, only a basket in memory, the customer's display and
// the log. What it proves is the path: scanner -> local lookup -> shared engine -> priced basket,
// with no network anywhere on it (POS-023), and how long that path takes from a real scanner.
type Say = (tag: string, value: unknown) => void;
interface Line { found: Found; packBarcodeId?: string; quantity: number }
const basket: Line[] = [];
const money = (n: number) => formatMoney(n, { numerals: 'western', grouping: 'lakh' });
const setting = <T>(key: string, fallback: T): T => { const r = one<{ value: string }>('select value from settings where key = ?', [key]); return r ? (JSON.parse(r.value) as T) : fallback; };

const cartLines = (): Omit<CartLine, 'id'>[] => basket.map((l) => ({ variantId: l.found.variantId, quantity: l.quantity, ...(l.packBarcodeId ? { packBarcodeId: l.packBarcodeId } : {}) }));
const priced = () => priceLocally({ at: new Date().toISOString(), lines: cartLines().map((l, i) => ({ id: `L${i + 1}`, ...l })) });

async function mirror() {
  if (!basket.length) return void (await clearCustomer());
  const result = priced();
  await showCustomer({
    title: 'আপনার কেনাকাটা · Your purchase',
    rows: basket.map((l, i) => ({ left: `${formatQuantity(l.quantity, { numerals: 'western' })} x ${l.found.nameBn ? `${l.found.nameBn} · ` : ''}${l.found.name}`, right: money(result.lines[i]?.total ?? 0) })),
    totalLabel: 'সর্বমোট · Total', total: `৳ ${money(result.totals.total)}`,
  });
}

export async function scanned(scan: Scan, say: Say) {
  const hit = byBarcode(scan.code);
  if (!hit) return say('SCAN', { code: scan.code, source: scan.source, found: false, typedMs: scan.typedMs, ms: Date.now() - scan.at });
  if (hit.status !== 'on_sale') return say('SCAN', { code: scan.code, source: scan.source, found: true, offSale: true, name: hit.name });
  // A pack barcode with its own price is its own line; otherwise the same item scanned again
  // raises the quantity of its line, when the shop's setting says so.
  const pack = hit.packPrice !== null ? hit.barcodeId ?? undefined : undefined;
  const same = setting('selling.merge_identical_lines', true) ? basket.find((l) => l.found.variantId === hit.variantId && l.packBarcodeId === pack) : undefined;
  if (same) same.quantity += hit.quantity; else basket.push({ found: hit, packBarcodeId: pack, quantity: hit.quantity });
  const result = priced();
  // The line is priced: this is the moment gate G1 measures, from the scanner's last key.
  say('SCAN', { code: scan.code, source: scan.source, found: true, name: hit.name, nameBn: hit.nameBn, lines: basket.length, total: result.totals.total, typedMs: scan.typedMs, ms: Date.now() - scan.at });
  await mirror();
}

export async function clearBasket(say: Say) { basket.length = 0; await clearCustomer(); say('BASKET', 'cleared'); }

// Pay the basket in cash: the sale of chapter 12, the receipt of chapter 13.
export async function payBasket(say: Say) {
  if (!basket.length) return say('PAID', 'the basket is empty: scan something first');
  if (!meta('shiftId')) await openShift(50000);
  const sale = await makeCashSale(cartLines());
  basket.length = 0;
  await clearCustomer();
  // The sale is stored: now the drawer may open, at once, for the cash and the change. It does
  // not wait for the printer, and a drawer that does not answer does not stop the receipt.
  const drawer = await openDrawer();
  const printed = await print(await receiptOf(sale.id));
  if (printed.ok) markPrinted(sale.id);
  say('PAID', { invoiceNo: sale.invoiceNo, total: sale.total, drawer: drawer.ok, printed: printed.ok, why: printed.why ?? drawer.why, paperOutMs: printed.doneMs });
}

import { shelfLabel, stockSummaryReceipt, type StockSummaryData, transferSlip, type Receipt } from '@positive/documents';
import { api, hasEmployeeToken } from './api';
import { byBarcode, byLabel, priceLocally, type Found } from './catalogue';
import { meta, one } from './db';
import type { Sent } from './floordoc';
import { print, printerInfo, type Scan } from './hardware';
import { receiptOptions } from './receipt';
import * as sender from './sender';

// The shop floor: what a thing costs and how much of it there is, without selling it
// (POS-035, HH-006), and marking it sold out by hand (POS-038, HH-012).
//
// Two sources, kept apart on purpose.
//   look()  this terminal's own copy: the price as the till would charge it now, and the stock
//           level as of the last sync. Synchronous, and there with no connection.
//   ask()   the backend, when it answers: the level now, the minimum, the dated batches.
// A screen shows the first at once and the second when it comes; it never mixes them up.

export interface Looked {
  found: Found;
  normal: number; // what one scan of it costs with no promotion, as the shop writes its prices
  now: number; // what the engine makes of it at this moment
  promotion: boolean;
  total: number; // what a customer pays for it, VAT and duty in
  local: { quantity: number; soldOut: boolean } | null; // null: no stock was ever recorded for it
}

// Priced as a basket that holds exactly this, now: a promotion, a pack price and VAT are the
// pricing engine's to decide (packages/pricing), here as at the till.
export function look(found: Found, at = new Date().toISOString()): Looked {
  const pack = found.barcodeId && found.quantity !== 1000 ? { packBarcodeId: found.barcodeId } : {};
  const line = priceLocally({ at, lines: [{ id: 'L1', variantId: found.variantId, quantity: found.quantity, ...pack }] }).lines[0];
  const level = one<{ quantity: number; sold_out: number }>('select quantity, sold_out from stock_levels where variant_id = ?', [found.variantId]);
  return {
    found,
    normal: line ? line.gross : found.packPrice ?? found.price,
    now: line ? line.amount : found.packPrice ?? found.price,
    promotion: Boolean(line?.promotionId),
    total: line ? line.total : found.packPrice ?? found.price,
    local: level ? { quantity: level.quantity, soldOut: Boolean(level.sold_out) } : null,
  };
}

// What a scan names, for the price check: a product's barcode, or a label from the scale (the
// item it names; its weight is not the point here). Anything else names nothing.
export function named(scan: Pick<Scan, 'code'>): Found | null {
  const hit = byBarcode(scan.code);
  if (hit) return hit;
  const label = byLabel(scan.code);
  return label && 'found' in label ? { ...label.found, quantity: 1000 } : null;
}

export interface AtBackend {
  quantity: number; minStock: number | null; soldOut: boolean; low: boolean;
  batches: { batchNo: string | null; expiry: string | null; remaining: number }[];
}
const ASK_MS = 4000; // nobody stands at a shelf longer than this for an answer

export async function ask(variantId: string): Promise<AtBackend> {
  const level = await api<{ quantity: number; minStock: number | null; soldOut: boolean }>(`/stock/${variantId}`, { timeoutMs: ASK_MS });
  const batches = await api<{ batchNo: string | null; expiry: string | null; remaining: number }[]>(`/stock/${variantId}/batches`, { timeoutMs: ASK_MS });
  // "low" is the back office's rule (chapter 24): a minimum is set and the level is at or below it
  return { quantity: level.quantity, minStock: level.minStock, soldOut: level.soldOut, low: level.minStock !== null && level.quantity <= level.minStock, batches: batches.filter((b) => b.remaining > 0) };
}

// Sold out, or back on sale: said to the backend, which tells every terminal. This terminal's
// own copy is not touched here (only sync.ts writes copies): a fetch is started and brings it.
// It needs the backend and a person it knows: with no connection there is nothing to say it to.
export const canMark = () => hasEmployeeToken();
export async function markSoldOut(variantId: string, soldOut: boolean) {
  const level = await api<{ soldOut: boolean }>(`/stock/${variantId}/sold-out`, { method: 'PATCH', body: { soldOut }, timeoutMs: ASK_MS });
  sender.round(true, true).catch(() => {});
  return level.soldOut;
}

// ---------- on paper (chapter 34) ----------

// The summary of a stored stock document, for this device's paper (HH-015). Everything on it is
// what the backend answered when it stored the document (floordoc.Sent).
export async function summaryOf(sent: Sent): Promise<Receipt> {
  const paper = (await printerInfo()).paper ?? 58;
  // a transfer has a slip of its own (chapter 40): both shops, and for one that arrived what was short
  if (sent.transfer) return transferSlip({
    shop: JSON.parse(meta('shop') ?? '{}'), direction: sent.kind === 'transfer_in' ? 'in' : 'out', number: sent.number ?? '', from: sent.transfer.from, to: sent.transfer.to, at: sent.at,
    terminal: meta('terminalCode') ?? '', person: meta('employeeName') ?? '', value: sent.transfer.sentValue,
    lines: sent.lines.map((l) => (sent.kind === 'transfer_in' ? { name: l.name, nameBn: l.nameBn, unit: l.unit, quantity: l.sent ?? 0, received: l.quantity, short: l.short } : { name: l.name, nameBn: l.nameBn, unit: l.unit, quantity: l.quantity })),
    ...(sent.kind === 'transfer_in' ? { receivedValue: sent.value, differenceValue: sent.transfer.differenceValue } : {}),
  }, receiptOptions(paper));
  return stockSummaryReceipt({
    shop: JSON.parse(meta('shop') ?? '{}'), kind: sent.kind as StockSummaryData['kind'], number: sent.number, party: sent.party, at: sent.at,
    terminal: meta('terminalCode') ?? '', person: meta('employeeName') ?? '', reason: sent.reason, lines: sent.lines, value: sent.value,
  }, receiptOptions(paper));
}
// The last one stored, so that it can be drawn again for a look (Dev.tsx: draw-summary).
let lastSent: Sent | null = null;
export const remember = (sent: Sent) => { lastSent = sent; };
export const last = () => lastSent;
export const printSummary = async (sent: Sent) => print(await summaryOf(sent));

// A label for the shelf, after a scan (HH-007): the name, what a customer pays now, and the
// thing's own barcode (the one that sells a single piece). On the built-in printer it comes out
// on receipt paper; a label printer takes the same blocks.
export async function labelOf(l: Looked): Promise<Receipt> {
  const paper = (await printerInfo()).paper ?? 58;
  const code = one<{ code: string }>('select code from barcodes where variant_id = ? and quantity = 1000 order by length(code), code limit 1', [l.found.variantId])?.code ?? null;
  return shelfLabel({ name: `${l.found.name}${l.found.variantName && l.found.variantName !== l.found.name ? ` · ${l.found.variantName}` : ''}`, nameBn: l.found.nameBn, price: l.total, unit: l.found.unit, code }, receiptOptions(paper));
}
export const printLabel = async (l: Looked) => print(await labelOf(l), false);
export const lookAt = (code: string) => { const found = byBarcode(code); return found ? look(found) : null; };


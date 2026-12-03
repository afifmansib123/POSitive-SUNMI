import { api } from './api';
import { byVariant, type Found } from './catalogue';
import { db, meta } from './db';
import { uuid } from './terminal';

// A document about stock being written on the shop floor: goods coming in, goods leaving without
// a sale, a count (HH-002, HH-004, HH-008, chapter 33); goods arriving against a purchase order
// and goods going back to a supplier (HH-003, HH-010, chapter 34); goods sent to another shop
// of the owner and goods arriving from one (HH-009, chapter 40). One at a time.
//
// It is NOT one of the terminal's documents (terminal.ts, the queue): the requirements let stock
// documents wait for a connection (OFF-02), and the backend takes one only from a person it can
// ask about now (their PIN token). So it is written here, kept on the device while it is being
// written, and sent once, by the person, under an id made when it was started: pressed twice,
// or sent again after a lost answer, it changes the stock once (chapters 8, 30 and 31).
//
// What is being written is kept in `meta`, at every change: a count of two hundred lines must
// survive a flat battery and an app that was closed.

export type Kind = 'in' | 'out' | 'loss' | 'stocktake' | 'receipt' | 'supplier_return' | 'transfer_out' | 'transfer_in';
export interface Line {
  variantId: string; name: string; nameBn: string | null; unit: string; decimals: 0 | 3;
  quantity: number; // thousandths. A count: what was counted. Otherwise: how much comes or goes.
  unitCost: number | null; batchNo: string; expiry: string; // goods coming in only
  lineId?: string; toCome?: number; // against an order: the order's line, and what was still to come of it
  // arriving from another shop: the transfer's line, how much was sent, and whether anybody has
  // said how much arrived. A line nobody touched is EMPTY, which is not zero.
  lineNo?: number; sent?: number; answered?: boolean;
}
export interface Draft {
  id: string; kind: Kind; reason: string; lines: Line[]; startedAt: string; held: boolean;
  order?: { id: string; number: string; supplierName: string }; // goods arriving against it
  supplier?: { id: string; name: string }; // goods going back to them
  shop?: { id: string; code: string; name: string }; // a transfer: the shop the goods go to, or came from
  number?: string; // arriving: the transfer's number
}
// Goods that come in carry a cost, a batch and an expiry.
export const comesIn = (kind: Kind) => kind === 'in' || kind === 'receipt';

const KEY = 'floorDraft';
const read = (): Draft | null => { try { const v = meta(KEY); return v ? (JSON.parse(v) as Draft) : null; } catch { return null; } };
let draft: Draft | null = read();
const listeners = new Set<() => void>();
export const get = () => draft;
export const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
function set(next: Draft | null) {
  draft = next;
  if (next) db.executeSync('insert or replace into meta (key, value) values (?, ?)', [KEY, JSON.stringify(next)]);
  else db.executeSync('delete from meta where key = ?', [KEY]);
  listeners.forEach((l) => l());
}
const fresh = (kind: Kind): Draft => ({ id: uuid(), kind, reason: '', lines: [], startedAt: new Date().toISOString(), held: false });
const called = (name: string | null, variantName: string | null) => `${name ?? '?'}${variantName && variantName !== name ? ` · ${variantName}` : ''}`;

export const start = (kind: 'in' | 'out' | 'loss' | 'stocktake') => set(fresh(kind));
export const discard = () => set(null);
export const setReason = (reason: string) => { if (draft) set({ ...draft, reason }); };

// ---------- against a purchase order, and back to a supplier ----------

export interface OpenOrder { id: string; number: string; supplierName: string; lines: number; arrived: number }
export const openOrders = async () => (await api<{ items: OpenOrder[] }>('/purchase-orders?status=sent&pageSize=30', { timeoutMs: 6000 })).items;
export const suppliers = () => api<{ id: string; name: string }[]>('/suppliers', { timeoutMs: 6000 });

interface OrderAtBackend { id: string; number: string; status: string; supplierName: string; lines: { id: string; variantId: string; quantity: number; received: number; unitCost: number; name: string; nameBn: string | null; variantName: string; unit: string | null }[]; receipts: { id: string; lines: number; value: number }[] }
// Goods arriving against an order: its lines that are still open, each with nothing arrived yet
// and the cost the order expected. A scan counts up the line of that thing.
export async function startReceipt(orderId: string) {
  const o = await api<OrderAtBackend>(`/purchase-orders/${orderId}`, { timeoutMs: 8000 });
  set({
    ...fresh('receipt'), order: { id: o.id, number: o.number, supplierName: o.supplierName },
    lines: o.lines.filter((l) => l.received < l.quantity).map((l) => ({
      variantId: l.variantId, name: called(l.name, l.variantName), nameBn: l.nameBn, unit: l.unit ?? '', decimals: byVariant(l.variantId)?.allowsDecimal ? 3 : 0,
      quantity: 0, unitCost: l.unitCost, batchNo: '', expiry: '', lineId: l.id, toCome: l.quantity - l.received,
    })),
  });
}
export const startReturn = (supplier: { id: string; name: string }) => set({ ...fresh('supplier_return'), supplier });

// ---------- between the shops (chapter 40) ----------

export interface OtherShop { id: string; code: string; name: string }
// Where this shop can send to: the owner's other shops.
export const otherShops = () => api<OtherShop[]>('/stock-transfers/shops', { timeoutMs: 6000 });
// Goods for another shop: scanned into lines like goods leaving, sent as one transfer.
export const startTransfer = (shop: OtherShop) => set({ ...fresh('transfer_out'), shop: { id: shop.id, code: shop.code, name: shop.name } });

export interface Incoming { id: string; number: string; fromCode: string; fromName: string; lines: number; sentAt: string }
// What is on its way to this shop.
export const incoming = async () => (await api<{ items: Incoming[] }>('/stock-transfers?direction=in&status=in_transit&pageSize=30', { timeoutMs: 6000 })).items;

interface TransferAtBackend {
  id: string; number: string; status: string; value: number; receivedValue: number; differenceValue: number;
  from: OtherShop; to: OtherShop;
  items: { lineNo: number; variantId: string; quantity: number; unitCost: number; received: number | null; difference: number | null; name: string | null; nameBn: string | null; variantName: string | null; unit: string | null }[];
}
// A transfer that is on its way here is opened to be counted. Its id is the transfer's. Every
// line starts empty: nothing is assumed to have arrived (chapter 39's rule, here too).
export async function startArrival(id: string) {
  const t = await api<TransferAtBackend>(`/stock-transfers/${id}`, { timeoutMs: 8000 });
  set({
    ...fresh('transfer_in'), id: t.id, number: t.number, shop: t.from,
    lines: t.items.map((l) => ({
      variantId: l.variantId, name: called(l.name, l.variantName), nameBn: l.nameBn, unit: l.unit ?? '', decimals: byVariant(l.variantId)?.allowsDecimal ? 3 : 0,
      quantity: 0, unitCost: null, batchNo: '', expiry: '', lineNo: l.lineNo, sent: l.quantity, answered: false,
    })),
  });
}

// ---------- lines ----------

// One scan adds what that code sells: one piece, or a pack's quantity. The line of the thing
// moves to the top, so the person sees what the last scan did. A weighed thing is added with
// nothing: its quantity is typed. Against an order only what the order names can arrive:
// anything else answers 'not_on_order' and changes nothing.
// Arriving from another shop the same holds for the transfer ('not_on_transfer'), a scan
// answers its line, and a scan beyond what was sent changes nothing ('more_than_sent').
export function add(found: Found): Line | 'not_on_order' | 'not_on_transfer' | 'more_than_sent' | null {
  if (!draft) return null;
  const by = found.priceMethod === 'weight' ? 0 : found.quantity;
  const old = draft.lines.find((l) => l.variantId === found.variantId);
  if (draft.kind === 'receipt' && !old) return 'not_on_order';
  if (draft.kind === 'transfer_in' && !old) return 'not_on_transfer';
  if (draft.kind === 'transfer_in' && old!.quantity + by > old!.sent!) return 'more_than_sent';
  // a weighed thing scanned on an arrival is not answered yet: its weight is typed
  const line: Line = old ? { ...old, quantity: old.quantity + by, ...(draft.kind === 'transfer_in' && by > 0 ? { answered: true } : {}) }
    : { variantId: found.variantId, name: called(found.name, found.variantName), nameBn: found.nameBn, unit: found.unit, decimals: found.allowsDecimal ? 3 : 0, quantity: by, unitCost: null, batchNo: '', expiry: '' };
  // against an order the lines keep the order's order: a person reads them beside the delivery note
  set({ ...draft, lines: keepsOrder(draft.kind) ? draft.lines.map((l) => (l.variantId === line.variantId ? line : l)) : [line, ...draft.lines.filter((l) => l.variantId !== found.variantId)] });
  return line;
}
// A figure typed on an arriving line is its answer, zero included.
export function change(variantId: string, patch: Partial<Pick<Line, 'quantity' | 'unitCost' | 'batchNo' | 'expiry'>>) {
  if (draft) set({ ...draft, lines: draft.lines.map((l) => (l.variantId === variantId ? { ...l, ...patch, ...(draft!.kind === 'transfer_in' && patch.quantity !== undefined ? { answered: true } : {}) } : l)) });
}
// A line of an order is not taken off the order: it has simply not arrived. A line of an
// arriving transfer is not taken off either: its answer is taken back, and it is empty again.
export const remove = (variantId: string) => {
  if (!draft) return;
  const kind = draft.kind;
  set({ ...draft, lines: keepsOrder(kind) ? draft.lines.map((l) => (l.variantId === variantId ? { ...l, quantity: 0, ...(kind === 'transfer_in' ? { answered: false } : {}) } : l)) : draft.lines.filter((l) => l.variantId !== variantId) });
};
// The lines are somebody else's list (an order's, a transfer's): they keep its order and none leaves.
const keepsOrder = (kind: Kind) => kind === 'receipt' || kind === 'transfer_in';

// What the backend will also check, said before sending.
export type Problem = 'no_lines' | 'reason' | 'quantity' | 'cost' | 'expiry' | 'unanswered' | 'too_many';
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export function problems(d: Draft): Problem[] {
  const p = new Set<Problem>();
  // against an order, a line with nothing is a line that did not come
  const lines = d.kind === 'receipt' ? d.lines.filter((l) => l.quantity > 0) : d.lines;
  if (d.kind === 'transfer_in') {
    // every line is answered, and none with more than was sent; zero is an answer
    if (d.lines.some((l) => !l.answered)) p.add('unanswered');
    if (d.lines.some((l) => l.quantity > (l.sent ?? 0))) p.add('too_many');
    return [...p];
  }
  if (!lines.length) p.add('no_lines');
  if ((d.kind === 'out' || d.kind === 'loss') && !d.reason.trim()) p.add('reason');
  for (const l of lines) {
    if (d.kind !== 'stocktake' && l.quantity <= 0) p.add('quantity');
    if (comesIn(d.kind) && l.unitCost === null) p.add('cost');
    if (comesIn(d.kind) && l.expiry.trim() && (!DAY.test(l.expiry.trim()) || Number.isNaN(Date.parse(l.expiry.trim())))) p.add('expiry');
  }
  return [...p];
}

// ---------- sending ----------

// What was stored, as the sheet shows it and the handheld's printer prints it (HH-015).
export interface Sent {
  id: string; kind: Kind; at: string; number: string | null; party: string | null; reason: string | null; value: number;
  lines: { name: string; nameBn: string | null; unit: string; quantity: number; unitCost: number | null; difference: number | null; short: number | null; sent?: number }[];
  // a transfer: both shops as they are called, and for one that arrived what did and did not
  transfer?: { from: string; to: string; sentValue: number; differenceValue: number };
}
interface StockDoc { id: string; type: string; status: string; lines: number; value: number; items: { variantId: string; quantity: number; unitCost: number | null; difference: number | null; name: string | null; nameBn: string | null; variantName: string | null; unit: string | null }[] }
const SEND_MS = 15_000;
const dated = (l: Line) => ({ ...(l.batchNo.trim() ? { batchNo: l.batchNo.trim() } : {}), ...(l.expiry.trim() ? { expiry: l.expiry.trim() } : {}) });

// Sent as it stands. `hold`: a count that is not finished; the backend keeps it and changes
// nothing yet, and it can be taken up again here or on another device.
// Stored: the draft is gone (a count on hold stays, to be gone on with). Anything else throws,
// and the draft is still there to be sent again under the same id.
export async function send(hold = false): Promise<Sent> {
  const d = draft;
  if (!d) throw new Error('nothing is being written');
  const at = new Date().toISOString();
  let sent: Sent;
  if (d.kind === 'receipt') {
    const arrived = d.lines.filter((l) => l.quantity > 0);
    const o = await api<OrderAtBackend>(`/purchase-orders/${d.order!.id}/receipts/${d.id}`, { method: 'PUT', timeoutMs: SEND_MS, body: { lines: arrived.map((l) => ({ lineId: l.lineId, quantity: l.quantity, unitCost: l.unitCost ?? 0, ...dated(l) })) } });
    // the shortage is the backend's word: what the order still waits for, line by line (AC-14)
    const still = new Map(o.lines.map((l) => [l.id, Math.max(0, l.quantity - l.received)]));
    sent = {
      id: d.id, kind: d.kind, at, number: o.number, party: o.supplierName, reason: null, value: o.receipts.find((r) => r.id === d.id)?.value ?? 0,
      lines: d.lines.map((l) => ({ name: l.name, nameBn: l.nameBn, unit: l.unit, quantity: l.quantity, unitCost: l.quantity > 0 ? l.unitCost : null, difference: null, short: still.get(l.lineId!) ?? 0 })),
    };
  } else if (d.kind === 'transfer_out' || d.kind === 'transfer_in') {
    // Out: one transfer under this draft's id. In: the answer to every line of the transfer
    // this draft was opened from. Both are safe to say again; what was short is the backend's word.
    const t = d.kind === 'transfer_out'
      ? await api<TransferAtBackend>(`/stock-transfers/${d.id}`, { method: 'PUT', timeoutMs: SEND_MS, body: { toShopId: d.shop!.id, lines: d.lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity })) } })
      : await api<TransferAtBackend>(`/stock-transfers/${d.id}/receive`, { method: 'PUT', timeoutMs: SEND_MS, body: { lines: d.lines.map((l) => ({ lineNo: l.lineNo, received: l.quantity })) } });
    const shop = (s: OtherShop) => `${s.name} (${s.code})`;
    const arrived = d.kind === 'transfer_in';
    sent = {
      id: d.id, kind: d.kind, at, number: t.number, party: shop(arrived ? t.from : t.to), reason: null, value: arrived ? t.receivedValue : t.value,
      transfer: { from: shop(t.from), to: shop(t.to), sentValue: t.value, differenceValue: t.differenceValue },
      lines: t.items.map((l) => ({ name: called(l.name, l.variantName), nameBn: l.nameBn, unit: l.unit ?? '', quantity: arrived ? l.received ?? 0 : l.quantity, unitCost: l.unitCost, difference: null, short: arrived ? l.difference ?? 0 : null, sent: l.quantity })),
    };
  } else if (d.kind === 'supplier_return') {
    const r = await api<{ number: string; supplierName: string; amount: number; lines: { name: string; nameBn: string | null; variantName: string; unit: string | null; quantity: number; unitCost: number }[] }>(`/supplier-returns/${d.id}`, {
      method: 'PUT', timeoutMs: SEND_MS, body: { supplierId: d.supplier!.id, ...(d.reason.trim() ? { note: d.reason.trim().slice(0, 150) } : {}), lines: d.lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity })) },
    });
    sent = { id: d.id, kind: d.kind, at, number: r.number, party: r.supplierName, reason: d.reason.trim() || null, value: r.amount, lines: r.lines.map((l) => ({ name: called(l.name, l.variantName), nameBn: l.nameBn, unit: l.unit ?? '', quantity: l.quantity, unitCost: l.unitCost, difference: null, short: null })) };
  } else {
    const s = await api<StockDoc>(`/stock-documents/${d.id}`, { method: 'PUT', timeoutMs: SEND_MS, body: { type: d.kind, hold, ...(d.reason.trim() ? { reason: d.reason.trim() } : {}), lines: d.lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity, ...(d.kind === 'in' ? { unitCost: l.unitCost ?? 0, ...dated(l) } : {}) })) } });
    sent = { id: d.id, kind: d.kind, at, number: null, party: null, reason: d.reason.trim() || null, value: Math.abs(s.value), lines: s.items.map((l) => ({ name: called(l.name, l.variantName), nameBn: l.nameBn, unit: l.unit ?? '', quantity: l.quantity, unitCost: l.unitCost, difference: l.difference, short: null })) };
  }
  // only if it is still the same document: nobody started another while this one was on its way
  if (draft?.id === d.id) set(hold ? { ...draft, held: true } : null);
  return sent;
}

// Counts on hold at the backend, the newest first: started on this device or another.
export const heldCounts = async () => (await api<{ items: { id: string; lines: number; createdAt: string }[] }>('/stock-documents?type=stocktake&status=held&pageSize=20', { timeoutMs: 6000 })).items;

// A count on hold is taken up again: its lines as the backend has them.
export async function resume(id: string) {
  const doc = await api<StockDoc>(`/stock-documents/${id}`, { timeoutMs: 8000 });
  set({ ...fresh('stocktake'), id, held: true, lines: doc.items.map((l) => ({ variantId: l.variantId, name: called(l.name, l.variantName), nameBn: l.nameBn, unit: l.unit ?? '', decimals: byVariant(l.variantId)?.allowsDecimal ? 3 : 0, quantity: l.quantity, unitCost: null, batchNo: '', expiry: '' })) });
}

// What the thing cost last, to offer for goods coming in. Asked of the backend; no answer, no offer.
export async function offerCost(variantId: string) {
  const level = await api<{ avgCost: number }>(`/stock/${variantId}`, { timeoutMs: 4000 });
  const line = draft?.lines.find((l) => l.variantId === variantId);
  if (draft?.kind === 'in' && line && line.unitCost === null && level.avgCost > 0) change(variantId, { unitCost: level.avgCost });
}

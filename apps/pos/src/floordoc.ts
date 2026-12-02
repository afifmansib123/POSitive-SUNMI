import { api } from './api';
import { byVariant, type Found } from './catalogue';
import { db, meta } from './db';
import { uuid } from './terminal';

// A stock document being written on the shop floor (HH-002, HH-004, HH-008): goods coming in,
// goods leaving without a sale, or a count. One at a time.
//
// It is NOT one of the terminal's documents (terminal.ts, the queue): the requirements let stock
// documents wait for a connection (OFF-02), and the backend takes one only from a person it can
// ask about now (their PIN token). So it is written here, kept on the device while it is being
// written, and sent once, by the person, under an id made when it was started
// (PUT /stock-documents/:id): pressed twice, or sent again after a lost answer, it changes the
// stock once (chapter 8).
//
// What is being written is kept in `meta`, at every change: a count of two hundred lines must
// survive a flat battery and an app that was closed.

export type Kind = 'in' | 'out' | 'loss' | 'stocktake';
export interface Line {
  variantId: string; name: string; nameBn: string | null; unit: string; decimals: 0 | 3;
  quantity: number; // thousandths. A count: what was counted. Otherwise: how much comes or goes.
  unitCost: number | null; batchNo: string; expiry: string; // goods coming in only
}
export interface Draft { id: string; kind: Kind; reason: string; lines: Line[]; startedAt: string; held: boolean }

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

export const start = (kind: Kind) => set({ id: uuid(), kind, reason: '', lines: [], startedAt: new Date().toISOString(), held: false });
export const discard = () => set(null);
export const setReason = (reason: string) => { if (draft) set({ ...draft, reason }); };

// One scan adds what that code sells: one piece, or a pack's quantity. The line of the thing
// moves to the top, so the person sees what the last scan did. A weighed thing is added with
// nothing: its quantity is typed.
export function add(found: Found): Line | null {
  if (!draft) return null;
  const by = found.priceMethod === 'weight' ? 0 : found.quantity;
  const old = draft.lines.find((l) => l.variantId === found.variantId);
  const line: Line = old ? { ...old, quantity: old.quantity + by }
    : { variantId: found.variantId, name: `${found.name}${found.variantName && found.variantName !== found.name ? ` · ${found.variantName}` : ''}`, nameBn: found.nameBn, unit: found.unit, decimals: found.allowsDecimal ? 3 : 0, quantity: by, unitCost: null, batchNo: '', expiry: '' };
  set({ ...draft, lines: [line, ...draft.lines.filter((l) => l.variantId !== found.variantId)] });
  return line;
}
export function change(variantId: string, patch: Partial<Pick<Line, 'quantity' | 'unitCost' | 'batchNo' | 'expiry'>>) {
  if (draft) set({ ...draft, lines: draft.lines.map((l) => (l.variantId === variantId ? { ...l, ...patch } : l)) });
}
export const remove = (variantId: string) => { if (draft) set({ ...draft, lines: draft.lines.filter((l) => l.variantId !== variantId) }); };

// What the backend will also check (stock.dto.ts), said before sending.
export type Problem = 'no_lines' | 'reason' | 'quantity' | 'cost' | 'expiry';
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export function problems(d: Draft): Problem[] {
  const p = new Set<Problem>();
  if (!d.lines.length) p.add('no_lines');
  if ((d.kind === 'out' || d.kind === 'loss') && !d.reason.trim()) p.add('reason');
  for (const l of d.lines) {
    if (d.kind !== 'stocktake' && l.quantity <= 0) p.add('quantity');
    if (d.kind === 'in' && l.unitCost === null) p.add('cost');
    if (d.kind === 'in' && l.expiry.trim() && (!DAY.test(l.expiry.trim()) || Number.isNaN(Date.parse(l.expiry.trim())))) p.add('expiry');
  }
  return [...p];
}

export interface Stored { id: string; type: string; status: 'held' | 'submitted'; lines: number; value: number; items: { variantId: string; quantity: number; difference: number | null; name: string | null; nameBn: string | null; variantName: string | null; unit: string | null }[] }
const SEND_MS = 15_000;

// Sent as it stands. `hold`: a count that is not finished; the backend keeps it and changes
// nothing yet, and it can be taken up again here or on another device.
// Stored: the draft is gone (a count on hold stays, to be gone on with). Anything else throws,
// and the draft is still there to be sent again under the same id.
export async function send(hold = false): Promise<Stored> {
  const d = draft;
  if (!d) throw new Error('nothing is being written');
  const stored = await api<Stored>(`/stock-documents/${d.id}`, {
    method: 'PUT', timeoutMs: SEND_MS,
    body: {
      type: d.kind, hold, ...(d.reason.trim() ? { reason: d.reason.trim() } : {}),
      lines: d.lines.map((l) => ({
        variantId: l.variantId, quantity: l.quantity,
        ...(d.kind === 'in' ? { unitCost: l.unitCost ?? 0, ...(l.batchNo.trim() ? { batchNo: l.batchNo.trim() } : {}), ...(l.expiry.trim() ? { expiry: l.expiry.trim() } : {}) } : {}),
      })),
    },
  });
  // only if it is still the same document: nobody started another while this one was on its way
  if (draft?.id === d.id) set(hold ? { ...draft, held: true } : null);
  return stored;
}

// Counts on hold at the backend, the newest first: started on this device or another.
export const heldCounts = async () => (await api<{ items: { id: string; lines: number; createdAt: string }[] }>('/stock-documents?type=stocktake&status=held&pageSize=20', { timeoutMs: 6000 })).items;

// A count on hold is taken up again: its lines as the backend has them.
export async function resume(id: string) {
  const doc = await api<Stored>(`/stock-documents/${id}`, { timeoutMs: 8000 });
  set({
    id, kind: 'stocktake', reason: '', startedAt: new Date().toISOString(), held: true,
    lines: doc.items.map((l) => ({ variantId: l.variantId, name: `${l.name ?? '?'}${l.variantName && l.variantName !== l.name ? ` · ${l.variantName}` : ''}`, nameBn: l.nameBn, unit: l.unit ?? '', decimals: byVariant(l.variantId)?.allowsDecimal ? 3 : 0, quantity: l.quantity, unitCost: null, batchNo: '', expiry: '' })),
  });
}

// What the thing cost last, to offer for goods coming in. Asked of the backend; no answer, no offer.
export async function offerCost(variantId: string) {
  const level = await api<{ avgCost: number }>(`/stock/${variantId}`, { timeoutMs: 4000 });
  const line = draft?.lines.find((l) => l.variantId === variantId);
  if (draft?.kind === 'in' && line && line.unitCost === null && level.avgCost > 0) change(variantId, { unitCost: level.avgCost });
}

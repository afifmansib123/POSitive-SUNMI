import { api, ApiError } from './api';
import * as basket from './basket';
import { meta, one, rows } from './db';
import * as sender from './sender';
import { heldGone, holdSale } from './terminal';

// Parked sales (POS-059): "Park a sale with a name and bring it back. A held sale is kept on
// the terminal and copied to the backend when online, so the other terminal can retrieve it;
// the first terminal to retrieve it takes it."
//
// So there are two places a parked basket can be, and this file is where they meet:
//   here     in this terminal's own table. Parked and brought back with or without a connection.
//   there    at the backend, parked by the shop's other terminal. Needs a connection to see or take.
// The rule the screens never have to know: before a basket is brought back, the backend is
// asked "is it still mine to take?" whenever it can be asked.
export interface Held { id: string; name: string; lines: number; total: number; at: string; where: 'here' | string } // where: 'here', or the other terminal's code

type There = { id: string; name: string; lines: number; total: number; heldAt: string; terminalCode: string };
const mine = () => rows<{ id: string; name: string; lines: number; total: number; held_at: string }>('select id, name, lines, total, held_at from held where gone = 0 order by held_at');
export const heldHere = () => one<{ n: number }>('select count(*) as n from held where gone = 0')!.n;

// What can be brought back now. `asked`: the backend answered, so the other terminal's baskets
// are in the list; false: only this terminal's own.
export async function list(): Promise<{ held: Held[]; asked: boolean }> {
  const there = await api<There[]>('/held-sales', { timeoutMs: 3000 }).catch(() => null);
  if (there) {
    // One of ours that the backend has heard of and no longer lists was taken at the other terminal.
    const waiting = new Set(there.map((t) => t.id));
    for (const h of mine()) {
      const sent = one<{ state: string }>("select state from documents where id = ? and kind = 'hold'", [h.id])?.state === 'sent';
      if (sent && !waiting.has(h.id)) await heldGone(h.id, false);
    }
  }
  const here = mine();
  const ids = new Set(here.map((h) => h.id));
  return {
    held: [
      ...here.map((h): Held => ({ id: h.id, name: h.name, lines: h.lines, total: h.total, at: h.held_at, where: 'here' })),
      ...(there ?? []).filter((t) => !ids.has(t.id)).map((t): Held => ({ id: t.id, name: t.name, lines: t.lines, total: t.total, at: t.heldAt, where: t.terminalCode })),
    ],
    asked: there !== null,
  };
}

// Park what is in the basket. Stored here first, then the basket is emptied; the copy to the
// backend goes with the queue.
export async function hold(name: string) {
  const b = basket.get();
  if (!b.lines.length || !b.result) throw new Error('the basket is empty');
  const made = await holdSale(name.trim() || defaultName(), basket.parked(b), b.result.totals.total);
  basket.clear();
  sender.kick();
  return made;
}
// A basket nobody named is called by the time it was parked.
const defaultName = () => { const d = new Date(Date.now() + 6 * 3600000); return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`; };

export class Taken extends Error { constructor(public readonly terminal: string | null) { super('taken at the other terminal'); } }
export class NeedsConnection extends Error { constructor() { super('needs a connection'); } }

// Bring a parked basket back into the (empty) basket.
//   ours     ask the backend to mark it taken; with no answer, or if the backend has not even
//            heard of it yet, take it anyway and tell the backend through the queue. Only the
//            answer "the other terminal has it" stops us.
//   theirs   only on the backend's word.
// `missing`: items that could not be put back (no longer in this terminal's catalogue, or off sale).
export async function take(h: Pick<Held, 'id' | 'where'>): Promise<{ missing: number }> {
  if (basket.get().lines.length) throw new Error('finish or park the sale in the basket first');
  const say = () => api<{ basket: basket.Parked }>(`/held-sales/${h.id}/take`, { method: 'PUT', body: { employeeId: meta('employeeId'), takenAt: new Date().toISOString() }, timeoutMs: 3000 });
  if (h.where === 'here') {
    const row = one<{ body: string }>('select body from held where id = ? and gone = 0', [h.id]);
    if (!row) throw new Error('no longer here');
    let told = false;
    try { await say(); told = true; } catch (e) {
      if (e instanceof ApiError && e.error === 'HELD_SALE_TAKEN') { await heldGone(h.id, false); throw new Taken(null); }
    }
    await heldGone(h.id, !told);
    if (!told) sender.kick();
    return basket.unpark(JSON.parse(row.body) as basket.Parked);
  }
  try {
    return basket.unpark((await say()).basket);
  } catch (e) {
    if (e instanceof ApiError) { if (e.error === 'HELD_SALE_TAKEN') throw new Taken(null); throw e; }
    throw new NeedsConnection();
  }
}

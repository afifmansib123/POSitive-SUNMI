import type { CartLine, PricingResult } from '@positive/pricing';
import { byBarcode, priceLocally, type Found } from './catalogue';
import { one } from './db';
import type { Scan } from './hardware';

// The basket of the sale being made: the one piece of state the selling screen is built around.
//
// It lives outside React, as a small store with subscribe() and get(), for two reasons. A scan
// arrives from the device whether or not a screen is listening, and must land somewhere. And the
// same basket is shown in two places at once: the cashier's screen and the customer's.
//
// Every change prices the WHOLE basket again with the shared engine on the local catalogue.
// Nothing here knows about the network: there is none on this path (POS-023).
export interface Line { key: string; found: Found; packBarcodeId?: string; quantity: number }
export type Notice =
  | { kind: 'added'; name: string; nameBn?: string | null; code?: string; ms?: number }
  | { kind: 'not_found'; code: string }
  | { kind: 'off_sale'; name: string; nameBn?: string | null };
export interface Basket { lines: Line[]; result: PricingResult | null; notice: Notice | null }

let state: Basket = { lines: [], result: null, notice: null };
const listeners = new Set<() => void>();
let serial = 0;

const setting = <T>(key: string, fallback: T): T => { const r = one<{ value: string }>('select value from settings where key = ?', [key]); return r ? (JSON.parse(r.value) as T) : fallback; };
export const cartLines = (lines = state.lines): Omit<CartLine, 'id'>[] => lines.map((l) => ({ variantId: l.found.variantId, quantity: l.quantity, ...(l.packBarcodeId ? { packBarcodeId: l.packBarcodeId } : {}) }));

function set(lines: Line[], notice: Notice | null) {
  // The result's lines come back in the basket's order, one for one: a basket only ever holds
  // items that were found and on sale, so the engine leaves none out.
  const result = lines.length ? priceLocally({ at: new Date().toISOString(), lines: cartLines(lines).map((l, i) => ({ id: `L${i + 1}`, ...l })) }) : null;
  state = { lines, result, notice };
  listeners.forEach((l) => l());
}

// What a scan or a tap on a search result does: one more of this item.
export function add(found: Found, from?: { code: string; at: number }) {
  if (found.status !== 'on_sale') return set(state.lines, { kind: 'off_sale', name: found.name, nameBn: found.nameBn });
  // A pack barcode with its own price is its own line; otherwise the same item again raises the
  // quantity of its line, when the shop's setting says so.
  const pack = found.packPrice !== null ? found.barcodeId ?? undefined : undefined;
  const same = setting('selling.merge_identical_lines', true) ? state.lines.find((l) => l.found.variantId === found.variantId && l.packBarcodeId === pack) : undefined;
  const lines = same
    ? state.lines.map((l) => (l === same ? { ...l, quantity: l.quantity + found.quantity } : l))
    : [...state.lines, { key: `k${++serial}`, found, packBarcodeId: pack, quantity: found.quantity }];
  set(lines, null);
  // Set the notice after pricing, so `ms` is the time to the priced line (gate G1).
  state = { ...state, notice: { kind: 'added', name: found.name, nameBn: found.nameBn, code: from?.code, ms: from ? Date.now() - from.at : undefined } };
  listeners.forEach((l) => l());
}

// While the cashier is in the middle of something else (taking payment, counting the drawer) a
// scan must not change the basket under their hands: it is dropped, and the gun's beep is all
// that happened. The screen says when it is ready again.
let held = false;
export const hold = (on: boolean) => { held = on; };

// false: the scan was dropped because the till was busy.
export function scan(s: Scan): boolean {
  if (held) return false;
  const hit = byBarcode(s.code);
  if (!hit) set(state.lines, { kind: 'not_found', code: s.code });
  else add(hit, { code: s.code, at: s.at });
  return true;
}

// Quantity in thousandths. Zero or less removes the line.
export function setQuantity(key: string, quantity: number) {
  set(quantity > 0 ? state.lines.map((l) => (l.key === key ? { ...l, quantity } : l)) : state.lines.filter((l) => l.key !== key), null);
}
export const remove = (key: string) => setQuantity(key, 0);
export const clear = () => set([], null);
export const get = () => state;
export const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

import { parseInvoiceNo } from '@positive/documents';
import { checkDiscountLimits, type Cart, type CartLine, type Discount, type PricingResult } from '@positive/pricing';
import { byBarcode, priceLocally, type Found } from './catalogue';
import { one } from './db';
import type { Scan } from './hardware';
import * as staff from './staff';

// The basket of the sale being made: the one piece of state the selling screen is built around.
//
// It lives outside React, as a small store with subscribe() and get(), for two reasons. A scan
// arrives from the device whether or not a screen is listening, and must land somewhere. And the
// same basket is shown in two places at once: the cashier's screen and the customer's.
//
// Every change prices the WHOLE basket again with the shared engine on the local catalogue.
// Nothing here knows about the network: there is none on this path (POS-023).
export interface Line { key: string; found: Found; packBarcodeId?: string; quantity: number; discount?: Discount; manualPrice?: number }
export type Notice =
  | { kind: 'added'; name: string; nameBn?: string | null; code?: string; ms?: number }
  | { kind: 'not_found'; code: string }
  | { kind: 'invoice'; invoiceNo: string } // the code on a receipt was scanned: someone is bringing something back
  | { kind: 'off_sale'; name: string; nameBn?: string | null };
// What a cashier may not do alone, and a manager can allow for this one sale (chapter 5).
export type Lendable = 'DISCOUNT_OVER_LIMIT' | 'PRICE_CHANGE';
export interface Basket {
  lines: Line[];
  discount?: Discount; // on the whole order, given by the cashier
  result: PricingResult | null;
  notice: Notice | null;
  approvals: Partial<Record<Lendable, string>>; // permission -> the manager who allowed it
}

let state: Basket = { lines: [], result: null, notice: null, approvals: {} };
const listeners = new Set<() => void>();
let serial = 0;

const setting = <T>(key: string, fallback: T): T => { const r = one<{ value: string }>('select value from settings where key = ?', [key]); return r ? (JSON.parse(r.value) as T) : fallback; };

// The basket as the pricing engine and the backend know it. Line ids are L1, L2, ... in order.
export function cart(b: Pick<Basket, 'lines' | 'discount'> = state, at = new Date().toISOString()): Cart {
  const lines: CartLine[] = b.lines.map((l, i) => ({
    id: `L${i + 1}`, variantId: l.found.variantId, quantity: l.quantity,
    ...(l.packBarcodeId ? { packBarcodeId: l.packBarcodeId } : {}),
    ...(l.discount ? { discount: l.discount } : {}),
    ...(l.manualPrice !== undefined ? { manualPrice: l.manualPrice } : {}),
  }));
  return { at, lines, ...(b.discount ? { discount: b.discount } : {}) };
}
// What each line is called, by line id: it goes with the sale, so a reprint next month says the same.
export const names = (b: Pick<Basket, 'lines'> = state) => Object.fromEntries(b.lines.map((l, i) => [`L${i + 1}`, { name: l.found.name, nameBn: l.found.nameBn }]));

function set(next: Partial<Basket>, notice: Notice | null = null) {
  const merged = { ...state, ...next };
  // The result's lines come back in the basket's order, one for one: a basket only ever holds
  // items that were found and on sale, so the engine leaves none out.
  const result = merged.lines.length ? priceLocally(cart(merged)) : null;
  // An empty basket is a new sale: no discount and no manager's go-ahead carries over.
  state = merged.lines.length ? { ...merged, result, notice } : { lines: [], result: null, notice, approvals: {} };
  listeners.forEach((l) => l());
}

// What a scan or a tap on a search result does: one more of this item.
export function add(found: Found, from?: { code: string; at: number }) {
  if (found.status !== 'on_sale') return set({}, { kind: 'off_sale', name: found.name, nameBn: found.nameBn });
  // A pack barcode with its own price is its own line; so is a line the cashier has changed.
  // Otherwise the same item again raises the quantity of its line, when the shop's setting says so.
  const pack = found.packPrice !== null ? found.barcodeId ?? undefined : undefined;
  const same = setting('selling.merge_identical_lines', true)
    ? state.lines.find((l) => l.found.variantId === found.variantId && l.packBarcodeId === pack && !l.discount && l.manualPrice === undefined)
    : undefined;
  const lines = same
    ? state.lines.map((l) => (l === same ? { ...l, quantity: l.quantity + found.quantity } : l))
    : [...state.lines, { key: `k${++serial}`, found, packBarcodeId: pack, quantity: found.quantity }];
  set({ lines });
  // Set the notice after pricing, so `ms` is the time to the priced line (gate G1).
  state = { ...state, notice: { kind: 'added', name: found.name, nameBn: found.nameBn, code: from?.code, ms: from ? Date.now() - from.at : undefined } };
  listeners.forEach((l) => l());
}

// While the cashier is in the middle of something else (taking payment, counting the drawer) a
// scan must not change the basket under their hands: it is dropped, and the gun's beep is all
// that happened. The screen says when it is ready again.
// One exception: while the till is asking "which sale?", the code on a receipt is the answer, so
// that one kind of scan is let through. It never touches the basket.
let held = false;
let receiptsWelcome = false;
export const hold = (on: boolean, receipts = false) => { held = on; receiptsWelcome = on && receipts; };

// false: the scan was dropped because the till was busy.
export function scan(s: Scan): boolean {
  if (held) {
    if (!receiptsWelcome || !parseInvoiceNo(s.code.toUpperCase())) return false;
    set({}, { kind: 'invoice', invoiceNo: s.code.toUpperCase() });
    return true;
  }
  const hit = byBarcode(s.code);
  if (!hit && parseInvoiceNo(s.code.toUpperCase())) set({}, { kind: 'invoice', invoiceNo: s.code.toUpperCase() });
  else if (!hit) set({}, { kind: 'not_found', code: s.code });
  else add(hit, { code: s.code, at: s.at });
  return true;
}

const change = (key: string, with_: (l: Line) => Line) => set({ lines: state.lines.map((l) => (l.key === key ? with_(l) : l)) });
// Quantity in thousandths. Zero or less removes the line.
export function setQuantity(key: string, quantity: number) {
  if (quantity > 0) change(key, (l) => ({ ...l, quantity })); else set({ lines: state.lines.filter((l) => l.key !== key) });
}
export const remove = (key: string) => setQuantity(key, 0);
// A discount on one line, on the whole order, and a price typed at the till. null takes it off.
export const setLineDiscount = (key: string, discount: Discount | null) => change(key, ({ discount: _old, ...l }) => (discount && discount.value > 0 ? { ...l, discount } : l));
export const setLinePrice = (key: string, price: number | null) => change(key, ({ manualPrice: _old, ...l }) => (price !== null ? { ...l, manualPrice: price } : l));
export const setOrderDiscount = (discount: Discount | null) => { const { discount: _old, ...rest } = state; state = rest; set(discount && discount.value > 0 ? { discount } : {}); };
export const clear = () => set({ lines: [] });
// Price again without changing anything: after a sync brought new prices.
export const reprice = () => set({});

// ---------- what the person at the till may not do alone ----------
// The same two questions the backend asks when the sale arrives (SaleService.checkApprovals):
// is a discount above this person's limits, and was a price typed? Asked here with the same
// function and the limits the terminal holds for whoever is signed in.
export function needs(b: Basket = state): Lendable[] {
  const me = staff.session();
  if (!me || !b.result) return [];
  const wanted: Lendable[] = [];
  if (checkDiscountLimits(cart(b), b.result, me.limits).length) wanted.push('DISCOUNT_OVER_LIMIT');
  if (b.result.lines.some((l) => l.priceChanged)) wanted.push('PRICE_CHANGE');
  return wanted.filter((p) => !staff.can(p) && !b.approvals[p]);
}
export function allow(permission: Lendable, managerId: string) { state = { ...state, approvals: { ...state.approvals, [permission]: managerId } }; listeners.forEach((l) => l()); }
export const approvals = (b: Basket = state) => (Object.entries(b.approvals) as [Lendable, string][]).map(([permission, approvedBy]) => ({ permission, approvedBy }));

export const get = () => state;
export const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

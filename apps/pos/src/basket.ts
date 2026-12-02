import { isCustomerCode, parseInvoiceNo } from '@positive/documents';
import { checkDiscountLimits, type Cart, type CartLine, type Discount, type PricingResult } from '@positive/pricing';
import { byBarcode, byLabel, byVariant, priceLocally, type Found } from './catalogue';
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
// `open`: an item that is not in the catalogue (POS-033): the cashier typed its name and price.
// Such a line has no product behind it; `found` then only carries the name and price for the screens.
// `own`: never merged with another line of the same item (a weighed pack is its own line).
export interface OpenItem { name: string; price: number; vatItemId?: string }
export interface Buyer { name: string; bin: string }
// The customer the sale is made to (chapter 36). `creditBalance` is what the backend said when
// it was last asked: it is shown, and it limits what the payment box offers; the backend decides.
export interface Customer { id: string; code: string; name: string; phone: string; creditBalance: number }
export interface Line { key: string; found: Found; packBarcodeId?: string; quantity: number; discount?: Discount; manualPrice?: number; open?: OpenItem; own?: boolean }
export type Notice =
  | { kind: 'added'; name: string; nameBn?: string | null; code?: string; ms?: number }
  | { kind: 'not_found'; code: string }
  | { kind: 'weigh'; found: Found } // a weighed item was picked: it needs its weight before it is a line
  | { kind: 'label'; problem: 'check_digit' | 'unknown_item' | 'not_weighed' | 'no_weight'; code: string } // a scale label that cannot be read as an item and a weight
  | { kind: 'invoice'; invoiceNo: string } // the code on a receipt was scanned: someone is bringing something back
  | { kind: 'customer'; code: string } // a customer's card was scanned: the till asks the backend who it is
  | { kind: 'off_sale'; name: string; nameBn?: string | null };
// What a cashier may not do alone, and a manager can allow for this one sale (chapter 5).
export type Lendable = 'DISCOUNT_OVER_LIMIT' | 'PRICE_CHANGE';
export interface Basket {
  lines: Line[];
  discount?: Discount; // on the whole order, given by the cashier
  buyer?: Buyer; // printed on the invoice; required above the shop's threshold (TAX-04)
  customer?: Customer; // whom the sale is made to; may be set before anything is scanned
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
  const lines: CartLine[] = b.lines.map((l, i) => l.open ? { id: `L${i + 1}`, quantity: l.quantity, open: l.open } : ({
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
  // The customer stays while the basket is being filled: they may be named before the first scan.
  state = merged.lines.length ? { ...merged, result, notice } : { lines: [], result: null, notice, approvals: {}, ...(merged.customer ? { customer: merged.customer } : {}) };
  listeners.forEach((l) => l());
}

// What a scan or a tap on a search result does: one more of this item.
// `weighed`: the weight is known (typed, or read from a scale label): the line is that much.
export function add(found: Found, from?: { code: string; at: number }, weighed?: number) {
  if (found.status !== 'on_sale') return set({}, { kind: 'off_sale', name: found.name, nameBn: found.nameBn });
  // Sold by weight and not weighed yet: nothing is added. The screen asks for the weight (POS-030).
  if (found.priceMethod === 'weight' && weighed === undefined && found.packPrice === null) return set({}, { kind: 'weigh', found });
  if (weighed !== undefined) {
    if (weighed <= 0) return;
    set({ lines: [...state.lines, { key: `k${++serial}`, found, quantity: weighed, own: true }] });
    state = { ...state, notice: { kind: 'added', name: found.name, nameBn: found.nameBn, code: from?.code, ms: from ? Date.now() - from.at : undefined } };
    return listeners.forEach((l) => l());
  }
  // A pack barcode with its own price is its own line; so is a line the cashier has changed.
  // Otherwise the same item again raises the quantity of its line, when the shop's setting says so.
  const pack = found.packPrice !== null ? found.barcodeId ?? undefined : undefined;
  const same = setting('selling.merge_identical_lines', true)
    ? state.lines.find((l) => !l.open && !l.own && l.found.variantId === found.variantId && l.packBarcodeId === pack && !l.discount && l.manualPrice === undefined)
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
// The price check takes every scan while it is open (chapter 32): it looks, and adds nothing.
let taker: ((s: Scan) => void) | null = null;
export const take = (to: ((s: Scan) => void) | null) => { taker = to; };
export const hold = (on: boolean, receipts = false) => { held = on; receiptsWelcome = on && receipts; };

// false: the scan was dropped because the till was busy.
export function scan(s: Scan): boolean {
  if (taker) { taker(s); return true; }
  if (held) {
    if (!receiptsWelcome || !parseInvoiceNo(s.code.toUpperCase())) return false;
    set({}, { kind: 'invoice', invoiceNo: s.code.toUpperCase() });
    return true;
  }
  // A product's own barcode first; then a label from the scale; then the code on a receipt;
  // then a customer's card (C0000123: it can be none of the three before it).
  const hit = byBarcode(s.code);
  if (hit) { add(hit, { code: s.code, at: s.at }); return true; }
  const label = byLabel(s.code);
  if (label && 'found' in label) add(label.found, { code: s.code, at: s.at }, label.found.quantity);
  else if (label) set({}, { kind: 'label', problem: label.problem, code: s.code });
  else if (parseInvoiceNo(s.code.toUpperCase())) set({}, { kind: 'invoice', invoiceNo: s.code.toUpperCase() });
  else if (isCustomerCode(s.code.toUpperCase())) set({}, { kind: 'customer', code: s.code.toUpperCase() });
  else set({}, { kind: 'not_found', code: s.code });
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
// A finished or emptied sale takes its customer with it: the next one starts with nobody.
export const clear = () => { const { customer: _gone, ...rest } = state; state = rest; set({ lines: [] }); };

// An item that is not in the catalogue: a name, a price for one, and the VAT it carries
// (left out: the shop's regime decides, as the engine does for any item without one).
export function addOpen(item: OpenItem, quantity = 1000) {
  const found: Found = { barcodeId: null, variantId: '', productId: '', name: item.name, nameBn: null, variantName: '', price: item.price, quantity: 1000, packPrice: null, status: 'on_sale', unit: '', allowsDecimal: 0, priceMethod: 'piece', gramsPerUnit: null };
  set({ lines: [...state.lines, { key: `k${++serial}`, found, quantity, open: item, own: true }] }, { kind: 'added', name: item.name });
}

// ---------- the buyer ----------
// Name and BIN on the invoice: on request, and required when the invoice is above the shop's
// threshold (TAX-04). The backend asks the same question with the same setting when the sale arrives.
export const setBuyer = (buyer: Buyer | null) => { const { buyer: _old, ...rest } = state; state = buyer ? { ...rest, buyer } : rest; listeners.forEach((l) => l()); };
export const validBin = (bin: string) => /^\d{13}$/.test(bin);

// ---------- the customer ----------
// Who the sale is made to (POS-056). Looking a customer up is customers.ts, which needs the
// backend; the basket only holds who was found. null takes them off the sale.
export const setCustomer = (customer: Customer | null) => { const { customer: _old, ...rest } = state; state = customer ? { ...rest, customer } : rest; listeners.forEach((l) => l()); };
export function buyerRequired(b: Basket = state) {
  return Boolean(b.result) && b.result!.totals.total > setting('tax.buyer_details_threshold', 2_500_000) && !b.buyer;
}

// ---------- parking ----------
// What a parked basket is: what the cashier put in. No prices and no go-aheads: whoever brings
// it back prices it with the prices of that moment, and asks a manager again if it needs one.
// `customer` rides along for a payment in progress that the app must find again (chapter 22). A
// basket parked for later is stored without one (held.ts keeps the cart and the buyer).
export interface Parked { cart: Cart; buyer?: Buyer; customer?: Customer }
export const parked = (b: Basket = state): Parked => ({ cart: cart(b), ...(b.buyer ? { buyer: b.buyer } : {}), ...(b.customer ? { customer: b.customer } : {}) });
// Put a parked basket back. An item this terminal no longer has, or that is no longer on sale,
// is left out and counted: the cashier is told, the rest is sold.
export function unpark(p: Parked): { missing: number } {
  let missing = 0;
  const lines: Line[] = [];
  for (const l of p.cart.lines) {
    if (l.open) { lines.push({ key: `k${++serial}`, found: { barcodeId: null, variantId: '', productId: '', name: l.open.name, nameBn: null, variantName: '', price: l.open.price, quantity: 1000, packPrice: null, status: 'on_sale', unit: '', allowsDecimal: 0, priceMethod: 'piece', gramsPerUnit: null }, quantity: l.quantity, open: l.open, own: true }); continue; }
    const found = l.variantId ? byVariant(l.variantId, l.packBarcodeId) : undefined;
    if (!found || found.status !== 'on_sale') { missing++; continue; }
    lines.push({
      key: `k${++serial}`, found, quantity: l.quantity, ...(l.packBarcodeId && found.barcodeId ? { packBarcodeId: l.packBarcodeId } : {}),
      ...(l.discount ? { discount: l.discount } : {}), ...(l.manualPrice !== undefined ? { manualPrice: l.manualPrice } : {}), ...(found.priceMethod === 'weight' ? { own: true } : {}),
    });
  }
  state = { lines: [], result: null, notice: null, approvals: {} };
  set({ lines, ...(p.cart.discount ? { discount: p.cart.discount } : {}), ...(p.buyer ? { buyer: p.buyer } : {}), ...(p.customer ? { customer: p.customer } : {}) });
  return { missing };
}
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

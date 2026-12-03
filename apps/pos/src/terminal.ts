import { fiscalYearOf, formatCreditNoteNo, formatInvoiceNo } from '@positive/documents';
import { cashRounding, refundLine, refundTotals, verifyResult, type Cart, type CartLine, type RecordedLine } from '@positive/pricing';
import { api, ApiError } from './api';
import { priceLocally } from './catalogue';
import { db, meta, one, rows } from './db';
import { uuid } from './id';

// What the terminal MAKES. Section 10 of the requirements: "every sale is made on the terminal
// in the same way, and the connection only decides when the backend sees it."
// So there is no online way and offline way of making a sale. There is one way: write it here,
// completely, and let outbox.ts carry it to the backend whenever it can.

export { uuid };
const need = (key: string) => { const v = meta(key); if (!v) throw new Error(`not set up: ${key}. Sync once with a connection first.`); return v; };

// `sentAnswer`: the document is at the backend already (it was asked first, and stored it).
function store(kind: string, id: string, path: string, body: object, number: string | null, extra: [string, (string | number)[]][] = [], sentAnswer?: string) {
  // One transaction: the document and whatever must change with it (its number's counter).
  // After this returns, the document survives a kill, a reboot and a flat battery (OFF-04).
  const now = new Date().toISOString();
  return db.executeBatch([...extra, sentAnswer === undefined
    ? ['insert into documents (id, kind, path, body, number, made_at) values (?, ?, ?, ?, ?, ?)', [id, kind, path, JSON.stringify(body), number, now]]
    : ["insert into documents (id, kind, path, body, number, made_at, state, answer, sent_at) values (?, ?, ?, ?, ?, ?, 'sent', ?, ?)", [id, kind, path, JSON.stringify(body), number, now, sentAnswer, now]]]);
}

// What is kept of the backend's answer to a document. Nearly always its flags, as a list. When
// the answer says what the document did to a customer's store credit (chapter 36), that is kept
// too: a receipt and a credit note print the balance, and they print only what is stored.
type CreditAnswer = { used?: number; issued?: number; balanceAfter: number };
export const answerText = (a: { flags?: unknown[]; storeCredit?: CreditAnswer | null }) =>
  JSON.stringify(a.storeCredit ? { flags: a.flags ?? [], storeCredit: a.storeCredit } : a.flags ?? []);
// The balance the backend answered for a stored document; null when it has not answered (yet).
export function creditAnswer(documentId: string): CreditAnswer | null {
  const d = one<{ state: string; answer: string | null }>('select state, answer from documents where id = ?', [documentId]);
  if (!d || d.state !== 'sent' || !d.answer) return null;
  const a = JSON.parse(d.answer) as unknown;
  return a && !Array.isArray(a) && typeof a === 'object' && 'storeCredit' in a ? (a as { storeCredit: CreditAnswer }).storeCredit : null;
}

export async function openShift(openingFloat: number) {
  const id = uuid();
  await store('shift', id, `/shifts/${id}`, { employeeId: need('employeeId'), offline: true, openedAt: new Date().toISOString(), openingFloat }, null,
    [['insert or replace into meta (key, value) values (?, ?)', ['shiftId', id]]]);
  return id;
}

// `approvedBy`: the manager whose PIN the terminal checked, when the person at the till may not
// do this alone. It travels in the document; the backend checks that the manager may (chapter 5).
export async function closeShift(countedCash: number, approvedBy?: string) {
  const id = need('shiftId');
  await store('shift_close', uuid(), `/shifts/${id}/close`, { employeeId: need('employeeId'), offline: true, closedAt: new Date().toISOString(), countedCash, ...(approvedBy ? { approvals: [{ permission: 'SHIFT_CLOSE', approvedBy }] } : {}) }, null,
    [['delete from meta where key = ?', ['shiftId']], ['insert or replace into meta (key, value) values (?, ?)', ['lastShiftId', id]]]);
  return id;
}

// Cash that enters or leaves the drawer without a sale, and every opening of the drawer by hand.
//   in      cash put in (change brought from the bank)
//   out     cash taken out (a supplier paid from the till, a drop to the safe)
//   drawer  the drawer opened and nothing moved ("no sale"): amount 0
// Each is a document like a sale: stored here first, uploaded by the queue, with who and why.
export type MovementType = 'in' | 'out' | 'drawer';
export async function cashMovement(type: MovementType, amount: number, reason: string, approvedBy?: string) {
  if (type === 'drawer' ? amount !== 0 : !(Number.isSafeInteger(amount) && amount > 0)) throw new Error('cash in and cash out move an amount; opening the drawer moves none');
  if (!reason.trim()) throw new Error('say why');
  const shift = need('shiftId');
  const id = uuid();
  await store('cash_movement', id, `/shifts/${shift}/movements/${id}`, { employeeId: need('employeeId'), offline: true, at: new Date().toISOString(), type, amount, reason: reason.trim(), ...(approvedBy ? { approvals: [{ permission: 'OPEN_DRAWER', approvedBy }] } : {}) }, null);
  return id;
}

// What should be in the drawer now, from this terminal's own documents: the float, plus what
// cash sales put in (their amounts as cash rounding changed them), minus what cash refunds took
// out, plus cash in, minus cash out.
// The backend works out the same figure from what was uploaded (chapter 5); the two must agree.
// null when the shift was not opened on this terminal (adopted after a reinstall): its float
// and its earlier sales are not here.
export function expectedCash(shiftId = meta('shiftId')) {
  if (!shiftId) return null;
  const opened = one<{ body: string }>("select body from documents where kind = 'shift' and id = ?", [shiftId]);
  if (!opened) return null;
  const float = (JSON.parse(opened.body) as { openingFloat: number }).openingFloat;
  const cashIds = new Set(rows<{ id: string }>("select id from payment_methods where type = 'cash'").map((m) => m.id));
  let cashSales = 0, sales = 0, cashIn = 0, cashOut = 0, opens = 0, cashRefunds = 0, refunds = 0;
  // What was taken any other way, per method: not in the drawer, but the shift's slips and transfers are counted against it.
  const other = new Map<string, { payments: number; amount: number }>();
  for (const d of rows<{ kind: string; body: string; path: string }>("select kind, body, path from documents where kind in ('sale', 'cash_movement', 'refund') order by seq")) {
    const body = JSON.parse(d.body);
    if (d.kind === 'sale' && body.shiftId === shiftId) { sales++; for (const p of body.payments as { methodId?: string; amount: number; rounding?: number }[]) { if (!p.methodId) continue; if (cashIds.has(p.methodId)) cashSales += p.amount + (p.rounding ?? 0); else { const m = other.get(p.methodId) ?? { payments: 0, amount: 0 }; other.set(p.methodId, { payments: m.payments + 1, amount: m.amount + p.amount }); } } }
    // A refund belongs to the shift it was made in, whichever shift its sale was in.
    if (d.kind === 'refund' && body.shiftId === shiftId) { refunds++; for (const p of body.payments as { methodId?: string; amount: number; rounding?: number }[]) if (p.methodId && cashIds.has(p.methodId)) cashRefunds += p.amount + (p.rounding ?? 0); }
    if (d.kind === 'cash_movement' && d.path.startsWith(`/shifts/${shiftId}/`)) { if (body.type === 'in') cashIn += body.amount; else if (body.type === 'out') cashOut += body.amount; else opens++; }
  }
  const names = new Map(rows<{ id: string; name: string; nameBn: string | null }>('select id, name, name_bn as nameBn from payment_methods').map((m) => [m.id, m]));
  const others = [...other].map(([id, m]) => ({ name: names.get(id)?.name ?? 'Payment', nameBn: names.get(id)?.nameBn ?? null, ...m }));
  return { float, sales, cashSales, refunds, cashRefunds, cashIn, cashOut, drawerOpenedByHand: opens, expected: float + cashSales - cashRefunds + cashIn - cashOut, others };
}

// What the backend said no to while the customer was still at the till. Nothing was stored and
// no number was used: the cashier puts it right and pays again.
export class Refused extends Error {
  constructor(readonly error: string, message: string) { super(message); }
}

// One payment of a sale, as the payment box hands it over (chapter 22). `amount` is what it
// settles of the sale's total; for cash, `tendered` is what the customer handed over.
//   cash          rounded to the shop's smallest coin; the only one that gives change
//   record        the cashier writes down that it happened: a transfer, the shop's printed QR
//   card_manual   keyed on the bank's own terminal; the slip's approval code and last four digits
//   store_credit  the customer's own credit, held by the backend (chapter 36): no money moves
export type PaymentEntry =
  | { type: 'cash'; methodId: string; amount: number; tendered: number }
  | { type: 'record'; methodId: string; amount: number; reference?: string }
  | { type: 'card_manual'; methodId: string; amount: number; approvalCode: string; last4: string }
  | { type: 'store_credit'; methodId: string; amount: number };
// The customer a sale is made to (chapter 36), as the basket holds them.
export interface SaleCustomer { id: string; code: string; name: string; phone: string }

export interface SaleExtras {
  tendered?: number; // what the customer handed over; left out, the next whole hundred taka
  // How it is paid. Left out: all of it in cash, with `tendered`.
  payments?: PaymentEntry[];
  approvals?: { permission: string; approvedBy: string }[]; // a manager's go-ahead, checked on this terminal
  names?: Record<string, { name: string; nameBn?: string | null }>; // what each line is called on the receipt
  buyer?: { name: string; bin: string }; // on the invoice: on request, and required above the threshold (TAX-04)
  customer?: SaleCustomer; // whom the sale is made to; needed for a payment by store credit
  // Ask the backend first, when it can be asked: see below.
  ask?: { timeoutMs: number };
  // The second half of an exchange (chapter 20): the id this sale must have, because the credit
  // note was made out to it, and how much of the total that credit pays.
  id?: string;
  exchange?: { refundId: string; amount: number };
}

// A cash sale, from basket to stored document.
//
// With `ask`, the sale is first SHOWN to the backend as not yet paid (offline: false). The
// backend then refuses what it would only have flagged later: a price that changed since this
// terminal last synced, stock the shop's policy will not let go below zero. Three things can
// come back:
//   stored        the sale is at the backend already; it is written here as sent.
//   refused       nothing happened, here or there. Refused is thrown; the number stays free.
//   no answer     no connection, or not within the time a customer should wait. The sale is
//                 made as it always was: stored here as sold (offline: true), sent later.
// Whichever it is, the sale exists on this terminal before the drawer opens or anything prints.
//
// Store credit (chapter 36). The balance is the backend's, so a sale that spends it MUST be
// asked: without `ask` it is refused here, before a number is taken. The backend then takes the
// credit or refuses the sale (STORE_CREDIT_INSUFFICIENT), and its answer says what is left.
// One case remains: the question went out and no answer came back. The customer is at the till
// and the request may have arrived, so the rule is the rule of every sale: it is stored here as
// sold and sent later. If the first try did arrive, the later one is that same sale. If it did
// not, the backend stores it as a sale paid offline, takes the credit and flags it.
export async function makeCashSale(lines: Cart | Omit<CartLine, 'id'>[], extras: SaleExtras = {}) {
  const at = new Date();
  const cart: Cart = Array.isArray(lines) ? { at: at.toISOString(), lines: lines.map((l, i) => ({ id: `L${i + 1}`, ...l })) } : { ...lines, at: at.toISOString() };
  // 1. Price it, with the shared engine on the local catalogue ...
  const result = priceLocally(cart);
  // 2. ... and check our own work with the check the backend will apply (chapter 5, step 5.1).
  const issues = verifyResult(cart, result);
  if (issues.length || result.problems.length) throw new Error(`this basket cannot be sold: ${JSON.stringify(issues.length ? issues : result.problems)}`);

  const total = result.totals.total;
  const cash = one<{ id: string }>("select id from payment_methods where type = 'cash'")!.id;
  const unit = JSON.parse(one<{ value: string }>("select value from settings where key = 'payment.cash_rounding_unit'")!.value) as number;
  const credit = extras.exchange?.amount ?? 0; // paid by what was brought back
  if (credit > total) throw new Error('the exchange credit is more than the sale');
  const rest = total - credit; // what the payments must add up to, exactly
  const wholeDue = rest + cashRounding(rest, unit);
  const entries: PaymentEntry[] = extras.payments ?? (rest ? [{ type: 'cash', methodId: cash, amount: rest, tendered: extras.tendered ?? Math.ceil(wholeDue / 10000) * 10000 }] : []);
  if (entries.reduce((a, e) => a + e.amount, 0) !== rest) throw new Error('the payments do not add up to the amount to pay');
  if (entries.some((e) => e.amount <= 0)) throw new Error('a payment of nothing');
  if (entries.filter((e) => e.type === 'cash').length > 1) throw new Error('cash is taken once per sale');
  const fromCredit = entries.filter((e) => e.type === 'store_credit');
  if (fromCredit.length > 1) throw new Error('store credit is taken once per sale');
  if (fromCredit.length && !extras.customer) throw new Refused('STORE_CREDIT_NEEDS_CUSTOMER', 'store credit needs a customer on the sale');
  if (fromCredit.length && (!extras.ask || extras.exchange)) throw new Refused('PAYMENT_NEEDS_CONNECTION', 'store credit needs the backend to answer');
  // Only the cash part is rounded, and only cash gives change (chapter 6).
  let rounding = 0, due = 0, given = 0;
  const paid = entries.map((e) => {
    if (e.type === 'record') return { methodId: e.methodId, amount: e.amount, ...(e.reference ? { reference: e.reference } : {}) };
    if (e.type === 'card_manual') return { methodId: e.methodId, amount: e.amount, approvalCode: e.approvalCode, last4: e.last4 };
    if (e.type === 'store_credit') return { methodId: e.methodId, amount: e.amount };
    rounding = cashRounding(e.amount, unit);
    due = e.amount + rounding; // what the drawer must receive
    given = e.tendered;
    if (!Number.isSafeInteger(given) || given < due) throw new Error(`received ${given} is less than the ${due} to pay`);
    return { methodId: e.methodId, amount: e.amount, rounding, tendered: given, change: given - due };
  });

  // 3. Take the next invoice number. The counter is raised in the SAME transaction that stores
  //    the sale: a number is used exactly when a sale exists for it. Killed before: neither
  //    happened, the number is free. Killed after: both happened. There is no in-between, so
  //    no number is ever skipped or given twice (TAX-05).
  const fy = fiscalYearOf(at);
  const serial = (one<{ value: number }>("select value from counters where kind = 'invoice' and fiscal_year = ?", [fy])?.value ?? 0) + 1;
  const invoiceNo = formatInvoiceNo(need('shopCode'), need('terminalCode'), fy, serial);
  const id = extras.id ?? uuid();
  const body = (offline: boolean) => ({
    shiftId: need('shiftId'), employeeId: need('employeeId'), offline, invoiceNo, priceRev: Number(need('rev')), cart, result,
    payments: [
      ...(credit ? [{ exchangeRefundId: extras.exchange!.refundId, amount: credit }] : []),
      ...paid,
    ],
    ...(extras.approvals?.length ? { approvals: extras.approvals } : {}),
    ...(extras.names ? { names: extras.names } : {}),
    ...(extras.buyer ? { buyer: extras.buyer } : {}),
    // `customer` is for this terminal's own use (the receipt, a later return); the backend reads the id.
    ...(extras.customer ? { customerId: extras.customer.id, customer: extras.customer } : {}),
  });
  const counter: [string, (string | number)[]] = ["insert or replace into counters (kind, fiscal_year, value) values ('invoice', ?, ?)", [fy, serial]];

  let asked: 'stored' | 'no answer' | 'not asked' = 'not asked';
  if (extras.ask) {
    try {
      const answer = await api<{ flags?: unknown[]; storeCredit?: CreditAnswer | null }>(`/sales/${id}`, { method: 'PUT', body: body(false), timeoutMs: extras.ask.timeoutMs });
      await store('sale', id, `/sales/${id}`, body(false), invoiceNo, [counter], answerText(answer));
      asked = 'stored';
    } catch (e) {
      if (e instanceof ApiError) throw new Refused(e.error, e.message);
      asked = 'no answer'; // and it may yet have arrived: outbox.ts knows what to do when it did
    }
  }
  if (asked !== 'stored') await store('sale', id, `/sales/${id}`, body(true), invoiceNo, [counter]);
  const spent = fromCredit.reduce((a, e) => a + e.amount, 0);
  return { id, invoiceNo, total, rounding, due, tendered: given, change: given - due, asked, cash: due > 0 || given > 0, credit: spent ? { used: spent, balanceAfter: creditAnswer(id)?.balanceAfter ?? null } : null };
}

// ---------- a parked sale ----------
// Parking a basket (POS-059) makes two things in one transaction: the row this terminal brings
// it back from, with or without a connection, and the request that copies it to the backend so
// the shop's other terminal can see it. It is not a sale: no number is taken.
export async function holdSale(name: string, parked: { cart: Cart; buyer?: { name: string; bin: string } }, total: number) {
  const id = uuid();
  const heldAt = new Date().toISOString();
  const cart = { ...parked.cart, at: heldAt };
  await store('hold', id, `/held-sales/${id}`, { employeeId: need('employeeId'), name, heldAt, total, cart, ...(parked.buyer ? { buyer: parked.buyer } : {}) }, null,
    [['insert into held (id, name, body, lines, total, held_at) values (?, ?, ?, ?, ?, ?)', [id, name, JSON.stringify({ cart, ...(parked.buyer ? { buyer: parked.buyer } : {}) }), cart.lines.length, total, heldAt]]]);
  return { id, name, heldAt };
}
// A parked basket leaves this terminal's list: it was brought back here, or the backend said
// the other terminal has it. `tell`: the backend has not heard yet that we took it; the queue
// tells it, after the request that parked it.
export async function heldGone(id: string, tell: boolean) {
  const gone: [string, (string | number)[]] = ['update held set gone = 1 where id = ?', [id]];
  if (tell) await store('take', uuid(), `/held-sales/${id}/take`, { employeeId: need('employeeId'), takenAt: new Date().toISOString() }, null, [gone]);
  else await db.executeBatch([gone]);
}

// ---------- a payment given up ----------
// A sale was being paid in parts, money had been taken, and it was cancelled (chapter 22). No
// number was issued and nothing was sold; what is recorded is what the cashier took and says
// went back, why, and who allowed it. The backend keeps it in its audit log.
export async function abandonPayment(reason: string, total: number, taken: PaymentEntry[], approvedBy?: string) {
  const id = uuid();
  await store('abandon', id, `/sales/abandoned/${id}`, {
    employeeId: need('employeeId'), offline: true, at: new Date().toISOString(), reason: reason.trim(), total,
    payments: taken.map((e) => ({ methodId: e.methodId, amount: e.amount, ...(e.type === 'record' && e.reference ? { reference: e.reference } : {}), ...(e.type === 'card_manual' ? { approvalCode: e.approvalCode, last4: e.last4 } : {}) })),
    ...(approvedBy ? { approvals: [{ permission: 'VOID', approvedBy }] } : {}),
  }, null);
  return id;
}

// ---------- a refund ----------
// What the terminal knows of a sale it is taking goods back for: its own stored sale, or one the
// backend sent. Each line carries what the sale RECORDED and how much of it has come back already.
// `notHere`: a line of another shop's sale whose product this shop does not have: it cannot be taken back here.
export interface KnownLine extends RecordedLine { lineId: string; name: string; nameBn?: string | null; unit?: string | null; returned: number; notHere?: boolean }
// `payments`: how it was paid, so the money can go back the same way (an exchange credit is not listed).
// `customer`: whom it was sold to, if anyone: store credit can be given only to them.
// `otherShop`: the sale is another shop's of the same owner (POS-134); the backend said so.
export interface KnownSale { id: string; invoiceNo: string; at: string; pricesIncludeVat: boolean; total: number; lines: KnownLine[]; local: boolean; otherShop?: { id: string; code: string; name: string } | null; customer?: SaleCustomer | null; payments: { methodId: string; type: string; name: string; nameBn?: string | null; amount: number }[] }
export interface RefundPick { lineId: string; quantity: number }
export interface RefundInput {
  sale: KnownSale;
  picks: RefundPick[];
  stock: 'restock' | 'write_off'; // back on the shelf, or not fit to sell
  reason: string;
  approvedBy?: string; // the manager who allowed it, when the person at the till may not refund
  // Paid back another way than from the drawer: the method, and the reference of the transfer or reversal.
  payBy?: { methodId: string; reference: string };
  // Not paid out at all: given as store credit to the sale's customer, by this method of the shop (POS-132).
  asCredit?: { methodId: string };
  // An exchange: this much of the refund is not paid out but is a credit towards that new sale.
  exchange?: { saleId: string; credit: number };
}

// The amounts of a refund, from what the sale recorded (never priced again: requirements 6.4).
// The same function the backend checks them with: refundLine of packages/pricing.
export function refundAmounts(sale: KnownSale, picks: RefundPick[]) {
  const lines = picks.filter((p) => p.quantity > 0).map((p) => {
    const line = sale.lines.find((l) => l.lineId === p.lineId)!;
    return { lineId: p.lineId, quantity: p.quantity, name: line.name, nameBn: line.nameBn, unit: line.unit, amounts: refundLine(line, line.returned, p.quantity, sale.pricesIncludeVat) };
  });
  return { lines, totals: refundTotals(lines.map((l) => l.amounts)) };
}

// A credit note, from picked lines to stored document. Like a sale: its number is taken from
// this terminal's own sequence in the transaction that stores it, and it is sent later, after
// the sale it belongs to (the queue is in order of making).
export async function makeRefund(input: RefundInput) {
  const at = new Date();
  const { lines, totals } = refundAmounts(input.sale, input.picks);
  if (!lines.length) throw new Error('nothing was picked to return');
  if (!input.reason.trim()) throw new Error('say why');
  if (input.asCredit && !input.sale.customer) throw new Error('store credit needs a customer on the sale');
  const cash = one<{ id: string }>("select id from payment_methods where type = 'cash'")!.id;
  const unit = JSON.parse(one<{ value: string }>("select value from settings where key = 'payment.cash_rounding_unit'")!.value) as number;
  const credit = input.exchange?.credit ?? 0;
  if (credit > totals.total) throw new Error('the exchange credit is more than the refund');
  const inCash = totals.total - credit; // what leaves the drawer
  const rounding = cashRounding(inCash, unit);

  const fy = fiscalYearOf(at);
  const serial = (one<{ value: number }>("select value from counters where kind = 'credit_note' and fiscal_year = ?", [fy])?.value ?? 0) + 1;
  const creditNoteNo = formatCreditNoteNo(need('shopCode'), need('terminalCode'), fy, serial);
  const id = uuid();
  await store('refund', id, `/refunds/${id}`, {
    saleId: input.sale.id, shiftId: need('shiftId'), employeeId: need('employeeId'), offline: true,
    kind: input.exchange ? 'exchange' : 'refund', creditNoteNo, refundedAt: at.toISOString(), reason: input.reason.trim(),
    lines: lines.map((l) => ({ lineId: l.lineId, quantity: l.quantity, stock: input.stock, amounts: l.amounts })),
    totals: { amount: totals.amount, base: totals.base, sd: totals.sd, vat: totals.vat, total: totals.total },
    payments: [
      ...(credit ? [{ exchangeSaleId: input.exchange!.saleId, amount: credit }] : []),
      ...(inCash && input.asCredit ? [{ methodId: input.asCredit.methodId, amount: inCash, rounding: 0 }]
        : inCash && input.payBy ? [{ methodId: input.payBy.methodId, amount: inCash, rounding: 0, reference: input.payBy.reference }] : inCash ? [{ methodId: cash, amount: inCash, rounding }] : []),
    ],
    ...(input.approvedBy ? { approvals: [{ permission: 'REFUND', approvedBy: input.approvedBy }] } : {}),
    // For this terminal's own use (the printed credit note); the backend does not read them.
    ...(input.asCredit ? { customer: input.sale.customer } : {}),
    ...(input.sale.otherShop ? { soldAt: `${input.sale.otherShop.name} (${input.sale.otherShop.code})` } : {}),
    invoiceNo: input.sale.invoiceNo, names: Object.fromEntries(lines.map((l) => [l.lineId, { name: l.name, nameBn: l.nameBn ?? null, unit: l.unit ?? null }])),
  }, creditNoteNo, [["insert or replace into counters (kind, fiscal_year, value) values ('credit_note', ?, ?)", [fy, serial]]]);
  return { id, creditNoteNo, total: totals.total, credit, cashBack: input.payBy || input.asCredit ? 0 : inCash + rounding, rounding, paidBack: inCash, asCredit: input.asCredit ? inCash : 0 };
}

// The receipt. Printing comes in chapter 13; what matters already is the ORDER: the sale is
// stored first, printed after. A kill between the two leaves a stored sale marked "not printed",
// which the terminal finds when it starts again - never a printed receipt with no sale behind it.
export const markPrinted = (id: string) => db.executeSync('update documents set printed = 1 where id = ?', [id]);
// The station says this terminal's receipts print when asked for, not by themselves (chapter
// 29): the sale is marked so, and is then neither "printed" nor one of the receipts that
// failed and wait for paper. Printed later on request, it becomes 1 like any other.
export const markOnRequest = (id: string) => db.executeSync('update documents set printed = 2 where id = ? and printed = 0', [id]);
export const unprinted = () => one<{ n: number }>("select count(*) as n from documents where kind = 'sale' and printed = 0")!.n;

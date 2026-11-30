import { fiscalYearOf, formatInvoiceNo } from '@positive/documents';
import { cashRounding, verifyResult, type Cart, type CartLine } from '@positive/pricing';
import { api, ApiError } from './api';
import { priceLocally } from './catalogue';
import { db, meta, one, rows } from './db';

// What the terminal MAKES. Section 10 of the requirements: "every sale is made on the terminal
// in the same way, and the connection only decides when the backend sees it."
// So there is no online way and offline way of making a sale. There is one way: write it here,
// completely, and let outbox.ts carry it to the backend whenever it can.

const uuid = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
  const r = Math.floor(Math.random() * 16);
  return (c === 'x' ? r : (r % 4) + 8).toString(16);
});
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
// cash sales put in (their amounts as cash rounding changed them), plus cash in, minus cash out.
// The backend works out the same figure from what was uploaded (chapter 5); the two must agree.
// null when the shift was not opened on this terminal (adopted after a reinstall): its float
// and its earlier sales are not here.
export function expectedCash(shiftId = meta('shiftId')) {
  if (!shiftId) return null;
  const opened = one<{ body: string }>("select body from documents where kind = 'shift' and id = ?", [shiftId]);
  if (!opened) return null;
  const float = (JSON.parse(opened.body) as { openingFloat: number }).openingFloat;
  const cashIds = new Set(rows<{ id: string }>("select id from payment_methods where type = 'cash'").map((m) => m.id));
  let cashSales = 0, sales = 0, cashIn = 0, cashOut = 0, opens = 0;
  for (const d of rows<{ kind: string; body: string; path: string }>("select kind, body, path from documents where kind in ('sale', 'cash_movement') order by seq")) {
    const body = JSON.parse(d.body);
    if (d.kind === 'sale' && body.shiftId === shiftId) { sales++; for (const p of body.payments as { methodId: string; amount: number; rounding?: number }[]) if (cashIds.has(p.methodId)) cashSales += p.amount + (p.rounding ?? 0); }
    if (d.kind === 'cash_movement' && d.path.startsWith(`/shifts/${shiftId}/`)) { if (body.type === 'in') cashIn += body.amount; else if (body.type === 'out') cashOut += body.amount; else opens++; }
  }
  return { float, sales, cashSales, cashIn, cashOut, drawerOpenedByHand: opens, expected: float + cashSales + cashIn - cashOut };
}

// What the backend said no to while the customer was still at the till. Nothing was stored and
// no number was used: the cashier puts it right and pays again.
export class Refused extends Error {
  constructor(readonly error: string, message: string) { super(message); }
}

export interface SaleExtras {
  tendered?: number; // what the customer handed over; left out, the next whole hundred taka
  approvals?: { permission: string; approvedBy: string }[]; // a manager's go-ahead, checked on this terminal
  names?: Record<string, { name: string; nameBn?: string | null }>; // what each line is called on the receipt
  // Ask the backend first, when it can be asked: see below.
  ask?: { timeoutMs: number };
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
  const rounding = cashRounding(total, unit);
  const due = total + rounding; // what the drawer must receive
  const given = extras.tendered ?? Math.ceil(due / 10000) * 10000;
  if (!Number.isSafeInteger(given) || given < due) throw new Error(`received ${given} is less than the ${due} to pay`);

  // 3. Take the next invoice number. The counter is raised in the SAME transaction that stores
  //    the sale: a number is used exactly when a sale exists for it. Killed before: neither
  //    happened, the number is free. Killed after: both happened. There is no in-between, so
  //    no number is ever skipped or given twice (TAX-05).
  const fy = fiscalYearOf(at);
  const serial = (one<{ value: number }>("select value from counters where kind = 'invoice' and fiscal_year = ?", [fy])?.value ?? 0) + 1;
  const invoiceNo = formatInvoiceNo(need('shopCode'), need('terminalCode'), fy, serial);
  const id = uuid();
  const body = (offline: boolean) => ({
    shiftId: need('shiftId'), employeeId: need('employeeId'), offline, invoiceNo, priceRev: Number(need('rev')), cart, result,
    payments: total ? [{ methodId: cash, amount: total, rounding, tendered: given, change: given - due }] : [],
    ...(extras.approvals?.length ? { approvals: extras.approvals } : {}),
    ...(extras.names ? { names: extras.names } : {}),
  });
  const counter: [string, (string | number)[]] = ["insert or replace into counters (kind, fiscal_year, value) values ('invoice', ?, ?)", [fy, serial]];

  let asked: 'stored' | 'no answer' | 'not asked' = 'not asked';
  if (extras.ask) {
    try {
      const answer = await api<{ flags?: unknown[] }>(`/sales/${id}`, { method: 'PUT', body: body(false), timeoutMs: extras.ask.timeoutMs });
      await store('sale', id, `/sales/${id}`, body(false), invoiceNo, [counter], JSON.stringify(answer.flags ?? []));
      asked = 'stored';
    } catch (e) {
      if (e instanceof ApiError) throw new Refused(e.error, e.message);
      asked = 'no answer'; // and it may yet have arrived: outbox.ts knows what to do when it did
    }
  }
  if (asked !== 'stored') await store('sale', id, `/sales/${id}`, body(true), invoiceNo, [counter]);
  return { id, invoiceNo, total, rounding, due, tendered: given, change: given - due, asked };
}

// The receipt. Printing comes in chapter 13; what matters already is the ORDER: the sale is
// stored first, printed after. A kill between the two leaves a stored sale marked "not printed",
// which the terminal finds when it starts again - never a printed receipt with no sale behind it.
export const markPrinted = (id: string) => db.executeSync('update documents set printed = 1 where id = ?', [id]);
export const unprinted = () => one<{ n: number }>("select count(*) as n from documents where kind = 'sale' and printed = 0")!.n;

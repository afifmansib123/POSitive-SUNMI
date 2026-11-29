import { fiscalYearOf, formatInvoiceNo } from '@positive/documents';
import { cashRounding, verifyResult, type CartLine } from '@positive/pricing';
import { priceLocally } from './catalogue';
import { db, meta, one } from './db';

// What the terminal MAKES. Section 10 of the requirements: "every sale is made on the terminal
// in the same way, and the connection only decides when the backend sees it."
// So there is no online way and offline way of making a sale. There is one way: write it here,
// completely, and let outbox.ts carry it to the backend whenever it can.

const uuid = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
  const r = Math.floor(Math.random() * 16);
  return (c === 'x' ? r : (r % 4) + 8).toString(16);
});
const need = (key: string) => { const v = meta(key); if (!v) throw new Error(`not set up: ${key}. Sync once with a connection first.`); return v; };

function store(kind: string, id: string, path: string, body: object, number: string | null, extra: [string, (string | number)[]][] = []) {
  // One transaction: the document and whatever must change with it (its number's counter).
  // After this returns, the document survives a kill, a reboot and a flat battery (OFF-04).
  return db.executeBatch([...extra, ['insert into documents (id, kind, path, body, number, made_at) values (?, ?, ?, ?, ?, ?)', [id, kind, path, JSON.stringify(body), number, new Date().toISOString()]]]);
}

export async function openShift(openingFloat: number) {
  const id = uuid();
  await store('shift', id, `/shifts/${id}`, { employeeId: need('employeeId'), offline: true, openedAt: new Date().toISOString(), openingFloat }, null,
    [['insert or replace into meta (key, value) values (?, ?)', ['shiftId', id]]]);
  return id;
}

export async function closeShift(countedCash: number) {
  const id = need('shiftId');
  await store('shift_close', uuid(), `/shifts/${id}/close`, { employeeId: need('employeeId'), offline: true, closedAt: new Date().toISOString(), countedCash }, null,
    [['delete from meta where key = ?', ['shiftId']]]);
}

// A cash sale, from basket to stored document. Returns its invoice number.
export async function makeCashSale(lines: Omit<CartLine, 'id'>[]) {
  const at = new Date();
  const cart = { at: at.toISOString(), lines: lines.map((l, i) => ({ id: `L${i + 1}`, ...l })) };
  // 1. Price it, with the shared engine on the local catalogue ...
  const result = priceLocally(cart);
  // 2. ... and check our own work with the check the backend will apply (chapter 5, step 5.1).
  const issues = verifyResult(cart, result);
  if (issues.length || result.problems.length) throw new Error(`this basket cannot be sold: ${JSON.stringify(issues.length ? issues : result.problems)}`);

  const total = result.totals.total;
  const cash = one<{ id: string }>("select id from payment_methods where type = 'cash'")!.id;
  const unit = JSON.parse(one<{ value: string }>("select value from settings where key = 'payment.cash_rounding_unit'")!.value) as number;
  const rounding = cashRounding(total, unit);
  const tendered = Math.ceil((total + rounding) / 10000) * 10000;

  // 3. Take the next invoice number. The counter is raised in the SAME transaction that stores
  //    the sale: a number is used exactly when a sale exists for it. Killed before: neither
  //    happened, the number is free. Killed after: both happened. There is no in-between, so
  //    no number is ever skipped or given twice (TAX-05).
  const fy = fiscalYearOf(at);
  const serial = (one<{ value: number }>("select value from counters where kind = 'invoice' and fiscal_year = ?", [fy])?.value ?? 0) + 1;
  const invoiceNo = formatInvoiceNo(need('shopCode'), need('terminalCode'), fy, serial);
  const id = uuid();
  await store('sale', id, `/sales/${id}`, {
    shiftId: need('shiftId'), employeeId: need('employeeId'), offline: true, invoiceNo, priceRev: Number(need('rev')), cart, result,
    payments: total ? [{ methodId: cash, amount: total, rounding, tendered, change: tendered - (total + rounding) }] : [],
  }, invoiceNo, [["insert or replace into counters (kind, fiscal_year, value) values ('invoice', ?, ?)", [fy, serial]]]);
  return { id, invoiceNo, total };
}

// The receipt. Printing comes in chapter 13; what matters already is the ORDER: the sale is
// stored first, printed after. A kill between the two leaves a stored sale marked "not printed",
// which the terminal finds when it starts again - never a printed receipt with no sale behind it.
export const markPrinted = (id: string) => db.executeSync('update documents set printed = 1 where id = ?', [id]);
export const unprinted = () => one<{ n: number }>("select count(*) as n from documents where kind = 'sale' and printed = 0")!.n;

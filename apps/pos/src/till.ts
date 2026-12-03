import { cashRounding } from '@positive/pricing';
import { formatMoney, formatQuantity, shiftReceipt, type Receipt, type ReceiptOptions } from '@positive/documents';
import { api, hasEmployeeToken } from './api';
import * as basket from './basket';
import { meta, one, rows } from './db';
import { clearCustomer, openDrawer, print, printerInfo, showCustomer, type PrintResult } from './hardware';
import { rules } from './paper';
import * as sender from './sender';
import { receiptOf, receiptOptions } from './receipt';
import { clearPending } from './payment';
import { abandonPayment, cashMovement, closeShift, expectedCash, makeCashSale, markOnRequest, markPrinted, openShift, type MovementType, type PaymentEntry } from './terminal';

// What the till DOES, without a pixel: the selling screen (src/ui) only calls these and shows
// what they return. Each is the order of things fixed in chapters 12 to 15:
//   a sale        stored and numbered -> drawer -> receipt -> marked printed
//   a movement    recorded -> drawer
//   a shift       float; then a count, a close and a report
// The upload is tried after each and never waited for: no connection changes nothing here.
const options = (): Pick<ReceiptOptions, 'numerals' | 'grouping'> => { const o = receiptOptions(80); return { numerals: o.numerals, grouping: o.grouping }; };
export const money = (poisha: number) => formatMoney(poisha, options());
export const quantity = (thousandths: number) => formatQuantity(thousandths, options());
const send = sender.kick;

const requestTimeoutMs = () => JSON.parse(one<{ value: string }>("select value from settings where key = 'selling.request_timeout_seconds'")?.value ?? '5') * 1000;

export const shiftOpen = () => Boolean(meta('shiftId'));
export const cashier = () => meta('employeeName') ?? '';
export const shopName = () => (JSON.parse(meta('shop') ?? '{}') as { name?: string }).name ?? meta('shopCode') ?? '';

// What the customer must hand over in cash for this total: the total as cash rounding changes it.
export function cashDue(total: number) {
  const unit = JSON.parse(one<{ value: string }>("select value from settings where key = 'payment.cash_rounding_unit'")?.value ?? '100') as number;
  return total + cashRounding(total, unit);
}

// ---------- the customer's screen ----------
export async function mirror(b = basket.get()) {
  if (!b.lines.length || !b.result) return void (await clearCustomer());
  await showCustomer({
    title: 'আপনার কেনাকাটা · Your purchase',
    rows: b.lines.map((l, i) => ({ left: `${quantity(l.quantity)} x ${l.found.nameBn ? `${l.found.nameBn} · ` : ''}${l.found.name}`, right: money(b.result!.lines[i]?.total ?? 0) })),
    totalLabel: 'সর্বমোট · Total', total: `৳ ${money(cashDue(b.result.totals.total))}`,
  });
}

// Can this sale be shown to the backend before it is made? Only then may it spend store credit.
// It needs someone the backend knows to be at the till (a PIN token, which is only there when
// the backend answered at sign-in), and no manager's go-ahead given at this terminal: such a
// sale is not asked about.
export const canAsk = (b = basket.get()) => hasEmployeeToken() && !basket.approvals(b).length;

// ---------- a sale ----------
// `cash`: some of it was cash (the drawer opened, there may be change).
// `credit`: store credit was spent: how much, and what the backend said is left (null: it has not answered).
// `onRequest`: by the station's rule the receipt was not printed by itself; it prints when asked for.
export interface Paid { id: string; invoiceNo: string; total: number; due: number; tendered: number; change: number; cash: boolean; drawer: boolean; printed: boolean; onRequest?: boolean; why?: string; asked: 'stored' | 'no answer' | 'not asked'; credit: { used: number; balanceAfter: number | null } | null }
export const payCash = (tendered: number) => pay(tendered);
// `how`: the payments from the payment box, or a number: all of it in cash, this much handed over.
export async function pay(how: PaymentEntry[] | number): Promise<Paid> {
  const t0 = Date.now();
  if (!basket.get().lines.length) throw new Error('the basket is empty');
  // Stored and numbered: from here on the sale exists. When the backend can be asked first, it
  // is; a no from it comes out of here as Refused, with the basket untouched.
  // A sale that carries a manager's go-ahead is not asked about: online the backend wants a
  // one-time authorisation made at that moment, and the go-ahead was given at this terminal.
  const b = basket.get();
  const ask = canAsk(b) ? { timeoutMs: requestTimeoutMs() } : undefined;
  if (basket.buyerRequired(b)) throw new Error('this invoice needs the buyer\'s name and BIN');
  const sale = await makeCashSale(basket.cart(b), { approvals: basket.approvals(b), names: basket.names(b), buyer: b.buyer, customer: b.customer ? { id: b.customer.id, code: b.customer.code, name: b.customer.name, phone: b.customer.phone } : undefined, ask, ...(typeof how === 'number' ? { tendered: how } : { payments: how }) });
  clearPending(); // the money that was being held is a sale now
  basket.clear();
  // The drawer opens when cash is part of it, at once: the customer is holding it out.
  const drawer = sale.cash ? await openDrawer() : { ok: false };
  showCustomer(sale.cash
    ? { title: 'ধন্যবাদ · Thank you', payment: true, rows: [{ left: 'গৃহীত · Received', right: money(sale.tendered) }], totalLabel: 'ফেরত · Change', total: `৳ ${money(sale.change)}` }
    : { title: 'ধন্যবাদ · Thank you', payment: true, rows: [], totalLabel: 'পরিশোধিত · Paid', total: `৳ ${money(sale.total)}` }).catch(() => {});
  const printed = await printSaleByRule(sale.id);
  send();
  // One line for the record: how long the customer waited for the answer and for the paper (OFF-16).
  console.log(`POSITIVE_PAID ${JSON.stringify({ invoiceNo: sale.invoiceNo, asked: sale.asked, ...(sale.credit ? { credit: sale.credit } : {}), receiptStartedMs: printed.startedAt ? printed.startedAt - t0 : null, printed: printed.ok, tries: printed.tries })}`);
  return { id: sale.id, invoiceNo: sale.invoiceNo, total: sale.total, due: sale.due, tendered: sale.tendered, change: sale.change, cash: sale.cash, drawer: drawer.ok, printed: printed.ok, onRequest: printed.onRequest, why: printed.why, asked: sale.asked, credit: sale.credit };
}

// Print a stored sale. Marked printed only when the printer said the paper is out; printed
// before, it carries the reprint mark.
// `tries`: at a sale the print is tried again by itself (section 7.3: "a failed job is retried
// twice"), because a cover not quite shut or a printer still warming up needs no person. After
// that the receipt waits in the list of receipts not printed, and the sale is long complete.
// `copies`: how many of it (the station's rule at a sale; one when a person asks for it). The
// first copy is the receipt: it decides "printed", and the tries are for it. A further copy
// that fails is not tried again and changes nothing: the customer has their paper.
const PRINT_TRIES = 3;
export async function printSale(id: string, tries = 1, copies = 1): Promise<PrintResult & { tries: number; startedAt?: number; copies?: number }> {
  const already = one<{ printed: number }>('select printed from documents where id = ?', [id])?.printed === 1;
  const receipt = await receiptOf(id, already);
  let r: PrintResult = { ok: false };
  for (let n = 1; n <= tries; n++) {
    const asked = Date.now();
    r = await print(receipt);
    if (r.ok) { markPrinted(id); return { ...r, tries: n, startedAt: asked + (r.sentMs ?? 0), copies: 1 + await moreCopies(receipt, copies - 1) }; } // when the printer had the picture: printing starts
    if (n < tries) await new Promise<void>((ok) => setTimeout(ok, 1200));
  }
  return { ...r, tries };
}
// Further copies of a paper whose first is out. Answers how many came.
export async function moreCopies(receipt: Receipt, more: number) {
  let came = 0;
  for (let n = 0; n < more; n++) { if (!(await print(receipt)).ok) break; came++; }
  return came;
}
// The receipt of a sale just made, by the rule of this terminal's station (chapter 29): by
// itself and in so many copies, or not until someone asks. In the second case nothing is
// tried and nothing has failed: the sale is marked so and does not join the receipts that
// wait for paper.
export async function printSaleByRule(id: string): Promise<PrintResult & { tries: number; startedAt?: number; copies?: number; onRequest?: boolean }> {
  const rule = rules().sale;
  if (rule.auto) return printSale(id, PRINT_TRIES, rule.copies);
  markOnRequest(id);
  return { ok: false, tries: 0, onRequest: true };
}
// The receipts still to print (AC-12: the printer ran out during a sale; the receipt prints after paper is loaded).
export const notPrinted = () => rows<{ id: string; number: string; made_at: string }>("select id, number, made_at from documents where kind = 'sale' and printed = 0 order by seq");
export const lastSale = () => one<{ id: string; number: string; printed: number }>("select id, number, printed from documents where kind = 'sale' order by seq desc limit 1");

// A sale that was being paid in parts is cancelled after money was taken: recorded, with the
// reason and who allowed it. The basket stays as it was; what was taken is the cashier's to hand back.
export async function abandon(reason: string, total: number, taken: PaymentEntry[], approvedBy?: string) {
  await abandonPayment(reason, total, taken, approvedBy);
  clearPending();
  send();
}

// ---------- the drawer without a sale ----------
export async function moveCash(type: MovementType, amount: number, reason: string, approvedBy?: string) {
  await cashMovement(type, amount, reason, approvedBy); // recorded ...
  const drawer = await openDrawer(); //         ... then opened
  send();
  return drawer;
}

// ---------- the shift ----------
export async function startShift(float: number) { const id = await openShift(float); send(); return id; }

// `noPaper`: by the station's rule a shift's end prints nothing here.
export interface Closed { id: string; counted: number; expected: number | null; difference: number | null; printed: boolean; noPaper?: boolean; why?: string }
// The cashier counts the drawer and types the figure WITHOUT being shown what is expected; only
// then is the shift closed and the difference shown and printed.
// A shift this terminal did not open (the app was installed again, the device was replaced):
// its own documents hold neither the float nor the sales made before. The backend has them
// (ShiftService.summary works out the same figures as expectedCash, chapter 5), so it is asked,
// once, when the shift is closed. Only when nothing of this terminal is still waiting to be
// sent: otherwise the backend's sum would miss it. No answer, and the report says what it
// knows: the count.
type Figures = Omit<NonNullable<ReturnType<typeof expectedCash>>, 'drawerOpenedByHand'> & { drawerOpenedByHand: number | null };
async function figuresAtBackend(id: string): Promise<{ figures: Figures; openedAt: string } | null> {
  if (one<{ n: number }>("select count(*) as n from documents where state = 'pending'")!.n) return null;
  const s = await api<{ openedAt: string; openingFloat: number; sales: number; cashSales: number; cashRefunds: number; cashIn: number; cashOut: number; expectedCash: number; byMethod: { method: string; name: string; payments: number; gross: number }[] }>(`/shifts/${id}`, { timeoutMs: 4000 });
  return {
    openedAt: s.openedAt,
    figures: {
      float: s.openingFloat, sales: s.sales, cashSales: s.cashSales, refunds: 0, cashRefunds: s.cashRefunds, cashIn: s.cashIn, cashOut: s.cashOut, drawerOpenedByHand: null, expected: s.expectedCash,
      others: s.byMethod.filter((m) => m.method !== 'cash').map((m) => ({ name: m.name, nameBn: null, payments: m.payments, amount: m.gross })),
    },
  };
}

export async function endShift(counted: number, approvedBy?: string): Promise<Closed> {
  const shiftId = meta('shiftId') ?? '';
  const known = expectedCash();
  const asked = known ? null : await figuresAtBackend(shiftId).catch(() => null);
  const mine: Figures | null = known ?? asked?.figures ?? null;
  const opened = one<{ made_at: string }>("select made_at from documents where kind = 'shift' and id = ?", [shiftId]) ?? (asked ? { made_at: asked.openedAt } : undefined);
  const id = await closeShift(counted, approvedBy);
  await clearCustomer();
  const copies = rules().shift.copies;
  const paper = (await printerInfo()).paper ?? 80;
  const report = shiftReceipt({
    shop: JSON.parse(meta('shop') ?? '{}'), terminal: meta('terminalCode') ?? '', cashier: cashier(), openedAt: opened?.made_at ?? null, closedAt: new Date().toISOString(),
    float: mine?.float ?? null, sales: mine?.sales ?? null, cashSales: mine?.cashSales ?? null, cashRefunds: mine?.cashRefunds ?? null, cashIn: mine?.cashIn ?? null, cashOut: mine?.cashOut ?? null,
    drawerOpenedByHand: mine?.drawerOpenedByHand ?? null, expected: mine?.expected ?? null, counted, others: mine?.others ?? [],
  }, receiptOptions(paper, 'shift'));
  const printed = copies ? await print(report) : { ok: false };
  if (printed.ok) await moreCopies(report, copies - 1);
  send();
  return { id, counted, expected: mine?.expected ?? null, difference: mine ? counted - mine.expected : null, printed: printed.ok, noPaper: copies === 0, why: printed.why };
}

// What the backend makes of a shift, for comparing with the terminal's own sum (chapter 15).
export const shiftAtBackend = (id: string) => api<{ openingFloat: number; sales: number; cashSales: number; cashIn: number; cashOut: number; expectedCash: number; countedCash: number; difference: number }>(`/shifts/${id}`);

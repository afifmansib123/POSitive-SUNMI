import { creditNoteReceipt } from '@positive/documents';
import type { Cart, PricingResult } from '@positive/pricing';
import { api, ApiError } from './api';
import * as basket from './basket';
import { meta, one, rows } from './db';
import { openDrawer, print, printerInfo } from './hardware';
import { receiptOptions } from './receipt';
import * as sender from './sender';
import { rules } from './paper';
import { cashDue, cashier, moreCopies, printSaleByRule } from './till';
import { creditAnswer, makeCashSale, makeRefund, refundAmounts, type KnownLine, type KnownSale, type PaymentEntry, type RefundPick, type SaleCustomer } from './terminal';

// Goods coming back: finding the sale, giving the money back, or swapping for something else.
//
// A sale made on this terminal is here whether or not it has been sent, so it can be refunded
// with no connection (requirements 6.4: "only on the terminal that made it, because only that
// terminal holds it"). A sale made anywhere else is found at the backend, which needs a connection.
const uuid = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => { const r = Math.floor(Math.random() * 16); return (c === 'x' ? r : (r % 4) + 8).toString(16); });

interface SaleBody { invoiceNo: string; cart: Cart; result: PricingResult; names?: Record<string, { name: string; nameBn?: string | null }>; payments?: { methodId?: string; amount: number }[]; customer?: SaleCustomer }
interface RefundBody { saleId: string; lines: { lineId: string; quantity: number }[] }

// The sales this terminal holds, newest first: for picking one without its receipt.
export const recentSales = (limit = 30) =>
  rows<{ id: string; number: string; made_at: string; body: string }>("select id, number, made_at, body from documents where kind = 'sale' order by seq desc limit ?", [limit])
    .map((d) => ({ id: d.id, invoiceNo: d.number, at: d.made_at, total: (JSON.parse(d.body) as SaleBody).result.totals.total }));

// How much of each line this terminal has already taken back (its own credit notes, sent or not).
function returnedHere(saleId: string) {
  const back = new Map<string, number>();
  for (const d of rows<{ body: string }>("select body from documents where kind = 'refund'")) {
    const r = JSON.parse(d.body) as RefundBody;
    if (r.saleId === saleId) for (const l of r.lines) back.set(l.lineId, (back.get(l.lineId) ?? 0) + l.quantity);
  }
  return back;
}

type AtBackend = { id: string; invoiceNo: string; soldAt: string; pricesIncludeVat: boolean; total: number; otherShop?: { id: string; code: string; name: string }; customer?: SaleCustomer | null; payments?: { methodId: string | null; method: string; methodName: string; amount: number }[]; lines: (Omit<KnownLine, 'lineId' | 'returned'> & { lineId: string; returned: number })[] };

// The sale is not on this terminal and the backend did not answer: it may exist all the same.
export class NoAnswer extends Error {}

// Find a sale by its invoice number (typed, or scanned from the code on the receipt).
// The backend looks in this shop and then in the owner's other shops (POS-134, chapter 40): a
// sale of another shop comes back with `otherShop`, no method on its payments, and `notHere` on
// a line this shop cannot take. Such a sale is never on this terminal, so it needs a
// connection; "the backend said there is none" (null) and "nobody answered" (NoAnswer) are told apart.
export async function findSale(invoiceNo: string): Promise<KnownSale | null> {
  const no = invoiceNo.trim().toUpperCase();
  const mine = one<{ id: string; body: string; made_at: string }>("select id, body, made_at from documents where kind = 'sale' and number = ?", [no]);
  // Ask the backend too when it can be asked: another terminal may have taken some of it back.
  let answered = true;
  const theirs = await api<AtBackend>(`/sales/by-invoice/${encodeURIComponent(no)}`, { timeoutMs: 3000 }).catch((e) => { answered = e instanceof ApiError; return null; });
  if (mine) {
    const sale = JSON.parse(mine.body) as SaleBody;
    const here = returnedHere(mine.id);
    const units = new Map(rows<{ id: string; unit: string }>(`select v.id, u.symbol as unit from variants v join products p on p.id = v.product_id join units u on u.id = p.unit_id where v.id in (${sale.result.lines.map(() => '?').join(', ')})`, sale.result.lines.map((l) => l.variantId ?? '')).map((u) => [u.id, u.unit]));
    const known = new Map(rows<{ id: string; type: string; name: string; nameBn: string | null }>('select id, type, name, name_bn as nameBn from payment_methods').map((m) => [m.id, m]));
    return {
      id: mine.id, invoiceNo: sale.invoiceNo, at: sale.cart.at, pricesIncludeVat: sale.result.pricesIncludeVat, total: sale.result.totals.total, local: true, customer: sale.customer ?? null,
      payments: (sale.payments ?? []).flatMap((p) => { const m = p.methodId ? known.get(p.methodId) : undefined; return m ? [{ methodId: m.id, type: m.type, name: m.name, nameBn: m.nameBn, amount: p.amount }] : []; }),
      lines: sale.result.lines.map((l) => ({
        lineId: l.id, name: sale.names?.[l.id]?.name ?? '?', nameBn: sale.names?.[l.id]?.nameBn, unit: l.variantId ? units.get(l.variantId) : null,
        quantity: l.quantity, gross: l.gross, promotionDiscount: l.promotionDiscount, manualDiscount: l.manualDiscount, orderDiscount: l.orderDiscount, amount: l.amount, base: l.base, sd: l.sd, vat: l.vat, total: l.total,
        // The larger of what we took back and what the backend knows of: neither can be less than the truth.
        returned: Math.max(here.get(l.id) ?? 0, theirs?.lines.find((t) => t.lineId === l.id)?.returned ?? 0),
      })),
    };
  }
  if (!theirs && !answered) throw new NoAnswer();
  if (!theirs) return null;
  const here = returnedHere(theirs.id);
  return {
    id: theirs.id, invoiceNo: theirs.invoiceNo, at: theirs.soldAt, pricesIncludeVat: theirs.pricesIncludeVat, total: theirs.total, local: false, otherShop: theirs.otherShop ?? null, customer: theirs.customer ?? null,
    // a payment of another shop's sale carries no method: no way back but cash, credit or an exchange
    payments: (theirs.payments ?? []).flatMap((p) => (p.methodId ? [{ methodId: p.methodId, type: p.method, name: p.methodName, amount: p.amount }] : [])),
    lines: theirs.lines.map((l) => ({ ...l, returned: Math.max(l.returned, here.get(l.lineId) ?? 0) })),
  };
}

// `other`: paid back another way than from the drawer.
// `credit`: nothing was paid out; the customer holds it as store credit (the balance is the backend's answer, null while it has not answered).
export interface Returned { id: string; creditNoteNo: string; total: number; cashBack: number; other?: boolean; credit?: { issued: number; balanceAfter: number | null; name: string }; printed: boolean; why?: string; newSale?: { id: string; invoiceNo: string; total: number; toPay: number; change: number } }
// `payBy`: the money goes back another way than from the drawer (PAY-07): a transfer, a reversal on the bank's terminal.
export interface ReturnInput { sale: KnownSale; picks: RefundPick[]; stock: 'restock' | 'write_off'; reason: string; approvedBy?: string; payBy?: { methodId: string; reference: string }; asCredit?: { methodId: string } }
// The ways a sale's money can go back other than cash: the methods it was paid with that need no provider.
export const refundRoutes = (sale: KnownSale) => [...new Map(sale.payments.filter((p) => p.type === 'record' || p.type === 'card_manual').map((p) => [p.methodId, p])).values()];

// POS-132: instead of money, store credit. Only for a sale that was made to a customer (the
// credit is theirs), and only in a shop that has a store credit method and offers it.
export const creditRoute = (sale: KnownSale) => {
  const method = sale.customer ? one<{ id: string; name: string; nameBn: string | null }>("select id, name, name_bn as nameBn from payment_methods where type = 'store_credit' and enabled = 1") : null;
  return method ? { methodId: method.id, name: method.name, nameBn: method.nameBn, customer: sale.customer! } : null;
};

// The credit note of a stored refund, laid out for this device's paper.
export async function creditNoteOf(id: string, reprint = false) {
  const d = one<{ body: string; number: string }>("select body, number from documents where id = ? and kind = 'refund'", [id])!;
  const r = JSON.parse(d.body) as { invoiceNo: string; soldAt?: string; refundedAt: string; reason: string; kind: string; lines: { lineId: string; quantity: number; amounts: { total: number } }[]; totals: { base: number; sd: number; vat: number; total: number }; customer?: SaleCustomer | null; payments: { methodId?: string; exchangeSaleId?: string; amount: number; rounding?: number; reference?: string }[]; names: Record<string, { name: string; nameBn: string | null; unit: string | null }> };
  const paid = r.payments.find((p) => p.methodId);
  const cashId = one<{ id: string }>("select id from payment_methods where type = 'cash'")?.id;
  const by = paid && paid.methodId !== cashId ? one<{ name: string; nameBn: string | null; type: string }>('select name, name_bn as nameBn, type from payment_methods where id = ?', [paid.methodId!]) : undefined;
  // Given as store credit: the slip says what the customer holds now, from the backend's answer
  // to this very credit note. Not answered yet: it says so, and no figure.
  const asCredit = by?.type === 'store_credit';
  const paper = (await printerInfo()).paper ?? 80;
  return creditNoteReceipt({
    shop: JSON.parse(meta('shop') ?? '{}'), creditNoteNo: d.number, invoiceNo: r.invoiceNo, at: r.refundedAt, cashier: cashier(), reason: r.reason, exchange: r.kind === 'exchange',
    lines: r.lines.map((l) => ({ ...r.names[l.lineId]!, quantity: l.quantity, total: l.amounts.total })), totals: r.totals,
    credit: r.payments.find((p) => p.exchangeSaleId)?.amount ?? 0, cash: paid?.amount ?? 0, rounding: paid?.rounding ?? 0, method: by && !asCredit ? { ...by, reference: paid?.reference } : null,
    customer: asCredit && r.customer ? { name: r.customer.name, phone: r.customer.phone } : null,
    storeCredit: asCredit ? { issued: paid!.amount, balanceAfter: creditAnswer(id)?.balanceAfter ?? null } : null, soldAt: r.soldAt ?? null, reprint,
  }, receiptOptions(paper, 'credit_note'));
}
// A credit note is always printed (the customer signs it), in as many copies as the station says.
const printCreditNote = async (id: string) => { const note = await creditNoteOf(id); const r = await print(note); if (r.ok) await moreCopies(note, rules().credit_note.copies - 1); return r; };

const CREDIT_WAIT_MS = 5000; // how long a credit note waits for the backend's answer before it prints without the balance

// Chapter 40: the proof, in the log, that what came back was sold at another shop of the owner.
const sayOtherShop = (sale: KnownSale, made: { creditNoteNo: string; total: number; cashBack: number }, newInvoiceNo?: string) => {
  if (sale.otherShop) console.log(`POSITIVE_RETURN_OTHER_SHOP ${JSON.stringify({ creditNoteNo: made.creditNoteNo, invoiceNo: sale.invoiceNo, soldAt: sale.otherShop.code, total: made.total, cashBack: made.cashBack, ...(newInvoiceNo ? { newInvoiceNo } : {}) })}`);
};

// Money back. The order is the till's order: recorded (and numbered), then the drawer, then the paper.
export async function refund(input: ReturnInput): Promise<Returned> {
  const made = await makeRefund(input);
  sayOtherShop(input.sale, made);
  if (made.cashBack > 0) await openDrawer();
  // Given as store credit: the slip should say what the customer holds now, and only the
  // backend knows. The credit note is recorded already; the queue is given a few seconds to
  // carry it (and whatever waits before it). No answer in that time: the slip says the balance
  // follows, and the credit is given when the credit note arrives.
  if (made.asCredit) await sender.settle(CREDIT_WAIT_MS);
  const printed = await printCreditNote(made.id);
  sender.kick();
  const credit = made.asCredit ? { issued: made.asCredit, balanceAfter: creditAnswer(made.id)?.balanceAfter ?? null, name: input.sale.customer!.name } : undefined;
  if (credit) console.log(`POSITIVE_CREDIT_GIVEN ${JSON.stringify({ creditNoteNo: made.creditNoteNo, ...credit })}`);
  return { id: made.id, creditNoteNo: made.creditNoteNo, total: made.total, cashBack: made.cashBack, other: Boolean(input.payBy), ...(credit ? { credit } : {}), printed: printed.ok, why: printed.why };
}

// What an exchange would come to, before anyone commits to it: what comes back against what is
// in the basket now.
export function exchangeQuote(sale: KnownSale, picks: RefundPick[]) {
  const back = refundAmounts(sale, picks).totals.total;
  const out = basket.get().result?.totals.total ?? 0;
  const credit = Math.min(back, out);
  // `rest`: what the new sale still needs after the credit, to the poisha: the payment box settles it.
  return { back, out, credit, rest: out - credit, toPay: cashDue(out - credit), cashBack: cashDue(back - credit) }; // one of the last two is 0
}

// An exchange: a credit note for what comes back and a new invoice for what goes out, joined by
// a credit; only the difference changes hands (POS-130, TAX-12). There is no third document.
// The credit note is made first, made out to the id the new sale will have; the queue sends
// them in that order, which is the order the backend needs.
export async function exchange(input: ReturnInput, payments?: PaymentEntry[]): Promise<Returned> {
  const quote = exchangeQuote(input.sale, input.picks);
  if (!basket.get().lines.length) throw new Error('nothing in the basket to exchange for');
  if (basket.needs().length) throw new Error('the basket needs a manager first');
  const saleId = uuid();
  const b = basket.get();
  const made = await makeRefund({ ...input, exchange: { saleId, credit: quote.credit } });
  if (basket.buyerRequired(b)) throw new Error('this invoice needs the buyer\'s name and BIN');
  const sale = await makeCashSale(basket.cart(b), { buyer: b.buyer, id: saleId, exchange: { refundId: made.id, amount: quote.credit }, ...(quote.rest ? { payments } : {}), approvals: basket.approvals(b), names: basket.names(b) });
  basket.clear();
  sayOtherShop(input.sale, made, sale.invoiceNo);
  if (made.cashBack > 0 || sale.cash) await openDrawer();
  const printed = await printCreditNote(made.id);
  await printSaleByRule(sale.id);
  sender.kick();
  return { id: made.id, creditNoteNo: made.creditNoteNo, total: made.total, cashBack: made.cashBack, printed: printed.ok, why: printed.why, newSale: { id: sale.id, invoiceNo: sale.invoiceNo, total: sale.total, toPay: sale.due, change: sale.change } };
}

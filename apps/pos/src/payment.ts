import { cashRounding } from '@positive/pricing';
import type { Parked } from './basket';
import { db, meta, one, rows } from './db';
import type { PaymentEntry } from './terminal';

// The payment box (POS-090, POS-100): what is due, what has been paid, what is left, and what
// a payment by each kind of method must carry. No pixels here; the screen asks this file.
//
// Only methods that need nobody's answer are offered: cash, record-only (a transfer, the shop's
// printed QR: PAY-04) and a card keyed on the bank's own terminal (PAY-05a). A method that
// needs the payment provider is not shown until its chapter.
// Store credit (chapter 36) needs the backend's answer too, but it is the shop's own: it is
// shown, and `entryFor` says when it cannot be used.
export interface Method { id: string; type: 'cash' | 'record' | 'card_manual' | 'store_credit'; name: string; nameBn: string | null; requiresReference: number }
export const methods = () =>
  rows<Method>("select id, type, name, name_bn as nameBn, requires_reference as requiresReference from payment_methods where enabled = 1 and type in ('cash', 'record', 'card_manual', 'store_credit') order by sort_order, name");
const unit = () => JSON.parse(one<{ value: string }>("select value from settings where key = 'payment.cash_rounding_unit'")?.value ?? '100') as number;

// Where a payment stands. `cashDue`: what the drawer must receive if the rest is paid in cash.
export function standing(total: number, entries: PaymentEntry[]) {
  const paid = entries.reduce((a, e) => a + e.amount, 0);
  // More taken than the sale comes to can happen: a price went down between two tries (chapter
  // 18), or a line was the reason the first try was refused. `left` is then below zero and the
  // screen says so; nothing is rounded.
  const left = total - paid;
  return { paid, left, cashDue: left > 0 ? left + cashRounding(left, unit()) : 0 };
}

// What the cashier typed for the payment being added.
export interface Typed { amount?: number; tendered?: number; reference?: string; approvalCode?: string; last4?: string }
export type Problem = 'nothing' | 'too_much' | 'not_whole' | 'reference' | 'approval' | 'last4' | 'cash_twice'
  | 'no_customer' | 'no_connection' | 'not_with_approval' | 'not_in_exchange' | 'no_credit' | 'not_enough_credit' | 'credit_twice';
// What paying with store credit depends on, beyond the keys: who the sale is made to and what
// they hold, and whether the backend can be asked about this sale now.
//   customer    the customer on the basket, with the balance the backend last said
//   canAsk      the backend answers and knows who is at the till (a PIN token)
//   approved    the sale carries a manager's go-ahead given at this terminal: such a sale is
//               not asked (till.ts), so it cannot spend credit
//   exchange    the second half of an exchange is not asked either
export interface CreditContext { customer?: { creditBalance: number } | null; canAsk: boolean; approved?: boolean; exchange?: boolean }

// The payment those keys make, against what is left to pay; or why they do not make one yet.
//   cash    enough for the rest: it settles the rest (rounded for the drawer) and the surplus is change.
//           Less: it settles exactly what was handed over, which must be whole coins, since
//           only the last of a sale's money can be rounded.
//   other   the amount typed (left out: all that is left), never more than is left: nobody
//           gives change from a card.
//   store credit   the amount typed (left out: as much of what is left as the customer holds);
//           never more than is left, never more than they hold, once per sale, and only when
//           there is a customer and the backend can be asked. Every "no" has its own reason.
export function entryFor(method: Method, left: number, typed: Typed, entries: PaymentEntry[] = [], credit: CreditContext = { canAsk: false }): { entry: PaymentEntry } | { problem: Problem } {
  if (method.type === 'cash') {
    if (entries.some((e) => e.type === 'cash')) return { problem: 'cash_twice' };
    const t = typed.tendered ?? 0;
    if (t <= 0) return { problem: 'nothing' };
    if (t >= left + cashRounding(left, unit())) return { entry: { type: 'cash', methodId: method.id, amount: left, tendered: t } };
    if (t % unit() !== 0) return { problem: 'not_whole' };
    return { entry: { type: 'cash', methodId: method.id, amount: t, tendered: t } };
  }
  if (method.type === 'store_credit') {
    if (credit.exchange) return { problem: 'not_in_exchange' };
    if (!credit.customer) return { problem: 'no_customer' };
    if (credit.approved) return { problem: 'not_with_approval' };
    if (!credit.canAsk) return { problem: 'no_connection' };
    if (entries.some((e) => e.type === 'store_credit')) return { problem: 'credit_twice' };
    const has = credit.customer.creditBalance;
    if (has <= 0) return { problem: 'no_credit' };
    const wanted = typed.amount ?? Math.min(left, has);
    if (wanted <= 0) return { problem: 'nothing' };
    if (wanted > left) return { problem: 'too_much' };
    if (wanted > has) return { problem: 'not_enough_credit' };
    return { entry: { type: 'store_credit', methodId: method.id, amount: wanted } };
  }
  const amount = typed.amount ?? left;
  if (amount <= 0) return { problem: 'nothing' };
  if (amount > left) return { problem: 'too_much' };
  if (method.type === 'record') {
    const reference = typed.reference?.trim();
    if (method.requiresReference && !reference) return { problem: 'reference' };
    return { entry: { type: 'record', methodId: method.id, amount, ...(reference ? { reference } : {}) } };
  }
  if (!/^[A-Za-z0-9]{1,12}$/.test(typed.approvalCode ?? '')) return { problem: 'approval' };
  if (!/^\d{4}$/.test(typed.last4 ?? '')) return { problem: 'last4' };
  return { entry: { type: 'card_manual', methodId: method.id, amount, approvalCode: typed.approvalCode!.toUpperCase(), last4: typed.last4! } };
}

// What identifies a payment that is not cash, for the screen and the receipt.
export const detail = (p: { reference?: string; approvalCode?: string; last4?: string }) =>
  p.last4 ? `**** ${p.last4} · ${p.approvalCode ?? ''}` : p.reference ?? null;

// ---------- a payment in progress ----------
// From the moment the first part of a sale's money is taken until the sale is stored, the
// terminal holds money for nothing. If the app dies in between (AC-11), that must not be lost:
// the basket and the parts taken are written down at every change, and found again at start.
// One at a time: a terminal takes one payment at once.
export interface Pending { parked: Parked; approvals: { permission: string; approvedBy: string }[]; entries: PaymentEntry[]; total: number; at: string }
export const pending = (): Pending | null => { const v = meta('pendingPayment'); return v ? (JSON.parse(v) as Pending) : null; };
export function savePending(p: Omit<Pending, 'at'>) {
  if (!p.entries.length) return clearPending();
  db.executeSync('insert or replace into meta (key, value) values (?, ?)', ['pendingPayment', JSON.stringify({ ...p, at: pending()?.at ?? new Date().toISOString() })]);
}
export const clearPending = () => { db.executeSync("delete from meta where key = 'pendingPayment'"); };

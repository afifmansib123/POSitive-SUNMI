# Chapter 22: Payments that need no gateway

Until now the till took cash. A shop also takes a bank transfer, a payment to its printed QR code, and a card on the bank's own terminal, and often two of these on one sale. None of them needs a payment provider: the cashier sees that it happened and writes it down. This chapter gives the till a payment box for all of them, keeps a half-taken payment through a crash, records a part-paid sale that is cancelled, and sends a refund back the way the money came.

Tag `ch22`. The backend has known these methods since chapter 6. It gained one route: the record of a payment that was started and given up.

**How to read this chapter.** As before. The checks need the backend, Metro and one device on USB. They were run on a Sunmi V2s.

```bash
git diff --stat ch21 ch22
git show ch22:apps/pos/src/payment.ts
```

Paths are inside `apps/pos/` unless they start with another top folder.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| The payment box: amount due, paid and left; enabled methods in order (POS-090) | 22.1, 22.3 |
| Record-only methods such as bank transfer or a static wallet payment (POS-094); the shop's printed QR recorded with its reference (PAY-04) | 22.1, 22.6 |
| Card on the acquirer's standalone terminal: approval code and last four digits typed by the cashier (POS-097, PAY-05a, AC-22 as far as the POS) | 22.1, 22.6 |
| Several methods on one sale (POS-100, PAY-06, AC-06) | 22.2, 22.6 |
| Kill the app in the middle of a payment, then reopen: it can be completed or cancelled; nothing is duplicated (AC-11) | 22.4, 22.6 |
| Cancelling an unpaid sale, with a required reason (POS-127) | 22.4, 22.6 |
| A refund by the route of the method it was paid with (POS-122, PAY-07) | 22.5, 22.6 |

Not in this chapter, and why:

- **The void, as the backend defines it** (chapter 7: an invoice number that was issued and not used). I said in chapter 20 that it would come here. It does not, and it will not arise on this terminal: a number is taken in the same transaction that stores the finished sale, for every kind of payment, so there is never a number without a sale. What POS-127 and AC-11 need at a till is what this chapter builds: a sale whose payment was begun can be finished or cancelled, and a cancellation after money was taken is recorded with its reason. The backend's `PUT /voids` stays for a terminal that works otherwise; this one never calls it.
- **Anything that asks the provider:** the QR for an exact amount, the integrated card, refunds through the provider (chapter 32). A method of those types is not offered in the box.
- **Store credit** (POS-103): chapter 27. **A sale of zero** (POS-102) already works: nothing is left to pay.
- **Reconciliation** of these payments against a statement (PAY-08, the rest of AC-22): the back office, chapter 24. The backend half exists since chapter 6.
- **An exchange's payment is not kept through a crash.** Only an ordinary sale's is. See "Left open".

| Step | What it does | The file to understand |
| --- | --- | --- |
| 22.1 | What each kind of payment must carry | `src/payment.ts` |
| 22.2 | A sale with several payments | `src/terminal.ts` |
| 22.3 | The payment box on the screen | `src/ui/Till.tsx` |
| 22.4 | A payment that is interrupted, or given up | `src/payment.ts`, `apps/backend/src/v1/sales/refund/void.service.ts` |
| 22.5 | The money goes back the way it came; what the papers say | `src/returns.ts`, `packages/documents/src/receipt.ts` |
| 22.6 | On the device | (the check) |
| 22.7 | Two tools that stopped living in `/tmp` | `scripts/ui.sh`, `apps/backend/scripts/dev.py` |

---

## 22.1 What each kind of payment must carry

**Why.** The backend decides by the TYPE of a method what a payment needs (chapter 6, `SalePaymentService.prepare`), and refuses or flags a sale that lacks it. The till must ask for the same things before the customer has left, and the screen must not be the place that knows them.

**The file to understand:** `src/payment.ts`, all of it.

```ts
import { cashRounding } from '@positive/pricing';
import type { Parked } from './basket';
import { db, meta, one, rows } from './db';
import type { PaymentEntry } from './terminal';

// The payment box (POS-090, POS-100): what is due, what has been paid, what is left, and what
// a payment by each kind of method must carry. No pixels here; the screen asks this file.
//
// Only methods that need nobody's answer are offered: cash, record-only (a transfer, the shop's
// printed QR: PAY-04) and a card keyed on the bank's own terminal (PAY-05a). A method that
// needs the payment provider is not shown until chapter 32.
export interface Method { id: string; type: 'cash' | 'record' | 'card_manual'; name: string; nameBn: string | null; requiresReference: number }
export const methods = () =>
  rows<Method>("select id, type, name, name_bn as nameBn, requires_reference as requiresReference from payment_methods where enabled = 1 and type in ('cash', 'record', 'card_manual') order by sort_order, name");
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
export type Problem = 'nothing' | 'too_much' | 'not_whole' | 'reference' | 'approval' | 'last4' | 'cash_twice';

// The payment those keys make, against what is left to pay; or why they do not make one yet.
//   cash    enough for the rest: it settles the rest (rounded for the drawer) and the surplus is change.
//           Less: it settles exactly what was handed over, which must be whole coins, since
//           only the last of a sale's money can be rounded.
//   other   the amount typed (left out: all that is left), never more than is left: nobody
//           gives change from a card.
export function entryFor(method: Method, left: number, typed: Typed, entries: PaymentEntry[] = []): { entry: PaymentEntry } | { problem: Problem } {
  if (method.type === 'cash') {
    if (entries.some((e) => e.type === 'cash')) return { problem: 'cash_twice' };
    const t = typed.tendered ?? 0;
    if (t <= 0) return { problem: 'nothing' };
    if (t >= left + cashRounding(left, unit())) return { entry: { type: 'cash', methodId: method.id, amount: left, tendered: t } };
    if (t % unit() !== 0) return { problem: 'not_whole' };
    return { entry: { type: 'cash', methodId: method.id, amount: t, tendered: t } };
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
```

**What to notice.**

- **Three types and no more.** `methods()` reads the shop's own list (it comes with the catalogue feed) and leaves out what needs the provider.
- **Cash is the only payment that is rounded and the only one that gives change.** So cash for less than what is left must be whole coins: there would be nothing to round it against. Cash for at least what is left settles all of it.
- **Nobody gives change from a card.** A payment that is not cash can be for part of what is left, never more.
- **`entryFor` answers with a payment or with the reason there is none yet.** The screen shows the reason; it does not work it out.

## 22.2 A sale with several payments

**Why.** A sale was "a cash sale" in the code since chapter 12. The document itself never was: its `payments` has been a list from the start. Only the function that fills it changes.

**The file to understand:** `src/terminal.ts`, the payments of a sale.

```ts
// One payment of a sale, as the payment box hands it over (chapter 22). `amount` is what it
// settles of the sale's total; for cash, `tendered` is what the customer handed over.
//   cash          rounded to the shop's smallest coin; the only one that gives change
//   record        the cashier writes down that it happened: a transfer, the shop's printed QR
//   card_manual   keyed on the bank's own terminal; the slip's approval code and last four digits
export type PaymentEntry =
  | { type: 'cash'; methodId: string; amount: number; tendered: number }
  | { type: 'record'; methodId: string; amount: number; reference?: string }
  | { type: 'card_manual'; methodId: string; amount: number; approvalCode: string; last4: string };
```

and, inside `makeCashSale`:

```ts
  const rest = total - credit; // what the payments must add up to, exactly
  const wholeDue = rest + cashRounding(rest, unit);
  const entries: PaymentEntry[] = extras.payments ?? (rest ? [{ type: 'cash', methodId: cash, amount: rest, tendered: extras.tendered ?? Math.ceil(wholeDue / 10000) * 10000 }] : []);
  if (entries.reduce((a, e) => a + e.amount, 0) !== rest) throw new Error('the payments do not add up to the amount to pay');
  if (entries.some((e) => e.amount <= 0)) throw new Error('a payment of nothing');
  if (entries.filter((e) => e.type === 'cash').length > 1) throw new Error('cash is taken once per sale');
  // Only the cash part is rounded, and only cash gives change (chapter 6).
  let rounding = 0, due = 0, given = 0;
  const paid = entries.map((e) => {
    if (e.type === 'record') return { methodId: e.methodId, amount: e.amount, ...(e.reference ? { reference: e.reference } : {}) };
    if (e.type === 'card_manual') return { methodId: e.methodId, amount: e.amount, approvalCode: e.approvalCode, last4: e.last4 };
    rounding = cashRounding(e.amount, unit);
    due = e.amount + rounding; // what the drawer must receive
    given = e.tendered;
    if (!Number.isSafeInteger(given) || given < due) throw new Error(`received ${given} is less than the ${due} to pay`);
    return { methodId: e.methodId, amount: e.amount, rounding, tendered: given, change: given - due };
  });
```

**What to notice.**

- The payments must add up to the sale's total to the poisha (less an exchange's credit). The rounding sits on the cash payment and changes nothing else: the invoice and its VAT stay exact.
- Left out, the payments are what they always were: all of it in cash. Every caller of chapter 12 to 21 works unchanged.
- The number is still taken in the transaction that stores the sale. That did not change, and it is why there is no void (see "Not in this chapter").

**Around it.**

| File | What changed |
| --- | --- |
| `src/till.ts` | `pay(how)`: the payments from the box, or a number (all cash). The drawer opens only when cash is part of it |
| `src/terminal.ts`, `expectedCash` | Also adds up what was taken any other way, per method: not in the drawer, but on the shift report |
| `src/returns.ts`, `exchange` | The difference of an exchange is paid through the same box |

## 22.3 The payment box on the screen

**The file to understand:** `src/ui/Till.tsx`, `Pay`.

```tsx
// The payment box (POS-090, POS-100): what is due, what is paid, what is left; the shop's methods
// in their order; one payment after another until nothing is left. What each payment must carry
// and whether the keys make one is payment.ts; this arranges and asks.
// `onEntries`: the parts taken so far changed (they are written down, in case the app dies).
function Pay({ total, initial, old, onEntries, onPay, onCancel }: { total: number; initial?: PaymentEntry[]; old: boolean; onEntries?: (entries: PaymentEntry[]) => void; onPay: (entries: PaymentEntry[]) => void; onCancel: (taken: PaymentEntry[]) => void }) {
  const { t, name } = useWords();
  const ways = useMemo(() => methods(), []);
  const [entries, setEntries] = useState<PaymentEntry[]>(initial ?? []);
  const [way, setWay] = useState<Method | undefined>(() => ways.find((m) => m.type === 'cash' && !(initial ?? []).some((e) => e.type === 'cash')) ?? ways.find((m) => m.type !== 'cash') ?? ways[0]);
  const [text, setText] = useState('');
  const [reference, setReference] = useState('');
  const [approval, setApproval] = useState('');
  const [last4, setLast4] = useState('');
  const [busy, setBusy] = useState(false);
  const [part, setPart] = useState(false); // not cash, and not all that is left: the keypad comes out for the amount
  const narrow = useNarrow();
  const st = standing(total, entries);
  const cash = way?.type === 'cash';
  const typed = text ? parse(text, 2) : undefined;
  const made = way && st.left > 0 ? entryFor(way, st.left, cash ? { tendered: typed } : { amount: typed, reference, approvalCode: approval, last4 }, entries) : null;
  const entry = made && 'entry' in made ? made.entry : null;
  const problem = made && 'problem' in made && (made.problem !== 'nothing') && (text !== '' || made.problem === 'cash_twice') ? made.problem : null;
  const finishes = entry ? entry.amount === st.left : st.left === 0 && entries.length > 0;
  const due = cash ? st.cashDue : st.left; // what this way of paying would have to bring
  const change = entry?.type === 'cash' && finishes ? entry.tendered - st.cashDue : null;
  const fresh = () => { setText(''); setReference(''); setApproval(''); setLast4(''); setPart(false); };
  const update = (next: PaymentEntry[]) => { setEntries(next); onEntries?.(next); fresh(); };
  const called = (e: PaymentEntry) => { const m = ways.find((w) => w.id === e.methodId); return m ? name(m.name, m.nameBn) : '?'; };
  // The notes a customer is likely to hand over: the exact amount, then the next round figures above it.
  const quick = cash ? [...new Set([10000, 50000, 100000].map((note) => Math.ceil(due / note) * note))].filter((v) => v > due).slice(0, 3) : [];
  return (
    <Sheet footer={
      <View style={s.rowButtons}>
        <Button id="pay-cancel" quiet label={t('cancel')} disabled={busy} onPress={() => onCancel(entries)} />
        {ways.length > 1 ? <Button id="pay-add" label={t(narrow ? 'addShort' : 'addPayment')} disabled={!entry || finishes || busy} onPress={() => { Keyboard.dismiss(); if (entry) update([...entries, entry]); }} /> : null}
        <Button id="pay-confirm" big grow label={t('confirm')} disabled={!finishes || busy} onPress={() => { Keyboard.dismiss(); setBusy(true); onPay(entry ? [...entries, entry] : entries); }} />
      </View>
    }>
      {/* OFF-15: past the shop's limit, say so at every sale. It does not stop the sale. */}
      {old ? <Text style={[s.notice, s.bad]} testID="pay-old-prices">{t('pricesMayBeOld')}</Text> : null}
      {ways.length > 1 ? (
        <View style={s.rowButtons}>
          {ways.map((m, i) => <Button key={m.id} id={`pay-method-${i}`} small quiet={way?.id !== m.id} label={name(m.name, m.nameBn)} onPress={() => { setWay(m); fresh(); }} />)}
        </View>
      ) : null}
      {entries.length ? (
        <View>
          {/* A handheld has no room to spare here: every row that is left out keeps a key of the keypad in sight. */}
          {narrow ? null : <Row label={t('total')} value={`৳ ${money(total)}`} id="pay-total" />}
          {entries.map((e, i) => (
            <View key={i} style={s.row}>
              <Text style={[s.rowLabel, s.grow]} numberOfLines={1} testID={`pay-entry-${i}`}>{called(e)}{e.type === 'card_manual' ? ` · ${narrow ? e.last4 : detail(e)}` : e.type === 'record' && e.reference ? ` · ${e.reference}` : ''}</Text>
              <Text style={s.rowValue}>{money(e.amount)}</Text>
              <Round id={`pay-entry-${i}-remove`} label="×" quiet onPress={() => update(entries.filter((_, n) => n !== i))} />
            </View>
          ))}
          {narrow && cash ? null : <Row label={t('leftToPay')} value={`৳ ${money(st.left)}`} id="pay-left" />}
        </View>
      ) : null}
      <Sides>
        <Side>
          {narrow ? (
            <>
              <Row label={cash ? t('toPay') : t('leftToPay')} value={`৳ ${money(due)}`} id="pay-due" />
              {cash ? (
                <View style={s.row}>
                  <Text style={[s.rowLabel, s.grow]} testID="pay-received">{t('received')} ৳ {text || '0'}</Text>
                  <Text style={s.rowValue} testID="pay-change">{t('change')} {change !== null ? `৳ ${money(change)}` : '—'}</Text>
                </View>
              ) : <Row label={t('amountWord')} value={`৳ ${text || money(st.left)}`} id="pay-received" />}
            </>
          ) : (
            <>
              <Text style={s.label}>{cash ? t('toPay') : t('leftToPay')}</Text>
              <Text style={s.huge} testID="pay-due">৳ {money(due)}</Text>
              <Text style={s.label}>{cash ? t('received') : t('amountWord')}</Text>
              <Text style={s.huge} testID="pay-received">৳ {text || (cash ? '0' : money(st.left))}</Text>
              {cash ? <Text style={s.label}>{t('change')}</Text> : null}
              {cash ? <Text style={[s.huge, change === null && s.muted]} testID="pay-change">{change !== null ? `৳ ${money(change)}` : '—'}</Text> : null}
            </>
          )}
          {way?.type === 'record' ? <TextInput testID="pay-reference" style={s.search} value={reference} onChangeText={setReference} placeholder={t(way.requiresReference ? 'referenceNeeded' : 'reference')} placeholderTextColor="#8a93a0" maxLength={80} autoCapitalize="characters" autoCorrect={false} /> : null}
          {way?.type === 'card_manual' ? (
            <>
              <TextInput testID="pay-approval" style={s.search} value={approval} onChangeText={(v) => setApproval(v.replace(/[^A-Za-z0-9]/g, '').slice(0, 12).toUpperCase())} placeholder={t('approvalCode')} placeholderTextColor="#8a93a0" autoCapitalize="characters" autoCorrect={false} />
              <TextInput testID="pay-last4" style={s.search} value={last4} onChangeText={(v) => setLast4(v.replace(/\D/g, '').slice(0, 4))} placeholder={t('last4')} placeholderTextColor="#8a93a0" keyboardType="number-pad" maxLength={4} />
            </>
          ) : null}
          {problem ? <Text style={[s.notice, s.bad]} testID="pay-problem">{t(PAY_PROBLEMS[problem])}</Text> : null}
          {st.left < 0 ? <Text style={[s.notice, s.bad]} testID="pay-over">{t('pOver')}</Text> : null}
        </Side>
        {/* Cash is counted, so its keypad is always there. A card or a transfer is nearly always
            for all that is left: its keypad comes out only when the cashier says "only part of it". */}
        {cash || part ? (
          <View>
            {cash ? (
              <View style={s.rowButtons}>
                <Button id="pay-exact" small label={t('exact')} onPress={() => setText(money(due).replace(/,/g, ''))} />
                {quick.map((v) => <Button key={v} id={`pay-quick-${v / 100}`} small label={money(v).replace(/\.00$/, '')} onPress={() => setText(String(v / 100))} />)}
              </View>
            ) : null}
            <Keypad id="pay" value={text} onChange={setText} decimals={2} />
          </View>
        ) : (
          <View style={s.rowButtons}><Button id="pay-part" small quiet label={t('partOfIt')} onPress={() => { Keyboard.dismiss(); setPart(true); }} /></View>
        )}
      </Sides>
    </Sheet>
  );
}
const PAY_PROBLEMS: Record<Exclude<Problem, 'nothing'>, Word> = { too_much: 'pTooMuch', not_whole: 'pNotWhole', reference: 'pReference', approval: 'pApproval', last4: 'pLast4', cash_twice: 'pCashTwice' };
```

**What to notice.**

- **One press finishes the ordinary sale.** With only cash typed, Confirm adds the payment and completes the sale, as before. "Add" is for a part.
- **A card or a transfer is nearly always for all that is left,** so its amount is filled in and its keypad stays away until the cashier says "Only part of it". What the cashier must type is what the slip says.
- **The buttons stand under the part that scrolls** (`Sheet`'s `footer`). On a handheld the box is longer than the screen; Confirm must not be the thing that is out of sight.
- A shop with only cash sees the sheet it had: no method buttons, no Add.

## 22.4 A payment that is interrupted, or given up

**Why.** Between the first part of a sale's money and the stored sale, the terminal holds money for nothing. Two things can happen there. The app can die: AC-11 says the sale must be found again, to be completed or cancelled. Or the customer can walk away after the card went through: POS-127 says cancelling needs a reason.

On the terminal, the last part of `src/payment.ts` above: the basket and the parts taken are written to one row at every change, and `Till` looks for it when someone signs in.

```tsx
  // A payment was in progress when the app stopped (AC-11): the basket and the parts already
  // taken come back, with the payment box open, to be finished or cancelled.
  useEffect(() => {
    const p = pending();
    if (!p || !me || !shiftOpen() || modal || basket.get().lines.length) return;
    basket.unpark(p.parked);
    for (const a of p.approvals) basket.allow(a.permission as basket.Lendable, a.approvedBy);
    setError(t('pendingFound'));
    setModal({ kind: 'pay', entries: p.entries });
  }, [me, tick]); // eslint-disable-line react-hooks/exhaustive-deps
```

At the backend, `apps/backend/src/v1/sales/refund/void.service.ts`:

```ts
  // PUT /sales/abandoned/:id
  // A sale that was being paid in parts and was cancelled after some of the money was taken
  // (chapter 22). Nothing was sold and no number was used: there is no row to write in any
  // table of sales. What must not be lost is that money was taken and by whose word it went
  // back, so it is written where "who did what" is kept: the audit log, once per id.
  async abandon(ctx: RequestContext, id: string, dto: AbandonedDto) {
    await this.actor.terminal(ctx);
    const shopId = ctx.shopId!;
    const before = await this.db.select({ after: auditLog.after }).from(auditLog).where(and(eq(auditLog.shopId, shopId), eq(auditLog.action, 'sale.payment_abandoned'), eq(auditLog.entityId, id)));
    if (before.length) return { id, ...(before[0]!.after as object) };
    // Whoever cancels after money was taken needs the right to void, or a manager's go-ahead.
    const problems = await this.actor.allowed(ctx, dto, 'VOID');
    const record = { at: dto.at, reason: dto.reason, total: dto.total, taken: dto.payments.reduce((a, p) => a + p.amount, 0), payments: dto.payments, employeeId: dto.employeeId, approvals: dto.approvals, problems };
    await this.audit.record(ctx, { action: 'sale.payment_abandoned', entity: 'abandoned_payment', entityId: id, after: record });
    return { id, ...record };
  }
```

**What to notice.**

- **Nothing is duplicated because nothing was stored.** What comes back after a crash is a basket and a list of parts, not a sale. It becomes one sale when it is confirmed.
- **Cancelling with nothing taken is just closing the box.** Cancelling after a part was taken shows what was taken, asks why, and needs someone who may void, or a manager's PIN. The basket stays; the cashier may still sell it another way.
- **The record goes to the audit log**, through the terminal's queue like any document. No table: nothing was sold and no number was used. What must not be lost is that money was taken and on whose word it went back.
- **The POS cannot hand the money back.** A card charged on the bank's terminal is reversed on the bank's terminal. The sheet says so; the record says the cashier was told.
- **A sale the backend refuses at payment** (a price changed: chapter 18) keeps the parts that were not cash and opens the box again. If the new total is less than what was taken, the box says so and offers nothing but taking a payment off or cancelling.

**Check.**

```bash
cd apps/backend && pnpm test:e2e test/abandoned.e2e-spec.ts
```

```text
 Tests  6 passed (6)
```

## 22.5 The money goes back the way it came; what the papers say

**Why.** A customer who paid by card expects the refund on the card (PAY-07: "otherwise by the refund route set for the method"). For these methods the route is a reversal on the bank's terminal or a transfer back, done by hand; the POS records it with its reference, which the backend requires.

**The file to understand:** `src/returns.ts`: `refundRoutes`, and `payBy` on its way into `makeRefund`.

```ts
// `payBy`: the money goes back another way than from the drawer (PAY-07): a transfer, a reversal on the bank's terminal.
export interface ReturnInput { sale: KnownSale; picks: RefundPick[]; stock: 'restock' | 'write_off'; reason: string; approvedBy?: string; payBy?: { methodId: string; reference: string } }
// The ways a sale's money can go back other than cash: the methods it was paid with that need no provider.
export const refundRoutes = (sale: KnownSale) => [...new Map(sale.payments.filter((p) => p.type === 'record' || p.type === 'card_manual').map((p) => [p.methodId, p])).values()];
```

**What to notice.** Cash is always offered. Beside it, each method the sale was paid with that needs no provider, once a reference is typed. The whole refund goes one way; a refund split over two methods is not built.

**Around it.**

| File | What changed |
| --- | --- |
| `packages/documents/src/receipt.ts` | A payment on a receipt can carry a `detail` (a transfer's reference; a card's last four and approval code), printed small under it. A credit note paid back another way says "Paid back" with the method and reference on their own line, and no cash line. The shift report lists "Not in the drawer": each method, how many payments, how much |
| `src/receipt.ts` | Fills the detail; an exchange's credit is called that |
| `src/ui/Till.tsx`, `Return` | A reference field and "Back by ..." buttons when the sale has such a method; its buttons stand in the footer too |

**Check.**

```bash
pnpm --filter @positive/documents test
```

```text
 Tests  22 passed (22)
```

## 22.6 On the device

Sunmi V2s, cashier Karim, through the screen's own controls. The development shop was given three methods for this (`apps/backend/scripts/dev.py methods`): "Bank transfer" and "bKash (printed QR)", both record-only and needing a reference, the second with a fee of 1.5%; and "City Bank card", keyed by hand, 1.8%. Amounts from the backend are poisha.

**All of it by card.** One rice, 10.00. Confirm stays off until the approval code and four digits are typed.

```text
backend: DH01-T1-2627-003033: City Bank card 1000 A1B2C3/4821 fee 18
```

**Part card, part cash (AC-06).** Three rice and a lentil, 40.37. Card, "Only part of it", 30; Add. Cash: to pay 10.00; 20 handed over.

```text
entry: City Bank card · 0007 | Received ৳ 20 | Change ৳ 10.00
backend: DH01-T1-2627-003035: City Bank card 3000 ZX9911/0007 fee 54 + Cash 1037 r-37 fee 0
```

The receipt was drawn for 58 mm and looked at: "City Bank card 30.00", under it "**** 0007 · ZX9911"; "Cash 10.37", rounding -0.37, received 20.00, change 10.00.

**A transfer needs its reference.** Oil, 10.74, by bank transfer: without a reference Confirm does nothing; with one:

```text
backend: DH01-T1-2627-003036: Bank transfer 1074 ref TRX 55120 fee 0
```

**What the box refuses.** On a lentil, 10.37:

```text
card, 50                    More than is left to pay
cash, 5.5                   A part paid in cash must be whole taka
cash, 5, Add; cash again    Cash is on this sale already: take it off first
the rest by printed QR      backend: DH01-T1-2627-003037: Cash 500 fee 0 + bKash (printed QR) 537 ref BK7781 fee 8
```

**The app is killed with a card part taken (AC-11).** The same basket of 40.37, card 30 added, then `adb shell am force-stop`. Started again and signed in:

```text
A payment was in progress when the till stopped. Finish it or cancel it. | entry: City Bank card · 0007 | cash due ৳ 10.00
```

Finished with cash (the sale 003035 above). Started once more: no box, an empty basket.

**Cancelled after the card was taken.** Rice and lentil, 20.37; card 10 added; Cancel. The sheet lists the card payment; without a reason the button does nothing; "Back to payment" returns to the box with the part still there. Cancel again, reason "Customer left"; Karim may not void, so Rahim's PIN:

```text
after: basket ৳ 20.00 | the box closed
backend audit: Customer left | taken 1000 of 2037 | QQ1234 | problems [] | approvals [{"approvedBy": "9d3e...", "permission": "VOID"}]
sales with slip QQ1234: 0
POSITIVE_STATUS {"online":true,...,"waiting":0,...,"refused":[]}
```

**A sale paid by card comes back.** Invoice 003033. "Back by City Bank card" stays off without a reference; with "REV 4821":

```text
Credit note · DH01-T1-2627-CN000008 | Paid back, not from the drawer ৳ 10.00 | Receipt printed
backend: DH01-T1-2627-CN000008: City Bank card 1000 ref REV 4821 done
```

The credit note was drawn and looked at: "Paid back 10.00", under it "City Bank card · REV 4821", no cash line.

**An exchange whose difference is paid by card.** One rice of 003035 back for an oil: 0.74 left, by card.

```text
Credit note · DH01-T1-2627-CN000009 | New invoice · DH01-T1-2627-003038
backend sale: DH01-T1-2627-003038: Exchange 1000 + City Bank card 74 EX0001/1111 fee 1
```

**The shift.** The terminal's sums, and the backend's summary of the same shift:

```text
POSITIVE_EXPECTED {"float":100000,"sales":11,"cashSales":2525400,...,"expected":2625400,"others":[{"name":"City Bank card","payments":5,"amount":8074},{"name":"Bank transfer","payments":2,"amount":2111},{"name":"bKash (printed QR)","payments":1,"amount":537}]}
backend: 'sales': 11, 'cashSales': 2525400, 'expectedCash': 2625400
         City Bank card 5 payments 8074 fee 145 | Bank transfer 2 payments 2111 | bKash (printed QR) 1 payment 537 fee 8
```

Expected cash and every method agree. The shift was then closed with a wrong count: my check missed the first key and typed 6,254 for 26,254, so terminal and backend both say short by 20,000.00. They agree with each other; the figure itself is my mistake, not a shortage.

What was staged or not done by hand: scans came from the computer; there was no bank terminal, the approval codes were invented; no drawer is connected to the V2s, so "the drawer does not open for a card" was read in the code and not seen; one sale of the afternoon (003034) was made by a check of mine that had gone wrong and reused a card part, which is why the slip ZX9911 is on two sales in the development database.

## 22.7 Two tools that stopped living in `/tmp`

Every check since chapter 16 drove the screen with a small shell script, and since chapter 20 spoke to the backend with a few lines of Python. Both lived in `/tmp` and were written again after each restart of the Mac. They are in the repository now.

```bash
apps/pos/scripts/ui.sh                   # prints what it can do
apps/pos/scripts/ui.sh tap till-pay
apps/pos/scripts/ui.sh type pay-reference "TRX 55120"
apps/backend/scripts/dev.py methods      # the three methods used above
apps/backend/scripts/dev.py t2 list      # the shop's second terminal, from chapter 21
```

Screenshots go to `tmp-shots/`, which is in `.gitignore`.

## Mistakes found while building

| What went wrong | How it showed | Fix |
| --- | --- | --- |
| The payment box crashed the screen | "a must be a whole number, zero or more (got -3000)": a part of 30.00 already taken, against a basket of 10.74 | `standing` rounds only when something is left; the box says more was taken than the sale comes to |
| Confirm was below the screen on the handheld | A screenshot; and a check that pressed Confirm and nothing happened | The buttons of the payment box and of the returns sheet stand under the scrolling part |
| The `0` key was below the buttons once a part had been added | A check typed 20 and the box read 2 | On a handheld the box drops the total row, shortens the part's line, puts received and change on one line. A card's keypad appears only on "Only part of it" |
| The approval code showed in small letters | The same screenshot | Upper case as it is typed |
| A half-taken payment could stay written down after its box was closed with nothing in it | Reasoning, after Fast Refresh emptied the box in front of me | Closing the box with nothing taken clears it |
| The credit note's "paid back" line took four lines on 58 mm | The drawn credit note | The method and reference on a line of their own |
| An exchange said "Customer pays 1.00" for a difference of 0.74 | The check | The sheet shows the difference to the poisha; rounding belongs to cash, in the box |
| Mine: checks ran against old code three times | "NOT FOUND" for controls that existed in the source | The USB forwarding had dropped and Fast Refresh with it. Every check script now starts the app afresh |
| Mine: I announced the void for this chapter | Reading chapter 7's service again before building | See "Not in this chapter". The plan in `HANDOFF.md` is corrected |

## Versions pinned in this chapter

None.

## Alternatives rejected

| Instead of | I considered | Why not |
| --- | --- | --- |
| The number taken when the sale is stored | Taking it when payment starts, so an interrupted payment is a numbered sale to void | Every cancelled payment sheet would burn a number and need a void. TAX-05 is easiest to keep when a number and a sale are one fact |
| One row "payment in progress" | A table of pending sales | A terminal takes one payment at a time |
| The record of a cancelled part-paid sale in the audit log | A table of its own; or the `voids` table | Nothing was sold and no number exists to put in `voids`; it is a fact about who did what |
| The backend as it was for refunds | A "refund route" per method | The route for these methods is always the same: by hand, with a reference. A setting can come when a shop wants cash-only refunds for a method |
| The keypad hidden for a card until asked | The same sheet for every method | A handheld has room for the slip's two fields or for a keypad, not both, and the amount is nearly always "all of it" |
| Buttons under the scrolling part | Making everything smaller | It would have to be made smaller again at the next addition |

## Left open

- **An exchange's payment is not kept through a crash.** If the app dies after the card part of an exchange's difference was taken, nothing reminds the cashier. Rare, and the difference of an exchange is small; to be closed with the handheld's layout work.
- **A refund over two methods.** A sale paid part card, part cash is refunded wholly in cash or wholly to the card.
- **The provider's methods**, and with them a void if the provider's flow needs one (chapter 32).
- **Refund routes per method** as a shop setting, if the pilot shop wants one.
- From earlier chapters and still open: a credit note that did not print joins no list; parked baskets at the end of a shift; price labels; a live scale.

## The prompt that builds this chapter

For a Claude session with a terminal on the Mac, the repository at tag `ch21`, the backend able to run and one Sunmi device on USB:

```text
Read HANDOFF.md, CLAUDE.md, docs/chapters/chapter-06-payments.md, chapter-07-refunds.md (the void)
and chapter-21-ordinary-sale.md; the Product Requirements POS-090 to POS-102, POS-122, POS-127,
section 8 (PAY-01 to PAY-07), AC-06, AC-11, AC-22. Build chapter 22, "Payments that need no
gateway", as one commit "ch22: payments that need no gateway", tagged ch22, in the owner's name
only. Do not push.

Before building, read VoidService and decide whether this terminal can ever have an invoice number
without a sale. If it cannot, build no void and say so in the chapter.

Backend. PUT /sales/abandoned/:id (abandonedDto: who, at, reason, total, the payments taken,
approvals): written once per id to the audit log as sale.payment_abandoned, with the problems of
ActorService.allowed(..., 'VOID'); tests in test/abandoned.e2e-spec.ts.

packages/documents. A payment's `detail` on the sales receipt; `method` on a credit note that was
not paid back in cash; `others` on the shift report ("Not in the drawer"); tests.

App. (1) payment.ts: methods() (cash, record, card_manual; enabled; in order), standing(total,
entries), entryFor(method, left, typed, entries) returning a payment or one of the problems
nothing / too_much / not_whole / reference / approval / last4 / cash_twice, detail(), and the
payment in progress (pending, savePending, clearPending: one row in meta). (2) terminal.ts:
PaymentEntry; makeCashSale takes `payments` (they add up to the total less an exchange credit; at
most one cash; only cash rounded and given change) and defaults to all cash; expectedCash also
returns the other methods' sums; makeRefund takes payBy { methodId, reference }; abandonPayment.
(3) till.ts: pay(entries | tendered), the drawer only for cash, abandon(); returns.ts: KnownSale's
payments, refundRoutes, refund with payBy, exchange paid through the box. (4) Till.tsx: the
payment box (method buttons when the shop has more than cash, the parts taken with a remove
button, left to pay, the slip's fields, "Only part of it", Add, Confirm; the buttons in a footer
under the scrolling part), saving the payment in progress at every change and restoring it at
sign-in; the cancel sheet (what was taken, a required reason, a manager's PIN for someone who may
not void); "Back by <method>" with a reference on the returns sheet. Words in English and Bangla.

Put the screen-driving script in apps/pos/scripts/ui.sh and the backend helper in
apps/backend/scripts/dev.py; start every check script by restarting the app.

Prove on a device through the screen's own controls, reading each sale's payments from the
backend: all by card; part card and part cash, with the receipt drawn and looked at; a transfer
without and with its reference; more by card than is left, cash that is not whole taka, cash
twice; force-stop the app with a card part taken, start, finish, start again; cancel after a card
part with no reason, back to payment, then with a reason and a manager's PIN, and read the audit
row; refund a card sale back by card and look at the credit note; an exchange whose difference is
paid by card; compare the terminal's expected cash and sums per method with GET /shifts/:id. Look
at every sheet on the handheld with the keyboard up.

Finish: type-check, lint, all tests three times; docs/chapters/chapter-22-payments.md as a tutorial
in the form CLAUDE.md describes, with this prompt, and at its very end every hand test still
waiting for the owner from all chapters; HANDOFF.md, CLAUDE.md, README.md updated; stop the
servers; tell the owner what to push.
```

## Hand tests waiting for the owner (all chapters so far)

From this chapter on, every chapter ends with this table, carried forward and added to, until the owner has done them. None blocks the next chapter.

| # | From | Do this | Should happen |
| --- | --- | --- | --- |
| 1 | ch20 | Sell something, then scan the code on its printed receipt with the handheld's own scanner or a gun | Returns opens on that sale (after a manager's PIN for a cashier) |
| 2 | ch20 | Refund one item; read the printed credit note on 58 mm and on 80 mm | Its own number and the invoice's number each on one line, minus amounts, "Paid back in cash" |
| 3 | ch20 | Close a shift that had a cash refund; read the printed shift report | A line for cash refunds; expected cash is float + cash sales - cash refunds |
| 4 | ch21 | Give a weighed product the item number the shop's label scale prints (as a barcode), set `scale.weight_label_prefix`, scan a real label | A line with the label's weight to the gram |
| 5 | ch21 | Two real terminals: park a sale on one, open Held on the other, take it; then tap it on the first | The second gets the basket; the first says "Already taken at the other terminal" |
| 6 | ch21 | Sell a weighed item, an item not listed and a buyer in one sale; read the receipt on 58 mm and 80 mm | Weight with its unit, the typed name, the buyer's name and BIN |
| 7 | ch21 | A sale above BDT 25,000 on the counter terminal (AC-07) | Cash asks for name and BIN first; the invoice prints them |
| 8 | ch22 | On the counter terminal with its drawer: pay one sale all by card, then one part card and part cash (AC-06) | The drawer stays shut for the first and opens for the second; the second receipt shows both payments, the card's last four digits and approval code, and the change |
| 9 | ch22 | Add a card part to a sale, then close the app from the recent-apps list and open it again (AC-11) | After the PIN the payment box is back with the card part; finish it; one sale exists |
| 10 | ch22 | Add a card part, press Cancel, give a reason | A manager's PIN for a cashier; the basket is still there; nothing was sold |
| 11 | ch22 | Close a shift that had card and transfer payments; read the printed shift report | Under "Not in the drawer": each method, its number of payments and amount; expected cash counts cash only |
| 12 | ch22 | Refund a sale that was paid by card, back by card, with a reference; read the credit note | "Paid back", the card method and the reference; no cash line; the drawer stays shut |
| 13 | ch22 | With a real slip from the bank's card terminal: key its approval code and last four digits (AC-22, the POS half) | The sale completes; the slip's figures are on the receipt |

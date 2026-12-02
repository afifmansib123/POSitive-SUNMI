# Chapter 36: Customers and store credit at the till

Chapter 35 gave the backend customers and a ledger of store credit. This chapter is the till's half: a sale is made to a customer, goods come back as store credit instead of money, and that credit pays for the next sale. The hard part is not a screen. A terminal sells with no connection, and store credit is the one thing in this shop that cannot be decided without one: the balance is the backend's. So the chapter is mostly about where exactly the till asks, what it does with the answer, and what it does when no answer comes.

Tag `ch36`. No table, no route, no migration: the backend is as chapter 35 left it. One new file in the app (`customers.ts`), one sheet, one more method type in the payment box, two documents that say more on paper.

**How to read this chapter.** The Sunmi V2s on the cable (58 mm paper, terminal T4, a handheld), the backend and Metro running. Start with `HANDOFF.md`, "For the session that takes over".

```bash
git diff --stat ch35 ch36
git show ch36:apps/pos/src/customers.ts
```

Paths are inside `apps/pos/` unless they start with another top folder.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| A customer on the sale, attached by a search of the phone or a scan (POS-056) | 36.2, 36.6 |
| Customers at the till: search, scan, add and edit, detail, purchase history, the store credit balance (POS-150 to POS-154) | 36.2, 36.6 |
| A refund to store credit instead of cash or the original method; it requires a customer on the sale (POS-132) | 36.5 |
| Store credit only online, because the balance is held by the backend | 36.3, 36.4 |
| When credit is issued or used, the paper shows the new balance, on 80 and 58 mm (WS-081) | 36.1, 36.4, 36.5 |
| AC-27: refund to store credit, spend part of it on a new sale; the balance is right on the receipt and in the ledger; refused while offline | 36.7 |

Not in this chapter, and why:

- **A slip of its own for store credit.** The requirement is that the customer holds a paper with the new balance. The credit note and the receipt are that paper: one event, one document. A question for the customer is recorded in case they want a separate slip.
- **Store credit together with a manager's go-ahead on the same sale**, and **store credit as the payment of an exchange.** Both are sales the till does not show to the backend first (chapters 18 and 20), and a sale that is not shown first cannot spend credit. The payment box says so. "Left open".
- **A parked sale keeps its customer.** It does not: a parked basket holds the cart (chapter 21). Whoever brings it back names the customer again.
- **The counter's wide layout.** Everything here was driven and looked at on the handheld. The D3 was not on the cable. Hand test 45.

| Step | What it does | The file to understand |
| --- | --- | --- |
| 36.1 | What the papers say about store credit | `packages/documents/src/receipt.ts` |
| 36.2 | The customer on the basket, and the one file that asks | `src/customers.ts` |
| 36.3 | What a payment by store credit needs | `src/payment.ts` |
| 36.4 | The sale is asked, and its answer is kept | `src/terminal.ts` |
| 36.5 | Goods back as store credit | `src/returns.ts` |
| 36.6 | The sheet and the payment box | `src/ui/Till.tsx` |
| 36.7 | On the device | `~/.positive-dev/ch36/*.sh` (the check scripts, outside the repository) |

---

## 36.1 What the papers say about store credit

**Why.** A receipt is data made in `packages/documents`; the device only draws it. So what a receipt and a credit note say about a customer and their credit is decided there first, with tests, before any screen exists.

```bash
pnpm --filter @positive/documents test
```

**On the receipt** (`packages/documents/src/receipt.ts`, in `saleReceipt`):

```ts
  // WS-081: when store credit was used, the receipt says what is left. The figure is the
  // backend's; a receipt printed before the backend answered says so instead of guessing.
  if (d.storeCredit) {
    b.push({ t: 'rule', dashed: true });
    if (d.storeCredit.balanceAfter === null) b.push({ t: 'text', text: w('creditLater'), size: 's' });
    else b.push(pair(w('creditLeft'), money(d.storeCredit.balanceAfter), true));
  }
```

**What to notice**

- **`balanceAfter` may be `null`, and then no figure is printed.** The function formats and arranges; it never works a balance out. A balance is the backend's answer or it is not on the paper.
- The payment line itself ("Store credit 10.00") needs nothing new: it is a payment by a method, like a card.

**Written around it**

| File | What to notice |
| --- | --- |
| the same file, `SaleReceiptData` and the head | `customer` (name and phone) under the buyer. A buyer is for the tax invoice; a customer is whom the shop knows; a receipt may carry both |
| the same file, `creditNoteReceipt` | `storeCredit: { issued, balanceAfter }` replaces "Paid back": "Given as store credit 40.00", then "Store credit now 40.00", or the line that the balance follows |
| `packages/documents/test/receipt.spec.ts` | Six more tests: both papers, both widths, Bangla numerals, a balance below zero printed as it is, and no figure when there is no answer |

**Check**

```text
 ✓ test/receipt.spec.ts > store credit on paper > a receipt names the customer and, when credit was used, says what is left 2ms
 ✓ test/receipt.spec.ts > store credit on paper > a receipt printed before the backend answered says so, and prints no figure it does not know 0ms
 ✓ test/receipt.spec.ts > store credit on paper > a sale to a customer without store credit says nothing about credit; a sale without a customer names none 0ms
 ✓ test/receipt.spec.ts > store credit on paper > a balance below zero is printed as it is 0ms
 ✓ test/receipt.spec.ts > store credit on paper > a credit note given as store credit: no cash, the customer, and what they hold now, on both papers 0ms
 ✓ test/receipt.spec.ts > store credit on paper > a credit note printed before the backend answered gives the credit and no balance; in Bangla too 0ms
```

## 36.2 The customer on the basket, and the one file that asks

**Why.** Customers are not copied to the terminal. A shop may have thousands, and the one thing about a customer that matters at the till, what they hold, is only true at the backend. So a customer is looked up when wanted, which needs a connection, and a sale never depends on it: it can always be made to nobody.

**The file** (`src/customers.ts`):

```ts
import { normalisePhone } from '@positive/documents';
import { api } from './api';
import * as basket from './basket';
import { one } from './db';
import { uuid } from './terminal';

// Customers at the till (POS-056, POS-150 to POS-154).
//
// Customers live at the backend and are not copied to the terminal: a shop may have thousands,
// and what matters about one (their store credit) is only true at the backend. So everything
// here asks, and needs a connection. A sale never does: it can always be made to nobody.
// The basket holds who was found (basket.setCustomer); this file is the only one that asks.
export interface Customer extends basket.Customer { version: number; note: string | null }
export interface Detail extends Customer { purchases: number; spent: number; refunded: number; lastSoldAt: string | null }
export interface Bought { id: string; invoiceNo: string; soldAt: string; total: number }

const ASK_MS = 4000;

// By a piece of the name, a piece of the phone (typed any way) or the code on a card.
export const find = async (q: string) => (await api<{ items: Customer[] }>(`/customers?q=${encodeURIComponent(q.trim())}&pageSize=8`, { timeoutMs: ASK_MS })).items;
// A card was scanned: the one customer with that code, or null.
export const byCode = async (code: string) => (await find(code)).find((c) => c.code === code.toUpperCase()) ?? null;
export const detail = (id: string) => api<Detail>(`/customers/${id}`, { timeoutMs: ASK_MS });
export const bought = async (id: string) => (await api<{ items: Bought[] }>(`/sales?customerId=${id}&pageSize=5`, { timeoutMs: ASK_MS })).items;

// What was typed about a customer: is it a name and a mobile number? (LOC-07, the shared rule.)
export const typed = (name: string, phone: string): 'name' | 'phone' | null => (!name.trim() ? 'name' : !normalisePhone(phone) ? 'phone' : null);

// A new customer, written down at the till. The key makes a second tap, or a retry after no
// answer, the same request: the backend answers both with the one customer.
export const add = (name: string, phone: string, key = uuid()) => api<Customer>('/customers', { method: 'POST', body: { name: name.trim(), phone }, key, timeoutMs: 6000 });
export const change = (c: Customer, patch: { name: string; phone: string }) => api<Customer>(`/customers/${c.id}`, { method: 'PATCH', body: { name: patch.name.trim(), phone: patch.phone, version: c.version }, timeoutMs: 6000 });

const onBasket = (c: basket.Customer): basket.Customer => ({ id: c.id, code: c.code, name: c.name, phone: c.phone, creditBalance: c.creditBalance });
// The sale is made to this customer.
export function attach(c: basket.Customer) {
  basket.setCustomer(onBasket(c));
  console.log(`POSITIVE_CUSTOMER ${JSON.stringify({ code: c.code, name: c.name, credit: c.creditBalance })}`);
}
export const detach = () => basket.setCustomer(null);

// Ask again what the basket's customer holds: before the payment box offers their credit, the
// figure should be the one of this moment. No answer leaves what was known.
export async function refresh() {
  const now = basket.get().customer;
  if (!now) return null;
  const fresh = await detail(now.id).catch(() => null);
  if (fresh && basket.get().customer?.id === now.id) basket.setCustomer(onBasket(fresh));
  return fresh;
}

// The shop's store credit method, if it has one and offers it: where a refund as credit goes.
export const creditMethod = () => one<{ id: string; name: string; nameBn: string | null }>("select id, name, name_bn as nameBn from payment_methods where type = 'store_credit' and enabled = 1") ?? null;
```

**What to notice**

- **`add` carries a key.** `POST /customers` is a creating route (chapter 2): a second tap on "Add", or a retry after no answer, must be the same request. The sheet keeps one key until the customer exists.
- **`refresh` never fails loudly.** No answer leaves what was known; the payment box then decides with `canAsk` (36.3), not with a stale figure.
- `typed` is the shared `normalisePhone`: the till and the backend cannot disagree about what a mobile number is.

**Written around it**

| File | What to notice |
| --- | --- |
| `src/basket.ts`, `Customer`, `setCustomer` | The basket holds who was found, with the balance as last answered. It may be set before the first scan; `clear()` takes it away with the sale |
| `src/basket.ts`, `scan` | A fourth thing a scan can be, tried last: a customer's card (`isCustomerCode`). The basket does not ask anybody; it raises a notice and the screen opens the sheet |
| `src/basket.ts`, `Parked` | The customer rides along with a payment in progress (so the app finds it again after a kill, chapter 22), not with a basket parked for later |
| `src/api.ts` | `key`: the `Idempotency-Key` header, for the first POST the app makes to a creating route |

## 36.3 What a payment by store credit needs

**Why.** `entryFor` is where a payment is made or refused, by the method's type (chapter 22). Store credit is a type with more conditions than keys: who, how much they hold, and whether the backend can be asked. The screen must not decide any of it.

**The rule** (`src/payment.ts`, in `entryFor`):

```ts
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
```

**What to notice**

- **Every "no" has its own reason**, and the box shows it at once: there is nothing a cashier could type to change it.
- **Left out, the amount is as much of what is left as the customer holds.** 10.74 to pay and 10.00 of credit offers 10.00.
- `has` is what the backend last said. It limits what is OFFERED. Whether the credit is really there is decided by the backend when the sale is asked (36.4): the till showed 20.00 in one check below while the backend had 3.00, and the sale was refused.
- The method is always shown, even when it cannot be used: a cashier who is told "needs a customer on the sale" learns how it works.

**Written around it**

| File | What to notice |
| --- | --- |
| `src/payment.ts`, `methods`, `CreditContext` | `store_credit` joins the types the app offers. The context is passed in: `entryFor` reads no state of its own |
| `src/till.ts`, `canAsk` | One question, used by the payment box and by `pay()`: is somebody the backend knows at the till (a PIN token), and does the sale carry no go-ahead given at this terminal |

## 36.4 The sale is asked, and its answer is kept

**Why.** Since chapter 18 a sale can be shown to the backend before it is made (`makeCashSale` with `ask`). For most sales that is a kindness: a changed price is caught while the customer is still there. For a sale that spends store credit it is the whole mechanism: the backend takes the credit, or refuses the sale, in one statement (chapter 35).

**The rule, written where the sale is made** (`src/terminal.ts`, above `makeCashSale`):

```ts
// Store credit (chapter 36). The balance is the backend's, so a sale that spends it MUST be
// asked: without `ask` it is refused here, before a number is taken. The backend then takes the
// credit or refuses the sale (STORE_CREDIT_INSUFFICIENT), and its answer says what is left.
// One case remains: the question went out and no answer came back. The customer is at the till
// and the request may have arrived, so the rule is the rule of every sale: it is stored here as
// sold and sent later. If the first try did arrive, the later one is that same sale. If it did
// not, the backend stores it as a sale paid offline, takes the credit and flags it.
```

**What is kept of an answer** (`src/terminal.ts`):

```ts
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
```

**What to notice**

- **Three outcomes, as for every asked sale.** Stored: the answer says what is left, and it is kept with the document. Refused: nothing happened, here or there; no number was used. No answer: see below.
- **No answer does not undo the sale.** This was the decision of the chapter. The request may have arrived: then the backend has the sale, the number and the credit, and a terminal that "refused" would know none of it, and would give the same number to the next sale. So the rule of every sale holds here too: stored as sold, sent later under the same id. If the first try arrived, the later one is that same sale. If not, the backend stores a sale paid offline, takes the credit even below zero and flags it for the manager (chapter 35 built exactly that). The cashier is told on the spot, and the receipt says the balance follows.
- **What makes that case rare** is 36.3: the method cannot be chosen once the till knows there is no connection. The window is the few seconds between choosing it and the answer.
- **The balance on paper comes from `creditAnswer(id)`.** For a sale that was asked it is stored with the document at once; for one sent later, `outbox.ts` stores it when the answer arrives. A reprint next week reads the same row. Nothing ever adds or subtracts a balance on the terminal.
- `customer` in the body is for this terminal (the receipt, a later return); the backend reads `customerId` and drops the rest.

**Written around it**

| File | What to notice |
| --- | --- |
| `src/terminal.ts`, `makeCashSale` | A payment by store credit without `ask`, or without a customer, is refused HERE, before a number is taken (`Refused`). Once per sale |
| `src/outbox.ts` | `answerText(answer)` instead of the flags alone: the one line that changed in the queue |
| `src/till.ts`, `pay` | Passes the basket's customer; `Paid.credit` is what the "paid" sheet shows |
| `src/receipt.ts`, `saleData` | The customer from the stored body; the balance from the stored answer |
| `src/ui/Till.tsx`, after a refusal | `STORE_CREDIT_INSUFFICIENT`: the customer is asked about again, so the till shows what they hold now. Store credit in the box is not "money taken": cancelling leaves nothing to hand back and nothing to record |

## 36.5 Goods back as store credit

**Why.** POS-132: instead of cash, credit. A credit note is a document the terminal makes and the queue sends (chapter 20), and giving credit needs no balance, so nothing about the refund itself changes. One thing is new: the slip should say what the customer holds now, and only the backend knows.

**The order of a refund** (`src/returns.ts`):

```ts
const CREDIT_WAIT_MS = 5000; // how long a credit note waits for the backend's answer before it prints without the balance

// Money back. The order is the till's order: recorded (and numbered), then the drawer, then the paper.
export async function refund(input: ReturnInput): Promise<Returned> {
  const made = await makeRefund(input);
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
```

**The wait** (`src/sender.ts`):

```ts
// Send what waits and come back when nothing waits any more, when there is no connection, or
// when `maxMs` have passed: whichever is first. For the one case where a paper wants a figure
// from the backend's answer (a credit note given as store credit); it never holds up a sale.
// It goes through round() like everything else, so there are never two senders.
export async function settle(maxMs: number) {
  const until = Date.now() + maxMs;
  let tried = false;
  while (Date.now() < until) {
    if (!running) {
      set();
      if (status.waiting === 0 || (tried && status.online === false)) return;
      tried = true;
      round(true).catch(() => {});
    }
    await new Promise<void>((ok) => setTimeout(ok, 150));
  }
}
```

**What to notice**

- **Recorded first, as always.** The credit note exists, numbered, before anything waits for anybody. The wait is only for the paper.
- **`settle` goes through `round()`**: there are never two senders, and the credit note goes out behind whatever was made before it.
- **Five seconds, then the slip prints without the figure.** It then says the balance follows; the credit is given when the credit note arrives.
- `creditRoute` offers it only for a sale that has a customer (the credit is theirs) in a shop whose store credit method is offered. The backend checks the same (chapter 35).

**Written around it**

| File | What to notice |
| --- | --- |
| `src/terminal.ts`, `makeRefund`, `KnownSale.customer` | `asCredit`: the route is the shop's store credit method, no rounding, no drawer. The customer is copied into the body for the slip |
| `src/returns.ts`, `findSale` | The customer of a sale: from this terminal's stored sale, or from the backend's answer for a sale made elsewhere |
| `src/returns.ts`, `creditNoteOf` | A route whose method is of the type `store_credit` prints as credit given, with the stored answer's balance |

## 36.6 The sheet and the payment box

**Why.** A screen holds no rule: it reads the basket and calls `customers.ts`, `payment.ts`, `till.ts`, `returns.ts`.

**The customer sheet** (`src/ui/Till.tsx`):

```tsx
// Whom the sale is made to (POS-056, POS-150 to POS-154): found by name, phone or the code on
// a card (typed or scanned), or written down as new. With a customer on the sale it shows who
// they are, what they hold and what they last bought. Everything here asks the backend
// (customers.ts); when it does not answer, the sheet says so and the sale goes on without.
function CustomerSheet({ first, now, onClose }: { first?: string; now?: basket.Customer; onClose: () => void }) {
  const { t, lang } = useWords();
  const mayEdit = staff.can('CUSTOMERS_EDIT');
  const [mode, setMode] = useState<'find' | 'new' | 'edit'>('find');
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<customers.Customer[] | null>(null);
  const [who, setWho] = useState('');
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [known, setKnown] = useState<customers.Detail | null>(null);
  const [bought, setBought] = useState<customers.Bought[]>([]);
  const key = useRef<string | null>(null); // one key for one new customer, however often "Add" is tapped
  const said = (e: unknown) => (e instanceof ApiError ? (e.error in ERRORS ? errorMessage(e.error as ErrorKey, lang) : e.message) : t('kNoAnswer'));
  const ask = async (work: () => Promise<void>) => { Keyboard.dismiss(); setBusy(true); setMessage(null); try { await work(); } catch (e) { setMessage(said(e)); } setBusy(false); };
  const look = (q: string) => ask(async () => { setFound(await customers.find(q)); });
  const card = (code: string) => ask(async () => { const c = await customers.byCode(code); if (c) { customers.attach(c); setMode('find'); } else setMessage(`${t('kNoCard')}: ${code}`); });
  // A card scanned while the sheet is open names the customer; anything else scanned here is said to be no card.
  useEffect(() => {
    basket.take((scan) => { const code = scan.code.toUpperCase(); if (isCustomerCode(code)) void card(code); else setMessage(`${t('kNotACard')}: ${scan.code}`); });
    if (first) void card(first);
    return () => basket.take(null);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Who is on the sale: what they hold and what they bought, as of now.
  useEffect(() => {
    setKnown(null); setBought([]);
    if (!now) return;
    let mine = true;
    customers.refresh().then((d) => { if (mine && d) setKnown(d); }).catch(() => {});
    customers.bought(now.id).then((rows) => { if (mine) setBought(rows); }).catch(() => {});
    return () => { mine = false; };
  }, [now?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const problem = customers.typed(who, phone);
  const add = () => ask(async () => {
    key.current ??= `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    try { customers.attach(await customers.add(who, phone, key.current)); key.current = null; setMode('find'); }
    catch (e) {
      // The phone is somebody's already: show who, to be picked.
      if (e instanceof ApiError && e.error === 'CUSTOMER_PHONE_TAKEN') { key.current = null; setFound(await customers.find(phone)); setMode('find'); }
      throw e;
    }
  });
  const save = () => ask(async () => { customers.attach(await customers.change(known!, { name: who, phone })); setKnown(null); setMode('find'); });
  // The buttons stand in the sheet's foot, which stays above the keyboard: on a handheld the
  // keyboard covers everything under the second field.
  const foot = mode === 'new' || mode === 'edit' ? (
    <View style={s.rowButtons}>
      <Button id="customer-back" quiet label={t('cancel')} disabled={busy} onPress={() => { setMode('find'); setMessage(null); }} />
      {mode === 'new'
        ? <Button id="customer-add" big grow label={t('kAdd')} disabled={busy || problem !== null} onPress={() => void add()} />
        : <Button id="customer-save" big grow label={t('save')} disabled={busy || problem !== null} onPress={() => void save()} />}
    </View>
  ) : now ? (
    <View style={s.rowButtons}>
      <Button id="customer-remove" quiet label={t('kTakeOff')} disabled={busy} onPress={() => { customers.detach(); setFound(null); setQuery(''); }} />
      {mayEdit ? <Button id="customer-edit" quiet label={t('kEdit')} disabled={busy || !known} onPress={() => { setWho(now.name); setPhone(now.phone); setMessage(null); setMode('edit'); }} /> : null}
      <Button id="customer-close" big grow label={t('done')} onPress={onClose} />
    </View>
  ) : (
    <View style={s.rowButtons}>
      <Button id="customer-close" quiet label={t('cancel')} onPress={onClose} />
      {mayEdit ? <Button id="customer-new" quiet label={t('kNew')} disabled={busy} onPress={() => { setWho(''); setPhone(/^[\d+\s-]{6,}$/.test(query.trim()) ? query.trim() : ''); setMessage(null); setMode('new'); }} /> : null}
      <Button id="customer-find" big grow label={t('find')} disabled={busy || query.trim().length < 2} onPress={() => void look(query)} />
    </View>
  );
  return (
    <Sheet footer={foot}>
      <Text style={s.barTitle}>{t('customer')}</Text>
      {message ? <Text style={[s.notice, s.bad]} testID="customer-message">{message}</Text> : null}
      {mode === 'new' || mode === 'edit' ? (
        <>
          <TextInput testID="customer-name" style={s.search} value={who} onChangeText={setWho} placeholder={t('kName')} placeholderTextColor="#8a93a0" maxLength={120} autoCorrect={false} />
          <TextInput testID="customer-phone" style={s.search} value={phone} onChangeText={setPhone} placeholder={t('kPhone')} placeholderTextColor="#8a93a0" keyboardType="phone-pad" maxLength={24} />
          {/* The line is always there, empty or not, so the sheet does not move while a name is typed. */}
          <Text style={s.lineSub} testID="customer-problem">{problem && (who || phone) ? t(problem === 'name' ? 'kBadName' : 'kBadPhone') : ' '}</Text>
        </>
      ) : now ? (
        <>
          <Text style={s.resultNo} testID="customer-who">{now.name}</Text>
          <Text style={s.lineSub} testID="customer-contact">{now.phone} · {now.code}</Text>
          <Row label={t('kCredit')} value={`৳ ${money((known ?? now).creditBalance)}`} id="customer-credit" />
          {known ? <Row label={t('kPurchases')} value={`${known.purchases} · ৳ ${money(known.spent)}`} id="customer-purchases" /> : null}
          {bought.map((x, i) => (
            <View key={x.id} style={s.row}><Text style={[s.rowLabel, s.grow]} numberOfLines={1} testID={`customer-bought-${i}`}>{x.invoiceNo} · {clock(x.soldAt)}</Text><Text style={s.rowValue}>{money(x.total)}</Text></View>
          ))}
        </>
      ) : (
        <>
          <TextInput testID="customer-q" style={s.search} value={query} onChangeText={setQuery} placeholder={t('kFind')} placeholderTextColor="#8a93a0" autoCorrect={false} returnKeyType="search" onSubmitEditing={() => { if (query.trim().length >= 2) void look(query); }} />
          {found === null ? <Text style={s.lineSub} testID="customer-hint">{t('kScan')}</Text> : null}
          {found && found.length === 0 ? <Text style={s.lineSub} testID="customer-none">{t('kNone')}</Text> : null}
          {(found ?? []).map((c, i) => (
            <Pressable key={c.id} testID={`customer-pick-${i}`} style={s.result} onPress={() => { customers.attach(c); setFound(null); setQuery(''); }}>
              <View style={s.grow}><Text style={s.resultNo} numberOfLines={1}>{c.name}</Text><Text style={s.lineSub}>{c.phone} · {c.code}</Text></View>
              {c.creditBalance ? <Text style={s.linePrice}>৳ {money(c.creditBalance)}</Text> : null}
            </Pressable>
          ))}
        </>
      )}
    </Sheet>
  );
}}
```

**What to notice**

- **`basket.take`**: while the sheet is open every scan is its own. A card names the customer; anything else is said not to be a card, and the basket is not touched.
- **The buttons are in the sheet's foot.** See "Mistakes".
- **"New" and "Change" are drawn only for someone who may** (`staff.can('CUSTOMERS_EDIT')`, a handheld's or a counter's). Floor staff find a customer and sell to them.
- A phone that is taken does not end in an error only: the customer who has it is listed, to be picked.

**Written around it**

| File | What to notice |
| --- | --- |
| `src/ui/Till.tsx`, `Till` | A "Customer" button; a row with the name and what they hold; a card scanned at the till opens the sheet |
| the same, `Pay` | `credit` is handed to `entryFor`. The box asks again what the customer holds when it opens. For store credit the amount shown is `offered`, and "Amina Begum holds ৳ 10.00" stands under it |
| the same, `PaidView`, `Return`, `ReturnedView` | "Store credit left", or that the backend did not answer; a button "As store credit to Amina Begum" above the reason field; what was given and what they hold now |
| `src/ui/words.ts` | 32 words, English and Bangla |
| `apps/backend/scripts/dev.py` | `credit [poisha]`: the store credit method and the customer a check needs, and her balance set to a figure |

## 36.7 On the device

Sunmi V2s (`POS-V2s`, 58 mm), terminal T4 of the development shop, a debug build fed by Metro, the backend on the Mac through `adb reverse`. Scans are sent from the computer (`posdev://run/scan-<code>`), taps by test id (`apps/pos/scripts/ui.sh`). The printer was **staged to fail** for every sale and return (`posdev://run/fail-prints`): nobody was there to watch paper, so each paper was drawn as the picture the printer would get (`draw-sale`, `draw-credit`) and looked at instead. Real paper is hand test 43.

The customer `Amina Begum`, 01712345678, card `C0000001`, and the shop's store credit method were made at the backend first (`apps/backend/scripts/dev.py credit 0`). Money is in poisha where the backend speaks, in taka where the till does.

**A. A customer on the sale** (found by phone, written down new, a card scanned, a sale to her):

```text
at the backend: "creditBalance": 0
signed in: Karim (cashier)
== found by a piece of the phone
hint: Or scan the customer's card
found: Amina Begum 01712345678 · C0000001 
on the sale: Amina Begum | 01712345678 · C0000001 | credit ৳ 0.00 | 6 · ৳ 61.48
log: POSITIVE_CUSTOMER {"code":"C0000001","name":"Amina Begum","credit":0}
the till says: Amina Begum
== taken off, and a new one written down at the till
a bad number: This is not a Bangladesh mobile number
typed: Babul | 01800255811 | []
added: Babul | 01800255811 · C0000003 | 
backend: C0000003 Babul 01800255811
== a card scanned at the till
sheet: Amina Begum | 01712345678 · C0000001
the till says: Amina Begum
an unknown card, scanned in the sheet: No customer has this card: C9999999
a barcode, scanned in the sheet: That is not a customer card: 8940110000014
her card, scanned in the sheet: Amina Begum
== a sale to her, in cash (the printer is staged to fail)
basket: ৳ 10.00 | Amina Begum
paid: GPOS Feature and Drivers Test|Karim (cashier)|Connected|বাংলা|Returns|Close shift|Lock|Dev|Search by name or code|Scan an item, or search for it|Paid 
log: POSITIVE_PAID {"invoiceNo":"DH01-T4-2627-000010","asked":"stored","receiptStartedMs":null,"printed":false,"tries":3}
after: customer on the till ''
backend: sales 113074 -> 113075; the last: DH01-T4-2627-000010 total 1000 to Amina Begum offline false
drawn: "width":384,"height":1058
== finished
```

**B. Goods back as store credit** (as the manager; the rice of the sale above):

```text
signed in: Rahim (manager); Amina holds 0
== the rice she bought comes back, as store credit
the sale: DH01-T4-2627-000010 · 02-12 23:28
to give back ৳ 10.00; offered: 1 button "As store credit to Amina Begum"
done: Credit note · DH01-T4-2627-CN000002 | Given as store credit to Amina Begum | ৳ 10.00 | Store credit now: ৳ 10.00 | Receipt NOT printed: out of paper (staged)
log: POSITIVE_CREDIT_GIVEN {"creditNoteNo":"DH01-T4-2627-CN000002","issued":1000,"balanceAfter":1000,"name":"Amina Begum"}
backend: Amina holds 1000; ledger: refund 1000 -> 1000 DH01-T4-2627-CN000002; the route: store_credit 1000 done
drawn: "width":384,"height":1217
== finished
```

**C. The credit spent** (AC-27: all of it with cash for the rest, then part of a larger balance):

```text
set: "creditBalance": 1000
== all of it spent on oil (10.74): 10.00 from her credit, the rest in cash
the till: Amina Begum · ৳ 10.00 | to pay ৳ 11.00
store credit chosen: Amina Begum holds ৳ 10.00 | it would settle ৳ 10.00 | problem []
taken: Store credit | left ৳ 0.74
paid: ৳ 0.00 change | Store credit left: ৳ 0.00
log: POSITIVE_PAID {"invoiceNo":"DH01-T4-2627-000005","asked":"stored","credit":{"used":1000,"balanceAfter":0},"receiptStartedMs":null,"printed":false,"tries":3}
backend: Amina holds 0; ledger: sale -1000 -> 0 DH01-T4-2627-000005; payments: cash 74, store_credit 1000
drawn: "width":384,"height":1228
== part of it: she is given 25.00 at the back office and spends 4.00 of it on rice
set: "creditBalance": 2500
the sheet: credit ৳ 25.00 | 3 · ৳ 31.48 | last: DH01-T4-2627-000005 · 02-12 23:05
offered: Amina Begum holds ৳ 25.00 | ৳ 10.00
typed: ৳ 4
taken: Store credit | left ৳ 6.00
paid: Store credit left: ৳ 21.00
log: POSITIVE_PAID {"invoiceNo":"DH01-T4-2627-000006","asked":"stored","credit":{"used":400,"balanceAfter":2100},"receiptStartedMs":null,"printed":false,"tries":3}
backend: Amina holds 2100; ledger: sale -400 -> 2100 DH01-T4-2627-000006
== finished
```

**D. Every way it is refused.** "No connection" is staged: the backend's listener is killed.

```text
== no customer on the sale
said: Store credit needs a customer on the sale
== a customer who holds nothing
set: "creditBalance": 0
said: This customer has no store credit
== more than she holds, and more than is left
set: "creditBalance": 500
offered: Amina Begum holds ৳ 5.00 | it would settle ৳ 5.00
8.00 typed: More than the customer holds
৳ 11 typed: More than is left to pay
== the balance changed somewhere else between the box and Confirm: the backend refuses, nothing is sold
set: "creditBalance": 2000
offered: Amina Begum holds ৳ 20.00 | ৳ 10.00
meanwhile, at the back office: "creditBalance": 300
the till says: The customer does not have this much store credit.
the basket: ৳ 10.00 for Amina Begum · ৳ 20.00
backend: sales 113071 -> 113071; she holds 300
then in cash, with the number that was not used:
log: POSITIVE_PAID {"invoiceNo":"DH01-T4-2627-000007","asked":"stored","receiptStartedMs":null,"printed":false,"tries":3}
== no connection (staged: the backend is stopped)
set: "creditBalance": 2000
the till: No connection 0 min
said: Store credit needs a connection: the balance is at the backend
looking a customer up: The backend did not answer. Customers need a connection; the sale does not.
the sale goes on without: 
log: POSITIVE_PAID {"invoiceNo":"DH01-T4-2627-000008","asked":"no answer","receiptStartedMs":null,"printed":false,"tries":3}
```

**E. The question was sent and no answer came** (staged: the listener is killed in the second before Confirm). The sale is stored as sold; when the connection is back the backend takes the credit and flags the sale:

```text
the till: Connected; set: "creditBalance": 2000
== the question was sent and no answer came (staged: the backend is stopped just before Confirm)
offered: Amina Begum holds ৳ 20.00 | ৳ 10.00
paid: No answer from the backend: the store credit is checked when the sale is sent
log: POSITIVE_PAID {"invoiceNo":"DH01-T4-2627-000009","asked":"no answer","credit":{"used":1000,"balanceAfter":null},"receiptStartedMs":null,"printed":false,"tries":3}
drawn: "width":384,"height":1185
the backend is still stopped; the till: No connection 0 min · 1; she holds, at the backend, 2000
after the connection is back: Connected
backend: DH01-T4-2627-000009 offline true flags payment_needs_connection; she holds 1000
drawn: "width":384,"height":1167
== finished
```

**F. Changed at the till, a phone that is taken, and who may:**

```text
== changed at the till
before: Babul | 01800255811 · C0000003
after: Babul Mia | []
backend: Babul Mia version 2
== a new customer with a phone the shop already has
said: A customer with this phone number already exists.
and shows whose it is: Amina Begum 01712345678 · C0000001 
== floor staff may sell to a customer, and may not write one down
signed in: Salma (floor)
buttons: customer-close customer-find customer-hint customer-q 
attached: Amina Begum; buttons: customer-bought customer-close customer-contact customer-credit customer-name customer-purchases customer-remove customer-who 
```

**What was looked at by eye.** Screenshots of the handheld: the customer sheet with a customer on the sale; the new-customer form with the keyboard up (the two buttons stand above it); the payment box with store credit chosen; the sheet after a return as credit. The pictures sent to the printer: a receipt naming the customer; a receipt with "Store credit left 0.00"; the receipt of part E before the answer ("the balance follows") and after it; a credit note with "Given as store credit 10.00 / Store credit now 10.00".

**What was staged or not done.** No paper came out of a printer. No real card was scanned by a real scanner. The counter (D3) was not connected: the wide layout of the sheet and of the payment box was not seen. `not_with_approval` and `not_in_exchange` (36.3) were not driven on the device. The backend's own tests of chapter 35 cover what the backend does with each of these sales; nothing in the backend changed.

The whole finishing run, with both servers stopped:

```text
== typecheck
== lint
apps/web lint: Found 0 warnings and 0 errors.
apps/backend lint: Found 8 warnings and 0 errors.
== documents
      Tests  44 passed (44)
== pricing
      Tests  82 passed (82)
== web unit
      Tests  37 passed (37)
== e2e 1
 Test Files  17 passed (17)
      Tests  339 passed (339)
== e2e 2
 Test Files  17 passed (17)
      Tests  339 passed (339)
== e2e 3
 Test Files  17 passed (17)
      Tests  339 passed (339)
== backend unit
      Tests  19 passed (19)
== browser
REHEARSAL rows: 26667
REHEARSAL file read in the browser: 0.4 s
REHEARSAL checked: 5.7 s
REHEARSAL imported: 38.0 s
REHEARSAL opening stock: 26667 lines, worth 165299557.42
REHEARSAL at the backend: 20000 products, 26667 variants, 36667 barcodes
REHEARSAL the same file again
REHEARSAL file read in the browser: 0.4 s
REHEARSAL checked: 3.2 s
REHEARSAL imported: 3.3 s
REHEARSAL wiped: 3.4 s
REHEARSAL after the wipe, again
REHEARSAL file read in the browser: 0.4 s
REHEARSAL checked: 5.8 s
REHEARSAL imported: 50.1 s
  73 passed (3.8m)
== finished
```

## Routes added

None. The app now calls `GET /customers`, `POST /customers`, `PATCH /customers/:id`, `GET /customers/:id` and `GET /sales?customerId=` of chapter 35.

## Mistakes found while building

- **The buttons were under the keyboard.** The new-customer form had its "Cancel" and "Add" under the two fields; on the handheld the keyboard covered them (seen in the first screenshot with the keyboard up, as CLAUDE.md asks for every new sheet). They moved to the sheet's foot, which stays above the keyboard.
- **A run that broke left money "taken".** A check looked for the store credit button by reading the text of `pay-method-N`; a button's test id is on the button, not on its words, so it found nothing, went on tapping, and left a cash part in the payment box. The app did what chapter 22 built: after the restart it opened the payment in progress again, and every later step of the script tapped into that box. Cleared by hand; the method's place is now worked out from the backend's list.
- **"Confirm did nothing" was the till being right.** Staging "no answer", the script stopped the backend, then sent a development link, then tapped Confirm. A link wakes the app, waking makes the sender look, the sender found no backend, and the payment box withdrew store credit before the tap arrived. The link now goes first.
- **The first keys after a start can be lost when sent in a burst.** `adb shell input text abcdefgh` into the first field typed after the app started gave `aefgh`: three characters arrived while the debug build was drawing for the first time. Measured twice; the second field and every later one were complete. A hand cannot type that fast; a script types the first field key by key (`slow` in the check scripts).
- **After a refusal the till showed the old balance.** The backend had said "not this much", and the row on the till still said 20.00. It now asks again.
- **A customer called "D".** The first run of part A typed a name into the form while its keys were being lost (above) and added her. She is in the development shop, with the card C0000002.

## Versions pinned in this chapter

None.

## Alternatives rejected

- **Copying customers to the terminal**, to search with no connection. The search would work and the balance would be wrong, and a wrong balance offered with no connection is the one thing that must not happen.
- **Undoing the sale when no answer comes.** It looks safer and is not: the request may have arrived. Then the backend holds a sale, a number and the credit, and the terminal holds nothing and hands the same number to the next customer. Every way out of that needs the terminal to remember a sale it "did not make".
- **Working the new balance out on the terminal** (what she held, minus what was spent). It would print a figure on every receipt, and sometimes a wrong one. The paper prints the backend's figure or says it follows.
- **A separate store credit slip.** Two papers for one event; the credit note and the receipt already are the paper.
- **A void when store credit is refused.** No number was taken, so there is nothing to void (chapter 22).

## Left open

- Store credit on a sale that carries a manager's go-ahead, and as the payment of an exchange: both would need those sales to be asked first.
- A parked sale does not keep its customer.
- The wide layout on a counter, real paper, a real card under a real scanner: hand tests 42 to 45.
- A customer's phone cannot be searched with no connection. That is by design; the customer's question list has "customer cards".

## The prompt that builds this chapter

```text
Read HANDOFF.md ("For the session that takes over"), CLAUDE.md and docs/chapters/chapter-18, -20, -22 and -35.

Build chapter 36: customers and store credit at the till. The backend does not change. A device is on the cable.

packages/documents/src/receipt.ts
- saleReceipt: `customer` (name, phone) in the head; `storeCredit { used, balanceAfter | null }`: "Store credit left" with the figure, or a line that the balance follows. creditNoteReceipt: `storeCredit { issued, balanceAfter | null }` in place of "Paid back". Never work a balance out. Tests on both widths and in Bangla.

apps/pos/src
- customers.ts: the only file that asks the backend about customers (find, byCode, detail, bought, add with an Idempotency-Key, change, refresh). Nothing is copied to the terminal.
- basket.ts: `customer` on the basket (may be set before a scan; cleared with the sale); a scan is tried last as a customer card and raises a notice; the customer rides with a payment in progress, not with a parked basket.
- payment.ts: method type store_credit in `methods()`; `entryFor(..., credit)` with a reason for every refusal: no customer, no connection, a manager's go-ahead on the sale, an exchange, no credit, more than is left, more than they hold, twice.
- terminal.ts: PaymentEntry store_credit; such a sale needs `ask` and a customer or is Refused before a number is taken; `answerText`/`creditAnswer` keep and read what the backend's answer says about store credit; no answer stores the sale as sold, as for every sale. makeRefund: `asCredit`.
- outbox.ts stores `answerText(answer)`. sender.ts: `settle(maxMs)` through round().
- returns.ts: `creditRoute(sale)` (the sale has a customer, the shop offers the method); refund(): recorded, then up to five seconds for the queue, then the slip with the stored answer's balance or without.
- receipt.ts: customer from the stored body, balance from the stored answer.
- ui/Till.tsx: a Customer button and row; CustomerSheet (find, scan, new, change, what they hold and bought; buttons in the sheet's foot; New and Change only with CUSTOMERS_EDIT); Pay shows what the customer holds and every refusal at once; PaidView, Return, ReturnedView. Every word in ui/words.ts in two languages; every control a testID.
- apps/backend/scripts/dev.py: `credit [poisha]`.

Prove on the device, with the printer staged to fail and every paper drawn and looked at: found by phone, added, a card scanned at the till and in the sheet, a sale to a customer; a return as store credit with the new balance; all of it spent, part of it spent; refused without a customer, with no credit, above what they hold, above what is left, when the balance changed elsewhere (nothing sold, the number not used), with no connection; the ask that got no answer (stored as sold, flagged at the backend afterwards); changed at the till; who may not add. Send no development link between stopping the backend and a tap that depends on it. Type the first field of a run key by key.

Do not: copy customers to the terminal; compute a balance on the terminal; undo a sale because no answer came; let a screen decide whether credit may be used; add a void; print unattended.

Finish as CLAUDE.md says; one commit `ch36: ...` in the owner's name, tag, no push.
```

## Hand tests waiting for the owner (all chapters so far)

Carried forward from chapter 35 and added to. By the owner's word these are done together, in a chapter of their own, the last before the payment gateways; none is waited for before then.

| # | From | Do this | Should happen |
| --- | --- | --- | --- |
| 2 | ch20 | Refund one item; read the printed credit note on 58 mm (80 mm: done 2026-12-02) | Its own number and the invoice's number each on one line, minus amounts, "Paid back in cash" |
| 4 | ch21 | Give a weighed product the item number the shop's label scale prints (as a barcode), set `scale.weight_label_prefix`, scan a real label | A line with the label's weight to the gram |
| 5 | ch21 | Two real terminals: park a sale on one, open Held on the other, take it; then tap it on the first | The second gets the basket; the first says "Already taken at the other terminal" |
| 6 | ch21 | Sell a weighed item, an item not listed and a buyer in one sale; read the receipt on 58 mm (80 mm: done 2026-12-02) | Weight with its unit, the typed name, the buyer's name and BIN |
| 11 | ch22 | Close a shift that had card and transfer payments; read the printed shift report on 58 mm (again, after the fix; 80 mm: done 2026-12-02) | Under "Not in the drawer": each method on a line of its own, under it the number of payments and the amount; "Cash out 0.00" when nothing was taken out; expected cash counts cash only |
| 13 | ch22 | With a real slip from the bank's card terminal: key its approval code and last four digits (AC-22, the POS half) | The sale completes; the slip's figures are on the receipt |
| 14 | ch23 | Sign in to the back office on the Mac; pick the shop; search a product by name and by scanning a barcode into the search box with the gun; switch to Bangla and read a few pages | The product is found both ways; the Bangla reads right (or note what does not) |
| 15 | ch23 | Make a product with a barcode in the back office; on a terminal, wait for the next sync (or sign in again) and scan it. Then change its price in the back office and sell it again | The till sells it at the first price, then at the new one |
| 16 | ch23 | Open the back office on a real phone (same Wi-Fi; start it with `pnpm exec next dev -p 3001 -H 0.0.0.0` and use the Mac's address): the list, a product, categories, the stock list, a stock document | Nothing is cut off; every button can be reached with a thumb |
| 17 | ch23, ch24 | Take the pilot shop's real product list (Excel), with its stock column if it has one, to "Import a list" in a trial shop: match its columns, give the opening day, check, read the rows left out, import, wipe, import again (REL-11, AC-23) | The reasons make sense for that list; after the second import the stock list's value is what it was after the first; note what the list has that the page could not take |
| 18 | ch24 | In the back office write a stock-in of 10 for one product (with the gun in the "Find a product" box). Sell 2 of it at a till. Open the product's line in the stock list | The ledger shows the stock-in and, above it, the sale with the till's time; the level is 8 |
| 19 | ch24 | Count one shelf: Stocktake, add five products by scanning, type what you count, "Keep the count for later"; open it again from the documents, finish, Submit | Held, nothing changes; after Submit each line shows what the books said and the difference, and the stock list shows the counted figures |
| 20 | ch24 | Mark a product "sold out" in the stock list; look at the till after its next sync | The till treats it as sold out (or note what it shows) |
| 21 | ch25 | In the back office give an employee a new PIN (Staff). On a terminal, after its next sync, sign in with the new PIN, then try the old one; the same with the terminal's Wi-Fi off | The new PIN signs in, the old one is refused, with and without a connection |
| 22 | ch25 | In Shop, Settings, change "Cash is rounded to" to 5 taka and "Selling what the books say is not there" to "Refuse". After a terminal's next sync, sell something for cash, and try to sell something with no stock | Cash is rounded to 5 taka; the sale of what is not there is refused |
| 23 | ch25 | In Shop, Payment methods, add "bKash (printed QR)" with its fee and "The cashier must type a reference". Look at the till's payment screen after its next sync; then untick "Offered at the till" and look again | The method is there at its place and asks for a reference; switched off, it is gone |
| 24 | ch25 | Open Staff, Roles (one role opened) and the five tabs of Shop on a real phone, in Bangla; read the words | Nothing wider than the screen; note every word a native reader would change |
| 25 | ch26 | In the back office make a promotion "10% off" one product, starting now. After a terminal's next sync scan that product; then "End it now" in the back office, and after the next sync scan it again | The till takes 10% off and the receipt shows it; after the end it sells at the full price |
| 26 | ch26 | Products, "Change many prices": raise one category by 5%, rounded to the nearest 1 taka; note two of the new prices shown; change them. After a terminal's next sync scan those two products | The till charges exactly the two prices the page showed |
| 27 | ch27 | On a terminal sell a few things, one of them by card, refund one item, close the shift and keep its printed report. In the back office open Reports for today: Overview, Payments, Daily close | Total, the card's total and the cash expected agree with the printed shift report; the daily close says every shift is closed |
| 28 | ch27 | Download the overview and the product list as Excel; open both in Excel or Numbers on the Mac, and one on a phone | Amounts are numbers that can be added up; Bangla names read right; nothing is cut off |
| 29 | ch28 | Open a real sale that has a buyer's name and BIN (one above BDT 25,000) in Sales, "Invoice on A4", and print it on paper from the Mac. Show it to the accountant | One page, nothing cut off, Bangla names readable; note what the accountant says a VAT invoice must also carry |
| 30 | ch28 | Take one day's real statement for bKash or the bank's card terminal (or type one from that day's slips). In Reconcile pick the method and the day and compare | Payments match by their reference; note what the file's columns are called and whether it could be used without editing |
| 31 | ch30 | In Purchasing add a real supplier, write a real order to them (find two products by scanning their barcodes with a gun into the search box), "Save and mark as sent", "On paper", print it on A4 | The scan puts the product on the order; one page with the shop, the supplier, the lines and the total; Bangla product names readable |
| 32 | ch30 | When goods of that order arrive, open the order with the supplier's bill in hand: receive a part at the bill's costs, with a batch and an expiry for one line; later the rest | The order shows what is still to come; Stock shows the new quantities; the product's ledger shows a stock-in named with the order's number; note whether the bill's costs are with or without VAT |
| 33 | ch31 | In the stock list set a minimum for ten products that really sell; on each product's page choose whom it is bought from. After a week of real sales open Purchasing, "To order" | The products at or below their minimum stand under their suppliers; "Sells a day" looks like what the shop knows; type "Order each time" for two, "Make a draft order", read the draft and send it |
| 34 | ch31 | Send real goods back: open the order they came with, "Send some back" on that delivery, type how much, why; "On paper", print it and let the supplier's man sign | Stock falls by what went back; the paper names the supplier, the goods and "Owed by the supplier"; note whether the amount is what the supplier agrees to credit |
| 35 | ch32 | On the handheld sign in, tap "Price check", pull the scanner's trigger on three things from a shelf, one of them on promotion | Each shows its name, price and stock; the promotion shows both prices; nothing appears in the sale; close the sheet, scan again, and it is added |
| 36 | ch32 | With the counter beside it: on the handheld's price check mark a thing sold out; scan it at the counter; then "Back on sale" and scan again | The counter says it is sold out within seconds, and sells it again after |
| 37 | ch33 | On the handheld as floor staff: "Floor", "Receive", pull the trigger on three real things (one of them twice), tap a line and type its cost, a batch and an expiry, "Send" | Each scan adds one; the stock list in the back office shows the new quantities and the batch |
| 38 | ch33 | Count a real shelf: "Floor", "Count", scan twenty things, "Hold"; close the app; next morning (or on a second handheld) take the count up from "Counts on hold", go on, "Send"; sell one of the counted things at the counter in between | The count is where it was left; the differences are posted; the sale made in between is not undone (AC-15) |
| 39 | ch34 | On the handheld: price check, scan a real thing, "Label"; then scan the printed bars with the gun or the handheld's scanner at the till | A slip with the name, the price and bars; the scan sells that thing |
| 40 | ch34 | Write and send a real order in the back office; when it arrives, on the handheld "Floor", "Against an order", pick it, scan what came (leave one line short), type a batch and expiry, "Send", "Print" | The sheet and the slip say what is still to come; the back office shows the order with the same figures and the stock with the batch (AC-14) |
| 41 | ch35 | In the back office, "Customers", "Customers from a file": choose the shop's real customer list (Excel or CSV with the columns Name, Phone and Note) | The notice says how many were added and which rows could not be read; they are in the list with card codes; the same file again adds nobody |
| 42 | ch36 | Print the code `C0000001` as a barcode (Code 128; any barcode maker), and scan it with the gun at the counter and with the handheld's own scanner, with nothing in the basket and again with the customer sheet open | The customer sheet opens with that customer on the sale; in the open sheet the scan names her; a product's barcode scanned in the open sheet is said not to be a card and is not added |
| 43 | ch36 | With paper in the printer, on 80 mm (D3) and 58 mm (V2s): sell to a customer, take one thing back "As store credit", then sell to her again and pay part with "Store credit" | The credit note says "Given as store credit" and "Store credit now" with the same figure as the back office's ledger; the receipt names her and says "Store credit left"; no label breaks badly on either width |
| 44 | ch36 | With a customer who holds credit on the sale, switch the Wi-Fi off, wait for "No connection", open the payment box and choose "Store credit"; then pay in cash | The box says store credit needs a connection and Confirm stays grey; the cash sale goes through and is sent when the Wi-Fi is back |
| 45 | ch36 | On the counter (D3): open "Customer", find one, write a new one down, and pay a sale partly with store credit | The sheet and the payment box are laid out for the wide screen, nothing is cut off, and the customer's display shows the total as before |

# Chapter 18: What a cashier may do with a price

A cashier can give a discount on a line or on the whole sale, and type a new price. The till knows that person's limits and asks for a manager's PIN beyond them. Before a customer pays, the sale is shown to the backend when there is a connection, so a price that has changed is caught while the customer is still at the till. And a sale now carries the name of each line, so a receipt printed again next month says what it said today.

Tag `ch18`. The backend changed in one place: a sale may carry its lines' names.

**How to read this chapter.** As before. The checks need the backend and one device on USB; they were run on a Sunmi V2s.

```bash
git diff --stat ch17 ch18
git show ch18:apps/pos/src/terminal.ts
```

Paths are inside `apps/pos/` unless they start with another top folder.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| Line and order discount, price change at the till, within the role's limits; a manager's PIN beyond them (section 6.3; chapter 2's roles and limits; chapter 5's approvals) | 18.1, 18.4 |
| Online, a mismatch is refused before payment; offline, the sale is stored as sold and flagged (section 10; chapter 5) | 18.2 |
| A request does not keep the customer waiting longer than the shop's setting (`selling.request_timeout_seconds`, OFF-16) | 18.2 |
| An invoice is kept unaltered and can be reproduced at any time (TAX-09) | 18.3 |

Not in this chapter: an oversell that needs a manager's PIN when the backend is asked (the refusal is shown; the PIN flow for it is not built); buyer details for large invoices (TAX-04); items not in the catalogue; a basket kept through a restart.

| Step | What it does | The file to understand |
| --- | --- | --- |
| 18.1 | Discounts and prices in the basket, and what needs a manager | `src/basket.ts` |
| 18.2 | Asking the backend before payment | `src/terminal.ts` |
| 18.3 | The names on a sale | `apps/backend/src/v1/sales/sale/` and `src/receipt.ts` |
| 18.4 | The screen | `src/ui/Till.tsx` |
| 18.5 | On a device | (the check) |

---

## 18.1 Discounts and prices in the basket, and what needs a manager

**Why.** The pricing engine has understood a cashier's discount and a typed price since chapter 4, and the backend has checked them against the cashier's limits since chapter 5. Two things were missing on the terminal: somewhere in the basket to hold them, and the same question the backend will ask, asked before the sale is made.

**The part to understand:** in `src/basket.ts`.

```ts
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
```

```ts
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
```

**What to notice**

- **A discount is data on a line**; the engine does the arithmetic. `cart()` is the one place the basket becomes what `priceCart` and the backend's `saleDto` both read.
- **`needs()` is `SaleService.checkApprovals` asked early**, with the same function (`checkDiscountLimits` of `packages/pricing`) and the limits the terminal holds for whoever is signed in (chapter 17). Two questions: is a discount above the limits, was a price typed.
- **A go-ahead is kept per permission, for this sale.** An empty basket is a new sale: `set` drops the discount and the go-aheads with the last line.
- A line the cashier has changed no longer merges with a fresh scan of the same item: the second scan is a new line at the normal price.
- `names()` is 18.3.

**Check.** Step 18.5.

---

## 18.2 Asking the backend before payment

**Why.** Chapter 12 made every sale the same way: stored on the terminal as sold, sent later. That is right once money has changed hands. But a terminal whose prices are a day old will happily sell at yesterday's price, and the manager reads about it in tomorrow's flags. While the customer is still standing there it can be put right. So when the backend can be asked, it is asked first, with the sale marked as not yet paid; chapter 5 built exactly this answer (`offline: false`: refuse, with the reason).

**The part to understand:** `makeCashSale` in `src/terminal.ts`.

```ts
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
```

**What to notice**

- **Three answers, and the sale exists on the terminal in two of them before anything else happens.** Stored: written here as already sent. No answer: written here as sold, to be sent. Refused: nothing is written, and the number stays free, because the counter is only raised in the transaction that stores a sale.
- **"No answer" is not an error.** No connection, or no reply within the shop's setting: the till sells as it did in chapter 12. The customer waits at most that long, once.
- **The id is made before asking and is the same in every case.** That is what makes the next point safe.
- **The answer can be lost after the backend stored the sale.** Then the terminal holds the same sale as "made offline, to be sent", and the upload is answered `IDEMPOTENCY_KEY_REUSED`: this id exists with a different body. `outbox.ts` now reads that, for a sale, as what it is. The id is the terminal's own, so what the backend has under it is this sale: it fetches it and marks the document sent.

```ts
      // "A different document already has this id": for a sale that was first shown to the
      // backend while the customer waited (terminal.ts) this means the backend did store it then,
      // and only its answer was lost. The id is ours, so what is there under it is our sale.
      if (e instanceof ApiError && e.error === 'IDEMPOTENCY_KEY_REUSED' && (await api<{ flags?: unknown[] }>(doc.path).then((there) => { db.executeSync("update documents set state = 'sent', sent_at = ?, answer = ? where seq = ?", [new Date().toISOString(), JSON.stringify(there.flags ?? []), doc.seq]); return true; }).catch(() => false))) { report.sent++; continue; }
```

**Around it**

| File | What |
| --- | --- |
| `src/api.ts` | `timeoutMs`: a request given up after that time fails like a missing connection. And the employee's PIN token, sent with every request once there is one |
| `src/staff.ts`, `signIn` | With a connection, also asks the backend for the person's PIN token (the PIN is in hand at that moment). Without one the till does not ask before payment: the backend would not know who is asking |
| `src/till.ts`, `payCash` | Asks when there is a token and the sale carries no manager's go-ahead. A go-ahead was given at this terminal; online the backend wants a one-time authorisation made at that moment, so such a sale goes the offline way, with `approvedBy`, which the backend checks all the same |

**Check.** Step 18.5.

---

## 18.3 The names on a sale

**Why.** A sale stored which variant was sold, not what it was called. The terminal looked the name up when printing, so a reprint after a rename printed the new name (chapter 13 wrote this down as a weakness). The backend had the mirror image of it: it stored the names the catalogue had when the sale *arrived*, which for a sale made offline may be days after it was printed.

**The parts to understand.** The sale may say its names (`apps/backend/src/v1/sales/sale/dto/sale.dto.ts`):

```ts
  // What each line was called on the receipt the terminal printed, by the cart line's id.
  // A sale made offline may arrive after a product was renamed; the invoice in the customer's
  // hand says the old name, and so must the stored one (TAX-09). Left out, the lines get the
  // names the catalogue has when the sale arrives.
  names: z.record(id, z.object({ name: z.string().trim().min(1).max(160), nameBn: z.string().trim().max(160).nullable().optional() })).optional(),
```

and the backend stores them when they are there (`sale.service.ts`):

```ts
            const printed = dto.names?.[l.id]; // as the terminal's receipt said it
            ...
              name: line?.open?.name ?? printed?.name ?? name?.name ?? '(unknown item)', nameBn: printed ? printed.nameBn ?? null : name?.nameBn ?? null,
```

**What to notice**

- The terminal is the issuer of the invoice. What it printed is the invoice; the backend's job is to keep that, not to improve it.
- No migration: `sale_lines.name` was always there. Only where the value comes from changed.
- On the terminal, `src/receipt.ts` reads the names from the stored document first, and from the catalogue only for sales made before this chapter.

**Check**

```bash
cd apps/backend && pnpm test:e2e
```

```
 Tests  187 passed (187)
```

One is new: a sale that says its names is stored with them, offline and online; one that does not gets the catalogue's; a name for a line that is not there does nothing; an empty name is refused.

---

## 18.4 The screen

**The part to understand:** the sheet `Edit` in `src/ui/Till.tsx`, and what the till does with its answer.

```tsx
// A discount (percent or amount) on a line or on the whole sale, or a new price for a line.
type Change = { discount: Discount | null } | { price: number | null };
function Edit({ line, order, onSet, onCancel }: { line: basket.Line | null; order?: Discount; onSet: (what: Change) => void; onCancel: () => void }) {
  const { t, name } = useWords();
  const [mode, setMode] = useState<'percent' | 'amount' | 'price'>('percent');
  const [text, setText] = useState('');
  const has = line ? Boolean(line.discount || line.manualPrice !== undefined) : Boolean(order);
  const value = mode === 'percent' ? Number(text.split('.')[0] || 0) : text ? parse(text, 2) : 0;
  const ready = text !== '' && (mode === 'price' || value > 0) && (mode !== 'percent' || value <= 100);
  return (
    <Sheet>
      <Text style={s.barTitle}>{line ? name(line.found.name, line.found.nameBn) : t('orderDiscount')}</Text>
      <View style={s.rowButtons}>
        <Button id="edit-mode-percent" small quiet={mode !== 'percent'} label={`${t('discount')} %`} onPress={() => { setMode('percent'); setText(''); }} />
        <Button id="edit-mode-amount" small quiet={mode !== 'amount'} label={`${t('discount')} ৳`} onPress={() => { setMode('amount'); setText(''); }} />
        {line ? <Button id="edit-mode-price" small quiet={mode !== 'price'} label={t('newPrice')} onPress={() => { setMode('price'); setText(''); }} /> : null}
      </View>
      <Text style={s.huge} testID="edit-value">{mode === 'percent' ? `${text || '0'} %` : `৳ ${text || '0'}`}</Text>
      <Keypad id="edit" value={text} onChange={setText} decimals={mode === 'percent' ? 0 : 2} />
      <View style={s.rowButtons}>
        <Button id="edit-cancel" quiet label={t('cancel')} onPress={onCancel} />
        {has ? <Button id="edit-off" quiet label={t('takeOff')} onPress={() => onSet(line && line.manualPrice !== undefined && !line.discount ? { price: null } : { discount: null })} /> : null}
        <Button id="edit-confirm" big grow label={t('ok')} disabled={!ready} onPress={() => onSet(mode === 'price' ? { price: value } : { discount: { type: mode, value } })} />
      </View>
    </Sheet>
  );
}
```

```tsx
  // After a discount or a new price: may this person do that alone? If not, a manager's PIN, or it is undone.
  const changed = (undo: () => void) => { const need = basket.needs()[0]; setModal(need ? { kind: 'lend', permission: need, undo } : null); };
```

**What to notice**

- **Apply, then ask.** The change goes into the basket first, because only the priced basket can say whether a limit was passed (an amount discount is measured against what it came to). If a manager is needed and the sheet is cancelled, `undo` puts back what was there.
- A refusal from the backend at payment closes the payment sheet and says why in the cashier's language, from `packages/error-codes`, which has carried every message in English and Bangla since chapter 2. For `SALE_PRICES_CHANGED` the till syncs, prices the basket again and says so: the cashier sees the new total before taking money.
- The same `PinEntry` of chapter 17 is the manager's sheet.

**Around it**

| File | What |
| --- | --- |
| `packages/documents/src/receipt.ts` | On 58 mm the invoice number gets a line of its own: found by looking at the first discounted receipt, where it had broken in two |
| `src/ui/Dev.tsx` | The step `lost-answer` (18.5) |
| `src/ui/Till.tsx`, narrow layout | The totals panel is one line on a handheld, so the basket is visible at all |

---

## 18.5 On a device

Signed in as Karim, a cashier: 10% or 100.00 on a line, 5% or 200.00 on a sale, and neither `PRICE_CHANGE` nor `DISCOUNT_OVER_LIMIT`.

| What was done | The answer |
| --- | --- |
| Ten rice at 10.00, and a lentil | line `100.00`; to pay `৳ 110.00` |
| 10% on the rice | line `90.00`, `−10%`; no manager asked for |
| 20% on the rice | `A manager must allow this discount`; Cancel: line back to `90.00`, `−10%` |
| 20% again, Rahim's PIN | line `80.00`, `−20%` |
| 5% on the whole sale | no manager asked for; to pay `৳ 86.00` |
| Paid with 100 | change `৳ 14.00`; `Receipt printed`: invoice 003011 |
| A lentil alone, new price 8.00 | `A manager must allow a changed price`; Rahim's PIN; line `8.00`, `New price 8.00`; paid: 003013 |
| A plain sale of one item | paid: 003012 |
| **Rice set to 12.00 at the backend; this terminal still says 10.00.** One rice, Cash, 100, Confirm | no sale; the till says `The prices on this terminal were out of date and have been fetched again. Check the sale.`; to pay is now `৳ 12.00` |
| Cash again, 100 | change `৳ 88.00`; `Receipt printed`: 003014 |
| The step `lost-answer` | see below: 003015 |
| The backend stopped; one item, paid exactly | `Receipt printed`: 003016; uploaded when the backend came back |

```bash
docker exec positive-sunmi-postgres-1 psql -U positive -d positive_dev -tAc "select s.invoice_no, s.total, s.offline, s.flagged, s.approvals->0->>'permission', (select name from employees where id::text=s.approvals->0->>'approvedBy') from sales s where s.shop_id=(select id from shops where code='DH01') and s.serial between 3011 and 3016 and s.fiscal_year='2627' order by s.serial"
```

```
DH01-T1-2627-003011|8585|t|f|DISCOUNT_OVER_LIMIT|Rahim (manager)
DH01-T1-2627-003012|1074|f|f||
DH01-T1-2627-003013|800|t|f|PRICE_CHANGE|Rahim (manager)
DH01-T1-2627-003014|1200|f|f||
DH01-T1-2627-003015|20123|f|f||
DH01-T1-2627-003016|1074|t|f||
```

Read down the third column, `offline`. The two sales with a manager's go-ahead went the offline way and carry who allowed them. The plain sales made with a connection were asked about first and stored as online sales. The one made with the backend stopped was stored as sold. None is flagged, and the refused attempt between 003013 and 003014 used no number.

The lines of 003011, as stored:

```
Rice 1|চাল 1|10000|10000|2000|400|7600|{"type": "percent", "value": 20}
Lentil 2|ডাল 2|1000|1037|0|52|985|
```

Gross 100.00, the cashier's discount 20.00, its share of the order discount 4.00, total 76.00, and the discount as it was given.

The lost answer, staged: a sale that the backend stored when asked is turned back, on the terminal, into "made offline, not sent":

```bash
adb shell am start -a android.intent.action.VIEW -d "posdev://run/lost-answer"
adb logcat -d -s ReactNativeJS:V | grep POSITIVE_LOST_ANSWER
```

```
POSITIVE_LOST_ANSWER {"invoiceNo":"DH01-T1-2627-003015","before":{"pending":1,"sent":9},"upload":{"sent":1,"refused":0,"left":0,"stoppedBy":null},"after":{"sent":10}}
```

Settled as sent, not set aside as refused; the backend holds it once.

**What this does and does not show**

| It shows | It does not show |
| --- | --- |
| The terminal and the backend agree on what needs a manager: nothing that was allowed at the till was flagged | A discount in taka above the limit, and an order discount above the limit: the percent cases were run |
| A stale price is caught before payment and put right without the cashier leaving the screen | **A backend that is slow** rather than absent. A stopped backend refuses at once; the timeout itself was not seen to fire |
| A refused sale uses no invoice number | An oversell the shop's policy refuses: the message would show; nothing was staged |
| A lost answer does not strand a sale | The same on a counter's wide screen: this chapter ran on the handheld only |

---

## Mistakes found while building

| What went wrong | How it showed | Fix |
| --- | --- | --- |
| On the handheld the basket's lines could not be tapped | `NOT FOUND: line-0-qty` | They were not on the screen: the totals panel took all of it. On a narrow screen the panel is now one line. A line there still wraps onto three rows; the handheld's own layout is its chapter (24) |
| A line's name filled the height of its row | The screenshot after that fix | `flex: 1` on a text in a column grows downwards. Not on a narrow screen |
| The invoice number broke in two on 58 mm | The first discounted receipt, drawn and looked at | A line of its own for the number on 58 mm; a test |
| Rebuilding a shared package while the app ran signed the cashier out | The next taps found the sign-in screen | The development build reloads when a package's built files change. Known since chapter 12 for the app's own files; it holds for `packages/` too |

## Versions pinned in this chapter

None.

## Alternatives rejected

| Instead of | I considered | Why not |
| --- | --- | --- |
| Asking first, then storing | Storing first and asking after, as before | A refusal after storing is a flag for tomorrow; before, it is a correction now |
| Falling back to "sold" on no answer | Blocking the sale until the backend answers | Section 10: the shop sells through connection failures |
| Settling a reused id by fetching the sale | Sending the same body as was asked with | A body marked `offline: false` that had in fact not arrived would be checked as unpaid, and could be refused after the customer has left |
| Sales with a go-ahead sent the offline way | Getting a one-time authorisation online for each | It lives for two minutes; a discount is given while the basket is still being filled. The offline form says the same thing and is checked the same |
| Applying a change and undoing it on Cancel | Checking limits before applying | Only the priced basket knows what an amount discount came to |
| Names in the sale | A table of old names on the terminal | The sale is the thing that must not change; it should carry what it needs |

## Left open

- The Bangla on the new sheets (`words.ts`) is to be corrected with the rest.
- A manager's PIN for an oversell when the backend is asked; buyer details above the threshold.
- The timeout seen firing against a slow backend: chapter 19, which is about slow connections.
- The handheld's basket line.

## The prompt that builds this chapter

For a Claude session with a terminal on the Mac, the repository at tag `ch17`, the backend able to run and one Sunmi device on USB:

```text
Read HANDOFF.md, CLAUDE.md and docs/chapters/chapter-17-sign-in.md; packages/pricing/src/limits.ts;
in the backend sales/sale (dto, service: submit, repeatOf, checkApprovals, namesFor). Build chapter
18, "What a cashier may do with a price", as one commit "ch18: what a cashier may do with a price",
tagged ch18, in the owner's name only. Do not push.

Backend. A sale may carry names: Record<line id, { name, nameBn? }>; when it does, the stored
lines take them (offline and online); a test.

App. (1) basket.ts: a line may hold discount and manualPrice, the basket an order discount and
approvals per permission; cart() builds the engine's Cart, names() the lines' names; setLineDiscount,
setLinePrice, setOrderDiscount, reprice; needs() = checkDiscountLimits with the signed-in person's
limits, and any typed price, minus what they hold and what was allowed; allow(permission, manager).
An empty basket drops discount and approvals; a changed line does not merge with a new scan.
(2) terminal.makeCashSale(cart, { tendered, approvals, names, ask }): with ask, PUT the sale with
offline: false and a timeout first. Stored: write the document as sent. ApiError: throw Refused,
store nothing, use no number. No answer: store with offline: true as before. The id is made before
asking. (3) outbox: IDEMPOTENCY_KEY_REUSED on a document is settled by GET of its path: there means
sent. (4) api: timeoutMs by AbortController; an employee token set by staff.signIn from POST
/pin/check when there is a connection. (5) till.payCash asks when there is a token and no
approvals. (6) Till.tsx: tap a line's total for a sheet (discount %, discount amount, new price,
take it off); a Discount button for the whole sale; after a change, basket.needs() decides whether
the manager's PinEntry opens, and Cancel undoes the change; a Refused at payment closes the sheet
and shows the message from packages/error-codes in the cashier's language; SALE_PRICES_CHANGED
syncs, reprices and says so. (7) receipt.ts reads names from the stored sale.

Prove on a device as a cashier with limits: a discount within the limit (no manager), above it
(manager's sheet; Cancel restores; a PIN applies), a typed price, an order discount, payment; a
plain sale; change a price at the backend through PATCH /variants/<id> and sell that item (refused,
synced, repriced, paid); a staged lost answer (a dev step that turns an asked-and-stored sale back
to pending with offline: true, then uploads); a sale with the backend stopped. Then show from the
database which sales were stored online and which offline, who allowed what, that none is flagged
and that no invoice number is missing. Draw a discounted receipt and look at it.

Finish: type-check, lint, all tests three times; docs/chapters/chapter-18-prices.md as a tutorial
in the form CLAUDE.md describes, ending with this prompt; HANDOFF.md, CLAUDE.md, README.md updated;
stop the servers you started; tell the owner what to push.
```

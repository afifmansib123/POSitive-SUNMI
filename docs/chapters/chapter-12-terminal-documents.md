# Chapter 12: What the terminal makes, and getting it to the backend

Until now the terminal only held a copy of the backend's data. In this chapter it makes things of its own: a shift, and sales with invoice numbers it issues itself. It stores each one completely on the device, and a queue carries them to the backend whenever there is a connection. This chapter also takes the first reading of gate G3: 1,500 sales made with no backend, the app killed twenty times while it sold, the connection cut twice during the upload.

Tag `ch12`. In the backend nothing changed except where the number helpers live.

**How to read this chapter.** As before. The checks need a device on USB, the backend running, and 20,000 products with stock in shop DH01.

```bash
git diff --stat ch11 ch12
git show ch12:apps/pos/src/terminal.ts
```

Paths are inside `apps/pos/` unless they start with `packages/`.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| Every sale is made on the terminal in the same way; the connection only decides when the backend sees it (section 10, first paragraph) | 12.3 |
| A document is stored on the device before it is printed or shown as done, and survives a kill, a reboot and a flat battery (OFF-04) | 12.2, 12.3 |
| The terminal issues its own invoice numbers, with none skipped and none given twice (TAX-05) | 12.1, 12.3 |
| A reinstalled terminal continues from the last number the backend received from it (TAX-14) | 12.5 |
| Documents are uploaded oldest first, one at a time (OFF-06) | 12.4 |
| Gate G3: 1,500 offline sales, kills, cut connection; nothing lost, nothing twice, uploaded within 10 minutes (section 12.1) | 12.6 |

Not in this chapter, and why:

- **Staff and PINs on the terminal** (OFF-03). It needs a decision first; see "Left open" at the end. Until then the terminal signs in as the seeded cashier (PIN 2222) while it has a connection.
- **Refunds, voids and cash movements made on the terminal.** The table of 12.2 holds any kind of document and the queue of 12.4 sends any kind; the functions that make them are written with their screens (chapter 14 on). Only a shift and a cash sale are made here. `closeShift` is written but gate G3 did not use it.
- **Printing.** Chapter 13. This chapter only fixes the order: stored first, printed after.

| Step | What it does | The file to understand |
| --- | --- | --- |
| 12.1 | The number format, shared | `packages/documents/src/index.ts` |
| 12.2 | Two tables that are not copies | `src/db.ts` |
| 12.3 | Making a sale | `src/terminal.ts` |
| 12.4 | The upload queue | `src/outbox.ts` |
| 12.5 | Who the terminal is, and where its numbers continue | `src/api.ts` |
| 12.6 | Gate G3, a first reading | `src/g3.ts` |

---

## 12.1 The number format, shared

**Why.** The terminal issues the invoice number; the backend checks it. Two copies of "what a number looks like" would drift apart one day, and then every sale of a terminal would be flagged. So the format moves out of the backend into a package both sides import, exactly as the pricing engine did in chapter 4.

**Commands**

```bash
mkdir -p packages/documents/src
git mv apps/backend/src/v1/sales/sale/invoice-number.ts packages/documents/src/index.ts    # then write the one-line file below in its old place
pnpm --filter @positive/backend add @positive/documents@workspace:*
pnpm --filter @positive/pos add @positive/documents@workspace:*
pnpm -w build:packages
```

**The file to understand:** `packages/documents/src/index.ts`.

```ts
// The numbers printed on documents: invoices and credit notes.
// Shared by the terminal, which ISSUES them, and the backend, which only checks them (TAX-05).
// Until chapter 12 this file lived in the backend; the app needs the very same format.
// The invoice number: shop code, terminal code, fiscal year, serial.
//   DH01-T2-2627-000123
// The terminal issues it. The backend only reads it and checks that it fits.

const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000; // Bangladesh is UTC+6 all year

// Bangladesh's fiscal year runs July to June. 1 July 2026 to 30 June 2027 is "2627".
export function fiscalYearOf(at: Date): string {
  const local = new Date(at.getTime() + DHAKA_OFFSET_MS);
  const start = local.getUTCMonth() >= 6 ? local.getUTCFullYear() : local.getUTCFullYear() - 1;
  const two = (y: number) => String(y % 100).padStart(2, '0');
  return two(start) + two(start + 1);
}

export function formatInvoiceNo(shopCode: string, terminalCode: string, fiscalYear: string, serial: number): string {
  return `${shopCode}-${terminalCode}-${fiscalYear}-${String(serial).padStart(6, '0')}`;
}

export const INVOICE_NO_PATTERN = /^([A-Za-z0-9]{1,12})-([A-Za-z0-9]{1,4})-(\d{4})-(\d{6,9})$/;

export function parseInvoiceNo(invoiceNo: string) {
  const m = INVOICE_NO_PATTERN.exec(invoiceNo);
  if (!m) return null;
  return { shopCode: m[1]!, terminalCode: m[2]!, fiscalYear: m[3]!, serial: Number(m[4]) };
}

// Does this number belong to this shop, this terminal and the date of the sale?
export function invoiceNoFits(invoiceNo: string, shopCode: string, terminalCode: string, soldAt: Date): boolean {
  const p = parseInvoiceNo(invoiceNo);
  return Boolean(p && p.serial >= 1 && p.shopCode === shopCode && p.terminalCode === terminalCode && p.fiscalYear === fiscalYearOf(soldAt));
}
```

The credit note half of the file is the same four functions with `CN` before the serial.

**What to notice**

- `fiscalYearOf` adds six hours and then reads the date with the `getUTC…` functions. It never asks the device for its time zone, so a terminal whose clock is set to the wrong zone still puts a sale at 00:30 on 1 July in Dhaka into the new year.
- Nothing here needs Node or Android. It is plain TypeScript, which is why the same built file runs in both places.

**Around it**

| File | What |
| --- | --- |
| `apps/backend/src/v1/sales/sale/invoice-number.ts` | Now one line, `export * from '@positive/documents';`, so no import in the backend had to change |
| `packages/documents/package.json`, `tsconfig.json` | Copied from `packages/pricing`: built to `dist/`, ESM |

**Check.** The backend's tests of the number format still pass through the one-line file:

```bash
cd apps/backend && pnpm test
```

```
 Test Files  5 passed (5)
      Tests  18 passed (18)
```

---

## 12.2 Two tables that are not copies

**Why.** Everything in the local database so far could be thrown away and fetched again. What the terminal makes cannot: until the backend has it, the device holds the only copy of a sale a customer paid for. So it gets tables of its own, with their own rule: **a row is never deleted and never edited, except for its state.**

**Commands.** None. `migrate()` runs on every start and creates what is missing.

**The part to understand:** in `src/db.ts`, the end of the schema.

```ts
  // ---- From here on: NOT copies. These two tables hold what this terminal itself made. ----
  // Every document the terminal makes (a shift, a sale, a refund...) is one row: the request the
  // backend will get, word for word, and whether it got it. `seq` is the order they were made in,
  // which is the order they must be sent in. A row is never deleted and never edited, except
  // for its state.
  `create table if not exists documents (
     seq integer primary key autoincrement, id text not null unique, kind text not null, path text not null, body text not null,
     number text, made_at text not null, printed integer not null default 0,
     state text not null default 'pending', answer text, sent_at text)`,
  `create index if not exists documents_state on documents (state, seq)`,
  // The terminal's own number sequences (TAX-05): the last serial it issued, per kind and fiscal year.
  `create table if not exists counters (kind text not null, fiscal_year text not null, value integer not null, primary key (kind, fiscal_year))`,
```

**What to notice**

- **One table for every kind of document**, not a table for sales, one for lines, one for payments. The terminal does not need to query its sales by product; it needs to keep them and hand them over. So a row holds the request itself (`path` and `body`), ready to send. What is stored is what is sent: there is no step between the two in which they could come to differ. When the selling screen needs to list today's sales (chapter 14), it reads `body`.
- `seq` is the order of making, and the order of sending. A shift is made before its sales and a sale before its refund, so sending in `seq` order sends everything after what it depends on.
- `state` is `pending`, `sent` or `refused`. `answer` keeps what the backend said: its flags, or its reason for refusing.
- `printed` belongs to 12.3.
- The counter's key is kind **and fiscal year**. On 1 July the first sale finds no row for the new year and starts at 1, with nothing to reset.

**Check.** The app says how its database is set when it starts:

```bash
adb logcat -d -s ReactNativeJS:V | grep POSITIVE_DB
```

```
POSITIVE_DB {"journal":"wal","synchronous":2}
```

`synchronous` 2 is SQLite's FULL: a transaction is on the flash storage before `executeBatch` returns. That is what "survives a flat battery" rests on, so it is printed on every start rather than assumed.

---

## 12.3 Making a sale

**Why.** Section 10 of the requirements begins: offline is not a separate mode. So there must not be one way of selling with a connection and another without. There is one: the terminal prices the basket, checks its own work, takes the next number and stores the sale, all locally. Whether the backend is reachable is not asked anywhere in this file.

**The file to understand:** `src/terminal.ts`, the function `makeCashSale`.

```ts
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
```

and the function it ends in:

```ts
function store(kind: string, id: string, path: string, body: object, number: string | null, extra: [string, (string | number)[]][] = []) {
  // One transaction: the document and whatever must change with it (its number's counter).
  // After this returns, the document survives a kill, a reboot and a flat battery (OFF-04).
  return db.executeBatch([...extra, ['insert into documents (id, kind, path, body, number, made_at) values (?, ?, ?, ?, ?, ?)', [id, kind, path, JSON.stringify(body), number, new Date().toISOString()]]]);
}
```

**What to notice**

- **The counter and the sale are one transaction.** This is the whole answer to "no number skipped, none given twice". Raise the counter first and store after, and a kill between the two loses a number. Store first and raise after, and a kill between the two gives the same number to the next sale. `executeBatch` runs its statements as one transaction, so there is no "between".
- **Every sale is stored with `offline: true`.** In chapter 5 that word decides what the backend does with a sale that fails a check: refuse it, or store it and flag it. A sale in this table has been paid for, and a paid sale must never be refused. A sale the backend is asked about *before* payment (a mismatch caught while the customer still stands there) is a different request, and belongs to the selling screen of chapter 14.
- **Step 2 is the backend's own check, run on the terminal.** `verifyResult` is the function chapter 5 uses to decide whether a sale adds up. A sale that would be flagged for arithmetic is never made in the first place.
- The reading of the counter is outside the transaction. That is safe only because JavaScript in the app runs on one thread and nothing `await`s between the reading and `store`. If sales were ever made from two places at once, the reading would have to move inside.
- `need()` refuses to sell on a terminal that has never synced: it has no shop code to put in a number.

**Written the same way**

| Function | What it stores |
| --- | --- |
| `openShift(float)` | A `shift` document for `PUT /shifts/<id>`, and the shift's id in `meta`, in one transaction |
| `closeShift(counted)` | A `shift_close` document, and removes the shift's id from `meta` |
| `markPrinted(id)`, `unprinted()` | The order of things: a sale is stored, then printed, then marked printed. A kill between stored and printed leaves a sale marked "not printed", which the terminal finds when it starts again and can offer to reprint. The other order could print a receipt for a sale that does not exist |

**Check.** Step 12.6 makes 1,500 of them.

---

## 12.4 The upload queue

**Why.** Something must carry the documents to the backend, and it must be safe against the worst moment: the request arrived, the backend stored the sale, and the answer was lost on the way back. The terminal cannot know. Chapter 5 already made that harmless (a `PUT` under the document's own id, answered the second time with what was stored the first time), and that is why this file can be short: it never has to find out whether an earlier try arrived. It just sends again.

**The file to understand:** `src/outbox.ts`.

```ts
// Answers that mean "not now", not "never": the queue stops and tries again from the same place.
//   SHIFT_NOT_FOUND, SALE_NOT_FOUND   the document it depends on has not arrived. With one queue
//                                     in order this should not happen.
//   SHIFT_ALREADY_OPEN                the backend still has an older shift open on this terminal.
//                                     Everything after a shift depends on it, so it must not be
//                                     set aside: someone closes the old shift and the queue moves.
const WAIT = ['SHIFT_NOT_FOUND', 'SALE_NOT_FOUND', 'SHIFT_ALREADY_OPEN'];

export async function upload(max = 5000): Promise<UploadReport> {
  const report: UploadReport = { sent: 0, refused: 0, left: 0, stoppedBy: null };
  // A shift that was set aside by an earlier version of this file, before SHIFT_ALREADY_OPEN meant "wait".
  db.executeSync("update documents set state = 'pending', answer = null where state = 'refused' and kind = 'shift' and answer like '%SHIFT_ALREADY_OPEN%'");
  const pending = rows<{ seq: number; path: string; body: string }>("select seq, path, body from documents where state = 'pending' order by seq limit ?", [max]);
  for (const doc of pending) {
    try {
      const answer = await api<{ flags?: { code: string }[] }>(doc.path, { method: 'PUT', body: JSON.parse(doc.body) });
      // Stored. If the backend flagged it, the flags are kept with it; the document is as it was.
      db.executeSync("update documents set state = 'sent', sent_at = ?, answer = ? where seq = ?", [new Date().toISOString(), JSON.stringify(answer.flags ?? []), doc.seq]);
      report.sent++;
    } catch (e) {
      if (e instanceof ApiError && !WAIT.includes(e.error)) {
        // The backend understood and said no. Sending it again would get the same no, so it is
        // set aside - kept, with the reason, for a person to look at - and the queue moves on.
        db.executeSync("update documents set state = 'refused', sent_at = ?, answer = ? where seq = ?", [new Date().toISOString(), JSON.stringify({ error: e.error, message: e.message }), doc.seq]);
        report.refused++;
        continue;
      }
      // No connection, a timeout, or "wait for the earlier one": stop here. Nothing is lost;
      // the next run starts at this same document.
      report.stoppedBy = e instanceof ApiError ? e.error : 'no connection';
      break;
    }
  }
  report.left = one<{ n: number }>("select count(*) as n from documents where state = 'pending'")!.n;
  return report;
}
```

**What to notice**

- **Three outcomes, and only three.** The backend stored it: `sent`. The backend understood and said no: `refused`, kept with the reason, and the queue moves on. Anything else (no answer, or "wait"): stop, and begin at this same document next time.
- **A refused document is not deleted.** A paid sale the backend will not take is a problem for a person, and that person needs the sale. Showing refused documents to a manager is chapter 15.
- **One at a time, in order.** Sending ten at once would be faster and would also let a sale overtake its shift. Step 12.6 measures whether one at a time is fast enough.
- A document marked `sent` after the backend stored it, and the app killed between the two: the row stays `pending` and is sent again, and the backend answers with what it has. The same road as the lost answer.

**Check.** Step 12.6.

---

## 12.5 Who the terminal is, and where its numbers continue

**Why.** A sale's body names its shift and its employee, and its number carries the shop code and the terminal code. The terminal must hold all of these before it loses its connection. And a terminal that is reinstalled, or replaced by a new device under the same code, starts with an empty counter: left alone it would issue number 1 again.

**The part to understand:** in `src/api.ts`, the second half of `signIn()`.

```ts
  // TAX-14: "the backend keeps the last number received from each terminal; a reinstalled terminal
  // continues from that number." Our counters never go backwards, and never start below what the
  // backend has already seen from this terminal.
  const fy = fiscalYearOf(new Date());
  const lastOf = async (path: string) => (await api<{ terminalCode: string; fiscalYear: string; last: number }[]>(path)).find((q) => q.terminalCode === terminal!.code && q.fiscalYear === fy)?.last ?? 0;
  const counters: [string, (string | number)[]][] = [];
  for (const [kind, path] of [['invoice', '/sales/sequences'], ['credit_note', '/refunds/sequences']] as const) {
    const ours = one<{ value: number }>('select value from counters where kind = ? and fiscal_year = ?', [kind, fy])?.value ?? 0;
    counters.push(['insert or replace into counters (kind, fiscal_year, value) values (?, ?, ?)', [kind, fy, Math.max(ours, await lastOf(path))]]);
  }
  const open = await api<{ id: string } | null>('/shifts/current');
  await db.executeBatch([
    ...counters,
    ['insert or replace into meta (key, value) values (?, ?)', ['terminalCode', terminal!.code]],
    ['insert or replace into meta (key, value) values (?, ?)', ['employeeId', who.employee.id]],
    ...(open && !meta('shiftId') ? [['insert or replace into meta (key, value) values (?, ?)', ['shiftId', open.id]] as [string, string[]]] : []),
  ]);
```

**What to notice**

- `Math.max(ours, theirs)`. In daily life the terminal is ahead of the backend (it has sales not yet uploaded), so its own number wins. After a reinstall the backend is ahead, so the backend's wins. Neither side ever moves the counter down.
- **One thing this cannot repair:** a terminal that is wiped while it still holds sales that were never uploaded. Those sales are gone, and their numbers will be issued again. No software on a wiped device can prevent that; what prevents it is uploading before anyone resets a device, which is a rule for the shop and a warning for chapter 15's screen.
- The open shift is adopted for the same reason: a reinstalled terminal whose shift is still open at the backend carries on in it. Both lines exist because the first run of gate G3 failed without them (see "Mistakes found").

**Around it**

| File | What |
| --- | --- |
| `src/config.ts` | `cashierPin: '2222'`: the seeded cashier, until staff are on the terminal |
| `src/sync.ts`, `syncStock()` | Follows the `cursor` that the `ch08 fix` commit added to `GET /stock/levels`, and stores `stockSince` only with the last page |

**Check.** After the app's data was cleared, with numbers 1 to 1,500 of this terminal already at the backend:

```bash
adb logcat -d -s ReactNativeJS:V | grep POSITIVE_G3_ALL_MADE
```

```
POSITIVE_G3_ALL_MADE {"sales":1500,"counter":3000,"outbox":{"pending":1500}}
```

1,500 sales made, and the counter stands at 3,000: it began at 1,500, not at 0. Step 12.6 shows the same from the backend's side (serials 1501 to 3000).

---

## 12.6 Gate G3, a first reading

**Why.** Everything above is a claim: nothing lost, no number twice, every sale at the backend exactly once. Gate G3 of the requirements is the attempt to break it, and the requirements say the app is not to be built further until it holds.

**The file to understand:** `src/g3.ts`, the function `makeSales`.

```ts
export async function makeSales(target: number, say: (tag: string, value: unknown) => void) {
  db.executeSync('insert or replace into meta (key, value) values (?, ?)', ['g3Target', String(target)]);
  if (!meta('shiftId')) await openShift(50000);
  const waiting = unprinted();
  if (waiting) say('G3_RESUMED', { sales: made(), storedButNotPrinted: waiting }); // what a kill between "paid" and "printed" leaves behind
  db.executeSync("update documents set printed = 1 where kind = 'sale' and printed = 0"); // the reprint a real terminal would offer

  const codes = rows<{ code: string; variantId: string; quantity: number }>(
    `select b.code, b.variant_id as variantId, b.quantity from barcodes b join variants v on v.id = b.variant_id join products p on p.id = v.product_id
     where v.status = 'on_sale' and p.status = 'on_sale' and b.pack_price is null order by random() limit 400`);
  for (let n = made(); n < target; n = made()) {
    const basket = Array.from({ length: 1 + (n % 5) }, (_, i) => codes[(n * 7 + i * 13) % codes.length]!).map((c) => ({ variantId: c.variantId, quantity: c.quantity }));
    const sale = await makeCashSale(basket); // "paid": stored, numbered
    await tick(); //                            a kill may land here ...
    markPrinted(sale.id); //                    ... before "printed"
    if ((n + 1) % 100 === 0) say('G3_MADE', { sales: n + 1, of: target, last: sale.invoiceNo });
  }
  db.executeSync("delete from meta where key = 'g3Target'");
  say('G3_ALL_MADE', { sales: made(), counter: one<{ value: number }>("select max(value) as value from counters where kind = 'invoice'")!.value, outbox: outbox() });
}
```

**What to notice**

- **The run keeps nothing in memory.** How many sales exist is counted from the database on every turn of the loop (`made()`), and the target is in `meta`. So a killed run needs nothing but to be started again, and `App.tsx` does that on start when it finds `g3Target`.
- Baskets have one to five lines, from 400 products drawn at random.

**Commands.** Two scripts on the computer do the breaking. The first, with the app showing its development screen and the backend stopped:

```bash
adb shell input tap 360 1175               # "G3: make 1,500 sales"
sleep 3
for i in $(seq 1 20); do
  adb shell am force-stop com.positivepos
  echo "kill $i at $(date +%T)"
  adb shell am start -n com.positivepos/.MainActivity >/dev/null 2>&1
  sleep 6.5
done
```

The second starts the backend, taps "G3: upload everything", stops the backend ten seconds into the upload for eight seconds, and again 35 seconds later for eight seconds.

**Check 1: nothing lost and no number wrong on the device.**

```bash
adb logcat -d -s ReactNativeJS:V | grep -E "POSITIVE_G3_(RESUMED|ALL_MADE)"
```

```
POSITIVE_G3_RESUMED {"sales":72,"storedButNotPrinted":1}
POSITIVE_G3_ALL_MADE {"sales":1500,"counter":3000,"outbox":{"pending":1500}}
```

1,500 sales and the counter at 3,000 (it began at 1,500, see 12.5): one number per sale. The first line is a kill that landed between "paid" and "printed": the sale was there, marked not printed.

**Check 2: the upload, with the connection cut twice.**

```
upload started 03:43:14
cut 1 at 03:43:24   back at 03:43:32
cut 2 at 03:44:07   back at 03:44:15
POSITIVE_G3_UPLOAD {"round":6,"sent":167,"refused":0,"left":1271,"stoppedBy":"no connection"}
POSITIVE_G3_UPLOAD {"round":10,"sent":0,"refused":0,"left":1271,"stoppedBy":"no connection"}
POSITIVE_G3_UPLOAD {"round":11,"sent":500,"refused":0,"left":771,"stoppedBy":null}
POSITIVE_G3_UPLOAD {"round":12,"sent":500,"refused":0,"left":271,"stoppedBy":null}
POSITIVE_G3_UPLOAD {"round":13,"sent":271,"refused":0,"left":0,"stoppedBy":null}
POSITIVE_G3_UPLOADED {"seconds":249,"outbox":{"sent":1500}}
```

249 seconds from the tap to the last sale, both cuts included, against a limit of 600.

**Check 3: what the backend holds.**

```bash
Q() { docker exec positive-sunmi-postgres-1 psql -U positive -d positive_dev -tAc "$1"; }
S="shop_id=(select id from shops where code='DH01') and serial between 1501 and 3000 and fiscal_year='2627'"
Q "select count(*)||' sales, '||count(distinct serial)||' distinct serials, '||min(serial)||'-'||max(serial)||', offline '||count(*) filter (where offline)||', flagged '||count(*) filter (where flagged)||', total '||sum(total) from sales where $S"
Q "select 'payments '||count(*)||', amount '||sum(p.amount) from sale_payments p join sales s on s.id=p.sale_id where s.$S"
Q "select 'lines '||count(*) from sale_lines where sale_id in (select id from sales where $S)"
Q "select 'stock movements '||count(*) from stock_movements m where m.type='sale' and m.document_id in (select id from sales where $S)"
Q "select 'missing serials 1..3000: '||count(*) from generate_series(1,3000) g where not exists (select 1 from sales where shop_id=(select id from shops where code='DH01') and fiscal_year='2627' and serial=g)"
```

```
1500 sales, 1500 distinct serials, 1501-3000, offline 1500, flagged 0, total 421899356
payments 1500, amount 421899356
lines 4500
stock movements 4500
missing serials 1..3000: 0
```

Every sale once, every number once, none missing, none flagged (so the engine on the device and the engine in the backend agreed on all 1,500), payments equal to the sales to the poisha, one stock movement per line.

**What this reading does and does not show.** Said plainly, because a gate that is passed on paper only is worse than one not taken:

| It shows | It does not show |
| --- | --- |
| The counter and the sale cannot come apart, over 1,500 sales and 20 kills of the process | A **power cut**. `force-stop` kills the app; the system stays up and finishes its writes. The gate asks for the battery to be pulled. That needs a hand on the device: the owner's |
| A sale killed between stored and printed is found again | How many of the 20 kills landed in the middle of selling. The kills came every 6.5 seconds while the run lasted; one was caught between "paid" and "printed". The development build loads its code from the computer on each start, and the USB link (`adb reverse`) dropped several times this session, so some restarts spent their seconds failing to start rather than selling |
| The queue resumes where a lost connection stopped it, and nothing arrives twice | A **network** that goes away. The backend was stopped, which refuses a request at once. A weak signal lets a request hang; that is chapter 15 |
| 1,500 sales reach the backend in about four minutes, one at a time | The launch devices. This is a V2s; the gate counts on a V3 and a D3 PRO |

So: a first reading, passed. The gate itself is taken again with a build that carries its code inside (no computer needed to start), on the launch devices, with real power cuts.

---

## Mistakes found while building

| What went wrong | How it showed | Fix |
| --- | --- | --- |
| The first G3 run's shift was refused, and all 1,500 sales waited behind it for ever | Round after round of the upload sent nothing. The demo script of chapter 5 had left a shift open on the same terminal, so the new shift got `SHIFT_ALREADY_OPEN`, was set aside as refused, and every sale then named a shift the backend did not have | `SHIFT_ALREADY_OPEN` now means "wait", not "no": a document that others depend on is never set aside. And the terminal adopts the backend's open shift at sign-in when it knows none |
| 15 sales of the first run were flagged `invoice_repeat` | The backend's flags | The terminal's data had been cleared, so it numbered from 1, and the backend already held numbers 1 to 15 of this terminal from the demo. This is TAX-14 word for word, met by accident: counters now continue from the backend's last number at sign-in (12.5). The 15 flagged sales are still in the development database |
| An upload stopped half-way with no error | The log simply ended | A source file was saved while the upload ran; the development build reloaded the app. Not a fault of the product, but the reason the second run was left alone until it finished |
| The app would not start: "unable to load script" | A red screen | The `adb reverse` mappings had gone. They vanish when the USB link blinks. `adb reverse tcp:8081 tcp:8081; adb reverse tcp:3000 tcp:3000` before every start |

## Versions pinned in this chapter

None. `packages/documents` uses the TypeScript the other packages use.

## Alternatives rejected

| Instead of | I considered | Why not |
| --- | --- | --- |
| One `documents` table holding the request itself | Local tables for sales, lines and payments, turned into a request when uploading | Two forms of one sale, and a step between them that can be wrong. The terminal needs to keep and hand over, not to query |
| Counter and sale in one transaction | Taking the number first, or after | A kill between the two loses a number or issues it twice |
| Every stored sale `offline: true` | `offline: false` when there happens to be a connection | A stored sale is a paid sale; the backend must never refuse it. Asking the backend before payment is a different request (chapter 14) |
| Sending one document at a time | Several at once | Order is what makes a shift arrive before its sales. Measured: 1,500 in about four minutes with two cuts, against ten allowed |
| Stopping the queue on "wait" answers | Setting the document aside and going on | Everything after it depends on it; going on turns one problem into 1,500 |
| Continuing counters from the backend at sign-in | Trusting the local counter alone | A reinstalled terminal starts at 1 again (it did) |
| Reading progress from the database in the G3 run | Counting in memory | The run has to survive being killed; so does a real till |

## Left open

**Staff and PINs on the terminal (OFF-03).** A terminal must check a cashier's PIN with no connection. The backend stores each PIN as an HMAC made with a secret pepper that never leaves the server, and it must stay that way: a terminal that held the pepper could be made to give it up. So the terminal needs its own way to check a PIN. The choice is the owner's; see `HANDOFF.md`.

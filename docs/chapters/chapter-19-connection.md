# Chapter 19: When the connection is slow or gone

The terminal keeps itself in step with the backend without anyone pressing anything. It sends what it made as soon as it can, fetches what changed every few minutes, and tells the cashier three things: whether there is a connection, how much is waiting, and how old the prices are. A receipt that does not print is tried again by itself and then waits in a list. And the timeout of chapter 18 is seen to fire, against a backend that answers late.

Tag `ch19`. The backend changed in one line: which fields make two requests "the same sale".

**How to read this chapter.** As before. The checks need the backend, one device on USB and Node on the computer for the slow proxy. They were run on a Sunmi V2s.

```bash
git diff --stat ch18 ch19
git show ch19:apps/pos/src/sender.ts
```

Paths are inside `apps/pos/` unless they start with another top folder.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| Local data is refreshed whenever online (OFF-03) | 19.2 |
| On reconnection, sales upload in order, none recorded twice (OFF-06) | 19.2, 19.5 |
| An offline banner, the number of unsynced sales, how long offline (OFF-09) | 19.3 |
| When prices were last synced; past a shop setting, a warning at each sale (OFF-15) | 19.3 |
| Confirming a payment waits for the backend at most 5 seconds; with no answer the sale is completed as an offline sale; if the first attempt did arrive, the later upload returns the first result (OFF-16) | 19.1, 19.5 |
| A failed print is retried twice, then listed; the sale is complete either way (section 7.3, AC-12) | 19.4 |
| A receipt starts printing within 7 seconds on a slow connection (section 12) | 19.5 |

Not in this chapter, and why:

- **Push.** The backend publishes changes over MQTT (chapter 2); the terminal does not listen yet and fetches on a clock instead. A client for React Native is a dependency to choose with the release work (chapter 22).
- **Holding a sale** (POS-059): park it, bring it back, on this terminal or the other. It needs a place at the backend and is its own piece of work; it is listed in `HANDOFF.md` under what is still to build in the app.
- **Jobs printed for another device**, and "not printed twice within the hour" for them (section 7.3): no second device sends print jobs yet.
- **What a manager does with a refused document.** It is shown with its reason. Doing something about it is back-office work.

| Step | What it does | The file to understand |
| --- | --- | --- |
| 19.1 | The same sale, asked about and then uploaded | `apps/backend/src/v1/sales/sale/sale.service.ts` |
| 19.2 | The clock | `src/sender.ts` |
| 19.3 | What the cashier is told | `src/ui/Till.tsx` |
| 19.4 | A receipt that does not print | `src/till.ts` |
| 19.5 | A slow backend, a cut connection, a failing printer | (the check) |

---

## 19.1 The same sale, asked about and then uploaded

**Why.** Chapter 18 shows a sale to the backend before payment and, with no answer in time, sells it as an offline sale and uploads it later. If the first attempt did arrive, the upload is the same sale with one word different: `offline`. The backend compared the whole request and answered "this id is taken by something else"; chapter 18 worked around that on the terminal with a second request. OFF-16 says what should happen instead: the later upload returns the first result.

**The part to understand:** in `SaleService.submit`.

```ts
    // The fingerprint of the sale, by which a repeat is told from a different sale under the same
    // id. `offline` is left out of it (OFF-16): a terminal that asked while the customer waited and
    // got no answer in time sells the sale as an offline one and uploads it later. If the first
    // attempt did arrive, that upload is the same sale, and must get the first result.
    const { offline: _mode, ...fingerprint } = dto;
    const requestHash = createHash('sha256').update(JSON.stringify(fingerprint)).digest('hex');
```

**What to notice**

- `offline` is not part of what the sale *is*. It says in which situation the terminal was when it sent it.
- Everything else still counts. The same id with a different note, line or amount is refused as before.
- The workaround of chapter 18 in `src/outbox.ts` is deleted: the upload now simply gets the stored sale back and is marked sent, like any repeat.
- Sales stored before this commit have the old fingerprint. A terminal still holding one of those to upload would be refused once; there are none outside development.

**Check**

```bash
cd apps/backend && pnpm test:e2e
```

```
 Tests  188 passed (188)
```

One is new: a sale stored when asked online, then uploaded as offline, is answered with the first result and counted once; with anything else changed it is `IDEMPOTENCY_KEY_REUSED`.

---

## 19.2 The clock

**Why.** Until now a document was sent when it was made, and again only if somebody pressed a development button. A shop that loses its connection at two and gets it back at four must not need anybody to notice.

**The file to understand:** `src/sender.ts`.

```ts
import { AppState } from 'react-native';
import { api, signIn } from './api';
import { db, meta, one, rows } from './db';
import { upload } from './outbox';
import { syncStaff } from './staff';
import { syncCatalogue, syncSettings, syncStock } from './sync';

// What keeps the terminal and the backend in step without anyone pressing anything.
//
// Two jobs, one clock. Up: the documents this terminal made (outbox.ts sends them; this file
// decides WHEN). Down: what changed at the backend (sync.ts fetches it; this file decides when).
// And it knows the one thing a cashier needs to be told about all that: are we connected, how
// much is waiting, since when (OFF-09), and how old the prices are (OFF-15).
//
// Nothing a cashier does ever waits for anything in this file.
export interface Refusal { number: string | null; kind: string; why: string; at: string }
export interface Status {
  online: boolean | null; // null: not yet tried
  offlineSince: string | null;
  waiting: number; // documents made here that the backend does not have yet
  waitingSince: string | null; // when the oldest of them was made
  refused: Refusal[]; // documents the backend would not take: kept, for a manager
  syncedAt: string | null; // when prices, staff and settings were last fetched
  pricesOld: boolean; // older than the shop allows without a warning
  busy: boolean;
}

const TICK_MS = 15_000; // how often the clock looks
const SYNC_EVERY_MS = 5 * 60_000; // how often changes are fetched while connected
const QUIET_MAX_MS = 60_000; // the longest wait between tries while there is no connection

let status: Status = read({ online: null, offlineSince: null, busy: false });
const listeners = new Set<() => void>();
export const get = () => status;
export const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

function read(live: Pick<Status, 'online' | 'offlineSince' | 'busy'>): Status {
  const waiting = one<{ n: number; since: string | null }>("select count(*) as n, min(made_at) as since from documents where state = 'pending'") ?? { n: 0, since: null };
  const refused = rows<{ number: string | null; kind: string; answer: string; sent_at: string }>("select number, kind, answer, sent_at from documents where state = 'refused' order by seq desc limit 50")
    .map((r) => { const a = JSON.parse(r.answer ?? '{}') as { error?: string; message?: string }; return { number: r.number, kind: r.kind, why: a.message ?? a.error ?? '?', at: r.sent_at }; });
  const syncedAt = meta('syncedAt') ?? null;
  const allowed = Number(JSON.parse(one<{ value: string }>("select value from settings where key = 'offline.price_age_warning_hours'")?.value ?? '24')) * 3_600_000;
  return { ...live, waiting: waiting.n, waitingSince: waiting.since, refused, syncedAt, pricesOld: !syncedAt || Date.now() - new Date(syncedAt).getTime() > allowed };
}
function set(live: Partial<Pick<Status, 'online' | 'offlineSince' | 'busy'>> = {}) {
  status = read({ online: status.online, offlineSince: status.offlineSince, busy: status.busy, ...live });
  listeners.forEach((l) => l());
}
const heard = (online: boolean) => set({ online, offlineSince: online ? null : status.offlineSince ?? new Date().toISOString() });

// Fetch everything that may have changed. Used on start, on the clock, and when the backend
// says this terminal's prices are old (chapter 18).
export async function syncAll() {
  const shop = await signIn();
  const report = { shop: shop.code, catalogue: await syncCatalogue(), settings: await syncSettings(), stock: await syncStock(), staff: await syncStaff() };
  db.executeSync('insert or replace into meta (key, value) values (?, ?)', ['syncedAt', new Date().toISOString()]);
  lastSync = Date.now();
  set();
  onSynced();
  return report;
}

// ---------- the clock ----------
let running = false; // never two rounds at once: the queue is in order, and two senders would break it
let fails = 0;
let quietUntil = 0;
let lastSync = 0;
let onSynced: () => void = () => {};

// One round: send what waits; if nothing waits, ask the backend whether it is there; fetch
// changes when it is time. Returns at once if a round is running.
// `force`: do not wait out a quiet period. `fetch`: fetch changes now, whenever they were last fetched.
export async function round(force = false, fetch = false) {
  if (running || (!force && Date.now() < quietUntil)) return;
  running = true;
  set({ busy: true });
  try {
    let online: boolean;
    if (status.waiting > 0) {
      const r = await upload(200);
      online = r.stoppedBy !== 'no connection';
    } else {
      online = await api('/health', { timeoutMs: 4000 }).then(() => true).catch(() => false);
    }
    if (online) {
      fails = 0;
      if (fetch || Date.now() - lastSync > SYNC_EVERY_MS) { lastSync = Date.now(); await syncAll().catch(() => {}); }
    } else {
      // No connection: try again later, and later still each time, up to a minute. A shop that is
      // offline for the afternoon should not have its terminal knocking every few seconds.
      fails++;
      quietUntil = Date.now() + Math.min(QUIET_MAX_MS, 5000 * 2 ** (fails - 1));
    }
    heard(online);
  } finally {
    running = false;
    set({ busy: false });
  }
}

// Read the database again and tell the screens (after something changed it from outside this file).
export const refresh = () => set();

// A document was just made: do not wait for the clock. (And do not wait for this, either.)
export const kick = () => { set(); round(true).catch(() => {}); };

// Who wants to know that a sync has finished (the screens, to draw again).
export const listen = (synced: () => void) => { onSynced = synced; };

export function start() {
  const timer = setInterval(() => { round().catch(() => {}); }, TICK_MS);
  // The app comes back to the front (the device woke, the cashier returned from another app): look now.
  const sub = AppState.addEventListener('change', (s) => { if (s === 'active') round(true).catch(() => {}); });
  round(true).catch(() => {});
  return () => { clearInterval(timer); sub.remove(); };
}
```

**What to notice**

- **One round at a time.** `running` is the whole guard. The queue is in order (chapter 12); two senders at once would break the order.
- **A round finds out about the connection by doing its work**: sending what waits. Only when nothing waits does it ask the backend whether it is there.
- **With no connection it waits longer each time**, five seconds doubling to a minute. With one, it looks every fifteen seconds and fetches changes every five minutes.
- **`kick` is for a document just made**: now, not at the next tick, and whoever called it does not wait.
- **`status` is read from the database every time**, not counted in memory. How much is waiting is a question about rows; a counter would drift after the first crash.
- `syncAll` is the start-of-day sync of chapter 11, now with a name and three callers: the start, the clock, and the till when the backend says its prices are old.

**Around it**

| File | What |
| --- | --- |
| `src/outbox.ts` | A send that gets no answer in 20 seconds counts as no connection, so a hung request cannot hold the queue |
| `src/till.ts` | After a sale, a movement, a shift: `sender.kick` |
| `src/ui/Dev.tsx` | Starts the clock after the first sync; the steps `status`, `old-prices`, `fail-print`, `fail-prints` |

---

## 19.3 What the cashier is told

**The part to understand:** the chip in the till's bar and the sheet behind it, in `src/ui/Till.tsx`.

```tsx
// What is waiting, what was not accepted, how old the prices are (OFF-09, OFF-15).
function StatusSheet({ link, onClose }: { link: sender.Status; onClose: () => void }) {
  const { t } = useWords();
  return (
    <Sheet>
      <Text style={s.barTitle} testID="status-title">{link.online === false ? `${t('offline')}${link.offlineSince ? ` · ${t('since')} ${clock(link.offlineSince)}` : ''}` : t('online')}</Text>
      <Text style={s.label} testID="status-waiting">{link.waiting ? `${link.waiting} ${t('waiting')}${link.waitingSince ? ` · ${t('since')} ${clock(link.waitingSince)}` : ''}` : t('allSent')}</Text>
      <Text style={[s.label, link.pricesOld && s.badText]} testID="status-prices">{t('pricesFrom')}: {link.syncedAt ? clock(link.syncedAt) : t('never')}</Text>
      {link.refused.length ? <Text style={[s.label, s.badText]}>{t('refusedDocs')}: {link.refused.length}</Text> : null}
      {link.refused.slice(0, 6).map((r, i) => <Text key={i} style={s.lineSub} testID={`status-refused-${i}`}>{r.number ?? r.kind} · {r.why}</Text>)}
      <View style={s.rowButtons}>
        <Button id="status-send" quiet label={t('sendNow')} disabled={link.busy} onPress={() => { sender.round(true, true).catch(() => {}); }} />
        <Button id="status-close" big grow label={t('close')} onPress={onClose} />
      </View>
    </Sheet>
  );
}
```

**What to notice**

- The chip is green, amber or red: connected with nothing waiting; something waiting or not accepted; no connection. It says how long there has been none and how many documents wait: `No connection 1 min · 2`.
- **Past the shop's limit for the age of prices the payment sheet says so, at every sale** (OFF-15). It does not stop the sale: the shop sells; the backend will flag a line whose price had changed.
- "Send and fetch now" is the one thing a person can do about it, and the same round the clock would run.

---

## 19.4 A receipt that does not print

**The part to understand:** `printSale` in `src/till.ts`.

```ts
// `tries`: at a sale the print is tried again by itself (section 7.3: "a failed job is retried
// twice"), because a cover not quite shut or a printer still warming up needs no person. After
// that the receipt waits in the list of receipts not printed, and the sale is long complete.
const PRINT_TRIES = 3;
export async function printSale(id: string, tries = 1): Promise<PrintResult & { tries: number; startedAt?: number }> {
  const already = one<{ printed: number }>('select printed from documents where id = ?', [id])?.printed === 1;
  const receipt = await receiptOf(id, already);
  let r: PrintResult = { ok: false };
  for (let n = 1; n <= tries; n++) {
    const asked = Date.now();
    r = await print(receipt);
    if (r.ok) { markPrinted(id); return { ...r, tries: n, startedAt: asked + (r.sentMs ?? 0) }; } // when the printer had the picture: printing starts
    if (n < tries) await new Promise<void>((ok) => setTimeout(ok, 1200));
  }
  return { ...r, tries };
}
// The receipts still to print (AC-12: the printer ran out during a sale; the receipt prints after paper is loaded).
export const notPrinted = () => rows<{ id: string; number: string; made_at: string }>("select id, number, made_at from documents where kind = 'sale' and printed = 0 order by seq");
export const lastSale = () => one<{ id: string; number: string; printed: number }>("select id, number, printed from documents where kind = 'sale' order by seq desc limit 1");
```

**What to notice**

- **The sale was complete before the first try.** Chapter 12's order: stored, then printed. Nothing here can undo a sale.
- Three tries, a little over a second apart: a cover not quite shut, a printer waking. After that the receipt is in `notPrinted()`, and the till shows the count as a button that opens the list, one Print button per receipt.
- A receipt printed from the list is marked printed like any other; printing one that was already printed is a reprint and says so (chapter 13).

---

## 19.5 A slow backend, a cut connection, a failing printer

**Commands.** A proxy on the computer passes every request to the backend at once and holds back the *answer* to a sale for eight seconds; the device is pointed at it instead of at the backend:

```bash
node apps/backend/scripts/slow-proxy.cjs &        # listens on 3001, DELAY=8000 by default
adb reverse tcp:3000 tcp:3001                    # the device's "backend" is now the proxy
```

**Check 1: the backend answers late.** One item, Cash, Exact, Confirm:

```
POSITIVE_PAID {"invoiceNo":"DH01-T1-2627-003017","asked":"no answer","receiptStartedMs":5408,"printed":true,"tries":1}
```

The till waited its five seconds, sold the sale as an offline one, and the printer had the receipt 5.4 seconds after Confirm, against a limit of 7. The backend had in fact stored the first attempt; twenty seconds later, with nobody touching anything:

```
POSITIVE_STATUS {"online":true,"offlineSince":null,"busy":false,"waiting":0,"waitingSince":null,"refused":[],"syncedAt":"2026-11-30T17:35:25.500Z","pricesOld":false}
```

```bash
docker exec positive-sunmi-postgres-1 psql -U positive -d positive_dev -tAc "select invoice_no, total, offline, flagged, (select count(*) from sales x where x.invoice_no=s.invoice_no) from sales s where invoice_no='DH01-T1-2627-003017'"
```

```
DH01-T1-2627-003017|1074|f|f|1
```

Once, unflagged, and as an online sale: the first attempt's result. This is chapter 18's "lost answer", no longer staged.

**Check 2: the connection is cut, then comes back.**

```bash
adb reverse --remove tcp:3000        # cut
# two sales at the till
adb reverse tcp:3000 tcp:3000        # back, straight to the backend
```

| When | The chip in the bar |
| --- | --- |
| 20 s after the cut | `No connection 0 min` |
| after two sales | `No connection 1 min · 2` |
| the sheet behind it | `No connection · since 30-11 23:37` · `2 waiting to be sent · since 30-11 23:38` · `Prices last fetched: 30-11 23:35` |
| connection back at 00:38:56 | |
| 00:39:08, 00:39:20, 00:39:32 | `No connection 1 min · 2` |
| 00:39:44 | `Connected` |

Forty-eight seconds, inside the minute the clock may wait. Both sales at the backend, as sold, unflagged:

```
DH01-T1-2627-003018|1000|t|f
DH01-T1-2627-003019|1037|t|f
```

**Check 3: the printer.** It cannot be made to run out of paper from a computer, so a development switch makes the next prints fail (`posdev://run/fail-print`, `fail-prints`):

```
POSITIVE_PAID {"invoiceNo":"DH01-T1-2627-003020","asked":"stored","receiptStartedMs":495,"printed":true,"tries":2}
POSITIVE_PAID {"invoiceNo":"DH01-T1-2627-003021","asked":"no answer","receiptStartedMs":null,"printed":false,"tries":3}
```

One failure: printed at the second try, nobody asked. Three failures: the till said `Receipt NOT printed: out of paper (staged)`, the sale stood, and the till showed `Receipts not printed: 2` (this one and one from an earlier run). From the list, Print on the first: `Receipts not printed: 1`; Print on the second: the notice is gone.

**Check 4: old prices.** With the last fetch set to two days ago (`posdev://run/old-prices`):

| | |
| --- | --- |
| The payment sheet | `Prices on this terminal may be out of date` |
| The status sheet | `Prices last fetched: 28-11 23:45` |
| "Send and fetch now" | `Prices last fetched: 30-11 23:45` · `Everything has been sent` · `Connected` |

**What this does and does not show**

| It shows | It does not show |
| --- | --- |
| The timeout fires and the receipt starts inside seven seconds | A network that is slow in both directions, or drops bytes: the proxy delays only the answer to a sale |
| A sale that arrived without its answer is recorded once | The same for a shift, a cash movement or a refund asked about online: only sales are asked about |
| The queue empties by itself when the connection returns | A day offline at the pilot's volume (OFF-10): chapter 12 sent 1,500 in four minutes, by hand |
| A failed print retries and then waits in a list | A real printer out of paper: the failures were staged in the app, before the printer |
| | The counter's wide screen: this chapter ran on the handheld |

One thing happened that was not planned. The USB link between the computer and the device dropped its forwarding three times during these runs, by itself. Each time the till showed `No connection`, went on selling, and sent what it had when the link was put back. Two of the sales above are marked `no answer` for that reason and not because of anything staged.

---

## Mistakes found while building

| What went wrong | How it showed | Fix |
| --- | --- | --- |
| "Send and fetch now" sent but did not fetch | After pressing it the prices were still two days old | The round fetched only when five minutes had passed. The button now says fetch |
| The time to the receipt was wrong after a retry | `receiptStartedMs: 495` on a print that had failed once | It added the last try's time to the moment printing was first asked for. The moment the printer had the picture is now taken as it happens |
| The first sync did not redraw the till | Reasoning, before running: the clock's "sync finished" call was only set when the clock started, after the first sync | The screens register for it before the first sync |
| A toast of the development build covered the "receipts not printed" notice | Taps on the notice opened nothing | Not the product: React Native's warning toast, there because the link to the computer had dropped. Seen in a screenshot |

## Versions pinned in this chapter

None. The proxy uses Node's own `http`.

## Alternatives rejected

| Instead of | I considered | Why not |
| --- | --- | --- |
| Leaving `offline` out of a sale's fingerprint | The terminal's second request of chapter 18 | OFF-16 says the upload returns the first result; one rule at the backend is less than a special case on every terminal |
| A clock that polls | Listening for connectivity changes from Android | "Wi-Fi is up" is not "the backend answers". A round finds out the only way that counts |
| Reading the status from the database | Counters in memory | They would be wrong after any restart |
| Fetching every five minutes | Push over MQTT now | It needs a client library chosen and tested on devices; five minutes is good enough until then, and the check before payment catches a stale price anyway |
| A switch in the app to fail prints | Waiting for someone to pull the paper out | The retry had to be seen working today. It is said plainly that it was staged |
| A proxy that delays answers | Slowing the backend itself | The backend must do its work on time for the interesting case: it stored the sale, and the terminal did not hear |

## Left open

- A real printer running out of paper during a sale (AC-12), by a hand on the printer.
- Push; holding a sale; a day of offline selling uploaded by the clock.
- Should a terminal that has not synced for very long still let people sign in? (Chapter 17's open question; nothing here answers it.)

## The prompt that builds this chapter

For a Claude session with a terminal on the Mac, the repository at tag `ch18`, the backend able to run and one Sunmi device on USB:

```text
Read HANDOFF.md, CLAUDE.md and docs/chapters/chapter-18-prices.md; the Product Requirements OFF-06,
OFF-09, OFF-15, OFF-16 and section 7.3. Build chapter 19, "When the connection is slow or gone", as
one commit "ch19: when the connection is slow or gone", tagged ch19, in the owner's name only. Do
not push.

Backend. In SaleService.submit leave `offline` out of the request hash, so that a sale stored when
asked online and uploaded later as offline gets the first result; a test, including that any other
difference is still IDEMPOTENCY_KEY_REUSED. Delete the IDEMPOTENCY_KEY_REUSED special case from
the app's outbox.ts.

App. (1) src/sender.ts: syncAll() (sign-in, catalogue, settings, stock, staff; stores syncedAt);
round(force, fetch): never two at once; upload when something waits, otherwise GET /health with a
timeout; fetch changes every five minutes or when asked; with no connection wait 5 s doubling to
60 s; kick() after a document; start() with a 15 s timer and on the app coming to the front; a
status store read from the database each time: online, offlineSince, waiting, waitingSince,
refused (with reasons), syncedAt, pricesOld (against offline.price_age_warning_hours).
(2) outbox: a 20 s timeout on each send. (3) till.ts: kick instead of upload; printSale(id, tries)
retries with a pause and returns tries and the moment printing started; payCash logs one
POSITIVE_PAID line with asked, receiptStartedMs, printed, tries; notPrinted(). (4) Till.tsx: a chip
in the bar (connected / waiting / no connection, with minutes and counts) opening a status sheet
with "Send and fetch now"; the count of receipts not printed opens a list with a Print button each;
the payment sheet warns when prices are old. (5) Dev steps: status, old-prices, fail-print,
fail-prints (a development switch in hardware.ts that fails the next n prints).

Prove on a device. Write apps/backend/scripts/slow-proxy.cjs (forward to 3000, hold back the answer
to PUT /sales/ for DELAY ms) and point the device at it with adb reverse tcp:3000 tcp:3001: a sale
must come back "no answer" with the receipt started inside 7 s, and be at the backend once
afterwards with nothing waiting. Cut the connection with adb reverse --remove tcp:3000, sell twice,
read the chip and the sheet, restore it and time how long until the till says Connected by itself.
Fail one print (printed at the second try) and three (the list; print from it). Make the prices
two days old (the warning; fetch now). Check adb reverse --list whenever something looks wrong: the
link drops by itself. Say plainly what was staged.

Finish: type-check, lint, all tests three times; docs/chapters/chapter-19-connection.md as a
tutorial in the form CLAUDE.md describes, ending with this prompt; HANDOFF.md, CLAUDE.md, README.md
updated; stop the servers and the proxy; tell the owner what to push.
```

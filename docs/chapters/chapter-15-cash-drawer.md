# Chapter 15: The cash drawer

The drawer opens on a cash sale, and for three other reasons that are each written down first: cash put in, cash taken out, and "no sale". A shift is opened with a float and closed with a count on the terminal, and the terminal's idea of what should be in the drawer is compared with the backend's.

Tag `ch15`. Nothing changed in the backend: chapter 5 already takes everything this chapter sends.

**How to read this chapter.** As before. The checks need a Sunmi counter terminal on USB with a cash drawer on its drawer port and a scanner gun, the backend running, and a person watching the drawer. They were run on a Sunmi D3.

```bash
git diff --stat ch14 ch15
git show ch15:apps/pos/src/drawer.ts
```

Paths are inside `apps/pos/`.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| With no connection the terminal can open the drawer, take cash in and out, open and close a shift (section 10, the list of what works offline) | 15.2, 15.3 |
| Every opening of the drawer without a sale is recorded with who and why (the `OPEN_DRAWER` permission and the cash movements of chapter 5) | 15.2, 15.3 |
| A shift's expected cash: float, plus cash sales as rounded, plus cash in, minus cash out; counted at close; the difference shown (chapter 5) | 15.2, 15.4 |

Not in this chapter, and why:

- **Who may open the drawer, checked on the terminal.** The backend checks `OPEN_DRAWER` when the record arrives. The terminal cannot yet, because staff and PINs are not on it (chapter 16).
- **Whether the drawer is open or shut.** The device cannot tell; see 15.1.
- **Cash refunds** leaving the drawer. Refunds are not made on the terminal yet; when they are, they join the sum in 15.2.
- **A drawer behind a generic receipt printer** (opened by a printer command). With that printer, later.

| Step | What it does | The file to understand |
| --- | --- | --- |
| 15.1 | Telling the drawer to open | `android/.../hardware/HardwareModule.kt` |
| 15.2 | A record for every opening, and what the drawer should hold | `src/terminal.ts` |
| 15.3 | Never open without a record | `src/drawer.ts` |
| 15.4 | A shift from float to count, on both sides | (the check) |

---

## 15.1 Telling the drawer to open

**Why.** A cash drawer is a magnet and a spring on a cable. The cable goes into a socket of the terminal that the printer's electronics drive, so the drawer is opened by the same system service that prints (chapter 13, step 13.4).

**The part to understand:** in `android/app/src/main/java/com/positivepos/hardware/HardwareModule.kt`.

```kotlin
  // ---------- the cash drawer ----------
  // The drawer hangs on a socket of the terminal that the printer's electronics drive, so it is
  // the printer service that opens it. A drawer is a magnet and a spring: nothing in it can say
  // "I am here", and on the device this was built on the service's "is it open" stayed false
  // while a person watched the drawer open. So the only thing reported back is that the command
  // was given, and the service's own count of openings.
  override fun drawerInfo(promise: Promise) {
    printer.connect { s ->
      val o = JSONObject().put("service", s != null)
      if (s != null) runCatching { o.put("opened", s.openDrawerTimes) }
      promise.resolve(o.toString())
    }
  }

  override fun openDrawer(promise: Promise) {
    printer.connect { s ->
      if (s == null) { promise.resolve(JSONObject().put("ok", false).put("why", "no drawer port on this device").toString()); return@connect }
      try {
        s.openDrawer(null)
        promise.resolve(JSONObject().put("ok", true).toString())
      } catch (e: Exception) { promise.resolve(JSONObject().put("ok", false).put("why", e.message ?: e.javaClass.simpleName).toString()) }
    }
  }
```

**What to notice**

- **`ok: true` means the command was given. It does not mean a drawer opened.** Nothing in a drawer can say "I am here", so software cannot know whether one is plugged in.
- **The service's "is the drawer open" is not used.** On this device it answered false while a person watched the drawer open, so nothing may be built on it. A rule such as "no new sale while the drawer is open" cannot be kept on this hardware.
- A device with no printer service (and so no drawer port) answers `ok: false` with a reason. Nothing throws: a missing drawer must not stop a sale.

**Around it**

| File | What |
| --- | --- |
| `src/native/NativeHardware.ts` | Two more functions on the face: `drawerInfo()`, `openDrawer()` |
| `src/hardware.ts` | `openDrawer()` returns `{ ok, why }` and never throws; `drawerInfo()` gives the service's count of openings |

**Check.** The first tries, before the drawer's cable was right, are the lesson of this step. The command was accepted and counted each time, and the drawer stayed shut:

```bash
adb shell am start -a android.intent.action.VIEW -d "posdev://run/drawer-info"
adb logcat -d -s ReactNativeJS:V | grep POSITIVE_DRAWER
```

```
POSITIVE_DRAWER {"service":true,"opened":7,"open":false}
POSITIVE_DRAWER_OPENED {"ok":true,"openedBefore":7,"openedAfter":8,"open":false}
POSITIVE_DRAWER_OPENED {"ok":true,"openedBefore":8,"openedAfter":9,"open":false}
```

(These lines are from the version of the code used for the tries; the `open` field was removed afterwards for the reason above.) After the owner had connected the drawer properly, the same command opened it, and he saw it open. The software had not changed in between. So when a drawer does not open, the fault is to be looked for at the drawer: its key lock, the socket, the cable, its voltage.

---

## 15.2 A record for every opening, and what the drawer should hold

**Why.** Money that enters or leaves the drawer without a sale has to be written down, or the count at the end of the shift can never be explained. The backend has had a place for it since chapter 5 (`PUT /shifts/<id>/movements/<movementId>`, with the types `in`, `out` and `drawer`). The terminal now makes these records the way it makes a sale: a document of its own, stored first, uploaded by the queue.

**The part to understand:** in `src/terminal.ts`.

```ts
// Cash that enters or leaves the drawer without a sale, and every opening of the drawer by hand.
//   in      cash put in (change brought from the bank)
//   out     cash taken out (a supplier paid from the till, a drop to the safe)
//   drawer  the drawer opened and nothing moved ("no sale"): amount 0
// Each is a document like a sale: stored here first, uploaded by the queue, with who and why.
export type MovementType = 'in' | 'out' | 'drawer';
export async function cashMovement(type: MovementType, amount: number, reason: string) {
  if (type === 'drawer' ? amount !== 0 : !(Number.isSafeInteger(amount) && amount > 0)) throw new Error('cash in and cash out move an amount; opening the drawer moves none');
  if (!reason.trim()) throw new Error('say why');
  const shift = need('shiftId');
  const id = uuid();
  await store('cash_movement', id, `/shifts/${shift}/movements/${id}`, { employeeId: need('employeeId'), offline: true, at: new Date().toISOString(), type, amount, reason: reason.trim() }, null);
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
```

**What to notice**

- **A cash movement is one more kind of document.** The table and the queue of chapter 12 take it without a change: `store()` writes the row, `outbox.ts` sends it by `PUT` under its own id, in order, after the shift it belongs to.
- **`expectedCash` adds up the terminal's own documents** and nothing else. A cash sale puts `amount + rounding` in the drawer: a sale of 30.74 paid in cash brings 31.00. That is the same sum the backend makes in `ShiftService.summary`, written a second time on purpose. Step 15.4 checks that the two agree.
- **It answers `null` for a shift this terminal did not open** (one adopted after a reinstall, chapter 12, step 12.5): the float and the earlier sales are not on this device, and a wrong figure would be worse than none.
- `closeShift` now returns the shift's id and remembers it, so the terminal can ask the backend about the shift it has just closed.

**Check.** Step 15.4.

---

## 15.3 Never open without a record

**The file to understand:** `src/drawer.ts`.

```ts
import { api } from './api';
import { meta } from './db';
import { openDrawer } from './hardware';
import { upload } from './outbox';
import { cashMovement, closeShift, expectedCash, openShift, type MovementType } from './terminal';

// The cash drawer, as the till uses it.
//
// The one rule: the drawer never opens without a record. On a sale the record is the sale.
// Otherwise it is a cash movement, stored BEFORE the drawer is told to open. Killed between the
// two, there is a record of an opening that did not happen, which a manager can ask about; the
// other order would leave a drawer that opened and nothing that says so.
type Say = (tag: string, value: unknown) => void;

export async function moveCash(say: Say, type: MovementType, amount: number, reason: string) {
  if (!meta('shiftId')) return say('DRAWER', 'no shift is open');
  await cashMovement(type, amount, reason); // recorded ...
  const drawer = await openDrawer(); //         ... then opened
  say('DRAWER', { type, amount, reason, opened: drawer.ok, why: drawer.why, expected: expectedCash() });
}

export async function startShift(say: Say, float: number) {
  if (meta('shiftId')) return say('SHIFT', { already: meta('shiftId'), expected: expectedCash() });
  say('SHIFT', { opened: await openShift(float), float });
}

// Count the drawer and close the shift. Here the count is simply what the terminal expects, so
// that the backend's own sum can be compared with it: a difference other than 0 would mean the
// two sides add up a shift differently.
export async function endShift(say: Say, counted?: number) {
  const mine = expectedCash();
  if (!meta('shiftId')) return say('SHIFT', 'no shift is open');
  const id = await closeShift(counted ?? mine?.expected ?? 0);
  say('SHIFT_CLOSED', { id, counted: counted ?? mine?.expected ?? 0, terminal: mine });
  const sent = await upload();
  say('UPLOAD', sent);
  if (sent.left) return;
  const theirs = await api<{ openingFloat: number; sales: number; cashSales: number; cashIn: number; cashOut: number; expectedCash: number; countedCash: number; difference: number; movements: { type: string; amount: number; reason: string }[] }>(`/shifts/${id}`);
  say('SHIFT_AT_BACKEND', { float: theirs.openingFloat, sales: theirs.sales, cashSales: theirs.cashSales, cashIn: theirs.cashIn, cashOut: theirs.cashOut, expected: theirs.expectedCash, counted: theirs.countedCash, difference: theirs.difference, movements: theirs.movements.map((m) => `${m.type} ${m.amount} ${m.reason}`) });
}
```

**What to notice**

- **Recorded, then opened.** It is the order of chapter 12 again ("stored, then printed"), for the same reason. Killed between the two lines, there is a record of an opening that did not happen, which a manager can ask about. The other order would leave a drawer that opened and nothing that says so.
- **On a sale the record is the sale.** In `src/scanning.ts`, `payBasket` now reads: make the sale (stored, numbered), open the drawer, print. The drawer does not wait for the printer, and a drawer that does not answer does not stop the receipt.
- `endShift` counts what the terminal expects. A real cashier types what is in the drawer; here the point is to see whether the backend arrives at the same sum, so a difference of 0 is the proof and anything else a bug.

**Around it**

| File | What |
| --- | --- |
| `src/scanning.ts`, `payBasket` | Opens the drawer after the sale is stored; the log line says `drawer: true` |
| `App.tsx` | Steps and buttons: open shift (float 1,000), close shift, no sale, cash in 2,000, cash out 500 |

**Check.** Step 15.4.

---

## 15.4 A shift from float to count, on both sides

**Commands.** The old shift of this terminal is closed, a new one opened with a float of 1,000.00, and the drawer is opened three times with the owner watching. (The three were run twice: he was away from the desk the first time. Both rounds are in the shift.) Then the owner scans three barcodes and pays; then the shift is closed.

```bash
for step in shift-close shift-open no-sale cash-in cash-out; do adb shell am start -a android.intent.action.VIEW -d "posdev://run/$step"; sleep 8; done
# the owner: scan, scan, scan, "Pay basket (cash) + print"
adb shell am start -a android.intent.action.VIEW -d "posdev://run/shift-close"
adb logcat -d -s ReactNativeJS:V | grep -E "POSITIVE_(SHIFT|DRAWER|PAID|UPLOAD)"
```

**Check**

```
POSITIVE_SHIFT {"opened":"baac831d-f17d-449e-b562-8d5b2dc312b5","float":100000}
POSITIVE_DRAWER {"type":"drawer","amount":0,"reason":"Test: no sale","opened":true,"expected":{"float":100000,"sales":0,"cashSales":0,"cashIn":0,"cashOut":0,"drawerOpenedByHand":1,"expected":100000}}
POSITIVE_DRAWER {"type":"in","amount":200000,"reason":"Test: change from the bank","opened":true,"expected":{"float":100000,"sales":0,"cashSales":0,"cashIn":200000,"cashOut":0,"drawerOpenedByHand":1,"expected":300000}}
POSITIVE_DRAWER {"type":"out","amount":50000,"reason":"Test: paid a supplier","opened":true,"expected":{"float":100000,"sales":0,"cashSales":0,"cashIn":200000,"cashOut":50000,"drawerOpenedByHand":1,"expected":250000}}
POSITIVE_DRAWER {"type":"drawer","amount":0,"reason":"Test: no sale","opened":true,"expected":{"float":100000,"sales":0,"cashSales":0,"cashIn":200000,"cashOut":50000,"drawerOpenedByHand":2,"expected":250000}}
POSITIVE_DRAWER {"type":"in","amount":200000,"reason":"Test: change from the bank","opened":true,"expected":{"float":100000,"sales":0,"cashSales":0,"cashIn":400000,"cashOut":50000,"drawerOpenedByHand":2,"expected":450000}}
POSITIVE_DRAWER {"type":"out","amount":50000,"reason":"Test: paid a supplier","opened":true,"expected":{"float":100000,"sales":0,"cashSales":0,"cashIn":400000,"cashOut":100000,"drawerOpenedByHand":2,"expected":400000}}
POSITIVE_PAID {"invoiceNo":"DH01-T1-2627-003004","total":3074,"drawer":true,"printed":true,"paperOutMs":1867}
POSITIVE_SHIFT_CLOSED {"id":"baac831d-f17d-449e-b562-8d5b2dc312b5","counted":403100,"terminal":{"float":100000,"sales":1,"cashSales":3100,"cashIn":400000,"cashOut":100000,"drawerOpenedByHand":2,"expected":403100}}
POSITIVE_UPLOAD {"sent":9,"refused":0,"left":0,"stoppedBy":null}
POSITIVE_SHIFT_AT_BACKEND {"float":100000,"sales":1,"cashSales":3100,"cashIn":400000,"cashOut":100000,"expected":403100,"counted":403100,"difference":0,"movements":["drawer 0 Test: no sale","in 200000 Test: change from the bank","out 50000 Test: paid a supplier","drawer 0 Test: no sale","in 200000 Test: change from the bank","out 50000 Test: paid a supplier"]}
```

| | The terminal | The backend |
| --- | --- | --- |
| Float | 1,000.00 | 1,000.00 |
| Cash sales (one sale of 30.74, rounded to 31.00) | 31.00 | 31.00 |
| Cash in | 4,000.00 | 4,000.00 |
| Cash out | 1,000.00 | 1,000.00 |
| Expected in the drawer | 4,031.00 | 4,031.00 |
| Difference to the count | | 0.00 |

Nine documents went up in one go, in the order they were made: the shift, six movements, the sale, the close. In the database each movement is there, made offline, with the employee who made it, and each left its line in the audit log:

```bash
docker exec positive-sunmi-postgres-1 psql -U positive -d positive_dev -tAc "select m.type, m.amount, m.reason, m.offline, (m.employee_id is not null) from shift_cash_movements m where m.shift_id='baac831d-f17d-449e-b562-8d5b2dc312b5' order by m.at; select 'audit', action, count(*) from audit_log where action like 'shift.cash%' group by 2"
```

```
drawer|0|Test: no sale|t|t
in|200000|Test: change from the bank|t|t
out|50000|Test: paid a supplier|t|t
drawer|0|Test: no sale|t|t
in|200000|Test: change from the bank|t|t
out|50000|Test: paid a supplier|t|t
audit|shift.cash_drawer|2
audit|shift.cash_in|2
audit|shift.cash_out|2
```

**What a person saw.** The owner watched the drawer open at each of the three commands of the second round, saw it open again when he pressed pay, and saw the receipt of the sale print properly.

**What this does and does not show**

| It shows | It does not show |
| --- | --- |
| The drawer opens at the app's command on this terminal, for a movement and for a sale, seen by a person | A device without a drawer port (a handheld): the answer `ok: false` is written, not seen |
| Every opening that is not a sale exists as a record, on the terminal first and at the backend after | A kill between "recorded" and "opened" |
| The terminal and the backend add up a shift to the same poisha | A shift with a cash refund in it, or with a payment that is not cash |
| A shift opened, used and closed entirely from documents made on the terminal | A cashier who is not allowed to open the drawer: the terminal does not know its staff yet |

---

## Mistakes found while building

| What went wrong | How it showed | Fix |
| --- | --- | --- |
| The drawer did not open, four times | The owner watched it stay shut while the log said `ok: true` | Nothing in the software: the drawer was not connected properly. But it shaped the code: "ok" was reworded to mean only "the command was given", and the tries are kept in 15.1 |
| The service said the drawer was shut while it stood open | `"open":false` after an opening the owner saw | The reading is not trustworthy on this hardware. It was taken out of the module's answers so that nothing can come to depend on it |
| I added a raw printer command (`ESC p`) as a second way to open the drawer while the first seemed not to work | It was never seen to open anything | Removed before the commit. Code that has never been seen to work is not kept; it comes back with the generic printer that needs it |
| A step sent from the computer while the app was still starting was lost | The first `drawer-open` after an app start left no line in the log | Wait for the app's start-up lines before sending a step. Not fixed in the app: it is a development door |

## Versions pinned in this chapter

None.

## Alternatives rejected

| Instead of | I considered | Why not |
| --- | --- | --- |
| Recording, then opening | Opening, then recording | A kill between the two leaves an opened drawer with no record: the one thing the records exist to prevent |
| The drawer opened right after the sale is stored | After the receipt has printed | The customer is holding out cash; the receipt takes two seconds, or fails |
| Adding up expected cash on the terminal as well | Asking the backend for the figure | A shift must be closable with no connection |
| `null` for a shift the terminal did not open | A figure from what it does have | It would be wrong by the float and by every earlier sale, and look right |
| Dropping the "is it open" reading | Showing it | It said "shut" about an open drawer |

## Left open

- The terminal does not check `OPEN_DRAWER` itself (chapter 16, with staff on the terminal).
- Leftovers that wait for hardware, unchanged: a code from the gun that is not in the catalogue; a handheld's built-in scanner; 58 mm on paper; a generic ESC/POS printer and a drawer behind it; a print with the cover open; a weight barcode.
- The development database now holds a closed test shift with a difference of -9,212,004.00: it is the old shift that all of chapter 12's test sales went into, closed here with a count of 0 because this terminal had not opened it.

## The prompt that builds this chapter

For a Claude session with a terminal on the Mac, the repository at tag `ch14`, a Sunmi counter terminal on USB with a cash drawer and a scanner gun, the backend able to run, and the owner at the desk:

```text
Read HANDOFF.md, CLAUDE.md, docs/chapters/chapter-14-scanner.md and, in the backend,
apps/backend/src/v1/sales/shift/ (dto and service). Build chapter 15, "The cash drawer", as one
commit "ch15: the cash drawer", tagged ch15, in the owner's name only. Do not push. No backend
change is needed; if you think one is, stop and say why.

Scope. (1) Native module: drawerInfo() (is there a printer service; its count of openings) and
openDrawer() through SunmiPrinterService.openDrawer. Answer { ok, why }, never throw; ok means
"the command was given" and nothing more. Do not expose the service's drawer-open status: on
the D3 it said "shut" about an open drawer. (2) src/terminal.ts: cashMovement(type, amount,
reason) with types in | out | drawer (drawer moves 0), stored as a document of kind
cash_movement for PUT /shifts/<shiftId>/movements/<id> with employeeId, offline: true, at;
expectedCash(shiftId) = float + cash sales (amount + rounding) + in - out from the terminal's own
documents, null for a shift this terminal did not open; closeShift returns the id and stores it
as lastShiftId. (3) src/drawer.ts: moveCash (record FIRST, then open), startShift, endShift
(close with the terminal's expected figure as the count, upload, GET /shifts/<id>, log both
sides). (4) payBasket opens the drawer after the sale is stored and before printing; a drawer
that does not answer does not stop the receipt. (5) Steps and buttons: shift-open, shift-close,
no-sale, cash-in, cash-out.

Prove with the owner watching, and warn him before each time the drawer is fired: close the old
shift, open one with a float, no sale, cash in, cash out; he scans and pays one sale; close the
shift. Paste the log: the terminal's expected cash and the backend's must be equal and the
difference 0. Paste the movements from the database and the audit lines. If the drawer does not
open while the command is accepted, the fault is at the drawer (lock, socket, cable, voltage):
say so and do not add other ways of opening it that you cannot see working.

Finish: type-check, lint, all tests; docs/chapters/chapter-15-cash-drawer.md as a tutorial in the
form CLAUDE.md describes, ending with this prompt; HANDOFF.md, CLAUDE.md, README.md updated; stop
the servers you started; tell the owner what to push.
```

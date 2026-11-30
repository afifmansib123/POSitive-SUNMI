# Chapter 17: The cashier signs in

The till learns who is standing at it. A cashier picks their name and types a PIN, and the terminal checks it by itself, with no connection. Every sale and every opening of the drawer carries that person's name. What someone may not do alone (open the drawer, close a shift) a manager can allow by typing their own PIN.

Tag `ch17`. The backend changed: one migration, one new route, and a manager's go-ahead on two more requests.

**How to read this chapter.** As before. The checks need the backend and one device on USB. They were run on a Sunmi V2s, which also made it the first time the till was seen on a handheld and the first print on 58 mm paper.

```bash
git diff --stat ch16 ch17
git show ch17:apps/pos/src/staff.ts
```

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| Staff, their PINs and their permissions work on the terminal with no connection (OFF-03) | 17.1 to 17.4 |
| Roles and PIN (stage 1); a PIN from a senior employee allows one action (chapters 2 and 5) | 17.3, 17.5 |
| The employee on every document is the person who did it | 17.4 |

Not in this chapter: discount and price-change limits, asking the backend before payment, each line's name stored with the sale. They are chapter 18.

**Decisions taken here**, with the owner's agreement:

- A terminal holds a **proof** of each PIN, never the PIN and never the backend's secret (17.1).
- A cashier **picks a name, then types the PIN** (17.4).
- Online, someone without the permission to open the drawer or close a shift is now answered `APPROVAL_REQUIRED` and no longer `NO_PERMISSION`: a manager can lend it (17.3).

| Step | What it does | The file to understand |
| --- | --- | --- |
| 17.1 | A proof of a PIN that needs no secret | `apps/backend/src/v1/identity/auth/password.ts` |
| 17.2 | The staff a terminal holds | `apps/backend/src/v1/identity/pin/pin.service.ts` |
| 17.3 | A manager's go-ahead for the drawer and the shift | `apps/backend/src/v1/sales/shift/` |
| 17.4 | Signing in on the terminal | `apps/pos/src/staff.ts` |
| 17.5 | The screens | `apps/pos/src/ui/SignIn.tsx` |
| 17.6 | On a device | (the check) |

---

## 17.1 A proof of a PIN that needs no secret

**Why.** The backend finds an employee by `HMAC(pepper, shop:pin)`. That works because the pepper is a secret only the backend has. A terminal must check a PIN when the backend cannot be asked, and it cannot be given the pepper: a secret copied onto every device in every shop is not a secret. So each PIN gets a second proof, one that can be checked with nothing secret at all.

**Commands**

```bash
cd apps/backend
pnpm db:generate          # after adding the two columns to employee.schema.ts
mv drizzle/0007_*.sql drizzle/0007_staff_offline.sql    # and the same name in drizzle/meta/_journal.json
pnpm db:migrate
```

**The part to understand:** the end of `apps/backend/src/v1/identity/auth/password.ts`.

```ts
// ----- the PIN, for a terminal with no connection (OFF-03) -----
// A terminal must check a cashier's PIN when the backend cannot be asked. It may not be given
// PIN_PEPPER: a secret on every device in a shop is not a secret. So each PIN gets a second,
// separate proof that needs no secret to check: PBKDF2 over the PIN with a random salt per
// employee, deliberately slow. The terminal is sent the salt and the result, never the PIN.
//
// What this does and does not protect. A PIN has 10,000 possible values. Whoever takes a
// terminal's database can try all of them against one employee in a matter of minutes; no
// scheme can prevent that for a 4-digit secret that must be checkable offline. The slowness
// only stops it being instant for a whole shop. What actually limits the harm is around it: a
// PIN is useful only at a bound terminal inside the shop, a manager can change a PIN and unbind
// a terminal, and every use leaves a record with the employee's name.
// How slow. The count is set by the slowest device that must do it, not by a wish: on a Sunmi
// V2s one proof at 120,000 rounds took 2.9 seconds (and a hand-written loop over HMAC took 4.1).
// A cashier will not wait three seconds at every sign-in, so: 20,000 rounds, half a second
// there. A computer then tries all 10,000 PINs of one employee in a minute or two instead of
// ten. Both are "minutes": see above for what really protects a PIN. The count travels with
// each proof, so it can be raised later without touching a terminal.
export const PIN_OFFLINE_ITERATIONS = 20_000;
export function pinOffline(pin: string, salt: Buffer = randomBytes(16)) {
  return { pinSalt: salt.toString('hex'), pinVerifier: pbkdf2Sync(pin, salt, PIN_OFFLINE_ITERATIONS, 32, 'sha256').toString('hex') };
}
// Everything stored about a PIN, in one place, so no code path sets one half and forgets the other.
export const pinColumns = (shopId: string, pin: string) => ({ pinHmac: pinHmac(shopId, pin), ...pinOffline(pin) });
```

**What to notice**

- **PBKDF2 is a hash made slow on purpose**: the same function applied thousands of times. Whoever wants to test a guess must pay that time for each guess.
- **A salt per employee.** Two employees with the same PIN have different proofs, and work done to break one does not help with the next.
- **Read what it does not protect.** A PIN has ten thousand values. A stolen terminal's database gives up one employee's PIN to a computer in a minute or two. No scheme prevents that for a four-digit secret that must be checkable offline, and the comment says so, so that nobody later takes the proof for more than it is.
- **The number of rounds was measured, not chosen.** See "Mistakes found": 120,000 took 2.9 seconds on the device. It travels with each proof, so it can be raised without touching a terminal.
- `pinColumns` exists so that no code path can set one half of a PIN and forget the other. The employee service and the seed both use it.

**Around it**

| File | What |
| --- | --- |
| `employee/schemas/employee.schema.ts` | `pinSalt`, `pinVerifier`: nullable. A PIN set before this chapter has no proof until it is set again |
| `employee/employee.service.ts` | Creating an employee and changing a PIN write all three columns; none of them ever leaves in an answer |
| `drizzle/0007_staff_offline.sql` | The two columns |

**Check.** In 17.2's tests.

---

## 17.2 The staff a terminal holds

**The part to understand:** `staff()` in `apps/backend/src/v1/identity/pin/pin.service.ts`, behind `GET /v1/pin/staff`.

```ts
  // GET /pin/staff: everyone who works in this shop, as a terminal must know them to let them
  // sign in and to decide what they may do with no connection (OFF-03). Asked by a bound
  // terminal before anyone has typed a PIN, so it needs a terminal and no permission.
  // It carries the offline proof of each PIN (salt and verifier), never the PIN and never the
  // keyed hash the backend itself looks employees up by.
  async staff(ctx: RequestContext) {
    if (!ctx.shopId || !ctx.terminalId) throw new AppError('TERMINAL_NOT_BOUND');
    const all = await this.db.select().from(employees).where(eq(employees.shopId, ctx.shopId)).orderBy(employees.staffNo);
    return Promise.all(
      all.map(async (e) => ({
        id: e.id, staffNo: e.staffNo, name: e.name, status: e.status,
        ...(await this.grants(e.id)),
        pin: e.pinSalt && e.pinVerifier ? { salt: e.pinSalt, verifier: e.pinVerifier, iterations: PIN_OFFLINE_ITERATIONS } : null,
      })),
    );
  }
```

**What to notice**

- **It needs a terminal and no permission.** A terminal asks before anyone has typed a PIN; a browser, which has no terminal, gets `TERMINAL_NOT_BOUND`.
- It answers with what `POST /pin/check` answers for one person (`grants`: permissions and discount limits), for everyone, plus the proof.
- A disabled employee is in the list, marked. The terminal must learn that someone was disabled; leaving them out would look the same as never having had them.

**Check**

```bash
cd apps/backend && pnpm test:e2e
```

```
 Tests  186 passed (186)
```

Thirteen are new, in `test/staff.e2e-spec.ts`. Seven are about this route: a browser gets nothing; everyone is listed with permissions and limits before any PIN; the proof accepts the right PIN and no other, and no two salts are equal; neither the PIN nor the keyed hash is anywhere in the answer; a changed PIN and a disabled employee show; another shop's terminal sees nothing; a PIN from before the migration has no proof, still works online, and has one again once it is set.

---

## 17.3 A manager's go-ahead for the drawer and the shift

**Why.** Chapter 5 let a manager lend a permission on a sale, and chapter 7 on a refund: online with a one-time authorisation, offline with the manager's name in the document. Opening the drawer and closing a shift only knew yes or no. On a real counter the floor employee who covers the till for ten minutes needs the manager's PIN for exactly these two.

**The part to understand:** the two lines that changed in `apps/backend/src/v1/sales/shift/shift.service.ts`, and what the requests may now carry (`dto/shift.dto.ts`).

```ts
    // An employee without the permission needs a manager's go-ahead (a PIN typed at the terminal).
    const problems = await this.actor.allowed(ctx, dto, 'OPEN_DRAWER');
```

```ts
// A manager's go-ahead for something the employee may not do alone, as on a sale (chapter 5):
//   online:  authorisationId, from POST /pin/authorise; it is used up here
//   offline: approvedBy, the manager whose PIN the terminal itself checked
const approvals = (...permissions: [string, ...string[]]) =>
  z.array(z.object({ permission: z.enum(permissions), authorisationId: z.uuid().optional(), approvedBy: z.uuid().optional() })).max(1).default([]);
```

**What to notice**

- `actor.allowed` was already there (chapter 7). Nothing new was written to make the rule; two callers were pointed at it.
- **Online, the answer changed** from `NO_PERMISSION` to `APPROVAL_REQUIRED`. Two tests of chapter 5 said the old word and were changed. `NO_PERMISSION` is still the answer for acting under someone else's name.
- Offline, as always, the record is stored whatever is wrong with it; the audit line says `approval_missing` or nothing.

**Check.** Six of the new tests: online, no permission means an approval is required; a floor employee cannot lend what they do not hold; a manager's authorisation works once and only for what it names; a holder needs none; offline the record is stored with `approval_missing`, with nothing when a manager agreed, and with `approval_missing` again when the "manager" does not hold the permission either; the same for closing a shift.

---

## 17.4 Signing in on the terminal

**Commands**

```bash
cd apps/pos/android && ./gradlew assembleDebug -PreactNativeArchitectures=arm64-v8a    # the module gained a function
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

**The file to understand:** `apps/pos/src/staff.ts`.

```ts
import { api } from './api';
import { db, meta, one, rows } from './db';
import Native from './native/NativeHardware';

// Who works here, who is at the till now, and what they may do: all of it with no connection
// (OFF-03).
//
// The terminal holds, for each employee, a PROOF of the PIN and never the PIN: a random salt
// and the result of a slow hash of the PIN with that salt (chapter 17, backend password.ts).
// To check a typed PIN the terminal runs the same slow hash and compares. The hash runs in
// Kotlin, not in JavaScript, where it would take many times longer; the backend chooses how
// many rounds, and sends the number with each proof.
//
// A stolen terminal's database gives up a 4-digit PIN to anyone who tries all 10,000; nothing
// can prevent that for a secret this short that must be checkable offline. So nothing here
// pretends to: the limit of five wrong tries below stops a person guessing at the screen, which
// is the attack that happens in a shop.
const CLIENT = 'POS'; // a counter; a handheld's permissions start with HANDHELD_
const MAX_WRONG = 5;
const LOCK_MS = 60_000;

export interface Limits { itemPercent: number | null; itemAmount: number | null; orderPercent: number | null; orderAmount: number | null }
export interface Staff { id: string; staffNo: string; name: string; status: string; permissions: string[]; limits: Limits; offline: boolean }
interface Row { id: string; staff_no: string; name: string; status: string; permissions: string; limits: string; salt: string | null; verifier: string | null; iterations: number | null }
const staffOf = (r: Row): Staff => ({ id: r.id, staffNo: r.staff_no, name: r.name, status: r.status, permissions: JSON.parse(r.permissions), limits: JSON.parse(r.limits), offline: Boolean(r.salt && r.verifier) });

// Fetch the shop's staff and replace the local copy, in one transaction.
export async function syncStaff() {
  const list = await api<{ id: string; staffNo: string; name: string; status: string; permissions: string[]; discountLimits: Limits; pin: { salt: string; verifier: string; iterations: number } | null }[]>('/pin/staff');
  await db.executeBatch([
    ['delete from staff', []],
    ...list.map((e): [string, (string | number | null)[]] => ['insert into staff values (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [e.id, e.staffNo, e.name, e.status, JSON.stringify(e.permissions), JSON.stringify(e.discountLimits), e.pin?.salt ?? null, e.pin?.verifier ?? null, e.pin?.iterations ?? null]]),
  ]);
  return list.length;
}

// How many rounds the backend asked for (the same for everyone; taken from any proof).
export const rounds = () => one<{ iterations: number }>('select iterations from staff where iterations is not null limit 1')?.iterations;
export const staffList = () => rows<Row>("select * from staff where status = 'enabled' order by staff_no").map(staffOf);
export const holds = (s: Pick<Staff, 'permissions'> | null, permission: string) => Boolean(s?.permissions.includes(`${CLIENT}_${permission}`));

// ---------- checking a PIN ----------
export type PinAnswer = { ok: true; staff: Staff } | { ok: false; why: 'wrong' | 'locked' | 'no_proof' | 'unknown'; triesLeft?: number; seconds?: number };

const lockedFor = () => Math.max(0, Math.ceil((Number(meta('pinLockedUntil') ?? 0) - Date.now()) / 1000));
const remember = (key: string, value: string) => db.executeSync('insert or replace into meta (key, value) values (?, ?)', [key, value]);

export async function checkPin(employeeId: string, pin: string): Promise<PinAnswer> {
  const seconds = lockedFor();
  if (seconds) return { ok: false, why: 'locked', seconds };
  const r = one<Row>("select * from staff where id = ? and status = 'enabled'", [employeeId]);
  if (!r) return { ok: false, why: 'unknown' };
  // A PIN set before chapter 17 has no proof here: that employee signs in once the PIN is set again.
  if (!r.salt || !r.verifier || !r.iterations) return { ok: false, why: 'no_proof' };
  const proof = await Native.pinProof(pin, r.salt, r.iterations);
  if (proof === r.verifier) { remember('pinFails', '0'); return { ok: true, staff: staffOf(r) }; }
  // Wrong tries are counted for the terminal, not per name: trying one PIN on every name is guessing too.
  const fails = Number(meta('pinFails') ?? 0) + 1;
  if (fails >= MAX_WRONG) { remember('pinFails', '0'); remember('pinLockedUntil', String(Date.now() + LOCK_MS)); return { ok: false, why: 'locked', seconds: LOCK_MS / 1000 }; }
  remember('pinFails', String(fails));
  return { ok: false, why: 'wrong', triesLeft: MAX_WRONG - fails };
}

// ---------- who is at the till ----------
// Kept in memory only: an app that was closed asks for the PIN again.
let current: Staff | null = null;
const listeners = new Set<() => void>();
export const session = () => current;
export const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const set = (next: Staff | null) => { current = next; listeners.forEach((l) => l()); };

export async function signIn(employeeId: string, pin: string): Promise<PinAnswer> {
  const answer = await checkPin(employeeId, pin);
  if (answer.ok) {
    // Every document made from now on carries this person (terminal.ts reads these two).
    await db.executeBatch([
      ['insert or replace into meta (key, value) values (?, ?)', ['employeeId', answer.staff.id]],
      ['insert or replace into meta (key, value) values (?, ?)', ['employeeName', answer.staff.name]],
    ]);
    set(answer.staff);
  }
  return answer;
}
export const signOut = () => set(null);
export const can = (permission: string) => holds(current, permission);

// A manager types their PIN to allow one thing the person at the till may not do alone.
// The answer is the manager, to be written into the document as approvedBy; the backend checks
// later that this person does hold the permission (chapter 5: offline approvals).
export async function approve(employeeId: string, pin: string, permission: string): Promise<PinAnswer | { ok: false; why: 'not_allowed' }> {
  const answer = await checkPin(employeeId, pin);
  if (answer.ok && !holds(answer.staff, permission)) return { ok: false, why: 'not_allowed' };
  return answer;
}
export const whoHolds = (permission: string) => staffList().filter((s) => s.offline && holds(s, permission));
```

**What to notice**

- **`checkPin` is the backend's `pinOffline` run the other way**: the same hash over the typed PIN with the stored salt, compared with the stored result.
- **The hash runs in Kotlin** (`pinProof` in the native module): JavaScript on the device would take many times longer.
- **Wrong tries are counted for the terminal, not per name.** One PIN tried on every name is guessing too. Five, then a minute's wait; the counter is in the database, so closing the app does not reset it.
- **The session is in memory.** An app that was closed asks for the PIN again. Signing in writes the employee's id and name where `terminal.ts` reads them, so every document made afterwards carries that person.
- **A name is picked first.** The backend can find a person from a PIN, because its keyed hash is the same for the same PIN. The terminal's proofs each have their own salt, so a typed PIN can only be tested against one person at a time; testing it against everyone would cost half a second per employee.
- `approve` checks a manager's PIN the same way and then that they hold the permission. Its answer goes into the document as `approvedBy`, which the backend checks again (17.3).

**Around it**

| File | What |
| --- | --- |
| `src/db.ts` | The table `staff`: a copy, like the catalogue |
| `src/terminal.ts` | `cashMovement` and `closeShift` take `approvedBy` and write it into the document |
| `src/api.ts` | No longer signs in as a fixed cashier |
| `android/.../HardwareModule.kt`, `pinProof` | PBKDF2 with HMAC-SHA256, 32 bytes, hex |
| `src/ui/Dev.tsx` | Syncs staff; the steps `signin-<staff no>-<pin>`, `signout` and `pin-time` |

---

## 17.5 The screens

**The file to understand:** `apps/pos/src/ui/SignIn.tsx`.

```tsx
import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { PinAnswer, Staff } from '../staff';
import { Keypad, useNarrow } from './Keypad';
import { useWords } from './words';

// Pick your name, type your PIN. Used twice: to sign in at the till, and for a manager to allow
// one thing (then `title` says what for and only the people who may allow it are listed).
//
// A name is picked first because the terminal cannot find a person from a PIN alone, as the
// backend can: each PIN's proof has its own salt, so a typed PIN can only be checked against
// one person at a time.
export function PinEntry({ id, title, people, check, onDone, onCancel }: {
  id: string; title: string; people: Staff[];
  check: (employeeId: string, pin: string) => Promise<PinAnswer | { ok: false; why: 'not_allowed' }>;
  onDone: (staff: Staff) => void; onCancel?: () => void;
}) {
  const { t } = useWords();
  const narrow = useNarrow();
  const [who, setWho] = useState<Staff | null>(people.length === 1 ? people[0]! : null);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  // Four digits typed: check them at once, no button to press.
  useEffect(() => {
    if (pin.length !== 4 || !who || busy) return;
    setBusy(true);
    check(who.id, pin).then((a) => {
      setBusy(false);
      setPin('');
      if (a.ok) return onDone(a.staff);
      setMessage(a.why === 'wrong' ? `${t('pinWrong')} (${a.triesLeft})` : a.why === 'locked' ? `${t('pinLocked')} ${a.seconds}s` : a.why === 'no_proof' ? t('pinNoProof') : a.why === 'not_allowed' ? t('pinNotAllowed') : t('pinWrong'));
    }).catch((e) => { setBusy(false); setPin(''); setMessage((e as Error).message); });
  }, [pin, who, busy, check, onDone, t]);

  return (
    <View style={s.box}>
      <Text style={s.title}>{title}</Text>
      <View style={narrow ? s.column : s.row}>
        <ScrollView style={narrow ? s.peopleNarrow : s.people}>
          {people.length === 0 ? <Text style={s.hint}>{t('noStaff')}</Text> : null}
          {people.map((p) => (
            <Pressable key={p.id} testID={`${id}-staff-${p.staffNo}`} style={[s.person, who?.id === p.id && s.picked, !p.offline && s.off]} onPress={() => { setWho(p); setPin(''); setMessage(p.offline ? null : t('pinNoProof')); }}>
              <Text style={[s.personName, who?.id === p.id && s.pickedText]}>{p.name}</Text>
              <Text style={[s.personNo, who?.id === p.id && s.pickedText]}>{p.staffNo}</Text>
            </Pressable>
          ))}
        </ScrollView>
        <View style={s.pad}>
          <Text style={s.label}>{who ? who.name : t('pickName')}</Text>
          <Text style={s.dots} testID={`${id}-dots`}>{'●'.repeat(pin.length)}{'○'.repeat(4 - pin.length)}</Text>
          {message ? <Text style={s.bad} testID={`${id}-message`}>{message}</Text> : <Text style={s.label}>{who ? t('typePin') : ' '}</Text>}
          <View pointerEvents={who && who.offline && !busy ? 'auto' : 'none'} style={!(who && who.offline) && s.dim}>
            <Keypad id={id} value={pin} onChange={(v) => { setMessage(null); setPin(v.slice(0, 4)); }} decimals={0} />
          </View>
          {onCancel ? <Pressable testID={`${id}-cancel`} style={s.cancel} onPress={onCancel}><Text style={s.cancelText}>{t('cancel')}</Text></Pressable> : null}
        </View>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  box: { backgroundColor: '#ffffff', borderRadius: 16, padding: 20, maxWidth: '100%' },
  title: { fontSize: 22, fontWeight: '700', color: '#111', marginBottom: 12 },
  row: { flexDirection: 'row' },
  column: { flexDirection: 'column', alignItems: 'center' },
  peopleNarrow: { alignSelf: 'stretch', maxHeight: 210, marginBottom: 12 },
  people: { width: 320, maxHeight: 420, marginRight: 24 },
  person: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', backgroundColor: '#eef1f5', borderRadius: 10, padding: 16, marginBottom: 8 },
  picked: { backgroundColor: '#1a56db' },
  off: { opacity: 0.45 },
  personName: { fontSize: 19, color: '#111', fontWeight: '600' },
  personNo: { fontSize: 14, color: '#6b7684' },
  pickedText: { color: '#ffffff' },
  pad: { alignItems: 'center', width: 312 },
  label: { fontSize: 16, color: '#4a5562', minHeight: 22 },
  dots: { fontSize: 34, letterSpacing: 10, color: '#111', marginVertical: 8 },
  bad: { fontSize: 16, color: '#9a1f14', minHeight: 22, textAlign: 'center' },
  dim: { opacity: 0.35 },
  hint: { fontSize: 16, color: '#8a93a0' },
  cancel: { marginTop: 8, padding: 12 },
  cancelText: { fontSize: 17, color: '#1b2430', fontWeight: '600' },
});
```

**What to notice**

- **One component, two uses.** Signing in, and a manager allowing one thing: the second lists only the people who hold the permission, and has a Cancel.
- **Four digits are checked at once.** There is no button to press.
- Someone whose PIN has no proof yet is shown, greyed, with the reason: silence would look like a broken till.

**Around it**

| In `src/ui/Till.tsx` | What |
| --- | --- |
| Before anything else | Nobody signed in: the sign-in. Signed in but may not sell here: a message and Lock |
| The bar | The name of who is signed in; Lock |
| Drawer, Close shift | Allowed: straight to the sheet. Not allowed: the manager's PIN first, then the sheet, with `approvedBy` carried to the document |
| `Sheet`, `Sides`, `Keypad` | On a narrow screen a sheet's two halves stand one under the other and the keys are lower: found by running on a handheld (below) |

---

## 17.6 On a device

**Commands.** The seeded staff got their PINs set again through the API, so that they have proofs. Then the app on a Sunmi V2s, driven from the computer as in chapter 16.

**Check.** How long one proof takes on the device:

```bash
adb shell am start -a android.intent.action.VIEW -d "posdev://run/pin-time"
adb logcat -d -s ReactNativeJS:V | grep POSITIVE_PIN
```

```
POSITIVE_PIN_PROOF_MS {"rounds":20000,"ms":[563,487,494,491,485]}
```

And what the screen and the backend said:

| What was done | The answer |
| --- | --- |
| App started, sync | `POSITIVE_STAFF 3`; the sign-in screen with three names |
| Karim, PIN 9999 | nothing happens but `Wrong PIN. Tries left (4)` |
| Karim, PIN 2222 | the till, with `Karim (cashier)` in the bar |
| Lock; five wrong PINs | `Tries left (4)`, `(3)`, `(2)`, `(1)`, then `Too many wrong PINs. Wait 60s` |
| The right PIN during the wait | `Too many wrong PINs. Wait 46s`; still the sign-in screen |
| Salma (floor), PIN 3333; Drawer | `A manager must allow opening the drawer`; offered: Rahim and Karim, not Salma |
| Rahim's PIN; "Checking the drawer"; Confirm | done |
| Salma scans two items, pays exactly | invoice DH01-T1-2627-003009 |
| **The backend stopped; the app killed and started** | `Network request failed`; the sign-in screen, three names |
| Salma, PIN 3333, with no connection | the till, `Salma (floor)` |
| She prints her last receipt again | printed |
| She sells one item, 100 received | change `৳ 89.00`; `Receipt printed` |
| Close shift | `A manager must allow closing the shift`; Rahim's PIN; counted 500; closed |
| The backend started again; upload | `sent: 2, left: 0` |
| Salma's proof removed in the database, sync | her name greyed; `This PIN must be set again in the back office before it works here` |

At the backend, who did what:

```bash
docker exec positive-sunmi-postgres-1 psql -U positive -d positive_dev -tAc "select m.type, m.reason, e.name from shift_cash_movements m left join employees e on e.id=m.employee_id order by m.at desc limit 1; select action, after->'problems', (select name from employees where id::text = after->'approvals'->0->>'approvedBy') from audit_log where action like 'shift.cash%' order by at desc limit 1; select s.invoice_no, s.total, s.flagged, s.offline, e.name from sales s left join employees e on e.id=s.employee_id where s.invoice_no in ('DH01-T1-2627-003009','DH01-T1-2627-003010') order by s.serial; select after->'problems', (select name from employees where id::text=after->>'closedBy') from audit_log where action='shift.close' order by at desc limit 1"
```

```
drawer|Checking the drawer|Salma (floor)
shift.cash_drawer|[]|Rahim (manager)
DH01-T1-2627-003009|2037|f|t|Salma (floor)
DH01-T1-2627-003010|1074|f|t|Salma (floor)
[]|Salma (floor)
```

The drawer was opened by Salma, allowed by Rahim, and the backend found nothing wrong with it. Both sales are hers. The shift was closed by her with a manager's go-ahead and no problem recorded.

**What this does and does not show**

| It shows | It does not show |
| --- | --- |
| A PIN is checked on the device with no connection, in half a second | **The 58 mm paper.** Three slips came out of the V2s (two receipts, one reprint) and a shift report; nobody has read them yet. The owner looks |
| Wrong PINs lock the terminal, and the lock survives the wait | A lock surviving the app being killed: written (it is in the database), not tried |
| A manager's PIN allows the drawer and the shift, and the backend agrees | An employee who may not sell at all at a counter: no seeded role is like that |
| The till works on a handheld's upright screen after the fixes below | The handheld's screen with a long basket: the list is short there |
| | A terminal whose staff changed while it was offline for days: a disabled employee can still sign in until the next sync |

---

## Mistakes found while building

| What went wrong | How it showed | Fix |
| --- | --- | --- |
| A PIN took 2.9 seconds to check | The `pin-time` step, added because my own comment said "a tenth of a second" and I had not measured it | 120,000 rounds were a figure from the desk. On a V2s that is 2.9 s. I tried writing PBKDF2 by hand over HMAC, expecting it to be faster: 4.1 s. So the ready-made function stays and the rounds went to 20,000: 0.49 s. The comments now carry the measurements |
| The first receipt on a handheld "failed", with the paper out | `Receipt NOT printed: this model does not support this method!` | The V2s has no cutter, and it does not ignore a cut: it fails the job after printing it. Chapter 13's comment "a printer with no cutter ignores it" was a guess, never run. Only 80 mm printers are asked to cut now |
| The till showed "not synced" although the sync had just finished | A fresh install | The till reads the database while drawing and nothing told it to draw again. The development screen now reports the end of a sync |
| On the handheld the sign-in, the bar and the payment sheet ran off the screen | The first screenshots on a V2s | Chapter 16 said the portrait layout was built and unseen. It was wrong in three places. Sheets and sign-in now stand in a column when narrow, the bar wraps, a basket line puts the name above its controls, and the keypad's keys are lower |
| Two of my own test runs fought each other | Taps landing in the wrong fields | A command that outlived my wait for it was still tapping when I started the next. Runs now go to a log in the background and are read from there |
| The Mac had restarted: no database, no helper script | `failed to connect to the docker API` | `colima start`, and the helper written again. Nothing in the repository depended on `/tmp` |

## Versions pinned in this chapter

None.

## Alternatives rejected

| Instead of | I considered | Why not |
| --- | --- | --- |
| A slow salted hash per employee | Sending the terminal the pepper | A secret on every device is not a secret, and with it the whole shop's PINs are one loop of 10,000 away |
| The same | PINs checked online only | It breaks OFF-03: no connection, no till |
| 20,000 rounds | 120,000 | 2.9 s a sign-in on the handheld. The gain was "ten minutes instead of two" against an attacker who has the device |
| Android's own PBKDF2 | A loop over `Mac` | Measured slower: 4.1 s against 2.9 s |
| Pick a name, then the PIN | PIN only, as online | Each proof has its own salt: the PIN would be tried against every employee, half a second each |
| Counting wrong tries per terminal | Per employee | Trying one PIN on each name in turn would never be counted |
| `allowed` for the drawer and the shift | A second role with more rights for whoever covers the till | The manager's PIN is what shops do, and the rule was already written |
| The session in memory | Remembering who was signed in | A till left open by a closed app would be the last cashier's |

## Left open

- The owner reads the 58 mm slips from the V2s.
- Chapter 18: limits on discounts and price changes checked on the terminal, a manager's PIN to go beyond them, asking the backend before payment, each line's name stored with the sale.
- A shift belongs to whoever opened it, but anyone who signs in sells into it. Whether a second cashier may, or must open their own, is for the owner (the requirements speak of a handover).
- A disabled employee can sign in on a terminal that has not synced since. A terminal that has not synced for some hours could refuse sign-ins; `offline.price_age_warning_hours` is the same kind of rule for prices.

## The prompt that builds this chapter

For a Claude session with a terminal on the Mac, the repository at tag `ch16`, the backend able to run and one Sunmi device on USB:

```text
Read HANDOFF.md, CLAUDE.md and docs/chapters/chapter-16-counter-till.md; in the backend read
identity/pin, identity/auth/password.ts, sales/actor.ts and sales/shift. Build chapter 17, "The
cashier signs in", as one commit "ch17: the cashier signs in", tagged ch17, in the owner's name
only. Do not push.

Backend. (1) employees gain pin_salt and pin_verifier (nullable; migration 0007_staff_offline).
pinOffline(pin, salt?) = PBKDF2-HMAC-SHA256, 32 bytes, hex, PIN_OFFLINE_ITERATIONS rounds, a random
16-byte salt; pinColumns(shopId, pin) returns the keyed hash and the proof together and is the only
way a PIN is written (employee service, seed). Write in a comment exactly what the proof does not
protect. (2) GET /pin/staff: needs a bound terminal and no permission; every employee of the shop
with staffNo, name, status, permissions, discountLimits and pin { salt, verifier, iterations } or
null; never the PIN or the keyed hash. (3) Cash movements and closing a shift take approvals
(OPEN_DRAWER, SHIFT_CLOSE) and use actor.allowed, as refunds do; online without the permission the
answer becomes APPROVAL_REQUIRED (change the two older tests that say NO_PERMISSION). (4) e2e
tests for all of it, run three times.

App. (5) pinProof(pin, saltHex, iterations) in the native module. MEASURE it on the device before
fixing the number of rounds, and set PIN_OFFLINE_ITERATIONS so one proof takes about half a second
on the slowest device at hand. (6) A staff table and syncStaff(); src/staff.ts: staffList, checkPin
(five wrong tries on the terminal, then 60 seconds, kept in the database), a session in memory with
subscribe, signIn writing employeeId and employeeName for documents, signOut, can(permission),
approve(employeeId, pin, permission), whoHolds(permission). (7) src/ui/SignIn.tsx: pick a name,
type four digits, checked at once; used for sign-in and for a manager's go-ahead. The till shows
it when nobody is signed in, has Lock, and asks for a manager before the drawer sheet or the count
when the person may not; approvedBy goes into the document. api.signIn no longer signs anyone in.

Prove on a device, driving the screen by testID with every run sent to a background log: wrong PIN,
right PIN, five wrong and the wait, an employee without OPEN_DRAWER and who is offered to allow it,
a manager's PIN, a sale and a drawer opening and their names at the backend, the backend stopped and
the app restarted and a sign-in and a sale with no connection, a shift closed with a manager's
go-ahead, an employee without a proof. If the device is a handheld, look at every screen upright
and fix what runs off it, and check what its printer does with a cut.

Finish: type-check, lint, all tests; docs/chapters/chapter-17-sign-in.md as a tutorial in the form
CLAUDE.md describes, ending with this prompt; HANDOFF.md, CLAUDE.md, README.md updated; stop the
servers you started; tell the owner what to push and what to read on paper.
```

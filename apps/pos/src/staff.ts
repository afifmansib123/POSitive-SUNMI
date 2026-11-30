import { api, setEmployeeToken } from './api';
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
    // With a connection the backend is asked for this person's PIN token too. It is what lets a
    // sale be shown to the backend before payment; without it the till sells as it does offline.
    setEmployeeToken(null);
    api<{ employeeToken: string }>('/pin/check', { method: 'POST', body: { pin }, timeoutMs: 4000 }).then((r) => { if (current?.id === answer.staff.id) setEmployeeToken(r.employeeToken); }).catch(() => {});
  }
  return answer;
}
export const signOut = () => { setEmployeeToken(null); set(null); };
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

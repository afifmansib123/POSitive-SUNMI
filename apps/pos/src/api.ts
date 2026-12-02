import { DEV } from './config';
import { fiscalYearOf } from '@positive/documents';
import { db, meta, one } from './db';

// Every call to the backend goes through here. An answer is the envelope of chapter 2:
// { ok: true, data } or { ok: false, error, message }.
export class ApiError extends Error {
  constructor(readonly error: string, message: string) { super(message); }
}

// The PIN token of whoever is signed in at the till, when the backend could be asked for one
// (staff.ts). With it a request says "this person, now"; without it only documents made offline can be sent.
let employeeToken: string | null = null;
export const setEmployeeToken = (t: string | null) => { employeeToken = t; };
export const hasEmployeeToken = () => employeeToken !== null;

// Which terminal this is, and what kind (chapter 32). The backend knows a terminal by its serial
// number and keeps its kind: a counter or a handheld. The kind decides what the people at it may
// do: a role holds POS_... and HANDHELD_... permissions separately (stock documents exist on a
// handheld and not at a counter; a cash drawer the other way round).
// In development the serial is borrowed (config.ts) or set by a step (Dev.tsx: terminal-<serial>).
export const terminalSerial = () => meta('terminalSerial') ?? DEV.terminalSerial;
export const deviceType = () => (meta('deviceType') === 'handheld' ? 'handheld' : 'counter');
export const client = () => (deviceType() === 'handheld' ? 'HANDHELD' : 'POS');

export async function api<T>(path: string, init: { method?: string; body?: unknown; token?: string | null; timeoutMs?: number; key?: string } = {}): Promise<T> {
  const token = init.token === undefined ? meta('token') : init.token;
  // A request that must not keep a customer waiting is given up after timeoutMs: fetch then
  // throws, which is "no answer" to the caller, exactly as with no connection at all.
  const abort = init.timeoutMs ? new AbortController() : null;
  const timer = abort ? setTimeout(() => abort.abort(), init.timeoutMs) : null;
  const res = await fetch(DEV.api + path, {
    ...(abort ? { signal: abort.signal } : {}),
    method: init.method ?? 'GET',
    headers: {
      'content-type': 'application/json',
      // A creating route is safe to repeat by a key the caller makes up (chapter 2).
      ...(init.key ? { 'idempotency-key': init.key } : {}),
      ...(token ? { authorization: `Bearer ${token}`, 'x-shop-id': meta('shopId') ?? '', 'x-device-type': deviceType(), 'x-terminal-serial': terminalSerial(), ...(employeeToken ? { 'x-employee-token': employeeToken } : {}) } : {}),
    },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
  }).finally(() => { if (timer) clearTimeout(timer); });
  const json = (await res.json()) as { ok: boolean; data: T; error: string; message: string };
  if (!json.ok) throw new ApiError(json.error, json.message);
  return json.data;
}

// Development sign-in: the seeded owner's account, the seeded shop.
export async function signIn() {
  const data = await api<{ token: string; shops: { id: string; code: string }[] }>('/auth/sign-in', { method: 'POST', token: null, body: { login: DEV.login, password: DEV.password } });
  const shop = data.shops.find((s) => s.code === DEV.shopCode);
  if (!shop) throw new ApiError('NO_SHOP_ACCESS', `this account has no shop ${DEV.shopCode}`);
  await db.executeBatch([
    ['insert or replace into meta (key, value) values (?, ?)', ['token', data.token]],
    ['insert or replace into meta (key, value) values (?, ?)', ['shopId', shop.id]],
    ['insert or replace into meta (key, value) values (?, ?)', ['shopCode', shop.code]],
  ]);
  // Which terminal this is. Who is at it is not decided here: that is a PIN typed at the till
  // and checked on the device (staff.ts, chapter 17).
  const terminal = (await api<{ serial: string; code: string; deviceType: 'counter' | 'handheld' }[]>('/terminals')).find((t) => t.serial === terminalSerial());
  if (!terminal) throw new ApiError('TERMINAL_NOT_BOUND', `the shop has no terminal ${terminalSerial()}`);
  // What prints at the head of every invoice (TAX-01): the shop's name, address and BIN.
  const identity = await api<{ name: string; nameBn: string | null; address: string | null; phone: string | null; bin: string | null }>('/shops/current');
  // If the backend knows an open shift of this terminal and we know none, it is ours from before
  // (a reinstall, cleared data): carry on in it. Opening a second one would be refused, and every
  // sale made in it would wait behind that refusal.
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
    ['insert or replace into meta (key, value) values (?, ?)', ['terminalCode', terminal.code]],
    ['insert or replace into meta (key, value) values (?, ?)', ['deviceType', terminal.deviceType]],
    ['insert or replace into meta (key, value) values (?, ?)', ['shop', JSON.stringify({ name: identity.name, nameBn: identity.nameBn, address: identity.address, phone: identity.phone, bin: identity.bin })]],
    ...(open && !meta('shiftId') ? [['insert or replace into meta (key, value) values (?, ?)', ['shiftId', open.id]] as [string, string[]]] : []),
  ]);
  return shop;
}

// Development: this device becomes another terminal of the shop (posdev://run/terminal-<serial>).
// Invoice numbers belong to a terminal, so its counters start again from what the backend has
// seen of THAT terminal (signIn raises them), and nothing of the old terminal may be left to
// send: a document goes out under the serial the app has when it is sent.
export async function becomeTerminal(serial: string) {
  if (one<{ n: number }>("select count(*) as n from documents where state = 'pending'")!.n) throw new Error('documents are still waiting to be sent: connect and let them go first');
  if (meta('shiftId')) throw new Error('a shift is open on this terminal: close it first');
  await db.executeBatch([
    ['delete from counters', []],
    ["delete from meta where key in ('terminalCode', 'deviceType', 'lastShiftId')", []],
    ['insert or replace into meta (key, value) values (?, ?)', ['terminalSerial', serial]],
  ]);
  setEmployeeToken(null);
  return signIn();
}

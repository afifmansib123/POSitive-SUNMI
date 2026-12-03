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
export const terminalSerial = () => meta('terminalSerial') ?? (__DEV__ ? DEV.terminalSerial : '');

// Where the backend is, and whether this device has been made a terminal (chapter 41).
// A terminal that was set up (setup.ts) keeps the backend's address and a token of its own;
// the same APK serves any backend (REL-07). A development build that was not set up borrows
// what config.ts says. A release build that was not set up has nowhere to go, and says so.
export const apiBase = () => meta('api') ?? (__DEV__ ? DEV.api : '');
export const isSetUp = () => !!meta('deviceToken');
export const needsSetup = () => meta('signedOut') === '1' || (!isSetUp() && !__DEV__);
export const deviceType = () => (meta('deviceType') === 'handheld' ? 'handheld' : 'counter');
export const client = () => (deviceType() === 'handheld' ? 'HANDHELD' : 'POS');

// `web`: the request is a person's, made as from the back office (setting a terminal up is a
// manager's act, with the manager's own sign-in): another address, their token, no terminal.
export async function api<T>(path: string, init: { method?: string; body?: unknown; token?: string | null; timeoutMs?: number; key?: string; web?: { base: string; token?: string; shopId?: string } } = {}): Promise<T> {
  const token = init.web ? null : init.token === undefined ? meta('token') : init.token;
  const base = init.web?.base ?? apiBase();
  if (!base) throw new Error('not set up');
  // A request that must not keep a customer waiting is given up after timeoutMs: fetch then
  // throws, which is "no answer" to the caller, exactly as with no connection at all.
  const abort = init.timeoutMs ? new AbortController() : null;
  const timer = abort ? setTimeout(() => abort.abort(), init.timeoutMs) : null;
  const res = await fetch(base + path, {
    ...(abort ? { signal: abort.signal } : {}),
    method: init.method ?? 'GET',
    headers: {
      'content-type': 'application/json',
      // A creating route is safe to repeat by a key the caller makes up (chapter 2).
      ...(init.key ? { 'idempotency-key': init.key } : {}),
      ...(token ? { authorization: `Bearer ${token}`, 'x-shop-id': meta('shopId') ?? '', 'x-device-type': deviceType(), 'x-terminal-serial': terminalSerial(), ...(employeeToken ? { 'x-employee-token': employeeToken } : {}) } : {}),
      ...(init.web?.token ? { authorization: `Bearer ${init.web.token}`, 'x-device-type': 'web', ...(init.web.shopId ? { 'x-shop-id': init.web.shopId } : {}) } : {}),
    },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
  }).finally(() => { if (timer) clearTimeout(timer); });
  const json = (await res.json()) as { ok: boolean; data: T; error: string; message: string };
  if (!json.ok) {
    // The back office signed this terminal out, or set the device up again elsewhere: remember
    // it, so that the app asks for a manager instead of trying for ever (App.tsx).
    if (json.error === 'TERMINAL_SIGNED_OUT' && token && token === meta('deviceToken')) db.executeSync('insert or replace into meta (key, value) values (?, ?)', ['signedOut', '1']);
    // A PIN token that ran out (16 hours) must not stand between a document and the backend:
    // what waits in the queue was made offline and needs no one at the till.
    if (json.error === 'UNAUTHENTICATED' && token && employeeToken) employeeToken = null;
    throw new ApiError(json.error, json.message);
  }
  return json.data;
}

// Who the terminal is to the backend, and what it must know about itself before it sells.
// A terminal that was set up has its own token, which does not run out: nothing to do. A
// development build that was not borrows the seeded owner's account and shop (config.ts).
export async function signIn() {
  let shop: { id: string; code: string };
  if (isSetUp()) {
    shop = { id: meta('shopId')!, code: meta('shopCode')! };
  } else {
    if (!__DEV__) throw new ApiError('TERMINAL_NOT_BOUND', 'this device has not been set up');
    const data = await api<{ token: string; shops: { id: string; code: string }[] }>('/auth/sign-in', { method: 'POST', token: null, body: { login: DEV.login, password: DEV.password } });
    const found = data.shops.find((s) => s.code === DEV.shopCode);
    if (!found) throw new ApiError('NO_SHOP_ACCESS', `this account has no shop ${DEV.shopCode}`);
    shop = found;
    await db.executeBatch([
      ['insert or replace into meta (key, value) values (?, ?)', ['token', data.token]],
      ['insert or replace into meta (key, value) values (?, ?)', ['shopId', shop.id]],
      ['insert or replace into meta (key, value) values (?, ?)', ['shopCode', shop.code]],
    ]);
  }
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
  if (isSetUp()) throw new Error('this device was set up as a terminal: run forget-setup first');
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

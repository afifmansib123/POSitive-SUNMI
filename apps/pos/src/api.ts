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

export async function api<T>(path: string, init: { method?: string; body?: unknown; token?: string | null; timeoutMs?: number } = {}): Promise<T> {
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
      ...(token ? { authorization: `Bearer ${token}`, 'x-shop-id': meta('shopId') ?? '', 'x-device-type': 'counter', 'x-terminal-serial': DEV.terminalSerial, ...(employeeToken ? { 'x-employee-token': employeeToken } : {}) } : {}),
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
  const terminal = (await api<{ serial: string; code: string }[]>('/terminals')).find((t) => t.serial === DEV.terminalSerial);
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
    ['insert or replace into meta (key, value) values (?, ?)', ['terminalCode', terminal!.code]],
    ['insert or replace into meta (key, value) values (?, ?)', ['shop', JSON.stringify({ name: identity.name, nameBn: identity.nameBn, address: identity.address, phone: identity.phone, bin: identity.bin })]],
    ...(open && !meta('shiftId') ? [['insert or replace into meta (key, value) values (?, ?)', ['shiftId', open.id]] as [string, string[]]] : []),
  ]);
  return shop;
}

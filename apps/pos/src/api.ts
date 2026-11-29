import { DEV } from './config';
import { meta, db } from './db';

// Every call to the backend goes through here. An answer is the envelope of chapter 2:
// { ok: true, data } or { ok: false, error, message }.
export class ApiError extends Error {
  constructor(readonly error: string, message: string) { super(message); }
}

export async function api<T>(path: string, init: { method?: string; body?: unknown; token?: string | null } = {}): Promise<T> {
  const token = init.token === undefined ? meta('token') : init.token;
  const res = await fetch(DEV.api + path, {
    method: init.method ?? 'GET',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}`, 'x-shop-id': meta('shopId') ?? '', 'x-device-type': 'counter', 'x-terminal-serial': DEV.terminalSerial } : {}),
    },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
  });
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
  ]);
  return shop;
}

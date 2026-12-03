import { api, ApiError, terminalSerial } from './api';
import { uuid } from './id';
import { db, meta, one } from './db';

// Making this device a terminal of a shop (chapter 41, REL-07).
//
// A manager does it once, on the device, signed in as themselves: the device asks the backend
// for a sign-in of its own (PUT /terminals/:id/activation) and keeps the answer. The manager's
// password is used for these few requests and kept nowhere; their token is thrown away at the
// end. From then on the terminal speaks for itself, for as long as nobody signs it out.
//
// The same APK serves any backend: its address is typed here, and kept.
export interface SetupInput { address: string; login: string; password: string; shopCode: string; serial: string; name: string; kind: 'counter' | 'handheld' | null }
export type SetupAnswer =
  | { ok: true; shop: string; code: string; name: string; bound: boolean }
  | { ok: false; why: 'address' | 'noAnswer' | 'whichShop' | 'whichKind' | 'another' | 'refused'; error?: string; message?: string; shops?: string[] };

// "pos.example.com" is https://pos.example.com/v1. What was typed in full is taken as typed.
export function addressOf(typed: string) {
  let a = typed.trim().replace(/\/+$/, '');
  if (!a || /\s/.test(a)) return null;
  if (!/^https?:\/\//i.test(a)) a = `https://${a}`;
  return /\/v\d+$/.test(a) ? a : `${a}/v1`;
}

export async function setUp(input: SetupInput): Promise<SetupAnswer> {
  const base = addressOf(input.address);
  const serial = input.serial.trim();
  if (!base) return { ok: false, why: 'address' };
  try {
    const signIn = await api<{ token: string; shops: { id: string; code: string }[] }>('/auth/sign-in', { method: 'POST', body: { login: input.login.trim(), password: input.password }, web: { base }, timeoutMs: 15_000 });
    const web = { base, token: signIn.token };
    const wanted = input.shopCode.trim().toUpperCase();
    const shop = wanted ? signIn.shops.find((s) => s.code === wanted) : signIn.shops.length === 1 ? signIn.shops[0] : undefined;
    if (!shop) return { ok: false, why: 'whichShop', shops: signIn.shops.map((s) => s.code) };

    // A device that has made documents as one terminal does not become another: its numbers
    // and what it made belong to that terminal. The same terminal again is always possible
    // (it was signed out, or its token was lost), whatever still waits on it.
    const was = { shopId: meta('shopId'), serial: terminalSerial() };
    const same = was.shopId === shop.id && was.serial === serial;
    const made = one<{ n: number }>('select count(*) as n from documents')!.n;
    if (made && was.shopId && !same) return { ok: false, why: 'another' };

    const inShop = { ...web, shopId: shop.id };
    const terminals = await api<{ id: string; serial: string; code: string; name: string; deviceType: 'counter' | 'handheld' }[]>('/terminals', { web: inShop, timeoutMs: 15_000 });
    let terminal = terminals.find((t) => t.serial === serial);
    const bound = !terminal;
    // Not known to the shop yet: bound here, with the name and kind the manager gave it. The
    // kind is asked for, never assumed: it decides what the people at the terminal may do, and
    // it cannot be changed afterwards. (Found on the V2s: with "Counter" as the first choice and
    // the choice below the keyboard, a handheld was bound as a counter.)
    if (!terminal && !input.kind) return { ok: false, why: 'whichKind' };
    if (!terminal) terminal = await api('/terminals', { method: 'POST', key: uuid(), body: { serial, name: input.name.trim() || serial, deviceType: input.kind }, web: inShop, timeoutMs: 15_000 });
    const activation = await api<{ token: string }>(`/terminals/${terminal!.id}/activation`, { method: 'PUT', web: inShop, timeoutMs: 15_000 });

    await db.executeBatch([
      // Another shop's copies are of no use here: they go, with the cursors that say how far they were fetched.
      ...(same ? [] : [...COPIES.map((table): [string, string[]] => [`delete from ${table}`, []]), ['delete from counters', []] as [string, string[]], ["delete from meta where key not in ('lang', 'errors')", []] as [string, string[]]]),
      ...Object.entries({ api: base, deviceToken: activation.token, token: activation.token, shopId: shop.id, shopCode: shop.code, terminalSerial: serial, terminalCode: terminal!.code, deviceType: terminal!.deviceType })
        .map(([key, value]): [string, string[]] => ['insert or replace into meta (key, value) values (?, ?)', [key, value]]),
      ["delete from meta where key = 'signedOut'", []],
    ]);
    return { ok: true, shop: shop.code, code: terminal!.code, name: terminal!.name, bound };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, why: 'refused', error: e.error, message: e.message };
    return { ok: false, why: 'noAnswer', message: (e as Error).message };
  }
}
// The tables that are copies of one shop's data (db.ts).
const COPIES = ['settings', 'vat_items', 'units', 'categories', 'products', 'variants', 'barcodes', 'promotions', 'promotion_items', 'payment_methods', 'stock_levels', 'staff', 'held'];

// Development: forget the set-up and borrow the seeded shop again (posdev://run/forget-setup).
// Only the sign-in is forgotten. Which terminal this is (`terminalSerial`) stays: the first
// version of this function deleted it too, the device then signed in as the borrowed COUNTER,
// and its number counters were raised to that terminal's. Who a terminal is, is never forgotten
// while it holds counters and documents.
export function forget() {
  db.executeSync("delete from meta where key in ('api', 'deviceToken', 'token', 'signedOut', 'minAppVersion')");
}

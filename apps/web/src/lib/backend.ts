import { redirect } from 'next/navigation';
import { BACKEND, session } from './session';

// The backend's answer, as it sends it (chapter 2): { ok: true, data } or { ok: false, error, ... }.
// UNREACHABLE is ours: the backend did not answer at all.
export type Answer<T> = { ok: true; data: T } | { ok: false; error: string; message: string; details?: unknown };

// One request to the backend on behalf of whoever is signed in, from the server side of this app.
export async function backend<T>(path: string, init: { method?: string; body?: unknown; token?: string; shopId?: string | null } = {}): Promise<Answer<T>> {
  const s = await session();
  const token = init.token ?? s.token;
  const shopId = init.shopId === undefined ? s.shopId : init.shopId;
  const headers: Record<string, string> = { 'X-Device-Type': 'web', 'Accept-Language': s.lang };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (shopId) headers['X-Shop-Id'] = shopId;
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  try {
    const res = await fetch(`${BACKEND}/v1${path}`, { method: init.method ?? 'GET', headers, body: init.body === undefined ? undefined : JSON.stringify(init.body), cache: 'no-store' });
    return (await res.json()) as Answer<T>;
  } catch {
    return { ok: false, error: 'UNREACHABLE', message: 'The backend did not answer.' };
  }
}

// For a page: the data, or the page the answer sends the person to. A token that ran out leads to
// sign-in; a shop that is not theirs (or none picked yet) leads to the shop picker.
// `noShop`: asked for the account alone. The shop picker asks so: the shop in the cookie may be one
// that has since been closed to this person, and naming it would send them round in a circle.
export async function load<T>(path: string, noShop = false): Promise<T> {
  const answer = await backend<T>(path, noShop ? { shopId: null } : {});
  if (answer.ok) return answer.data;
  if (answer.error === 'UNAUTHENTICATED') redirect('/sign-in?again=1');
  if (answer.error === 'NO_SHOP_ACCESS') redirect('/shops');
  throw new Error(answer.error);
}

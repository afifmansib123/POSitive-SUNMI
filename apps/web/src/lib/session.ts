import { cookies } from 'next/headers';

// Who is signed in is kept in cookies the browser's scripts cannot read. The account token never
// reaches a page: only this server holds it and adds it to what it sends on to the backend.
//   positive_token   the account token of POST /auth/sign-in (12 hours, as long as the token lives)
//   positive_shop    the shop the back office is working in
//   positive_lang    en or bn
// This is the only file of the app that reads the environment.
export const TOKEN = 'positive_token';
export const SHOP = 'positive_shop';
export const LANG = 'positive_lang';
export const BACKEND = (process.env.BACKEND_URL ?? 'http://localhost:3000').replace(/\/$/, '');

export type Lang = 'en' | 'bn';

const base = { sameSite: 'lax' as const, secure: process.env.NODE_ENV === 'production', path: '/' };
export const SESSION_COOKIE = { ...base, httpOnly: true, maxAge: 12 * 60 * 60 };
export const LANG_COOKIE = { ...base, httpOnly: false, maxAge: 365 * 24 * 60 * 60 };

export async function session(): Promise<{ token?: string; shopId?: string; lang: Lang }> {
  const jar = await cookies();
  return { token: jar.get(TOKEN)?.value, shopId: jar.get(SHOP)?.value, lang: jar.get(LANG)?.value === 'bn' ? 'bn' : 'en' };
}

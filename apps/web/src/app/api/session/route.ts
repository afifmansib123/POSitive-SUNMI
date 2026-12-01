import { cookies } from 'next/headers';
import { type NextRequest, NextResponse } from 'next/server';
import { backend } from '@/lib/backend';
import { LANG, LANG_COOKIE, SESSION_COOKIE, SHOP, TOKEN } from '@/lib/session';

interface Session { token: string; account: { id: string; name: string }; shops: { id: string; code: string; name: string; isOwner: boolean }[] }
const refuse = (answer: { error: string; message: string }, status = 400) => NextResponse.json({ ok: false, error: answer.error, message: answer.message }, { status });

// POST: sign in. The token goes into a cookie scripts cannot read and is not part of the answer.
// With exactly one shop there is nothing to pick: it is chosen here.
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as { login?: unknown; password?: unknown };
  const answer = await backend<Session>('/auth/sign-in', { method: 'POST', body: { login: String(body.login ?? ''), password: String(body.password ?? '') }, token: '', shopId: null });
  if (!answer.ok) return refuse(answer, answer.error === 'UNREACHABLE' ? 503 : 401);
  const jar = await cookies();
  jar.set(TOKEN, answer.data.token, SESSION_COOKIE);
  if (answer.data.shops.length === 1) jar.set(SHOP, answer.data.shops[0]!.id, SESSION_COOKIE);
  else jar.delete(SHOP);
  return NextResponse.json({ ok: true, data: { account: answer.data.account, shops: answer.data.shops } });
}

// PUT: pick a shop, or a language. A shop is only taken when the backend says this account may work there.
export async function PUT(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as { shopId?: unknown; lang?: unknown };
  const jar = await cookies();
  if (body.lang === 'en' || body.lang === 'bn') jar.set(LANG, body.lang, LANG_COOKIE);
  if (typeof body.shopId === 'string') {
    const answer = await backend('/auth/access', { shopId: body.shopId });
    if (!answer.ok) return refuse(answer, answer.error === 'UNAUTHENTICATED' ? 401 : 403);
    jar.set(SHOP, body.shopId, SESSION_COOKIE);
  }
  return NextResponse.json({ ok: true, data: null });
}

// DELETE: sign out.
export async function DELETE() {
  const jar = await cookies();
  jar.delete(TOKEN);
  jar.delete(SHOP);
  return NextResponse.json({ ok: true, data: null });
}

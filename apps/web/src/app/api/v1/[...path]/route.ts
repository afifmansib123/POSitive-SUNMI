import { type NextRequest, NextResponse } from 'next/server';
import { BACKEND, session } from '@/lib/session';

// Every request a page makes to the backend passes here: /api/v1/products -> <backend>/v1/products.
// This adds what only the server knows (the token from the cookie, the shop, the language) and
// hands the backend's answer back untouched. The browser never talks to the backend itself, so
// the backend needs no CORS and the token never lives in a script.
async function pass(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  // Signing in goes through /api/session, which keeps the token; here it would be handed to the page.
  if (path[0] === 'auth' && path[1] !== 'me' && path[1] !== 'access') return NextResponse.json({ ok: false, error: 'NOT_FOUND', message: 'Not found.' }, { status: 404 });
  // A request that changes something must come from one of our own pages.
  const origin = req.headers.get('origin');
  if (req.method !== 'GET' && origin && new URL(origin).host !== req.headers.get('host')) return NextResponse.json({ ok: false, error: 'NO_PERMISSION', message: 'Not from this site.' }, { status: 403 });

  const s = await session();
  const headers = new Headers({ 'X-Device-Type': 'web', 'Accept-Language': s.lang });
  if (s.token) headers.set('Authorization', `Bearer ${s.token}`);
  if (s.shopId) headers.set('X-Shop-Id', s.shopId);
  for (const name of ['content-type', 'idempotency-key']) {
    const value = req.headers.get(name);
    if (value) headers.set(name, value);
  }
  const url = `${BACKEND}/v1/${path.map(encodeURIComponent).join('/')}${req.nextUrl.search}`;
  try {
    const res = await fetch(url, { method: req.method, headers, body: req.method === 'GET' ? undefined : await req.arrayBuffer(), cache: 'no-store' });
    const answer = new Headers({ 'content-type': res.headers.get('content-type') ?? 'application/json' });
    // A picture says how long the person's own browser may keep it (chapter 29); nothing else says anything.
    const keep = res.headers.get('cache-control');
    if (keep && path[0] === 'pictures') answer.set('cache-control', keep);
    return new NextResponse(res.body, { status: res.status, headers: answer });
  } catch {
    return NextResponse.json({ ok: false, error: 'UNREACHABLE', message: 'The backend did not answer.' }, { status: 503 });
  }
}

export { pass as DELETE, pass as GET, pass as PATCH, pass as POST, pass as PUT };

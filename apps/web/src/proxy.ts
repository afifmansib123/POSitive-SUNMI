import { type NextRequest, NextResponse } from 'next/server';

// Runs before a page is made. It only looks whether a session cookie is there at all: without
// one, every page is the sign-in page. Whether the token is still good, and whether the shop is
// this account's, is the backend's to say, when the page asks it for data (lib/backend.ts).
export function proxy(req: NextRequest) {
  if (!req.cookies.has('positive_token') && req.nextUrl.pathname !== '/sign-in') return NextResponse.redirect(new URL('/sign-in', req.url));
  return NextResponse.next();
}

// Not the API routes (they answer for themselves, in JSON) and not the app's own files.
export const config = { matcher: ['/((?!api/|_next/|favicon.ico).*)'] };

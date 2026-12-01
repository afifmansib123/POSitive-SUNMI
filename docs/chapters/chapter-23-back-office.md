# Chapter 23: The back office begins

Until now a product reached the shop's catalogue through the API, typed by hand or by a seed script. This chapter gives a manager a place to do it: a web app in the workspace, where they sign in, pick their shop, see and search the products, make and change them with their variants, barcodes and prices, keep the categories and units in order, and bring in the shop's own list of products from a spreadsheet, as often as they like.

Tag `ch23`. The app is `apps/web` (Next.js). The backend gained four routes: who may do what in a shop, the stock beside each variant of the product list, and the import of a list with its check.

**How to read this chapter.** As before: the steps are in the order the code has to be written. This chapter needs no device. Its checks need Docker (Postgres and MQTT), and Google Chrome on the machine.

```bash
git diff --stat ch22 ch23
git show ch23:apps/web/src/lib/sheet.ts
```

Paths are inside `apps/web/` unless they start with another top folder.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| Portal: sign-in, shop switcher, menu by permission, Bangla and English, phone layout (WS-001 to WS-003, WS-005) | 23.2, 23.3, 23.4 |
| Products: list with search, filters and inline stock; detail with names in both languages, category, unit, piece or weight pricing, variants with price, cost and barcode, sale status (WS-010, WS-011) | 23.5, 23.6 |
| Barcodes of 5 to 14 digits, typed or generated; pack and carton barcodes in base units (WS-012, WS-013) | 23.6 |
| Brand and supplier item code (WS-015, as far as a product has them) | 23.6 |
| Categories and units: create, edit, sort, delete (WS-017, WS-018) | 23.7 |
| On and off sale for many products at once (WS-022, in part) | 23.5 |
| The opening catalogue loaded from the shop's own list; failed rows returned (WS-021, the import half) | 23.8, 23.9 |
| One guided import before go-live of products, barcodes and prices; it can be repeated (WS-030, in part; AC-23 for products and barcodes; REL-11's rehearsal) | 23.8, 23.9, 23.10 |
| Numbers written as the shop set them (LOC-04, LOC-05) | 23.3 |

Not in this chapter, and why:

- **Opening stock, suppliers and customers in the import** (the rest of WS-030), and with them AC-23's "same stock value". Each comes with the chapter that builds its screens: stock in 24, suppliers in 25, customers in 27. The import of this chapter is the first sheet of that workbook.
- **Wiping a trial import.** WS-030 says "a trial import can be wiped and repeated". For products there is nothing to wipe before repeating: a row that is found is not made again, so the same file, or a corrected one, can be brought any number of times (step 23.8). What a wipe is really for is stock, which a second import would count twice. It is built with the opening stock document in chapter 24. Until then a product a trial made by mistake is deleted on its page.
- **Pictures.** The product has a field for a picture's address; uploading one needs somewhere to keep files, which arrives with hosting (chapter 30). The field is not shown.
- **Excel export, batch price change, labels** (the other half of WS-021; WS-022's price tool; WS-028). Export goes with the reports (24). A batch price change can be done today by importing a list with new prices; its own screen comes in 24. Labels are the handheld's chapter (26).
- **VAT items, promotions, staff, settings, devices.** Chapter 24. A category's VAT item can already be chosen here, from the items the shop has.
- **Making an account or a shop in the browser.** The seed and the API do it. The owner's view is chapter 28.
- **A barcode for every imported row that has none.** The shop's own barcodes are made on request, on a product's page; an import does not invent 20,000 of them.

| Step | What it does | The file to understand |
| --- | --- | --- |
| 23.1 | A Next.js app in the workspace | `package.json` |
| 23.2 | Who is signed in: a cookie, and one door to the backend | `src/app/api/v1/[...path]/route.ts` |
| 23.3 | Words, numbers, and what the person may do | `src/ui/Words.tsx`, `apps/backend/.../auth.service.ts` |
| 23.4 | Sign-in and the shop switcher | `src/app/sign-in/SignIn.tsx` |
| 23.5 | The product list | `src/app/(office)/products/page.tsx` |
| 23.6 | One product: fields, variants, barcodes | `src/app/(office)/products/ProductEditor.tsx` |
| 23.7 | Categories and units | `src/app/(office)/categories/CategoriesAndUnits.tsx` |
| 23.8 | The import at the backend: find, then make or change | `apps/backend/src/v1/catalogue/import/import.service.ts` |
| 23.9 | The import page: a file becomes rows of text | `src/lib/sheet.ts` |
| 23.10 | Checked in a browser | `playwright.config.ts`, `e2e/` |

---

## 23.1 A Next.js app in the workspace

**Why.** The back office is the third program that must agree with the other two about what an error means, how money is written and what a pack costs. So it lives in the same workspace and takes those things from the same packages, instead of having its own copies.

**Commands.**

```bash
mkdir -p apps/web/src/app          # by hand, not create-next-app: nothing is in the app that this chapter does not explain
# write apps/web/package.json (below), then
pnpm install
cd apps/web
pnpm dev                           # http://localhost:3001; the backend is expected on 3000
```

**The file to understand:** `package.json`.

```json
{
  "name": "@positive/web",
  "version": "0.0.1",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "pnpm -w build:packages && next dev -p 3001",
    "build": "pnpm -w build:packages && next build",
    "start": "next start -p 3001",
    "typecheck": "pnpm -w build:packages && next typegen && tsc --noEmit",
    "lint": "oxlint src/ e2e/",
    "test": "pnpm -w build:packages && vitest run",
    "test:browser": "playwright test"
  },
  "dependencies": {
    "@positive/documents": "workspace:*",
    "@positive/error-codes": "workspace:*",
    "@positive/pricing": "workspace:*",
    "next": "16.4.6",
    "react": "19.3.1",
    "react-dom": "19.3.1",
    "read-excel-file": "9.3.20"
  },
  "devDependencies": {
    "@playwright/test": "1.65.1",
    "@types/node": "^24.0.0",
    "@types/react": "19.3.3",
    "@types/react-dom": "19.3.0",
    "oxlint": "^1.58.0",
    "typescript": "6.0.3",
    "vitest": "^4.1.2",
    "write-excel-file": "4.1.1"
  }
}
```

**What to notice.**

- **The shared packages are ordinary dependencies** (`workspace:*`). Their `dist/` is plain ES modules, so Next needs no setting to read them; `next.config.ts` says nothing about the workspace. Every script that needs them builds them first, as the backend's scripts do.
- **Port 3001.** The backend keeps 3000. The app is told where the backend is by `BACKEND_URL` (`.env.example`); only `src/lib/session.ts` reads the environment.
- **Three kinds of test, three commands.** `test`: unit tests of what has no pixels. `test:browser`: the pages in a real browser (step 23.10). `typecheck` first lets Next write the types of its routes, then runs the compiler.
- **React is 19.3.1 here and 19.3.0 in `apps/pos`**, where React Native fixes it. pnpm gives each app its own; they never meet.

**Around it.**

| File | What is worth noticing |
| --- | --- |
| `next.config.ts` | Two lines: no "powered by" header, no development badge over the page |
| `tsconfig.json` | `moduleResolution: bundler`, so our own files are imported without `.js` here (the rule of `CLAUDE.md` is for the packages and the backend); `@/` is `src/` |
| `src/app/globals.css` | The whole look, in one sheet of plain CSS: a grid that folds to two columns on a phone, tables that scroll sideways inside their frame |
| `apps/web/.gitignore` | `.next`, `next-env.d.ts`, what the browser checks leave behind |

**Check.**

```bash
pnpm --filter @positive/web typecheck && pnpm --filter @positive/web lint
```

```text
✓ Types generated successfully
Found 0 warnings and 0 errors.
```

## 23.2 Who is signed in: a cookie, and one door to the backend

**Why.** The backend knows a caller by a token in a header (chapter 2). A browser page that held that token could lose it to any script that runs on the page. So the page never gets it: the Next server keeps it in a cookie scripts cannot read, and every request of a page goes through one route of this app, which adds the token and passes the request on. The backend needs no CORS, and there is one place where "who is asking" is decided.

**The file to understand:** `src/app/api/v1/[...path]/route.ts`.

```ts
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
    return new NextResponse(res.body, { status: res.status, headers: { 'content-type': res.headers.get('content-type') ?? 'application/json' } });
  } catch {
    return NextResponse.json({ ok: false, error: 'UNREACHABLE', message: 'The backend did not answer.' }, { status: 503 });
  }
}

export { pass as DELETE, pass as GET, pass as PATCH, pass as POST, pass as PUT };
```

**What to notice.**

- **It adds, and passes on.** Status, body and the backend's envelope (`{ ok, data }` or `{ ok: false, error, message }`) reach the page as the backend made them. A page reads the same answers the terminal reads.
- **Signing in does not pass here.** `/auth/sign-in` would answer with the token, into the page's hands. It has its own route, below.
- **A request that changes something must come from this site.** The cookie is `SameSite=Lax`, which already keeps it out of another site's POST; the check of `Origin` is the second lock.
- **`UNREACHABLE` is this app's one error of its own:** the backend did not answer at all. The page has words for it.

**Around it.**

| File | What is worth noticing |
| --- | --- |
| `src/lib/session.ts` | The three cookies (`positive_token`, `positive_shop`, `positive_lang`) and where the backend is. The token's cookie lives 12 hours, as long as the token |
| `src/app/api/session/route.ts` | `POST` signs in and sets the cookie; with exactly one shop it picks it. `PUT` picks a shop (only after the backend said this account may work there) or a language. `DELETE` signs out |
| `src/lib/backend.ts` | The same door for the server side of a page: `backend()` asks, `load()` turns "sign in again" and "not your shop" into the page the person belongs on |
| `src/proxy.ts` | Before any page: no session cookie, so the sign-in page. It does not judge the token; the backend does, when the page asks for data. (Next 16 calls this file `proxy`; it was `middleware`.) |
| `src/lib/api.ts` | What a component calls: `api('PATCH', '/products/…', body)`. A creating request gets its `Idempotency-Key`; an answer of `UNAUTHENTICATED` sends the browser to sign-in |

## 23.3 Words, numbers, and what the person may do

**Why.** Three things every component needs and none should work out: the words in the person's language, numbers written the way the shop set them, and whether to offer a button at all. The backend had no answer to the third: its guard decides per request, and nothing told a client beforehand what the menu should hold.

At the backend, `apps/backend/src/v1/identity/auth/auth.service.ts` (`GET /auth/access`):

```ts
  // The same answer the permission guard would give, for every permission at once: an owner in
  // the back office may do everything; anyone else what the roles of their employee record say.
  async access(ctx: RequestContext) {
    const [shop] = await this.db.select({ id: shops.id, code: shops.code, name: shops.name, nameBn: shops.nameBn }).from(shops).where(eq(shops.id, ctx.shopId!));
    const [employee] = ctx.employeeId ? await this.db.select({ id: employees.id, name: employees.name, staffNo: employees.staffNo }).from(employees).where(eq(employees.id, ctx.employeeId)) : [];
    const all = Object.entries(PERMISSIONS).filter(([, clients]) => (clients as readonly string[]).includes(ctx.client)).map(([key]) => permissionCode(ctx.client, key));
    const granted = ctx.employeeId ? (await this.pins.grants(ctx.employeeId)).permissions : [];
    const permissions = ctx.isOwner && ctx.client === 'WEB' ? all : all.filter((code) => granted.includes(code));
    return { shop: shop!, isOwner: ctx.isOwner, employee: employee ?? null, permissions };
  }
```

**The file to understand:** `src/ui/Words.tsx`.

```tsx
'use client';

import { formatMoney, formatQuantity, formatRate } from '@positive/documents';
import { createContext, type ReactNode, useContext, useMemo } from 'react';
import type { Lang } from '@/lib/session';
import { say } from '@/lib/words';

// What every component of a page may ask: the words in the person's language, numbers written
// the way the shop set them (format.numerals, format.grouping: LOC-04, LOC-05), and whether the
// person may do something. Asking `can` only decides what is SHOWN; the backend decides again
// at every request.
interface Setup { lang: Lang; numerals: 'western' | 'bangla'; grouping: 'lakh' | 'thousands'; permissions: string[] }
const Context = createContext<Setup>({ lang: 'en', numerals: 'western', grouping: 'lakh', permissions: [] });

export function Words({ children, ...setup }: Partial<Setup> & { lang: Lang; children: ReactNode }) {
  const value = useMemo<Setup>(() => ({ numerals: 'western', grouping: 'lakh', permissions: [], ...setup }), [setup.lang, setup.numerals, setup.grouping, setup.permissions?.join()]); // eslint-disable-line react-hooks/exhaustive-deps
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useWords() {
  const setup = useContext(Context);
  return useMemo(() => ({
    lang: setup.lang,
    t: say(setup.lang),
    // A thing with two names: the Bangla one when the person reads Bangla and it has one.
    name: (en: string, bn?: string | null) => (setup.lang === 'bn' && bn ? bn : en),
    money: (poisha: number) => formatMoney(poisha, setup),
    quantity: (thousandths: number) => formatQuantity(thousandths, setup),
    rate: (basisPoints: number) => formatRate(basisPoints, setup),
    can: (permission: string) => setup.permissions.includes(`WEB_${permission}`),
  }), [setup]);
}
```

**What to notice.**

- **`can` decides what is shown, never what is allowed.** A stock keeper is not offered "Import a list"; if they type its address, the page says no; if they send the request anyway, the backend refuses it. All three are checked in step 23.10.
- **Numbers come from `@positive/documents`,** the functions that write a receipt, with the shop's two settings (`format.numerals`, `format.grouping`). The back office and the paper cannot disagree about how ৳ 1,25,000.50 is written.
- **An error's words come from `@positive/error-codes` by its key** (`explain` in `src/lib/api.ts`), in the person's language; what the backend adds (which product has the barcode) follows.
- **`GET /auth/access` uses the guard's own two questions** (owner in the back office; otherwise the roles' permissions), for every permission at once. It is not a second rule.

**Around it.**

| File | What is worth noticing |
| --- | --- |
| `src/lib/words.ts` | Every word, English and Bangla, by a key. `{n}` is filled in; `{s}` is the English plural's s. The Bangla is mine and needs a native reader |
| `src/app/layout.tsx` | Every page gets the language (and `<html lang>`) |
| `src/app/(office)/layout.tsx` | Around the pages of the back office: asks `/auth/access`, `/settings` and `/auth/me` before anything is drawn, and hands the result to `Words` and the frame |
| `src/ui/Frame.tsx` | The shop, the menu (only what the person may use: WS-003), the person, the language button, "Another shop" when there is one |
| `src/ui/bits.tsx` | Field, Pick, Button, Remove (asks "Really delete?" on the button itself; no dialog of the browser), Notice. Each control's `id` is its `data-testid` |

**Check.**

```bash
cd apps/backend && pnpm test:e2e test/back-office.e2e-spec.ts
```

```text
      Tests  25 passed (25)
```

Four of them are "who may do what here": an owner, an employee with a login, a cashier at a terminal, and a caller with no shop or another's.

## 23.4 Sign-in and the shop switcher

**The file to understand:** `src/app/sign-in/SignIn.tsx`.

```tsx
'use client';

import { ERRORS } from '@positive/error-codes';
import { type FormEvent, useState } from 'react';
import { Button, Field, Notice } from '@/ui/bits';
import { LanguageButton } from '@/ui/Frame';
import { useWords } from '@/ui/Words';

// Sign-in with the account of chapter 2 (WS-001). The form talks to this app's own
// /api/session, which asks the backend and keeps the token in a cookie no script can read.
export function SignIn({ again }: { again: boolean }) {
  const { t, lang } = useWords();
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!login.trim() || !password) return setProblem(t('fillBoth'));
    setBusy(true);
    setProblem(null);
    const answer = await fetch('/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: login.trim(), password }) })
      .then((r) => r.json() as Promise<{ ok: true; data: { shops: unknown[] } } | { ok: false; error: string }>)
      .catch(() => null);
    if (answer?.ok) return window.location.assign(answer.data.shops.length === 1 ? '/products' : '/shops');
    setBusy(false);
    // The same words for an unknown account and a wrong password (chapter 2); too short a login is the same to the person.
    setProblem(!answer || answer.error === 'UNREACHABLE' ? t('unreachable') : ERRORS.BAD_CREDENTIALS[lang]);
  };

  return (
    <main className="narrow">
      <div className="who"><h1>{t('product')}</h1><span className="grow" /><LanguageButton /></div>
      <form className="card" onSubmit={submit} noValidate>
        <h2>{t('signIn')}</h2>
        {again && !problem ? <Notice id="sign-in-again" bad>{t('signInAgain')}</Notice> : null}
        <Field id="login" label={t('login')} value={login} onChange={setLogin} />
        <Field id="password" label={t('password')} value={password} onChange={setPassword} type="password" />
        {problem ? <Notice id="sign-in-problem" bad>{problem}</Notice> : null}
        <Button id="sign-in" kind="main" submit disabled={busy}>{t('signIn')}</Button>
      </form>
    </main>
  );
}
```

**What to notice.**

- **One sentence for every failure to sign in,** as at the backend: nobody can find out from this page which e-mails are registered.
- **Where the person lands is decided by what they have:** one shop, its products; several, the picker (`/shops`); none, a page that says so. A page of the back office opened with no shop picked sends to the picker by itself, because the backend answers `NO_SHOP_ACCESS` and `load()` knows what that means.
- **A token that ran out** leads to `/sign-in?again=1`, which says "You were signed out. Sign in again."

**Around it.** `src/app/shops/page.tsx` and `Shops.tsx`: the shops of `GET /auth/me` as buttons; picking one is a `PUT /api/session`.

## 23.5 The product list

**Why.** WS-010 asks for stock beside each product. The backend's list did not carry it, and the stock list is a different list (one row per variant). So the product list gained one optional thing:

```ts
    const items = await this.assemble(this.db, page.map((p) => p.id));
    if (!filter.stock) return { total, page: filter.page, pageSize: filter.pageSize, items };
    // Only read here, never worked out: the level is what StockService.move left (chapter 8).
    const ids = items.flatMap((p) => p.variants.map((v) => v.id));
    const levels = ids.length ? await this.db.select({ variantId: stockLevels.variantId, quantity: stockLevels.quantity }).from(stockLevels).where(and(eq(stockLevels.shopId, shopId), inArray(stockLevels.variantId, ids))) : [];
    const stock = new Map(levels.map((l) => [l.variantId, Number(l.quantity)]));
    return { total, page: filter.page, pageSize: filter.pageSize, items: items.map((p) => ({ ...p, variants: p.variants.map((v) => ({ ...v, stock: stock.get(v.id) ?? 0 })) })) };
  }
```

**The file to understand:** `src/app/(office)/products/page.tsx`.

```tsx
import { load } from '@/lib/backend';
import type { Category, Paged, Product, Unit } from '@/lib/types';
import { ProductList } from './ProductList';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE_SIZE = 50;

// The product list (WS-010). The filters live in the address, so a search can be bookmarked,
// reloaded and gone back to; the page asks the backend for exactly that page of the list.
export default async function ProductsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const q = await searchParams;
  const one = (key: string) => (typeof q[key] === 'string' ? (q[key] as string).trim() : '');
  const filter = {
    search: one('search').slice(0, 120),
    categoryId: UUID.test(one('categoryId')) ? one('categoryId') : '',
    status: one('status') === 'on_sale' || one('status') === 'off_sale' ? one('status') : '',
    page: Math.min(100_000, Math.max(1, Number.parseInt(one('page') || '1', 10) || 1)),
  };
  const query = new URLSearchParams({ stock: 'true', pageSize: String(PAGE_SIZE), page: String(filter.page) });
  if (filter.search) query.set('search', filter.search);
  if (filter.categoryId) query.set('categoryId', filter.categoryId);
  if (filter.status) query.set('status', filter.status);
  const list = await load<Paged<Product>>(`/products?${query}`);
  const categories = await load<Category[]>('/categories');
  const units = await load<Unit[]>('/units');
  return <ProductList list={list} categories={categories} units={units} filter={filter} />;
}
```

**What to notice.**

- **The filters live in the address.** Search, category, status and page number are a plain form and plain links. A search can be reloaded, bookmarked and gone back to, and the page that draws it is made on the server from exactly that address.
- **What comes from the address is not trusted:** a category that is not an id is dropped, a page number is brought into range, before the backend is asked.
- **The level is read, never worked out** (`stock=true`): it is what `StockService.move` left. It may be below zero; the page writes the sign itself because the shared formatter writes amounts that are there.

**Around it.**

| File | What is worth noticing |
| --- | --- |
| `ProductList.tsx` | Arranges what the page fetched. Only the ticks and the two batch buttons need a script; after "Take off sale" it asks the server for the list again (`router.refresh()`) instead of changing what it shows by itself |

## 23.6 One product: fields, variants, barcodes

**Why.** The backend keeps three things about a product apart, each with its own routes and its own version: the product, what can be sold of it (variants), and what a scanner reads (barcodes). The page follows that shape instead of hiding it behind one Save button, so two people on one product collide only where they touch the same thing.

**The file to understand:** `src/app/(office)/products/ProductEditor.tsx`, the product that exists.

```tsx
export function EditProduct({ product, lists }: { product: Product; lists: Lists }) {
  const { t, lang, can } = useWords();
  const router = useRouter();
  const [p, setP] = useState(product);
  const [busy, setBusy] = useState(false);
  // What the last action said, and beside which part of the page it belongs.
  const [said, setSaid] = useState<{ at: string; bad: boolean; text: string; conflict?: boolean } | null>(null);
  const edit = can('PRODUCTS_EDIT');
  const unit = lists.units.find((u) => u.id === p.unitId);

  const reload = async () => { setSaid(null); setP(await api<Product>('GET', `/products/${p.id}`)); };
  // Every change goes this way: the backend answers with the whole product as it now is.
  const act = async (at: string, change: () => Promise<Product | { deleted: true }>) => {
    setBusy(true);
    setSaid(null);
    try {
      const answer = await change();
      setP('deleted' in answer ? await api<Product>('GET', `/products/${p.id}`) : answer);
      setSaid({ at, bad: false, text: t('saved') });
    } catch (e) {
      setSaid({ at, bad: true, text: explain(e, lang), conflict: e instanceof ApiError && e.key === 'VERSION_CONFLICT' });
    }
    setBusy(false);
  };
  const remove = async () => {
    setBusy(true);
    try { await api('DELETE', `/products/${p.id}`); router.push('/products'); router.refresh(); }
    catch (e) { setSaid({ at: 'product', bad: true, text: explain(e, lang) }); setBusy(false); }
  };
  const saidAt = (at: string) => (said?.at === at ? (
    <Notice id={`${at}-said`} bad={said.bad}>{said.text} {said.conflict ? <Button id={`${at}-reload`} kind="quiet" onClick={reload}>{t('reload')}</Button> : null}</Notice>
  ) : null);

  return (
    <>
      <p><Link href="/products" data-testid="back">{t('back')}</Link></p>
      {edit ? null : <Notice id="read-only" bad={false}>{t('notAllowedHere')}</Notice>}
      {/* The key makes the form start again from what was saved: the fields are the product's, not the page's. */}
      <DetailsCard key={`${p.id}:${p.version}`} p={p} lists={lists} edit={edit} busy={busy} said={saidAt('product')}
        onSave={(d) => act('product', () => api<Product>('PATCH', `/products/${p.id}`, { ...sendDetails(d), version: p.version }))} onRemove={remove} />
      <section className="card">
        <h2>{t('variants')}</h2>
        {p.variants.map((v) => (
          <VariantCard key={`${v.id}:${v.version}:${v.barcodes.length}`} v={v} unit={unit} only={p.variants.length === 1} edit={edit} busy={busy} said={saidAt(v.id)}
            onSave={(patch) => act(v.id, () => api<Product>('PATCH', `/variants/${v.id}`, { ...patch, version: v.version }))}
            onRemove={() => act('variants', () => api<Product>('DELETE', `/variants/${v.id}`))}
            onAddBarcode={(b) => act(v.id, () => api<Product>('POST', `/variants/${v.id}/barcodes`, b))}
            onRemoveBarcode={(id) => act(v.id, () => api<{ deleted: true }>('DELETE', `/barcodes/${id}`))} />
        ))}
        {saidAt('variants')}
        {edit ? <AddVariant key={p.variants.length} busy={busy} said={saidAt('add-variant')} onAdd={(v) => act('add-variant', () => api<Product>('POST', `/products/${p.id}/variants`, v))} /> : null}
      </section>
    </>
  );
}
```

**What to notice.**

- **Every change goes through `act`:** send, take the whole product the backend answers with, show it. The page never patches its own copy.
- **The `key` of each card carries the version.** When a save comes back, the card starts again from what was saved. After "Someone else changed this", "Load it again" fetches the product; what was typed over the old version is gone, not merged. That is the honest outcome of a version conflict.
- **Amounts are text until they are sent** and become whole poisha by `parseMoney` of `@positive/pricing`, the function the import uses on a spreadsheet's cells. No floating-point number holds a price in this app either.
- **A pack's price is worked out by the pricing package** (`packCosts` in `src/lib/money.ts`: its own price, or quantity x price by `mulDiv`), so the page shows "6 pc for ৳ 165.00" exactly as the till will charge it.
- **VAT is shown, not chosen, here:** it comes from the category (chapter 4). The line changes as the category is picked.

**Around it.**

| File | What is worth noticing |
| --- | --- |
| The same file, `NewProduct` | One request makes the product with its variants. With several variants each needs a name and one is the default; the page says so before the backend has to |
| The same file, `VariantCard`, `AddVariant` | Name, price, cost, status; "Make default"; barcodes with "a scan sells" and an optional pack price; an empty barcode field makes one of the shop's own (prefix 29, chapter 3) |
| `src/app/(office)/products/[id]/page.tsx` | A product that is deleted, another shop's, or not an id at all: the same 404 to whoever asks |
| `src/lib/money.ts` | `moneyText`, `quantityText`, `packCosts`; the two patterns for a barcode and a short code |

## 23.7 Categories and units

Written the same way as the product page: two short lists, each row saved by itself with its version, the list fetched again after every change (`CategoriesAndUnits.tsx`). Worth opening for one thing: moving a category up or down sends the whole order (`PUT /categories/order`), because that is the route the backend has, and it is simpler to be right about than "swap these two".

What the backend refuses is said beside the row it concerns: a name that exists (in any letter case), a category that still has products, a unit that products use.

## 23.8 The import at the backend: find, then make or change

**Why.** A shop arrives with a spreadsheet. Three things decide whether importing it is something a manager dares to do: a bad row must not stop the good ones; every bad row must say which cell and why; and doing it twice must be harmless. The third is the design: **a row is first looked for, then made or changed.**

**Commands.**

```bash
cd apps/backend
pnpm add express@5.3.0        # the version @nestjs/platform-express already uses; only for the type and `json` of app.setup.ts
```

**The file to understand:** `apps/backend/src/v1/catalogue/import/import.service.ts`. Its head, and the two entrances:

```ts
// The opening data import (WS-021, WS-030, AC-23): the shop's own list of products, barcodes and
// prices, one row per thing that can be sold.
//
// The rule that makes it repeatable: a row is first LOOKED FOR, then made or changed.
//   1. by its barcodes: a code the shop already has names the variant
//   2. otherwise by the product's name, and within the product by the variant's name
// What is found is brought to what the row says (an empty cell changes nothing); what is not
// found is made. So importing the same file a second time finds every row and changes nothing.
//
// A row that cannot be used is left out and answered with the cell at fault and the reason. It
// never stops the rows around it.

export interface Fault { field: ImportField; problem: RowProblem; detail?: string }
export interface ImportResult {
  checkOnly: boolean;
  rows: number;
  created: number; // rows that made a product or a variant
  updated: number; // rows that changed something that was there
  unchanged: number; // rows that found everything as they say it is
  failed: number;
  newProducts: number;
  newCategories: string[];
  faults: { row: number; name: string; faults: Fault[] }[];
}

interface V { id: string; name: string; price: number; cost: number | null; status: string; isDefault: boolean; fresh: boolean; row?: number }
interface P {
  id: string; name: string; nameBn: string | null; categoryId: string; unitId: string; priceMethod: string;
  brand: string | null; supplierItemCode: string | null; shortCode: string | null; status: string; fresh: boolean; variants: V[];
}
interface B { id: string; code: string; variantId: string; quantity: number; packPrice: number | null; fresh: boolean }
type Unit = typeof units.$inferSelect;

const SLICE = 500;
const lower = (s: string) => s.toLowerCase();
const text = (cell: string | null | undefined) => (cell ?? '').trim();
const STATUS: Record<string, 'on_sale' | 'off_sale'> = { on_sale: 'on_sale', 'on sale': 'on_sale', on: 'on_sale', off_sale: 'off_sale', 'off sale': 'off_sale', off: 'off_sale' };

// Thrown inside the transaction of a check, so that everything it did is undone.
class CheckDone { constructor(readonly result: ImportResult) {} }

@Injectable()
export class ImportService {
  constructor(
    private readonly writer: CatalogueWriter,
    private readonly audit: AuditService,
  ) {}

  // POST /products/import/check: what the import would do, with nothing kept.
  async check(ctx: RequestContext, rows: ImportRow[]): Promise<ImportResult> {
    try {
      await this.writer.write(ctx.shopId!, async (tx, rev) => { throw new CheckDone(await this.run(tx, ctx.shopId!, rev, rows, true)); });
    } catch (e) {
      if (e instanceof CheckDone) return e.result;
      throw e;
    }
    throw new Error('a check that kept its work');
  }

  // POST /products/import
  import(ctx: RequestContext, rows: ImportRow[]): Promise<ImportResult> {
    return this.writer.write(ctx.shopId!, async (tx, rev) => {
      const result = await this.run(tx, ctx.shopId!, rev, rows, false);
      // One line for the whole file, not one per product: who imported, and how much.
      await this.audit.record(ctx, { action: 'catalogue.import', entity: 'product', after: { ...result, faults: undefined } }, tx);
      return result;
    });
  }
```

And what happens to one row (`load` before it fetched what the shop has for this slice of 500 rows; `flush` after it writes what the slice decided):

```ts
    // One row: the faults that leave it out, or what it did.
    const take = (r: ImportRow): Fault[] | 'created' | 'updated' | 'unchanged' => {
      const faults: Fault[] = [];
      const fault = (field: ImportField, problem: RowProblem, detail?: string) => { faults.push({ field, problem, ...(detail ? { detail } : {}) }); };
      const short = (field: ImportField, max: number) => { const t = text(r[field]); if (t.length > max) fault(field, 'too_long'); return t; };
      const amount = (field: ImportField) => { const t = text(r[field]); if (!t) return undefined; const n = parseMoney(t); if (n === null) fault(field, 'amount_bad', t); return n ?? undefined; };

      // ----- read the cells -----
      const name = short('name', 120);
      if (!name) fault('name', 'name_missing');
      const nameBn = short('nameBn', 120), category = short('category', 60), variantName = short('variant', 60);
      const brand = short('brand', 60), supplierItemCode = short('supplierItemCode', 40);
      const price = amount('price'), cost = amount('cost');
      const unitText = text(r.unit);
      const unit = unitText ? unitBy.get(lower(unitText)) : undefined;
      if (unitText && !unit) fault('unit', 'unit_unknown', unitText);
      const soldByText = lower(text(r.soldBy));
      const soldBy = soldByText === 'piece' || soldByText === 'weight' ? soldByText : undefined;
      if (soldByText && !soldBy) fault('soldBy', 'sold_by_bad', text(r.soldBy));
      const statusText = lower(text(r.status));
      const status = STATUS[statusText];
      if (statusText && !status) fault('status', 'status_bad', text(r.status));
      const shortCode = text(r.shortCode);
      if (shortCode && !/^[A-Za-z0-9]{1,12}$/.test(shortCode)) fault('shortCode', 'short_code_bad', shortCode);
      const own = text(r.barcodes).split(/[\s,;]+/).filter(Boolean);
      for (const c of own) if (!BARCODE_PATTERN.test(c)) fault('barcodes', 'barcode_bad', c);
      if (own.length > 20) fault('barcodes', 'barcodes_many');
      const packCode = text(r.packBarcode), packQuantityText = text(r.packQuantity);
      if (packCode && !BARCODE_PATTERN.test(packCode)) fault('packBarcode', 'barcode_bad', packCode);
      const packQuantity = packQuantityText ? parseQuantity(packQuantityText) : null;
      if (packQuantityText && (!packQuantity || packQuantity > 100_000_000)) fault('packQuantity', 'quantity_bad', packQuantityText);
      const packPrice = amount('packPrice');
      if (Boolean(packCode) !== Boolean(packQuantityText) || (!packCode && packPrice !== undefined)) fault(packCode ? 'packQuantity' : 'packBarcode', 'pack_incomplete');
      const all = packCode ? [...own, packCode] : own;
      const twice = all.find((c, i) => all.indexOf(c) !== i);
      if (twice) fault(twice === packCode ? 'packBarcode' : 'barcodes', 'barcode_twice', twice);
      if (faults.length) return faults;

      // ----- find it -----
      let p: P | undefined, v: V | undefined;
      const owners = new Set(all.map((c) => codes.get(c)?.variantId).filter((id): id is string => Boolean(id)));
      if (owners.size > 1) return [{ field: 'barcodes', problem: 'barcodes_differ' }];
      if (owners.size === 1) {
        v = variantBy.get([...owners][0]!)!;
        p = ownerOf.get(v.id)!;
        if (variantName && lower(variantName) !== lower(v.name) && p.variants.some((x) => x !== v && lower(x.name) === lower(variantName))) fault('variant', 'variant_name_taken', variantName);
      } else {
        const same = [...(named.get(lower(name)) ?? [])];
        if (same.length > 1) return [{ field: 'name', problem: 'name_ambiguous' }];
        p = same[0];
        v = p?.variants.find((x) => lower(x.name) === lower(variantName));
        if (p && !v && !variantName) fault('variant', 'variant_name_missing');
        else if (p && !v && p.variants.some((x) => x.name === '')) fault('variant', 'variant_unnamed');
      }
      if (v?.row !== undefined) fault('name', 'duplicate_row', String(v.row));
      if (shortCode && shortCode.toUpperCase() !== p?.shortCode?.toUpperCase()) {
        const holder = shortCodes.get(shortCode.toUpperCase());
        if (holder && holder !== p?.id) fault('shortCode', 'short_code_taken', shortCode);
      }
      if (!p && !category) fault('category', 'category_missing');
      if (!v && price === undefined) fault('price', 'price_missing');
      const priceMethod = soldBy ?? p?.priceMethod ?? 'piece';
      const theUnit = unit ?? (p ? unitById.get(p.unitId) : unitBy.get(priceMethod === 'weight' ? 'kg' : 'pc'));
      if (!theUnit) fault('unit', 'unit_unknown');
      else if (priceMethod === 'weight' && !theUnit.gramsPerUnit) fault('unit', 'unit_not_weight', theUnit.name);
      if (faults.length) return faults;

      // ----- make it, or bring it to what the row says -----
      let changed = false;
      let categoryId = category ? categoryBy.get(lower(category)) : undefined;
      if (category && !categoryId) {
        categoryId = randomUUID();
        categoryBy.set(lower(category), categoryId);
        newCategories.push({ id: categoryId, shopId, name: category, sortOrder: ++lastSort, rev });
        result.newCategories.push(category);
      }
      const productStatus = variantName ? undefined : status; // with variants, a row's status is its variant's
      if (!p) {
        p = { id: randomUUID(), name, nameBn: nameBn || null, categoryId: categoryId!, unitId: theUnit!.id, priceMethod, brand: brand || null, supplierItemCode: supplierItemCode || null, shortCode: shortCode || null, status: productStatus ?? 'on_sale', fresh: true, variants: [] };
        loaded.set(p.id, p);
        index(p);
        newProducts.push(p);
        result.newProducts++;
      } else {
        const product = p;
        const set = <K extends keyof P>(key: K, value: P[K] | undefined) => {
          if (value === undefined || value === '' || product[key] === value) return;
          if (key === 'name') named.get(lower(product.name))?.delete(product);
          product[key] = value;
          if (key === 'name') index(product);
          changed = true;
          if (!product.fresh) changedProducts.add(product);
        };
        set('name', name); set('nameBn', nameBn); set('categoryId', categoryId); set('unitId', unit?.id); set('priceMethod', soldBy);
        set('brand', brand); set('supplierItemCode', supplierItemCode); set('status', productStatus);
        if (shortCode && shortCode !== p.shortCode) {
          if (p.shortCode) shortCodes.delete(p.shortCode.toUpperCase());
          set('shortCode', shortCode);
        }
      }
      if (p.shortCode) shortCodes.set(p.shortCode.toUpperCase(), p.id);
      const made = !v;
      if (!v) {
        v = { id: randomUUID(), name: variantName, price: price!, cost: cost ?? null, status: (variantName ? status : undefined) ?? 'on_sale', isDefault: p.variants.length === 0, fresh: true };
        p.variants.push(v);
        ownerOf.set(v.id, p);
        variantBy.set(v.id, v);
        newVariants.push({ v, productId: p.id });
      } else {
        const variant = v;
        const set = <K extends keyof V>(key: K, value: V[K] | undefined) => {
          if (value === undefined || value === '' || variant[key] === value) return;
          variant[key] = value;
          changed = true;
          if (!variant.fresh) changedVariants.add(variant);
        };
        set('name', variantName); set('price', price); set('cost', cost); set('status', variantName ? status : undefined);
      }
      v.row = r.row;
      for (const code of own) {
        if (codes.has(code)) continue; // it is this variant's already
        const b: B = { id: randomUUID(), code, variantId: v.id, quantity: 1000, packPrice: null, fresh: true };
        codes.set(code, b); newBarcodes.push(b); changed = true;
      }
      if (packCode) {
        const b = codes.get(packCode);
        if (!b) {
          const fresh: B = { id: randomUUID(), code: packCode, variantId: v.id, quantity: packQuantity!, packPrice: packPrice ?? null, fresh: true };
          codes.set(packCode, fresh); newBarcodes.push(fresh); changed = true;
        } else if (b.quantity !== packQuantity || (packPrice !== undefined && b.packPrice !== packPrice)) {
          b.quantity = packQuantity!;
          if (packPrice !== undefined) b.packPrice = packPrice;
          changed = true;
          if (!b.fresh) changedBarcodes.add(b);
        }
      }
      return made ? 'created' : changed ? 'updated' : 'unchanged';
    };
```

**What to notice.**

- **By barcode first, then by name.** A code the shop already has names the variant, whatever the row calls it now (so a corrected name renames, it does not duplicate). Without a known code, the product's name and the variant's name find it. Two products of one name can exist; such a row must carry a barcode, and says so.
- **An empty cell changes nothing.** So a file with only names and new prices is a price change; and the second import of any file finds every cell equal and reports "unchanged" for every row.
- **Everything is text until this function reads it.** An amount is read by `parseMoney`, in `packages/pricing/src/money.ts`:

```ts
// What a person typed, or a cell of a spreadsheet, into whole poisha: "450" -> 45000,
// "1,250.5" -> 125050. Read as text: no floating-point number ever holds the amount. Null when
// the text is not an amount: empty, negative, more than two decimals, or above MAX_AMOUNT.
// Commas are taken only where a separator of thousands (or of lakh: 1,25,000) can stand, so
// "450,00", which is 450 written with a decimal comma, is refused and not read as 45,000.
export function parseMoney(text: string): number | null {
  const m = /^(\d{1,3}(?:,\d{2,3})*,\d{3}|\d+)(?:\.(\d{1,2}))?$/.exec(text.trim());
  const whole = m?.[1]!.replace(/,/g, '');
  if (!m || !whole || whole.length > 10) return null;
  const poisha = Number(whole) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return poisha <= MAX_AMOUNT ? poisha : null;
}
```

- **The check is the import, undone.** `check()` runs the very same `run()` inside the catalogue's transaction and throws at the end, so the answer is exactly what the import would do, and nothing is kept: no revision, no audit line, no push to devices.
- **A whole file is checked in one request** (up to 50,000 rows), so two rows 10,000 lines apart that are the same product are seen. The import itself is sent in parts of 500 by the page, and leaves out the rows the check refused.
- **It writes in bulk, through `CatalogueWriter.write`** like every other change of the catalogue: one revision per request, the devices told once. Uniqueness (barcodes, short codes) is decided here in memory, safely, because `write` lets one change of a shop's catalogue run at a time. The database never has to refuse a row, so one bad row cannot undo its neighbours.
- **One audit line per file,** with the counts. Not 20,000.
- **Two rules a manager must be told** (and the page's template shows): rows with one name and different variant names are one product; a row's status is the product's, unless the row names a variant, then it is that variant's.

**Around it.**

| File | What is worth noticing |
| --- | --- |
| `import/import.dto.ts` | A row is cells of text under sixteen names, plus its line number in the file. Nothing is converted on the way in |
| `catalogue.controller.ts` | `POST /products/import/check` answers 200 (it creates nothing); `POST /products/import` is `@Idempotent()`. Both need `PRODUCTS_EDIT` |
| `apps/backend/src/app.setup.ts` | 20,000 rows are about 5 MB of JSON; every other route accepts 100 kB. The larger limit is for the two import routes only (see "Mistakes found" for what went wrong first) |
| `packages/error-codes/src/index.ts` | `ROW_PROBLEMS`: the twenty-two reasons a row can be left out, in English and Bangla |
| `packages/pricing/test/money.spec.ts` | `parseMoney`, `parseQuantity`: what is an amount and what is not |

**Check.**

```bash
cd apps/backend && pnpm test:e2e test/back-office.e2e-spec.ts
```

```text
 ✓ test/back-office.e2e-spec.ts (25 tests) 2482ms
     ✓ is checked in one request, imported, and imported again with nothing to do  1364ms
      Tests  25 passed (25)
```

One of those tests produces every reason in `ROW_PROBLEMS` and then compares the list of reasons it saw with the list in the package: a reason added later without a test fails it.

## 23.9 The import page: a file becomes rows of text

**Why.** The backend takes rows of text under known names. A manager has a file whose columns are called what the shop's last system, or the shop itself, called them. Between the two: read the file, guess which column is what, let the manager correct the guess, and send cells exactly as they are.

**The file to understand:** `src/lib/sheet.ts`.

```ts
// The shop's own product list, from the file a manager chose to rows of text the backend can
// take (POST /products/import). Nothing here decides whether a row is good: cells are carried as
// the text they hold, and the backend reads them and gives its reasons. No pixels in this file.

// What a column of the file can be matched to: the fields of one row of the import, in the order
// the template has them. `aliases` are column titles that mean the field, compared without
// letter case, spaces or punctuation; the first is the title the template uses.
export const FIELDS = [
  { field: 'name', word: 'fName', aliases: ['name', 'product', 'product name', 'item', 'item name', 'description', 'নাম', 'পণ্যের নাম'] },
  { field: 'nameBn', word: 'fNameBn', aliases: ['name bn', 'bangla name', 'name bangla', 'name (bangla)', 'বাংলা নাম'] },
  { field: 'category', word: 'fCategory', aliases: ['category', 'group', 'department', 'ক্যাটাগরি'] },
  { field: 'unit', word: 'fUnit', aliases: ['unit', 'uom', 'একক'] },
  { field: 'soldBy', word: 'fSoldBy', aliases: ['sold by', 'price method', 'sell by'] },
  { field: 'variant', word: 'fVariant', aliases: ['variant', 'size', 'pack size', 'ভ্যারিয়েন্ট'] },
  { field: 'price', word: 'fPrice', aliases: ['price', 'sale price', 'selling price', 'mrp', 'retail price', 'দাম', 'মূল্য'] },
  { field: 'cost', word: 'fCost', aliases: ['cost', 'purchase price', 'buying price', 'cost price', 'ক্রয়মূল্য'] },
  { field: 'barcodes', word: 'fBarcodes', aliases: ['barcode', 'barcodes', 'ean', 'upc', 'code', 'বারকোড'] },
  { field: 'packBarcode', word: 'fPackBarcode', aliases: ['pack barcode', 'carton barcode', 'case barcode'] },
  { field: 'packQuantity', word: 'fPackQuantity', aliases: ['pack quantity', 'pack qty', 'carton quantity', 'carton qty', 'units per pack'] },
  { field: 'packPrice', word: 'fPackPrice', aliases: ['pack price', 'carton price', 'case price'] },
  { field: 'brand', word: 'fBrand', aliases: ['brand', 'ব্র্যান্ড'] },
  { field: 'supplierItemCode', word: 'fSupplierCode', aliases: ['supplier item code', 'supplier code', 'supplier sku', 'sku'] },
  { field: 'shortCode', word: 'fShortCode', aliases: ['short code', 'plu', 'quick code'] },
  { field: 'status', word: 'fStatus', aliases: ['status', 'on sale'] },
] as const;
export type Field = (typeof FIELDS)[number]['field'];
export type Mapping = Partial<Record<Field, number>>; // field -> index of the file's column
export type ImportRow = { row: number } & Partial<Record<Field, string>>;

// A file larger than this is not a shop's product list; the backend refuses more in one request.
export const MAX_ROWS = 50_000;

const key = (title: string) => title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

// Which column is which field, guessed from the first row. A column is used once; a field whose
// title is not recognised is left for the manager to match.
export function guess(header: string[]): Mapping {
  const titles = header.map(key);
  const mapping: Mapping = {};
  const used = new Set<number>();
  for (const { field, aliases } of FIELDS) {
    const at = titles.findIndex((t, i) => !used.has(i) && aliases.some((a) => key(a) === t));
    if (at >= 0) { mapping[field] = at; used.add(at); }
  }
  return mapping;
}

// The file's rows as the import takes them. `row` is the line's number in the file as a
// spreadsheet shows it: the titles are row 1, the first product row 2. A line with nothing in
// any matched column is not a row.
export function toRows(table: string[][], mapping: Mapping): ImportRow[] {
  const matched = Object.entries(mapping).filter((e): e is [Field, number] => typeof e[1] === 'number' && e[1] >= 0);
  const rows: ImportRow[] = [];
  table.slice(1).forEach((line, i) => {
    const row: ImportRow = { row: i + 2 };
    let any = false;
    for (const [field, column] of matched) {
      const cell = (line[column] ?? '').trim();
      if (cell) { row[field] = cell; any = true; }
    }
    if (any) rows.push(row);
  });
  return rows;
}

// ---------- CSV ----------

// Text in the form spreadsheets save as CSV: cells divided by a comma (or a semicolon or a tab,
// whichever the first line uses most), a cell in double quotes may hold the divider, a line
// break, and a quote written twice.
export function parseCsv(text: string): string[][] {
  const body = text.replace(/^﻿/, '');
  const first = body.split(/\r?\n/, 1)[0] ?? '';
  const count = (ch: string) => first.split(ch).length - 1;
  const divider = [',', ';', '\t'].reduce((best, ch) => (count(ch) > count(best) ? ch : best), ',');
  const table: string[][] = [];
  let line: string[] = [], cell = '', quoted = false;
  const endCell = () => { line.push(cell.trim()); cell = ''; };
  const endLine = () => { endCell(); if (line.some(Boolean)) table.push(line); line = []; };
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (body[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === divider) endCell();
    else if (ch === '\n') endLine();
    else if (ch !== '\r') cell += ch;
  }
  if (cell || line.length) endLine();
  return table;
}

// And back, for the files the back office hands out: the template, and the rows left out.
export function toCsv(table: string[][]): string {
  const cell = (c: string) => (/[",\r\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c);
  // The mark at the start makes a spreadsheet read the Bangla as Unicode.
  return '﻿' + table.map((line) => line.map(cell).join(',')).join('\r\n') + '\r\n';
}

// ---------- numbers in a spreadsheet ----------

// A number cell of an .xlsx file holds the number as text, and that text is taken as it is: no
// floating-point number is made of a price. Two things a spreadsheet does to that text are
// undone here, because the manager never saw them on the screen:
//   8.941100000017E12        a long number (a barcode) written with an exponent
//   10.369999999999999       10.37 after a formula; a spreadsheet shows 15 digits, not 17
// Both are printed again the way the spreadsheet shows them. Anything else is left alone.
export function plainNumber(text: string): string {
  if (!/[eE]/.test(text) && !/\.\d{10,}$/.test(text)) return text;
  const n = Number(text);
  if (!Number.isFinite(n)) return text;
  const shown = Number(n.toPrecision(15));
  return Math.abs(shown) >= 1e21 ? text : shown.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 10 });
}

// ---------- the file ----------

// A chosen file as rows of text. .xlsx: its first sheet. Anything else is read as CSV text.
export async function readFile(file: File): Promise<string[][]> {
  if (!/\.xlsx$/i.test(file.name)) return parseCsv(await file.text());
  const { readSheet } = await import('read-excel-file/browser');
  const sheet = await readSheet<string>(file, { parseNumber: plainNumber });
  const text = (cell: string | boolean | Date | null) => (cell === null ? '' : cell instanceof Date ? cell.toISOString().slice(0, 10) : String(cell).trim());
  return sheet.map((line) => line.map(text)).filter((line) => line.some(Boolean));
}

// The template a manager can fill in: the titles this page recognises, and rows that show a
// product with a carton, a product in two sizes, and one sold by weight.
export const TEMPLATE: string[][] = [
  FIELDS.map((f) => f.aliases[0]),
  ['Miniket Rice 5 kg', 'মিনিকেট চাল ৫ কেজি', 'Rice', 'pc', 'piece', '', '450.00', '410.00', '8941100000017', '18941100000014', '4', '1750.00', 'Chashi', 'CH-R5', '', 'on sale'],
  ['T-shirt', 'টি-শার্ট', 'Clothes', 'pc', 'piece', 'Small', '350.00', '220.00', '8941100000048', '', '', '', '', '', '', 'on sale'],
  ['T-shirt', 'টি-শার্ট', 'Clothes', 'pc', 'piece', 'Large', '380.00', '240.00', '8941100000055', '', '', '', '', '', '', 'on sale'],
  ['Onion (loose)', 'পেঁয়াজ (খোলা)', 'Vegetables', 'kg', 'weight', '', '85.50', '70.00', '00123', '', '', '', '', '', 'ONION', 'on sale'],
];
```

**What to notice.**

- **No rule about a row is in this file or on the page.** Whether "abc" is a price is the backend's to say. So there is one place where a row is judged, and it has tests.
- **A number cell is taken as the text the file holds** (`parseNumber` of `read-excel-file` hands it over unread). The library's default would make a floating-point number of every price.
- **`plainNumber` undoes two things a spreadsheet does and the manager never saw:** a barcode written as `8.941100000017E12`, and `0.30000000000000004` where the sheet shows 0.3. It prints the number as the sheet shows it (15 digits). This is the one place a price passes through a floating-point number; it is there to print a number again, not to calculate with it, and step 23.10 imports such a cell and reads 0.30 at the backend.
- **The row number is the one the spreadsheet shows:** titles are row 1. "Row 8: not an amount" can be found.

**Around it.**

| File | What is worth noticing |
| --- | --- |
| `src/app/(office)/import/ImportList.tsx` | The four steps on one page: the file; which column is what (with the first rows as they will be read); the check, with the rows left out, the cell and the reason, and all of them as a file to correct; the import, in parts, with its progress |
| The same file, `go` | Each part has its own key, made before the first try. A part whose answer was lost is sent again under the same key and answered with what it did the first time, so "1,700 added" stays true through a broken connection |
| `test/sheet.test.ts`, `test/money.test.ts` | CSV with quotes, semicolons and Bangla; the template read back; titles guessed; `plainNumber` |

**Check.**

```bash
pnpm --filter @positive/web test
```

```text
 ✓ test/sheet.test.ts (9 tests) 20ms
 ✓ test/money.test.ts (3 tests) 2ms
      Tests  12 passed (12)
```

## 23.10 Checked in a browser

**Why.** The till was proven on a device, through its own controls. The back office is proven the same way: in Google Chrome, clicking what a manager clicks and reading what they read, with each result read back from the backend.

**The file to understand:** `playwright.config.ts`.

```ts
import { defineConfig } from '@playwright/test';

// The back office checked in a real browser (Google Chrome, as installed on the machine), against
// a backend and a build of the app that this file starts for the purpose:
//   backend  port 3100, on the e2e database `positive_test`, emptied first (as the backend's own e2e tests do)
//   web      port 3101, built and started as in production, pointed at that backend
// Nothing touches the development database or the servers a developer has running on 3000 and 3001.
// Do not run it while the backend's e2e tests run: both use `positive_test`.
const BACKEND = 'http://localhost:3100';
const env = {
  NODE_ENV: 'test', PORT: '3100', DATABASE_URL: 'postgres://positive:positive@localhost:5434/positive_test',
  JWT_SECRET: 'test-secret-test-secret-test-secret-test', PIN_PEPPER: 'test-pepper-test-pepper-test-pepper-test',
  MQTT_URL: 'mqtt://localhost:1883', PAYMENT_PROVIDER: 'test',
};

export default defineConfig({
  testDir: './e2e',
  outputDir: './test-results',
  fullyParallel: false,
  workers: 1, // one shop's catalogue is changed by one person at a time, as in a shop
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: { baseURL: 'http://localhost:3101', channel: 'chrome', viewport: { width: 1280, height: 900 }, testIdAttribute: 'data-testid', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: [
    {
      // Make and empty the database, then the backend itself.
      command: 'pnpm -w build:packages && pnpm exec tsx -e "import(\'./test/global-setup.ts\').then((m) => m.default())" && pnpm exec nest start',
      cwd: '../backend', env, url: `${BACKEND}/v1/health`, reuseExistingServer: false, timeout: 180_000, stdout: 'ignore', stderr: 'pipe',
    },
    {
      command: 'pnpm exec next build && pnpm exec next start -p 3101',
      env: { BACKEND_URL: BACKEND }, url: 'http://localhost:3101/sign-in', reuseExistingServer: false, timeout: 240_000, stdout: 'ignore', stderr: 'pipe',
    },
  ],
});
```

**What to notice.**

- **It starts its own backend and its own build of the app,** on ports of its own, on the e2e database, emptied first. A developer's servers and the development database are not touched, and what is checked is the production build, not the development server.
- **The installed Chrome is used** (`channel: 'chrome'`): no browser is downloaded.
- **Every check fails on an error in the page itself,** whatever it asserts. That is `test` in `e2e/world.ts`:

```ts
// Every check uses this `test`: besides what it asserts, it fails when the page itself reported
// an error (a script that threw, a page React could not match to what the server sent). A
// refusal of the backend is not such an error: the browser logs it as a resource that failed to
// load, and the checks read it from the page.
export const test = base.extend<{ noPageErrors: void }>({
  noPageErrors: [async ({ page }, use) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR_/.test(m.text())) errors.push(m.text()); });
    await use();
    expect(errors, 'errors in the page').toEqual([]);
  }, { auto: true }],
});
```

- **What a check needs beforehand** (an account, a shop, products) is made through the backend's API, as earlier work would have left it. What the check is about is done in the browser.

**Commands.**

```bash
docker compose up -d
cd apps/web
pnpm test:browser          # about a minute; do not run it together with the backend's e2e tests (same database)
```

**What it printed** (MacBook Air, Google Chrome):

```text
  ✓   1 e2e/1-sign-in.spec.ts:6:1 › without a session every page is the sign-in page (731ms)
  ✓   2 e2e/1-sign-in.spec.ts:17:1 › a wrong password, an empty form, and the same in Bangla (819ms)
  ✓   3 e2e/1-sign-in.spec.ts:42:1 › an owner with one shop lands in it; the token is not readable by the page; sign out ends it (868ms)
  ✓   4 e2e/1-sign-in.spec.ts:73:1 › an owner with two shops picks one, and can switch; a shop of someone else is refused (865ms)
  ✓   5 e2e/1-sign-in.spec.ts:98:1 › an account with no shop is told so (382ms)
  ✓   6 e2e/1-sign-in.spec.ts:105:1 › a token that is no longer good leads back to sign-in, with the reason (599ms)
  ✓   7 e2e/1-sign-in.spec.ts:120:1 › someone who may not edit products sees them, and is offered nothing that changes them (823ms)
  ✓   8 e2e/1-sign-in.spec.ts:154:1 › on a phone nothing is wider than the screen (831ms)
  ✓   9 e2e/2-products.spec.ts:12:3 › categories and units › a category is made, renamed, given its VAT, moved and deleted; a taken name is refused (1.6s)
  ✓  10 e2e/2-products.spec.ts:68:3 › categories and units › a unit is made and changed; a unit in use cannot be deleted; a change made elsewhere is noticed (1.1s)
  ✓  11 e2e/2-products.spec.ts:116:3 › one product › a shop without categories is sent to make one first (551ms)
  ✓  12 e2e/2-products.spec.ts:127:3 › one product › a simple product: what is wrong is said beside the field, then it is made and listed (1.2s)
  ✓  13 e2e/2-products.spec.ts:199:3 › one product › a product in several variants: each needs a name, one is the default (827ms)
  ✓  14 e2e/2-products.spec.ts:229:3 › one product › editing: the product, its variants, its barcodes and packs; every refusal the backend has (3.0s)
  ✓  15 e2e/2-products.spec.ts:400:3 › the list › search, filters, pages, stock beside each variant, and many products on or off sale at once (2.8s)
  ✓  16 e2e/2-products.spec.ts:483:3 › the list › numbers are written the way the shop set them, and words in the language of the person (788ms)
  ✓  17 e2e/3-import.spec.ts:23:1 › a list with good and bad rows: checked, the bad ones named, the good ones imported, and again with nothing to do (1.3s)
  ✓  18 e2e/3-import.spec.ts:111:1 › an Excel file: numbers are taken as the sheet shows them, to the poisha (666ms)
  ✓  19 e2e/3-import.spec.ts:136:1 › columns the page does not recognise are matched by hand; a file that is no list is refused (756ms)
  ✓  20 e2e/3-import.spec.ts:174:1 › Bangla titles are recognised, and the page speaks Bangla (647ms)
  ✓  21 e2e/3-import.spec.ts:189:1 › the list to fill in can be downloaded, and comes back in as it went out (704ms)
  ✓  22 e2e/3-import.spec.ts:205:1 › an import that is cut off is taken up again, and no row is made twice (2.0s)
REHEARSAL rows: 26667
REHEARSAL file read in the browser: 0.4 s
REHEARSAL checked: 5.2 s
REHEARSAL imported: 5.9 s
REHEARSAL at the backend: 20000 products, 26667 variants, 36667 barcodes
REHEARSAL the same file again
REHEARSAL file read in the browser: 0.4 s
REHEARSAL checked: 2.2 s
REHEARSAL imported: 2.9 s
  ✓  23 e2e/4-rehearsal.spec.ts:10:1 › 20,000 products from one Excel file: checked, imported, and imported again (20.1s)
  23 passed (57.4s)
```

**The rehearsal** (the last check; REL-11, AC-23 for products and barcodes). One Excel file of 20,000 products in the shape the terminal was measured with in chapter 11: every third in two sizes, every second with a carton barcode; 26,667 rows, prices and barcodes as number cells. Through the page: read in 0.4 s, checked in 5.2 s, imported in 5.9 s. At the backend afterwards: 20,000 products, 26,667 variants, 36,667 barcodes, and the second product's price 10.37 to the poisha. The same file again: every row "already as the file says", and the catalogue feed of the shop holds the same rows as before.

The rehearsal was run seven times. Six times the first check took 5.2 to 5.7 s. Once, at the end of seven minutes of continuous test runs on a machine without a fan, it took 41.2 s (and the import after it 8.9 s). I could not make it happen again, with the same runs before it and Postgres logging every statement over 250 ms (it logged none). I do not know the cause; see "Left open".

**What was looked at by eye.** Six screenshots of the development build, at 1280 and at 390 pixels wide: the import page after a check, a product's page, the list, the new-product form in Bangla with its errors, categories. Nothing was cut off or overlapping.

**What was staged or not done.** Everything above is Chrome driven by a script, not a hand, and Chrome on the Mac made narrow, not a phone. The files were made up for the checks; no real shop's list has been through the page. One connection failure was staged by the check (a request cut off, and an answer thrown away). The message for a backend that does not answer at all exists and was not produced in a browser. Nothing in this chapter was tried with a terminal: that a product made here reaches the till is proven only at the backend (its e2e test reads the catalogue feed and looks the barcode up as a cashier).

## Routes added

| Route | What it does |
| --- | --- |
| `GET /v1/auth/access` | What the caller may do in the shop of `X-Shop-Id`, from the client it calls from |
| `GET /v1/products?stock=true` | The product list, each variant with its stock level |
| `POST /v1/products/import/check` | What an import of these rows would do; nothing is kept (200) |
| `POST /v1/products/import` | The import (`PRODUCTS_EDIT`, `Idempotency-Key`) |
| the app's own `POST / PUT / DELETE /api/session` | Sign in, pick a shop or a language, sign out |
| the app's own `/api/v1/*` | Every backend route, with the session added |

## Mistakes found while building

| What went wrong | How it showed | Fix |
| --- | --- | --- |
| Every route of the backend lost its request body | All 25 new e2e tests failed at their first line: sign-up answered an error | I had added a JSON parser with a larger limit for the import route. Nest looks for a middleware named `jsonParser` and, finding mine, did not add its own. Mine is now wrapped in a function of another name; a test sends 200 kB to another route and expects a refusal |
| "450,00" was read as 45,000.00 | Writing the browser check for a file with a decimal comma: I expected a refusal and reasoned that the code would accept it | `parseMoney` takes a comma only where a separator of thousands or lakh can stand. The statement reader of chapter 6 has its own copy of the old reading: see "Left open" |
| A category without a name was told "Give the product a name" | Reading my own check | Its own sentence |
| "add 1 rows as new" | The screenshot of the import page | `{s}` in `words.ts` |
| Three new lint warnings in the import service | `pnpm -r lint` said 11, the standing state is 8 | Rows are written out field by field instead of copied with fields discarded |
| A red "1 issue" badge on a development screenshot | The screenshot | Not the app: the screenshot tool had put a style on the inputs before React compared the page. It made me add the rule that every browser check fails on any error in the page; the production build shows none |

## Versions pinned in this chapter

| Package | Version | Why this one |
| --- | --- | --- |
| `next` | 16.4.6 | The current release. Exact, because a framework's minor release changes more than a library's. Its documentation ships inside the package (`node_modules/next/dist/docs`); what this chapter uses was read there: `proxy.ts`, `cookies()` and `params` as promises, route handlers |
| `react`, `react-dom` | 19.3.1 | What Next 16 expects. `apps/pos` stays on 19.3.0 with React Native |
| `read-excel-file` | 9.3.20 | Reads .xlsx in the browser, small, and can hand a number cell over as text (`parseNumber`), which is the reason it was chosen |
| `write-excel-file` | 4.1.1 | Development only: the checks make their Excel files with it |
| `@playwright/test` | 1.65.1 | Drives the installed Chrome |
| `typescript` | 6.0.3 | The workspace's. 7 exists; moving the workspace is its own piece of work |
| `express` (backend) | 5.3.0 | Not new in the tree: the version `@nestjs/platform-express` brings, now named because `app.setup.ts` imports from it |

## Alternatives rejected

| Instead of | I considered | Why not |
| --- | --- | --- |
| One door to the backend and a cookie no script can read | The browser calling the backend itself, the token in the page's storage | Any script on the page could take the token; the backend would need CORS; "who is asking" would be decided in two places |
| Pages that call the backend's routes through that door | A server action for every change | A second way of calling the backend, with its own shape of answers. This way a page reads the answers the terminal reads, and a check can make the same request |
| The browser reads the file, the backend gets rows of text | Uploading the file to the backend | The manager must match columns before anything is judged, which needs the file read where they are; and the backend would need a spreadsheet library and file uploads for one feature |
| A row left out with its reason | Refusing the whole file at the first bad row | A list of 20,000 rows has bad rows. The manager needs all the reasons at once, and the good rows in |
| Find by barcode, then by name | A column of "our id" in the file | The shop's list does not have one; it has barcodes |
| An import that can be repeated | A "wipe" button first | Nothing to wipe when nothing is doubled. The wipe comes with stock, which would be |
| The whole file checked in one request | The check in parts, like the import | Two rows far apart that are the same product would not be seen |
| A larger body limit for two routes | Raising it for all | The parser runs before anyone is asked who they are |
| `words.ts`, as the till has | A translation library | Two languages, a few hundred sentences |
| One sheet of CSS | A component library or a CSS framework | Nothing here needs one yet; a dependency to learn and to update |
| The installed Chrome | A browser downloaded by the test tool | 150 MB per machine for the same result |
| Import in the request | A background job with a status to poll | 20,000 products take six seconds |

## Left open

- **The one slow check** of the rehearsal (41 s instead of 5 s, once in seven runs). Unexplained. If it shows again, the first thing to capture is the plan of the name lookup in `load` (`lower(name) in (…)` has no index and relies on the shop's products being few enough to read through).
- **Chapter 6's statement reader** (`payments/reconciliation/statement.ts`) reads amounts with its own function, which takes "450,00" as 45,000.00. A bank's file with decimal commas would be reconciled a hundredfold wrong. The fix is one line (use `parseMoney`), in a finished chapter: it is the owner's to order as `ch06 fix`.
- **Wipe, opening stock, suppliers, customers** in the import: chapters 24, 25, 27.
- **Picture upload; Excel export; a screen for batch price changes; labels.**
- **The Bangla of the back office** (`src/lib/words.ts`) and of the row reasons (`ROW_PROBLEMS`).
- **A phone in a hand, and a real shop's list.** Both are hand tests below.
- From earlier chapters and still open: a credit note that did not print joins no list; parked baskets at the end of a shift; price labels; a live scale; an exchange's payment through a crash; a refund over two methods.

## The prompt that builds this chapter

For a Claude session with a terminal on the Mac, the repository at tag `ch22` (with its fixes), Docker running and Google Chrome installed:

```text
Read HANDOFF.md, CLAUDE.md, docs/chapters/chapter-02-backend-core.md and chapter-03-catalogue.md;
the Product Requirements section 6.7 (WS-001 to WS-030), AC-23, REL-11. Read the catalogue's
controller, ProductService, ContextGuard and PermissionGuard before designing anything. Build
chapter 23, "The back office begins", as one commit "ch23: the back office begins", tagged ch23,
in the owner's name only. Do not push.

Backend. (1) GET /auth/access: shop, isOwner, employee, and the permission codes of the calling
client that the permission guard would allow. (2) GET /products?stock=true: each variant with its
stock level, read from stock_levels. (3) packages/pricing: parseMoney and parseQuantity (text to
poisha and thousandths, no float; a comma only where a thousands or lakh separator can stand).
(4) packages/error-codes: ROW_PROBLEMS, the reasons one row of an import can be left out, en and
bn. (5) catalogue/import: importDto (rows of text cells: row, name, nameBn, category, unit,
soldBy, variant, price, cost, barcodes, packBarcode, packQuantity, packPrice, brand,
supplierItemCode, shortCode, status; up to 50,000) and ImportService inside CatalogueWriter.write,
in slices of 500: find a row by its barcodes, else by product name and variant name; bring what
is found to what the row says (an empty cell changes nothing), make what is not found, create
categories that are named and missing; a row that cannot be used is left out with field and
reason and never stops the others; a second row landing on the same variant is a duplicate;
bulk inserts; one audit line. POST /products/import/check runs the same and rolls back (200);
POST /products/import is @Idempotent. A JSON limit of 24 MB for those two routes only, without
taking away Nest's own parser. Tests in test/back-office.e2e-spec.ts: every reason in
ROW_PROBLEMS, the same file twice, a corrected file, sent twice with one key, two at once,
another shop, no permission, 3,000 rows.

apps/web, by hand (no create-next-app): Next.js pinned, React, the three workspace packages,
read-excel-file; port 3001; BACKEND_URL. src/lib/session.ts (httpOnly cookie for the token, shop
and language cookies), src/lib/backend.ts, src/proxy.ts (no cookie: sign-in), /api/session
(POST sign in, PUT shop or language, DELETE sign out), /api/v1/[...path] (adds the session and
passes on; not auth/sign-in; same-origin for writes), src/lib/api.ts (the page's fetch, with
Idempotency-Key, and `explain` from @positive/error-codes), src/lib/words.ts (English and
Bangla), src/ui/Words.tsx (words, money and quantities by @positive/documents with the shop's
format settings, `can`), the frame with a menu by permission. Pages: sign-in; shops; products
(filters in the address, 50 a page, stock, ticks and on/off sale); a new product; a product
(its fields, each variant, barcodes and packs with the price worked out by @positive/pricing,
version conflicts, delete); categories and units; import (file, column matching guessed from
titles in English and Bangla, check, rows left out with a download, import in parts of 500 with
one key per part so a part can be sent again, progress). Every control has a data-testid; no
dialog of the browser; one CSS file that works at 390 pixels.

Checks. Unit tests (vitest) for src/lib/sheet.ts and money.ts. Playwright with the installed
Chrome, starting its own backend on the e2e database (port 3100) and its own production build of
the app (3101): every outcome a person can reach on every page, each result read back from the
backend; failing on any error in the page; an import cut off twice and taken up again; and a
rehearsal of 20,000 products from one Excel file, checked, imported and imported again, with
its timings printed. Look at screenshots at 1280 and 390 pixels.

Finish: pnpm -r typecheck, pnpm -r lint (no new warnings), all unit tests, the backend's e2e
suite three times, the browser checks; docs/chapters/chapter-23-back-office.md built with
scripts/chapter-doc.py in the form CLAUDE.md describes, with this prompt and the owner's hand
tests at its end; HANDOFF.md, CLAUDE.md, README.md updated; stop the servers; tell the owner what
to push.
```

## Hand tests waiting for the owner (all chapters so far)

Carried forward from chapter 22 and added to. None blocks the next chapter. For rows 14 to 17: `docker compose up -d`, `cd apps/backend && pnpm dev`, and in a second terminal `cd apps/web && pnpm dev`; then http://localhost:3001, `owner@positive.test` / `owner-password`.

| # | From | Do this | Should happen |
| --- | --- | --- | --- |
| 1 | ch20 | Sell something, then scan the code on its printed receipt with the handheld's own scanner or a gun | Returns opens on that sale (after a manager's PIN for a cashier) |
| 2 | ch20 | Refund one item; read the printed credit note on 58 mm and on 80 mm | Its own number and the invoice's number each on one line, minus amounts, "Paid back in cash" |
| 3 | ch20 | Close a shift that had a cash refund; read the printed shift report | A line for cash refunds; expected cash is float + cash sales - cash refunds |
| 4 | ch21 | Give a weighed product the item number the shop's label scale prints (as a barcode), set `scale.weight_label_prefix`, scan a real label | A line with the label's weight to the gram |
| 5 | ch21 | Two real terminals: park a sale on one, open Held on the other, take it; then tap it on the first | The second gets the basket; the first says "Already taken at the other terminal" |
| 6 | ch21 | Sell a weighed item, an item not listed and a buyer in one sale; read the receipt on 58 mm and 80 mm | Weight with its unit, the typed name, the buyer's name and BIN |
| 7 | ch21 | A sale above BDT 25,000 on the counter terminal (AC-07) | Cash asks for name and BIN first; the invoice prints them |
| 8 | ch22 | On the counter terminal with its drawer: pay one sale all by card, then one part card and part cash (AC-06) | The drawer stays shut for the first and opens for the second; the second receipt shows both payments, the card's last four digits and approval code, and the change |
| 9 | ch22 | Add a card part to a sale, then close the app from the recent-apps list and open it again (AC-11) | After the PIN the payment box is back with the card part; finish it; one sale exists |
| 10 | ch22 | Add a card part, press Cancel, give a reason | A manager's PIN for a cashier; the basket is still there; nothing was sold |
| 11 | ch22 | Close a shift that had card and transfer payments; read the printed shift report on 58 mm (again, after the fix) and on 80 mm | Under "Not in the drawer": each method on a line of its own, under it the number of payments and the amount; "Cash out 0.00" when nothing was taken out; expected cash counts cash only |
| 12 | ch22 | Refund a sale that was paid by card, back by card, with a reference; read the credit note | "Paid back", the card method and the reference; no cash line; the drawer stays shut |
| 13 | ch22 | With a real slip from the bank's card terminal: key its approval code and last four digits (AC-22, the POS half) | The sale completes; the slip's figures are on the receipt |
| 14 | ch23 | Sign in to the back office on the Mac; pick the shop; search a product by name and by scanning a barcode into the search box with the gun; switch to Bangla and read a few pages | The product is found both ways; the Bangla reads right (or note what does not) |
| 15 | ch23 | Make a product with a barcode in the back office; on a terminal, wait for the next sync (or sign in again) and scan it. Then change its price in the back office and sell it again | The till sells it at the first price, then at the new one |
| 16 | ch23 | Open the back office on a real phone (same Wi-Fi; start it with `pnpm exec next dev -p 3001 -H 0.0.0.0` and use the Mac's address): the list, a product, categories | Nothing is cut off; every button can be reached with a thumb |
| 17 | ch23 | Take the pilot shop's real product list (Excel) to "Import a list" in a trial shop: match its columns, check, read the rows left out, import, import again (REL-11) | The reasons make sense for that list; the second import changes nothing; note what the list has that the page could not take |

# Chapter 11: The terminal's own catalogue

The app gets a database of its own on the device, fills it from the backend's feed, keeps it current, and from then on finds and prices everything locally. A scan never asks the backend anything. This chapter also takes the first reading of gate G1: 200 scans in a row among 20,000 products.

Tag `ch11`. Nothing changed in the backend.

**How to read this chapter.** As before. The checks need a device on USB, the backend running, and 20,000 products in shop DH01 (`pnpm seed:catalogue` in `apps/backend`).

```bash
git diff --stat ch10 ch11
git show ch11:apps/pos/src/sync.ts
```

All paths below are inside `apps/pos/`.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| Catalogue, prices, promotions, VAT items held on each terminal and refreshed by fetching changes only (OFF-03, POS-004) | 11.2, 11.3 |
| The lookup always runs on the terminal's local catalogue, never on the backend (POS-023) | 11.4 |
| Several barcodes per product: unit, pack, carton (POS-024) | 11.4 |
| Search by name in Bangla or English, code or short code (POS-027) | 11.4 |
| The terminal prices every sale with the shared engine on the data it last synced (OFF-12) | 11.4 |
| Gate G1: 20,000 products, 30,000 barcodes, no connection, 200 scans, each line within 0.5 seconds (section 12.1) | 11.5 |

Not in this chapter: staff and PINs on the terminal, and anything the terminal *makes* (shifts, sales): chapter 12. The push that tells a terminal to sync at once (MQTT): chapter 15. The selling screen: chapter 14.

| Step | What it does | The file to understand |
| --- | --- | --- |
| 11.1 | A database on the device | `src/db.ts` |
| 11.2 | Talking to the backend | `src/api.ts`, `src/config.ts` |
| 11.3 | Sync down | `src/sync.ts` |
| 11.4 | Finding and pricing, locally | `src/catalogue.ts` |
| 11.5 | Gate G1, a first reading | `src/bench.ts` |

---

## 11.1 A database on the device

**Why.** The terminal must sell with no connection, so everything a sale needs has to be on the device: 20,000 products, their barcodes, the prices, promotions and VAT items. That is a database. SQLite is the one every Android device already knows how to run: one file, no server.

**Commands**

```bash
pnpm --filter @positive/pos add @op-engineering/op-sqlite
cd apps/pos/android && ./gradlew assembleDebug -PreactNativeArchitectures=arm64-v8a    # a library with native code: the app must be built again
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

**The file to understand:** `src/db.ts`.

```ts
import { open, type Scalar } from '@op-engineering/op-sqlite';

// The terminal's own copy of what it needs to sell with no connection (OFF-03).
// SQLite: one file on the device, read in well under a millisecond per lookup.
//
// The tables mirror what the backend's feed delivers (chapter 3, step 3.11), cut down to the
// columns a terminal uses. They are a COPY: nothing here is ever edited on the terminal. The
// only writer is sync.ts, and it can rebuild every table from the backend at any time.
export const db = open({ name: 'positive.db' });

const SCHEMA = [
  `create table if not exists meta (key text primary key, value text not null)`,
  `create table if not exists settings (key text primary key, value text not null)`,
  `create table if not exists vat_items (id text primary key, key text not null, rate integer not null, sd_rate integer not null, exempt integer not null)`,
  `create table if not exists units (id text primary key, name text not null, name_bn text, symbol text not null, allows_decimal integer not null)`,
  `create table if not exists categories (id text primary key, name text not null, name_bn text, sort_order integer not null, vat_item_id text)`,
  `create table if not exists products (id text primary key, category_id text not null, unit_id text not null, name text not null, name_bn text,
     short_code text, price_method text not null, status text not null)`,
  `create table if not exists variants (id text primary key, product_id text not null, name text not null, price integer not null, is_default integer not null, status text not null)`,
  `create table if not exists barcodes (id text primary key, variant_id text not null, code text not null, quantity integer not null, pack_price integer)`,
  `create table if not exists promotions (id text primary key, type text not null, priority integer not null, starts_at text not null, ends_at text, percent integer)`,
  `create table if not exists promotion_items (id text primary key, promotion_id text not null, variant_id text, product_id text, category_id text, price integer)`,
  `create table if not exists payment_methods (id text primary key, type text not null, name text not null, name_bn text, enabled integer not null,
     sort_order integer not null, fee_rate integer not null, requires_reference integer not null)`,
  `create table if not exists stock_levels (variant_id text primary key, quantity integer not null, sold_out integer not null)`,
  // The indexes are what gate G1 is about: a scan must find its line among 30,000 barcodes at once.
  `create unique index if not exists barcodes_code on barcodes (code)`,
  `create index if not exists variants_product on variants (product_id)`,
  `create index if not exists products_short_code on products (short_code)`,
  `create index if not exists promotion_items_promotion on promotion_items (promotion_id)`,
];

export function migrate() {
  db.executeSync('pragma journal_mode = WAL'); // readers are not blocked while a sync page is written
  for (const statement of SCHEMA) db.executeSync(statement);
}

export const rows = <T>(sql: string, params: Scalar[] = []) => db.executeSync(sql, params).rows as unknown as T[];
export const one = <T>(sql: string, params: Scalar[] = []) => rows<T>(sql, params)[0];
export const meta = (key: string) => one<{ value: string }>('select value from meta where key = ?', [key])?.value;
```

What to notice:

- **The tables are a copy.** Nothing in them is edited on the terminal; `sync.ts` is the only writer and can rebuild all of it from the backend. That is why there are no foreign keys and no `version` columns here.
- **`barcodes_code` is the index gate G1 depends on.** Without it a scan reads 36,000 rows; with it, a handful.
- Money, quantities and rates are whole numbers here too, as on the backend.

---

## 11.2 Talking to the backend

**The file to understand:** `src/api.ts`.

```ts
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
```

**Written around it:** `src/config.ts` holds the development settings: the backend at `http://localhost:3000/v1`, the seeded owner, shop DH01 and its seeded terminal. Its comment explains `adb reverse`: "localhost" on the device is the device, and that command makes the device's port 3000 lead through the cable to the computer.

---

## 11.3 Sync down

**Why.** Chapter 3 built the feed for this moment: "give me what changed since my cursor". The terminal's side of it is short, and one decision in it carries all the weight: **the cursor is saved in the same transaction as the rows it belongs to.**

Think of what can go wrong otherwise. Rows saved, then the app is killed before the cursor is saved: the page comes again, harmless. Cursor saved, then killed before the rows: those rows are skipped for ever, and a product is missing from this terminal until someone edits it. With one transaction there are only two outcomes, both or neither.

**The file to understand:** `src/sync.ts`.

```ts
import type { Scalar } from '@op-engineering/op-sqlite';
import { api } from './api';
import { db, meta } from './db';

type Row = Record<string, any>;
type Command = [string, Scalar[]];
const bool = (v: unknown) => (v ? 1 : 0);

// For each kind of row in the feed: its local table, and how one row is written.
// The ORDER is the feed's own (parents before children), though SQLite here has no foreign
// keys to enforce it: a copy that is rebuilt from the backend does not need them.
const KINDS: { key: string; table: string; write: (r: Row) => Command }[] = [
  { key: 'vatItems', table: 'vat_items', write: (r) => ['insert or replace into vat_items values (?, ?, ?, ?, ?)', [r.id, r.key, r.rate, r.sdRate, bool(r.exempt)]] },
  { key: 'units', table: 'units', write: (r) => ['insert or replace into units values (?, ?, ?, ?, ?)', [r.id, r.name, r.nameBn, r.symbol, bool(r.allowsDecimal)]] },
  { key: 'categories', table: 'categories', write: (r) => ['insert or replace into categories values (?, ?, ?, ?, ?)', [r.id, r.name, r.nameBn, r.sortOrder, r.vatItemId]] },
  { key: 'products', table: 'products', write: (r) => ['insert or replace into products values (?, ?, ?, ?, ?, ?, ?, ?)', [r.id, r.categoryId, r.unitId, r.name, r.nameBn, r.shortCode ? String(r.shortCode).toUpperCase() : null, r.priceMethod, r.status]] },
  { key: 'variants', table: 'variants', write: (r) => ['insert or replace into variants values (?, ?, ?, ?, ?, ?)', [r.id, r.productId, r.name, r.price, bool(r.isDefault), r.status]] },
  { key: 'barcodes', table: 'barcodes', write: (r) => ['insert or replace into barcodes values (?, ?, ?, ?, ?)', [r.id, r.variantId, r.code, r.quantity, r.packPrice]] },
  { key: 'promotions', table: 'promotions', write: (r) => ['insert or replace into promotions values (?, ?, ?, ?, ?, ?)', [r.id, r.type, r.priority, r.startsAt, r.endsAt, r.percent]] },
  { key: 'promotionItems', table: 'promotion_items', write: (r) => ['insert or replace into promotion_items values (?, ?, ?, ?, ?, ?)', [r.id, r.promotionId, r.variantId, r.productId, r.categoryId, r.price]] },
  { key: 'paymentMethods', table: 'payment_methods', write: (r) => ['insert or replace into payment_methods values (?, ?, ?, ?, ?, ?, ?, ?)', [r.id, r.type, r.name, r.nameBn, bool(r.enabled), r.sortOrder, r.feeRate, bool(r.requiresReference)]] },
];

export interface SyncReport { pages: number; rows: number; deleted: number; rev: number; seconds: number }

// Bring the local catalogue up to date: everything on the first run, only what changed after.
//
// The cursor the backend gives with each page is stored IN THE SAME TRANSACTION as that page's
// rows (executeBatch runs all its statements as one). So whatever happens - the app killed,
// the battery flat - the database holds either the page with its cursor or neither, and the
// next run carries on exactly where this one stopped. A page arriving twice does no harm:
// "insert or replace" writes the same row again.
export async function syncCatalogue(onPage?: (rowsSoFar: number) => void): Promise<SyncReport> {
  const started = Date.now();
  const report: SyncReport = { pages: 0, rows: 0, deleted: 0, rev: 0, seconds: 0 };
  for (;;) {
    const cursor = meta('cursor');
    const page = await api<Record<string, any>>(`/catalogue/changes?limit=2000${cursor ? `&cursor=${cursor}` : ''}`);
    const commands: Command[] = [];
    for (const kind of KINDS) {
      for (const r of (page[kind.key] ?? []) as Row[]) {
        // A row marked deleted is the backend saying "this is gone": remove our copy.
        if (r.deletedAt) { commands.push([`delete from ${kind.table} where id = ?`, [r.id]]); report.deleted++; }
        else { commands.push(kind.write(r)); report.rows++; }
      }
    }
    commands.push(['insert or replace into meta (key, value) values (?, ?)', ['cursor', page.cursor]]);
    commands.push(['insert or replace into meta (key, value) values (?, ?)', ['rev', String(page.rev)]]);
    await db.executeBatch(commands);
    report.pages++;
    report.rev = page.rev;
    onPage?.(report.rows);
    if (page.done) break;
  }
  report.seconds = (Date.now() - started) / 1000;
  return report;
}

// Settings and stock levels are small and whole: each is simply fetched and written.
export async function syncSettings() {
  const list = await api<{ key: string; value: unknown }[]>('/settings');
  await db.executeBatch(list.map((s): Command => ['insert or replace into settings (key, value) values (?, ?)', [s.key, JSON.stringify(s.value)]]));
  return list.length;
}

export async function syncStock() {
  let total = 0;
  for (;;) {
    const since = meta('stockSince');
    const page = await api<{ levels: { variantId: string; quantity: number; soldOut: boolean }[]; since: string; more: boolean }>(`/stock/levels${since ? `?since=${encodeURIComponent(since)}` : ''}`);
    await db.executeBatch([
      ...page.levels.map((l): Command => ['insert or replace into stock_levels values (?, ?, ?)', [l.variantId, l.quantity, bool(l.soldOut)]]),
      ['insert or replace into meta (key, value) values (?, ?)', ['stockSince', page.since]],
    ]);
    total += page.levels.length;
    if (!page.more) return total;
  }
}
```

What to notice:

- **`insert or replace`** makes a row arriving twice harmless. **A row with `deletedAt`** is the backend saying "gone": the local copy is deleted.
- **Stock levels** use the feed by time of chapter 8; the `since` it returns is stored the same way.

**Check.** Start the backend and Metro, connect the two ports, and start the app with empty data:

```bash
cd apps/backend && pnpm seed:catalogue && pnpm start        # 20,000 products in DH01
cd apps/pos && pnpm start                                   # in a second terminal
adb reverse tcp:8081 tcp:8081 && adb reverse tcp:3000 tcp:3000
adb shell pm clear com.positivepos && adb shell am start -n com.positivepos/.MainActivity
adb logcat -d -s ReactNativeJS:V | grep -oE "POSITIVE_.*"
```

On the Sunmi V2s:

```
POSITIVE_SIGNED_IN "DH01"
POSITIVE_SYNC {"pages":42,"rows":83359,"deleted":0,"rev":11,"seconds":20.096}
POSITIVE_SETTINGS 12
POSITIVE_STOCK 1
POSITIVE_LOCAL {"products":20001,"variants":26668,"barcodes":36667,"categories":13,"promotions":0,"payment_methods":2,"stock_levels":1,"rev":11}
```

The whole catalogue, 83,359 rows, in 20 seconds over the cable. Then one price was changed in the backend and "Sync with the backend" tapped:

```
POSITIVE_SYNC {"pages":1,"rows":1,"deleted":0,"rev":12,"seconds":0.161}
```

One row, a sixth of a second. **And killed in the middle of the first load** (`adb shell am force-stop com.positivepos` after a few seconds, then started again):

```
POSITIVE_SYNC {"pages":30,"rows":59359,"deleted":0,"rev":12,"seconds":23.142}
POSITIVE_LOCAL {"products":20001,"variants":26668,"barcodes":36667, ...}
```

The first run had stored 12 pages; the second fetched the other 30 and nothing twice: 24,000 + 59,359 = 83,359.

---

## 11.4 Finding and pricing, locally

**The file to understand:** `src/catalogue.ts`.

```ts
import { buildPriceData, priceCart, type Cart, type CatalogueRows, type PricingResult, type Regime } from '@positive/pricing';
import { one, rows } from './db';

export interface Found {
  barcodeId: string | null;
  variantId: string;
  productId: string;
  name: string;
  nameBn: string | null;
  variantName: string;
  price: number;
  quantity: number; // thousandths one scan sells: 1000, or a pack's
  packPrice: number | null;
  status: string;
}
const FOUND = `v.id as variantId, p.id as productId, p.name as name, p.name_bn as nameBn, v.name as variantName, v.price as price,
  case when v.status = 'on_sale' and p.status = 'on_sale' then 'on_sale' else 'off_sale' end as status`;

// What a scan sells (POS-023: always from the local catalogue, never the backend).
// One index lookup on barcodes.code, then two rows by primary key.
export function byBarcode(code: string): Found | undefined {
  return one<Found>(
    `select b.id as barcodeId, b.quantity as quantity, b.pack_price as packPrice, ${FOUND}
     from barcodes b join variants v on v.id = b.variant_id join products p on p.id = v.product_id where b.code = ?`, [code]);
}

// What the cashier keys instead of scanning: a short code such as ONION.
export function byShortCode(code: string): Found | undefined {
  return one<Found>(
    `select null as barcodeId, 1000 as quantity, null as packPrice, ${FOUND}
     from products p join variants v on v.product_id = p.id and v.is_default = 1 where p.short_code = ?`, [code.toUpperCase()]);
}

// Search by name, in Bangla or English (POS-027).
// The inner query walks the product names and STOPS at the first `limit` matches; only those
// are then joined to their variant and sorted. (A first version sorted every match of the whole
// table before cutting it to thirty: 0.4 seconds a search on a V2s. Measured in bench.ts.)
export function search(text: string, limit = 30): Found[] {
  const like = `%${text.replace(/[%_]/g, '')}%`;
  return rows<Found>(
    `select null as barcodeId, 1000 as quantity, null as packPrice, ${FOUND}
     from (select * from products where name like ? or name_bn like ? limit ?) p
     join variants v on v.product_id = p.id and v.is_default = 1 order by p.name`, [like, like, limit]);
}

const setting = (key: string) => JSON.parse(one<{ value: string }>('select value from settings where key = ?', [key])!.value);
const marks = (n: number) => Array(n).fill('?').join(', ');

// Price a cart from the local database with the shared engine.
// It reads only the rows this cart touches, hands them to buildPriceData and priceCart - the
// same two functions the backend calls in PricingService.price (chapter 4, step 4.13). The
// backend reads those rows from Postgres, the terminal from SQLite; everything after is one code.
export function priceLocally(cart: Cart): PricingResult {
  const variantIds = [...new Set(cart.lines.flatMap((l) => (l.variantId ? [l.variantId] : [])))];
  const barcodeIds = [...new Set(cart.lines.flatMap((l) => (l.packBarcodeId ? [l.packBarcodeId] : [])))];
  const variants = variantIds.length ? rows<CatalogueRows['variants'][number]>(`select id, product_id as productId, price, status from variants where id in (${marks(variantIds.length)})`, variantIds) : [];
  const productIds = [...new Set(variants.map((v) => v.productId))];
  const products = productIds.length ? rows<CatalogueRows['products'][number]>(`select id, category_id as categoryId, status from products where id in (${marks(productIds.length)})`, productIds) : [];
  const categoryIds = [...new Set(products.map((p) => p.categoryId))];
  const categories = categoryIds.length ? rows<CatalogueRows['categories'][number]>(`select id, vat_item_id as vatItemId from categories where id in (${marks(categoryIds.length)})`, categoryIds) : [];
  const barcodes = barcodeIds.length ? rows<CatalogueRows['barcodes'][number]>(`select id, variant_id as variantId, quantity, pack_price as packPrice from barcodes where id in (${marks(barcodeIds.length)})`, barcodeIds) : [];
  const vatItems = rows<any>('select id, key, rate, sd_rate as sdRate, exempt from vat_items').map((v) => ({ ...v, exempt: Boolean(v.exempt) }));
  // Promotions are few; the ones running at the moment of the sale, with all their items.
  const promotions = rows<CatalogueRows['promotions'][number]>(
    'select id, type, priority, starts_at as startsAt, ends_at as endsAt, percent from promotions where starts_at <= ? and (ends_at is null or ends_at > ?)', [cart.at, cart.at]);
  const promotionItems = promotions.length
    ? rows<CatalogueRows['promotionItems'][number]>(`select promotion_id as promotionId, variant_id as variantId, product_id as productId, category_id as categoryId, price from promotion_items where promotion_id in (${marks(promotions.length)})`, promotions.map((p) => p.id))
    : [];
  const data = buildPriceData({ vatItems, categories, products, variants, barcodes, promotions, promotionItems }, { regime: setting('tax.regime') as Regime, pricesIncludeVat: setting('tax.prices_include_vat') as boolean });
  return priceCart(cart, data);
}

export const counts = () =>
  Object.fromEntries(['products', 'variants', 'barcodes', 'categories', 'promotions', 'payment_methods', 'stock_levels'].map((t) => [t, one<{ n: number }>(`select count(*) as n from ${t}`)!.n]));
```

What to notice:

- **`priceLocally` is `PricingService.price` of chapter 4 with SQLite in place of Postgres.** Both read only the rows the cart touches and hand them to `buildPriceData` and `priceCart`. The two functions that decide a price exist once.
- **A pack barcode** carries its quantity and, if it has one, its own price; the lookup returns both.
- **Short codes** are stored in capitals when synced, so the lookup is one indexed comparison.

---

## 11.5 Gate G1, a first reading

**Why.** Section 12.1: with 20,000 products and 30,000 barcodes loaded and no connection, 200 scans in a row, and the line must appear within 0.5 seconds of each. If that fails, "change the local database or index design". So it is measured now, before a selling screen is built on top.

**The file to understand:** `src/bench.ts`.

```ts
import { byBarcode, priceLocally, search } from './catalogue';
import { rows } from './db';

// Gate G1 of the requirements (section 12.1): with 20,000 products and 30,000 barcodes loaded
// and no connection, 200 scans in a row; the line must appear within 0.5 seconds of each scan.
//
// This measures the part of that half second that is ours to lose: from the scanned digits to
// a priced line. Each "scan" looks the barcode up and prices a cart that grows by that line,
// as a real basket does. Drawing the line on the screen comes on top (chapter 14).
export interface G1Report { scans: number; found: number; medianMs: number; p95Ms: number; maxMs: number; totalMs: number; searches: { text: string; hits: number; ms: number }[] }

const now = () => (globalThis as any).performance.now() as number;

export function runG1(scans = 200): G1Report {
  // 200 barcodes spread over the whole table, in no particular order.
  const codes = rows<{ code: string }>('select code from barcodes order by random() limit ?', [scans]).map((r) => r.code);
  const times: number[] = [];
  const lines: { id: string; variantId: string; quantity: number; packBarcodeId?: string }[] = [];
  let found = 0;
  for (const [i, code] of codes.entries()) {
    const started = now();
    const hit = byBarcode(code);
    if (hit && hit.status === 'on_sale') {
      found++;
      lines.push({ id: `L${i}`, variantId: hit.variantId, quantity: hit.quantity, ...(hit.packPrice !== null && hit.barcodeId ? { packBarcodeId: hit.barcodeId } : {}) });
      if (lines.length > 40) lines.shift(); // a basket of forty lines is a big basket
      priceLocally({ at: new Date().toISOString(), lines });
    }
    times.push(now() - started);
  }
  times.sort((a, b) => a - b);
  const at = (q: number) => Math.round(times[Math.min(times.length - 1, Math.floor(times.length * q))]! * 10) / 10;
  // Three searches a cashier might type: a common word, a Bangla word, and something that is not there
  // (the slowest case: every name is read to learn that nothing matches).
  const searches = ['rice', 'চাল', 'zz no such thing'].map((text) => { const t = now(); const hits = search(text).length; return { text, hits, ms: Math.round(now() - t) }; });
  return { scans: codes.length, found, medianMs: at(0.5), p95Ms: at(0.95), maxMs: at(1), totalMs: Math.round(times.reduce((a, b) => a + b, 0)), searches };
}
```

**Written around it:** `App.tsx` is still a development screen. On every start it tries to sync, then runs one scan and the 200; two buttons repeat them.

**Check.** With the catalogue loaded, take the connection to the backend away and start the app:

```bash
adb reverse --remove tcp:3000
adb shell am force-stop com.positivepos && adb shell am start -n com.positivepos/.MainActivity
adb logcat -d -s ReactNativeJS:V | grep -oE "POSITIVE_G1.*"
```

On the Sunmi V2s (Android 11, 2.8 GB), 20,001 products and 36,667 barcodes, no connection:

```
POSITIVE_G1 {"scans":200,"found":200,"medianMs":11.9,"p95Ms":15.2,"maxMs":48.6,"totalMs":2479,"searches":[{"text":"rice","hits":30,"ms":21},{"text":"চাল","hits":30,"ms":3},{"text":"zz no such thing","hits":0,"ms":46}]}
```

| Over four runs | Median | 95 of 100 | Slowest |
| --- | --- | --- | --- |
| One scan: look up, then price the basket with that line added (up to 40 lines) | 12 to 15 ms | 14 to 18 ms | 34 to 236 ms |

The gate allows 500 ms. The slowest single scan seen was 236 ms, once, the first after a cold start; all others were under 50. What is not in these numbers is drawing the line on the screen, which chapter 14 adds and measures again.

**What this reading is and is not.** It is a V2s, which is close to the launch handheld. The requirements want G1 on a V3 and a D3 PRO; until it is repeated there the gate is not passed, only very likely to be.

---

## Mistakes found while building

| What went wrong | How it showed | Fix |
| --- | --- | --- |
| Name search took 0.4 seconds | The first benchmark | The query sorted every match in the table before cutting it to thirty. Now the inner query stops at thirty matches, and only those are joined and sorted: 3 to 46 ms |
| A first load that was killed half-way was never finished | The kill test: the second start said "nothing in the local catalogue" | The app only synced when no cursor was stored, and a half load has one. It now syncs on every start. The sync itself had resumed correctly all along |
| The second install hung like the first | `adb install` did not return | Play Protect asks on every new build. See the note in `HANDOFF.md` |

## Versions pinned in this chapter

| What | Version | Why this one |
| --- | --- | --- |
| `@op-engineering/op-sqlite` | 19.0.6 | SQLite for React Native that is called directly from JavaScript, with synchronous reads (a lookup must not wait for a round trip) and batches that run as one transaction |

## Alternatives rejected

| Instead of | I considered | Why not |
| --- | --- | --- |
| SQLite | Keeping the catalogue in memory, or in a key-value store | 80,000 rows that must survive a restart, be found by barcode and searched by name: that is what a database with indexes is for |
| A cut-down copy of each table | Storing the feed's JSON as it comes | Lookups need columns and indexes, and the copy is a quarter of the size |
| Cursor and rows in one transaction | Saving the cursor after the page | A kill between the two either repeats a page (harmless) or skips one (a product missing for ever). One transaction leaves no "between" |
| Sync on every start | Sync only when nothing is stored | A half-finished first load looked finished |
| A plain scan for name search | A full-text index | Measured: 46 ms in the worst case at 20,000 products. An index can be added if the catalogue grows tenfold |
| Measuring lookup with pricing of a growing basket | Measuring the lookup alone | A scan in a shop ends in a priced line in a basket that already has lines |

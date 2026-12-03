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
  `create table if not exists units (id text primary key, name text not null, name_bn text, symbol text not null, allows_decimal integer not null, grams_per_unit integer)`,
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
  // Who works in the shop, what each may do, and the offline proof of each PIN (chapter 17). A copy like the rest.
  `create table if not exists staff (id text primary key, staff_no text not null, name text not null, status text not null,
     permissions text not null, limits text not null, salt text, verifier text, iterations integer)`,
  // What the shop's paper looks like and where it prints, and which pictures this device holds
  // (chapter 29). A copy like the rest: one row per part, each the backend's answer as JSON.
  `create table if not exists paper (key text primary key, value text not null)`,
  // ---- From here on: NOT copies. These two tables hold what this terminal itself made. ----
  // Every document the terminal makes (a shift, a sale, a refund...) is one row: the request the
  // backend will get, word for word, and whether it got it. `seq` is the order they were made in,
  // which is the order they must be sent in. A row is never deleted and never edited, except
  // for its state.
  `create table if not exists documents (
     seq integer primary key autoincrement, id text not null unique, kind text not null, path text not null, body text not null,
     number text, made_at text not null, printed integer not null default 0,
     state text not null default 'pending', answer text, sent_at text)`,
  `create index if not exists documents_state on documents (state, seq)`,
  // Baskets parked on this terminal (POS-059, chapter 21). `gone`: brought back, here or at the
  // other terminal. The request that tells the backend is a row of `documents`, like everything else.
  `create table if not exists held (id text primary key, name text not null, body text not null, lines integer not null, total integer not null, held_at text not null, gone integer not null default 0)`,
  // The terminal's own number sequences (TAX-05): the last serial it issued, per kind and fiscal year.
  `create table if not exists counters (kind text not null, fiscal_year text not null, value integer not null, primary key (kind, fiscal_year))`,
  // The indexes are what gate G1 is about: a scan must find its line among 30,000 barcodes at once.
  `create unique index if not exists barcodes_code on barcodes (code)`,
  `create index if not exists variants_product on variants (product_id)`,
  `create index if not exists products_short_code on products (short_code)`,
  `create index if not exists promotion_items_promotion on promotion_items (promotion_id)`,
];

export function migrate() {
  db.executeSync('pragma journal_mode = WAL'); // readers are not blocked while a sync page is written
  for (const statement of SCHEMA) db.executeSync(statement);
  // A copy's table that gained a column after devices already had it (chapter 21: what a unit
  // weighs). "create table if not exists" does not add it, and the feed has long passed those
  // rows. So: add the column, and forget the cursor. The next sync fetches the catalogue from
  // the start and every row is written again, whole.
  for (const [table, column, type] of [['units', 'grams_per_unit', 'integer']] as const) {
    if (!rows<{ name: string }>(`pragma table_info(${table})`).some((c) => c.name === column)) {
      db.executeSync(`alter table ${table} add column ${column} ${type}`);
      db.executeSync("delete from meta where key = 'cursor'");
    }
  }
}

export const rows = <T>(sql: string, params: Scalar[] = []) => db.executeSync(sql, params).rows as unknown as T[];
export const one = <T>(sql: string, params: Scalar[] = []) => rows<T>(sql, params)[0];
export const meta = (key: string) => one<{ value: string }>('select value from meta where key = ?', [key])?.value;

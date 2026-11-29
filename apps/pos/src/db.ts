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

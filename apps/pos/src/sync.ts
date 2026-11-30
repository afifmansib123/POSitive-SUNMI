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
  { key: 'units', table: 'units', write: (r) => ['insert or replace into units values (?, ?, ?, ?, ?, ?)', [r.id, r.name, r.nameBn, r.symbol, bool(r.allowsDecimal), r.gramsPerUnit ?? null]] },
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
  let cursor: string | null = null;
  const since = meta('stockSince');
  for (;;) {
    const query = [since ? `since=${encodeURIComponent(since)}` : '', cursor ? `cursor=${encodeURIComponent(cursor)}` : ''].filter(Boolean).join('&');
    const page: { levels: { variantId: string; quantity: number; soldOut: boolean }[]; since: string | null; more: boolean; cursor: string | null } = await api(`/stock/levels${query ? `?${query}` : ''}`);
    await db.executeBatch([
      ...page.levels.map((l): Command => ['insert or replace into stock_levels values (?, ?, ?)', [l.variantId, l.quantity, bool(l.soldOut)]]),
      // `since` moves on only when the last page has been written: killed before that, the next run asks from the old one again.
      ...(page.more ? [] : [['insert or replace into meta (key, value) values (?, ?)', ['stockSince', page.since!]] as Command]),
    ]);
    total += page.levels.length;
    if (!page.more) return total;
    cursor = page.cursor;
  }
}

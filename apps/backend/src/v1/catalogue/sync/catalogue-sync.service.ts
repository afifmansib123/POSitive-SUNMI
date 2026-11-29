import { Injectable } from '@nestjs/common';
import { and, eq, gt, or, sql } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { AppError } from '../../../common/app-error.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { categories } from '../category/schemas/category.schema.js';
import { barcodes, products, variants } from '../product/schemas/product.schema.js';
import { paymentMethods } from '../../payments/method/schemas/payment-method.schema.js';
import { promotionItems, promotions } from '../../pricing/promotion/schemas/promotion.schema.js';
import { vatItems } from '../../pricing/vat-item/schemas/vat-item.schema.js';
import { units } from '../unit/schemas/unit.schema.js';

// "Give me what changed since I last asked."
//
// The terminal keeps a cursor and sends it back each time. For each kind of row the cursor
// remembers the last row the terminal received, as [rev, id]. Rows come out ordered by
// (rev, id), so "everything after [rev, id]" is exact, even when one change touched 5,000 rows
// that all share one rev.
//
// The order of the kinds matters: a category needs its VAT item, a product its unit and category,
// a variant its product, a barcode its variant, a promotion item its promotion and whatever it
// names. A later kind is only sent once the earlier kinds have nothing left, so the terminal can
// always save a row the moment it arrives.
const KINDS = [
  { key: 'vatItems', table: vatItems },
  { key: 'units', table: units },
  { key: 'categories', table: categories },
  { key: 'products', table: products },
  { key: 'variants', table: variants },
  { key: 'barcodes', table: barcodes },
  { key: 'promotions', table: promotions },
  { key: 'promotionItems', table: promotionItems },
  { key: 'paymentMethods', table: paymentMethods }, // depends on nothing; a terminal cannot take payment without them
] as const;

type Kind = (typeof KINDS)[number]['key'];
type Position = [rev: number, id: string];
type Cursor = Record<Kind, Position>;

const START: Position = [0, '00000000-0000-0000-0000-000000000000'];
const UUID = /^[0-9a-f-]{36}$/i;

const start = () => Object.fromEntries(KINDS.map(({ key }) => [key, START])) as Cursor;
const empty = () => Object.fromEntries(KINDS.map(({ key }) => [key, []])) as unknown as Record<Kind, unknown[]>;

function decode(cursor?: string): Cursor {
  if (!cursor) return start();
  try {
    const c = JSON.parse(Buffer.from(cursor, 'base64url').toString());
    const position = start();
    for (const { key } of KINDS) {
      // A cursor handed out before a kind existed has no entry for it: that kind starts from the beginning.
      if (c[key] === undefined) continue;
      const [rev, id] = c[key];
      if (!Number.isInteger(rev) || rev < 0 || !UUID.test(id)) throw new Error();
      position[key] = [rev, id];
    }
    return position;
  } catch {
    throw new AppError('VALIDATION', [{ path: 'cursor', message: 'not a cursor this server gave out' }]);
  }
}

const encode = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString('base64url');

@Injectable()
export class CatalogueSyncService {
  constructor(@InjectDb() private readonly db: Db) {}

  async changes(shopId: string, cursor: string | undefined, limit: number) {
    const position = decode(cursor);
    const out = empty();
    let room = limit;
    let done = true;

    // One snapshot for the whole answer: every query below sees the database at the same moment.
    const rev = await this.db.transaction(
      async (tx) => {
        for (const { key, table } of KINDS) {
          const t = table as PgTable & { shopId: PgColumn; rev: PgColumn; id: PgColumn };
          const [afterRev, afterId] = position[key];
          // One more than we have room for, to learn whether this kind has more.
          const rows = (await tx
            .select()
            .from(t)
            .where(and(eq(t.shopId, shopId), or(gt(t.rev, afterRev), and(eq(t.rev, afterRev), gt(t.id, afterId)))))
            .orderBy(t.rev, t.id)
            .limit(room + 1)) as { rev: number; id: string }[];
          const page = rows.slice(0, room);
          out[key] = page;
          room -= page.length;
          if (page.length) position[key] = [page.at(-1)!.rev, page.at(-1)!.id];
          if (rows.length > page.length) {
            done = false;
            break; // this kind has more: later kinds wait for the next call
          }
        }
        const [shop] = (await tx.execute(sql`select catalogue_rev from shops where id = ${shopId}`)).rows as { catalogue_rev: string }[];
        return Number(shop?.catalogue_rev ?? 0);
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );

    // done: the terminal now has everything up to `rev`. Not done: call again with `cursor`.
    return { ...out, cursor: encode(position), done, rev };
  }
}

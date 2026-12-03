import { bigint, index, integer, pgTable, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { baseColumns } from '../../../../db/columns.js';
import { shops } from '../../../organization/shop/schemas/shop.schema.js';
import { vatItems } from '../../../pricing/vat-item/schemas/vat-item.schema.js';

export const categories = pgTable(
  'categories',
  {
    ...baseColumns,
    shopId: uuid().notNull().references(() => shops.id),
    name: varchar({ length: 60 }).notNull(),
    nameBn: varchar({ length: 60 }),
    // Which VAT its products carry. Empty = the shop's regime decides (setting tax.regime).
    vatItemId: uuid().references(() => vatItems.id),
    sortOrder: integer().notNull().default(0),
    sourceId: uuid(), // the same category in the owner's list (chapter 38)
    rev: bigint({ mode: 'number' }).notNull(),
    deletedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    // "Rice" and "rice" are the same name. A deleted category frees its name.
    uniqueIndex('categories_shop_name').on(t.shopId, sql`lower(${t.name})`).where(sql`${t.deletedAt} is null`),
    index('categories_shop_rev').on(t.shopId, t.rev, t.id),
  ],
);

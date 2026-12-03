import { bigint, boolean, index, integer, pgTable, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { baseColumns } from '../../../../db/columns.js';
import { shops } from '../../../organization/shop/schemas/shop.schema.js';

export const units = pgTable(
  'units',
  {
    ...baseColumns,
    shopId: uuid().notNull().references(() => shops.id),
    name: varchar({ length: 30 }).notNull(),
    nameBn: varchar({ length: 30 }),
    symbol: varchar({ length: 10 }).notNull(), // pc, kg, g, l, dz
    // false: sold in whole numbers only (pieces). true: 1.250 kg is allowed.
    allowsDecimal: boolean().notNull().default(false),
    // Only for weight units, so a scale reading in grams can be converted: g = 1, kg = 1000.
    gramsPerUnit: integer(),
    sourceId: uuid(), // the same unit in the owner's list (chapter 38)
    rev: bigint({ mode: 'number' }).notNull(),
    deletedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    uniqueIndex('units_shop_name').on(t.shopId, sql`lower(${t.name})`).where(sql`${t.deletedAt} is null`),
    index('units_shop_rev').on(t.shopId, t.rev, t.id),
  ],
);

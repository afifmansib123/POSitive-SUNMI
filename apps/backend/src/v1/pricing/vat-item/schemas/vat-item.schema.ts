import { bigint, boolean, index, integer, pgTable, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { baseColumns } from '../../../../db/columns.js';
import { shops } from '../../../organization/shop/schemas/shop.schema.js';

// A VAT item is one tax treatment: "Standard 15%", "Trading stage 7.5%", "Exempt".
// A category points at one, or at none - then the shop's regime setting decides (tax.regime).
// It is part of the catalogue: it carries rev and deletedAt and travels in the sync feed.
export const vatItems = pgTable(
  'vat_items',
  {
    ...baseColumns,
    shopId: uuid().notNull().references(() => shops.id),
    // standard | trading_stage | exempt for the three built-in items, custom_xxxxxxxx for the rest.
    key: varchar({ length: 32 }).notNull(),
    name: varchar({ length: 60 }).notNull(),
    nameBn: varchar({ length: 60 }),
    // Rates are basis points: 1500 = 15%, 750 = 7.5%. Never a fraction.
    rate: integer().notNull(),
    sdRate: integer().notNull().default(0), // supplementary duty
    // Exempt is not the same as 0%: the receipt and the VAT report list exempt sales separately.
    exempt: boolean().notNull().default(false),
    isSystem: boolean().notNull().default(false),
    rev: bigint({ mode: 'number' }).notNull(),
    deletedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    uniqueIndex('vat_items_shop_key').on(t.shopId, t.key),
    uniqueIndex('vat_items_shop_name').on(t.shopId, sql`lower(${t.name})`).where(sql`${t.deletedAt} is null`),
    index('vat_items_shop_rev').on(t.shopId, t.rev, t.id),
  ],
);

import { integer, jsonb, pgTable, primaryKey, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import { shops } from '../../../organization/shop/schemas/shop.schema.js';

// Only settings that differ from their default have a row.
export const shopSettings = pgTable(
  'shop_settings',
  {
    shopId: uuid().notNull().references(() => shops.id),
    key: varchar({ length: 80 }).notNull(),
    value: jsonb().notNull(),
    version: integer().notNull().default(1),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.shopId, t.key] })],
);

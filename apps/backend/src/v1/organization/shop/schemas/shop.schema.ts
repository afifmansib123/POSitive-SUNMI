import { pgTable, varchar } from 'drizzle-orm/pg-core';
import { baseColumns } from '../../../../db/columns.js';

export const shops = pgTable('shops', {
  ...baseColumns,
  // Short code printed in every invoice number, e.g. DH01-T2-2627-000123
  code: varchar({ length: 8 }).notNull().unique(),
  name: varchar({ length: 120 }).notNull(),
  nameBn: varchar({ length: 120 }),
  address: varchar({ length: 300 }),
  phone: varchar({ length: 20 }),
  // 13-digit Business Identification Number, printed on every invoice
  bin: varchar({ length: 13 }),
  status: varchar({ length: 16 }).notNull().default('active'),
});

export type Shop = typeof shops.$inferSelect;
export type NewShop = typeof shops.$inferInsert;

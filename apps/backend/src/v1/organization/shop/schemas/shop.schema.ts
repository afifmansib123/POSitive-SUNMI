import { sql } from 'drizzle-orm';
import { bigint, index, integer, pgTable, uuid, varchar } from 'drizzle-orm/pg-core';
import { baseColumns } from '../../../../db/columns.js';

export const shops = pgTable('shops', {
  ...baseColumns,
  // The shops of one owner are a group (chapter 37): they share customers and store credit, and
  // the owner sees them side by side. The group's id is the id of the owner's FIRST shop, so a
  // shop alone is its own group. ShopService.create always sets it; the default only exists so
  // that the column could be added to a table that had rows (the migration then puts them right).
  groupId: uuid().notNull().default(sql`gen_random_uuid()`),
  // Short code printed in every invoice number, e.g. DH01-T2-2627-000123
  code: varchar({ length: 8 }).notNull().unique(),
  name: varchar({ length: 120 }).notNull(),
  nameBn: varchar({ length: 120 }),
  address: varchar({ length: 300 }),
  phone: varchar({ length: 20 }),
  // 13-digit Business Identification Number, printed on every invoice
  bin: varchar({ length: 13 }),
  status: varchar({ length: 16 }).notNull().default('active'),
  // Raised by 1 on every change to the catalogue. Terminals ask "what changed after rev N?"
  catalogueRev: bigint({ mode: 'number' }).notNull().default(0),
  // Counter for barcodes the shop generates itself.
  barcodeSeq: integer().notNull().default(0),
  // Counter for customer codes (C0000123, chapter 35). Since chapter 37 a code is the GROUP's:
  // the counter that counts is the one on the group's first shop.
  customerSeq: integer().notNull().default(0),
}, (t) => [index('shops_group').on(t.groupId)]);

export type Shop = typeof shops.$inferSelect;
export type NewShop = typeof shops.$inferInsert;

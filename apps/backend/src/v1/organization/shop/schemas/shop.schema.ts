import { bigint, integer, pgTable, varchar } from 'drizzle-orm/pg-core';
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
  // Raised by 1 on every change to the catalogue. Terminals ask "what changed after rev N?"
  catalogueRev: bigint({ mode: 'number' }).notNull().default(0),
  // Counter for barcodes the shop generates itself.
  barcodeSeq: integer().notNull().default(0),
  // Counter for customer codes (C0000123, chapter 35).
  customerSeq: integer().notNull().default(0),
});

export type Shop = typeof shops.$inferSelect;
export type NewShop = typeof shops.$inferInsert;

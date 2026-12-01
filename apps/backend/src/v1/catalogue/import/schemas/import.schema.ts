import { bigint, date, index, integer, pgTable, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import { accounts } from '../../../identity/auth/schemas/account.schema.js';
import { shops } from '../../../organization/shop/schemas/shop.schema.js';

// One run of the import page (chapter 24): a file, sent in parts that all carry this id. It is
// what "this import" means afterwards: the products it made carry the id, the opening stock it
// posted is one stock document with the same id, and a trial run can be wiped by it (WS-030).
// The id comes from the back office, so a part sent twice adds nothing twice.
export const catalogueImports = pgTable(
  'catalogue_imports',
  {
    id: uuid().primaryKey(),
    shopId: uuid().notNull().references(() => shops.id),
    fileName: varchar({ length: 200 }),
    createdBy: uuid().references(() => accounts.id),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    // Added up over the parts.
    rows: integer().notNull().default(0),
    created: integer().notNull().default(0),
    updated: integer().notNull().default(0),
    unchanged: integer().notNull().default(0),
    failed: integer().notNull().default(0),
    // Opening stock: the day it is dated, how many lines, what it is worth at cost. The stock
    // document that holds it has this row's id.
    openingDate: date(),
    stockLines: integer().notNull().default(0),
    stockValue: bigint({ mode: 'number' }).notNull().default(0),
    wipedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index('catalogue_imports_shop').on(t.shopId, t.createdAt)],
);
export type CatalogueImport = typeof catalogueImports.$inferSelect;

import { bigint, boolean, date, index, integer, pgTable, primaryKey, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import { employees } from '../../organization/employee/schemas/employee.schema.js';
import { shops } from '../../organization/shop/schemas/shop.schema.js';

// Stock is kept twice, on purpose.
//   stock_movements  the ledger: one row for every change, never edited. It explains.
//   stock_levels     the figure: how much there is now. It answers fast.
// Every change writes both in one transaction, so the level is always the sum of its movements.

// How much of one variant one shop has. Quantities are thousandths, like everywhere, and MAY BE
// NEGATIVE: an offline sale is deducted even when the books say nothing is left (OFF-07).
export const stockLevels = pgTable(
  'stock_levels',
  {
    shopId: uuid().notNull().references(() => shops.id),
    // No foreign key to variants: a row is made by the first movement, and a sale never waits on the catalogue.
    variantId: uuid().notNull(),
    quantity: bigint({ mode: 'number' }).notNull().default(0),
    // Moving average cost of one unit, in poisha. Changed by stock coming in at a cost, by nothing else.
    avgCost: bigint({ mode: 'number' }).notNull().default(0),
    minStock: bigint({ mode: 'number' }), // at or below this the variant is "low"; empty = not watched
    reorderQuantity: bigint({ mode: 'number' }), // how much is ordered at a time when it is low (WS-060); empty = not said
    soldOut: boolean().notNull().default(false), // marked by hand at the till (POS-038)
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.shopId, t.variantId] }), index('stock_levels_shop_updated').on(t.shopId, t.updatedAt)],
);

// transfer_out, transfer_in: goods sent to and arrived from another shop of the owner (chapter 39).
export const MOVEMENT_TYPES = ['sale', 'refund', 'stock_in', 'stock_out', 'loss', 'stocktake', 'transfer_out', 'transfer_in'] as const;
export type MovementType = (typeof MOVEMENT_TYPES)[number];

export const stockMovements = pgTable(
  'stock_movements',
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: uuid().notNull().references(() => shops.id),
    variantId: uuid().notNull(),
    type: varchar({ length: 12 }).$type<MovementType>().notNull(),
    quantity: bigint({ mode: 'number' }).notNull(), // + in, - out
    balanceAfter: bigint({ mode: 'number' }).notNull(),
    unitCost: bigint({ mode: 'number' }).notNull(), // what one unit was valued at in this movement
    documentId: uuid().notNull(), // the sale, the refund or the stock document that caused it
    note: varchar({ length: 200 }),
    at: timestamp({ withTimezone: true }).notNull(), // when it happened (the terminal's clock for a sale)
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('stock_movements_variant').on(t.shopId, t.variantId, t.createdAt), index('stock_movements_document').on(t.documentId)],
);

// Goods that came in together, with their expiry date. Going out, the earliest expiry is taken first.
export const stockBatches = pgTable(
  'stock_batches',
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: uuid().notNull().references(() => shops.id),
    variantId: uuid().notNull(),
    batchNo: varchar({ length: 40 }),
    expiry: date(),
    received: bigint({ mode: 'number' }).notNull(),
    remaining: bigint({ mode: 'number' }).notNull(),
    unitCost: bigint({ mode: 'number' }).notNull(),
    documentId: uuid().notNull(),
    receivedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [index('stock_batches_variant').on(t.shopId, t.variantId, t.expiry)],
);

// Stock-in, stock-out, loss and stocktake. The id comes from whoever makes the document
// (handheld or back office), so sending it twice changes nothing.
export const stockDocuments = pgTable(
  'stock_documents',
  {
    id: uuid().primaryKey(),
    shopId: uuid().notNull().references(() => shops.id),
    type: varchar({ length: 10 }).notNull(), // in | out | loss | stocktake
    // held: a stocktake that is still being counted; it has changed nothing yet.
    status: varchar({ length: 10 }).notNull().default('submitted'),
    reason: varchar({ length: 200 }),
    createdBy: uuid().references(() => employees.id),
    terminalId: uuid(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    submittedAt: timestamp({ withTimezone: true }),
    lines: integer().notNull().default(0),
    value: bigint({ mode: 'number' }).notNull().default(0), // what the document moved, at cost (signed)
    requestHash: varchar({ length: 64 }).notNull(),
  },
  (t) => [index('stock_documents_shop').on(t.shopId, t.createdAt)],
);

export const stockDocumentLines = pgTable(
  'stock_document_lines',
  {
    id: uuid().primaryKey().defaultRandom(),
    documentId: uuid().notNull().references(() => stockDocuments.id),
    lineNo: integer().notNull(),
    variantId: uuid().notNull(),
    quantity: bigint({ mode: 'number' }).notNull(), // in, out, loss: how much. stocktake: what was counted
    unitCost: bigint({ mode: 'number' }), // stock-in: what one unit cost
    batchNo: varchar({ length: 40 }),
    expiry: date(),
    // stocktake, filled at submit: what the books said, and the correction made
    systemQuantity: bigint({ mode: 'number' }),
    difference: bigint({ mode: 'number' }),
  },
  (t) => [index('stock_document_lines_document').on(t.documentId)],
);

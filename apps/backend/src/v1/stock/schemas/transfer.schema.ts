import { bigint, index, integer, jsonb, pgTable, timestamp, unique, uuid, varchar } from 'drizzle-orm/pg-core';
import { employees } from '../../organization/employee/schemas/employee.schema.js';
import { shops } from '../../organization/shop/schemas/shop.schema.js';

// Goods sent from one shop of an owner to another (WS-061, AC-29).
//
// One row for the whole journey, not a document in each shop: the goods are the same goods, and
// "in transit" is a fact about the row, not about either shop. Three states:
//   in_transit  sent: the stock has left the sending shop and is nowhere yet
//   received    the other shop said what arrived; that much entered its stock
//   cancelled   taken back by the sender before anybody received it; the stock is the sender's again
// Its id comes from whoever writes it, so sending it twice sends it once. Its number, TR-000001,
// is counted per group: both shops speak of the same paper.
export const TRANSFER_STATES = ['in_transit', 'received', 'cancelled'] as const;
export type TransferState = (typeof TRANSFER_STATES)[number];
// Which dated goods a line took with it, so they arrive with their batch and expiry (WS-061).
export interface CarriedBatch { batchNo: string | null; expiry: string | null; quantity: number }

export const stockTransfers = pgTable(
  'stock_transfers',
  {
    id: uuid().primaryKey(),
    groupId: uuid().notNull(),
    fromShopId: uuid().notNull().references(() => shops.id),
    toShopId: uuid().notNull().references(() => shops.id),
    serial: integer().notNull(),
    number: varchar({ length: 16 }).notNull(),
    status: varchar({ length: 10 }).$type<TransferState>().notNull().default('in_transit'),
    note: varchar({ length: 200 }),
    lines: integer().notNull(),
    // Money at the SENDING shop's moving average cost when the goods left. The receiving shop
    // takes them in at that cost; nothing is valued again on the way.
    value: bigint({ mode: 'number' }).notNull(), // what was sent
    receivedValue: bigint({ mode: 'number' }).notNull().default(0), // what arrived
    differenceValue: bigint({ mode: 'number' }).notNull().default(0), // sent and not arrived: lost on the way
    sentBy: uuid().references(() => employees.id),
    sentAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    receivedBy: uuid().references(() => employees.id),
    receivedAt: timestamp({ withTimezone: true }),
    receiveNote: varchar({ length: 200 }),
    cancelledAt: timestamp({ withTimezone: true }),
    requestHash: varchar({ length: 64 }).notNull(),
  },
  (t) => [unique('stock_transfers_group_serial').on(t.groupId, t.serial), index('stock_transfers_from').on(t.fromShopId, t.sentAt), index('stock_transfers_to').on(t.toShopId, t.sentAt)],
);

export const stockTransferLines = pgTable(
  'stock_transfer_lines',
  {
    id: uuid().primaryKey().defaultRandom(),
    transferId: uuid().notNull().references(() => stockTransfers.id),
    lineNo: integer().notNull(),
    // The same thing has a row in each shop's catalogue (chapter 38): the sender's and the receiver's.
    fromVariantId: uuid().notNull(),
    toVariantId: uuid().notNull(),
    quantity: bigint({ mode: 'number' }).notNull(), // sent, thousandths
    unitCost: bigint({ mode: 'number' }).notNull(), // the sender's average cost of one unit when it left
    batches: jsonb().$type<CarriedBatch[]>().notNull().default([]),
    received: bigint({ mode: 'number' }), // empty until the other shop has said
    difference: bigint({ mode: 'number' }), // sent - received
  },
  (t) => [index('stock_transfer_lines_transfer').on(t.transferId)],
);
export type StockTransfer = typeof stockTransfers.$inferSelect;
export type StockTransferLine = typeof stockTransferLines.$inferSelect;

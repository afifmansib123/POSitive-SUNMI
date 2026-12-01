import { sql } from 'drizzle-orm';
import { bigint, index, integer, pgTable, timestamp, unique, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { baseColumns } from '../../../db/columns.js';
import { variants } from '../../catalogue/product/schemas/product.schema.js';
import { employees } from '../../organization/employee/schemas/employee.schema.js';
import { shops } from '../../organization/shop/schemas/shop.schema.js';

// Who the shop buys from (WS-055). Deleted means hidden from the lists; orders keep the name.
export const suppliers = pgTable(
  'suppliers',
  {
    ...baseColumns,
    shopId: uuid().notNull().references(() => shops.id),
    name: varchar({ length: 120 }).notNull(),
    phone: varchar({ length: 20 }),
    address: varchar({ length: 300 }),
    note: varchar({ length: 300 }),
    deletedAt: timestamp({ withTimezone: true }),
  },
  (t) => [uniqueIndex('suppliers_shop_name').on(t.shopId, sql`lower(${t.name})`).where(sql`${t.deletedAt} is null`)],
);

// An order to a supplier (WS-056). It moves no stock: it says what is expected, at what cost.
//   draft      being written; can be changed and deleted
//   sent       given to the supplier; goods can be received against it
//   received   every line has arrived in full
//   cancelled  nothing more will come
// Stock arrives by a receipt (below), and only by one.
export const PURCHASE_ORDER_STATES = ['draft', 'sent', 'received', 'cancelled'] as const;
export const purchaseOrders = pgTable(
  'purchase_orders',
  {
    ...baseColumns,
    shopId: uuid().notNull().references(() => shops.id),
    supplierId: uuid().notNull().references(() => suppliers.id),
    // PO-000001, counted per shop. The number is the shop's own; nothing checks it elsewhere.
    serial: integer().notNull(),
    number: varchar({ length: 16 }).notNull(),
    status: varchar({ length: 10 }).$type<(typeof PURCHASE_ORDER_STATES)[number]>().notNull().default('draft'),
    note: varchar({ length: 300 }),
    sentAt: timestamp({ withTimezone: true }),
    createdBy: uuid().references(() => employees.id),
  },
  (t) => [unique('purchase_orders_shop_serial').on(t.shopId, t.serial), index('purchase_orders_shop').on(t.shopId, t.createdAt)],
);

export const purchaseOrderLines = pgTable(
  'purchase_order_lines',
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: uuid().notNull().references(() => shops.id),
    orderId: uuid().notNull().references(() => purchaseOrders.id),
    lineNo: integer().notNull(),
    variantId: uuid().notNull().references(() => variants.id),
    quantity: bigint({ mode: 'number' }).notNull(), // ordered, thousandths
    unitCost: bigint({ mode: 'number' }).notNull(), // expected, poisha for one unit
    received: bigint({ mode: 'number' }).notNull().default(0), // arrived so far, thousandths
  },
  (t) => [index('purchase_order_lines_order').on(t.orderId)],
);

// Goods that arrived against an order (WS-057). The receipt IS a stock-in document (chapter 8):
// its id is that document's id, and the stock, the cost and the batches are there. This row
// only says which order the stock-in belongs to.
export const purchaseReceipts = pgTable(
  'purchase_receipts',
  {
    id: uuid().primaryKey(), // = stock_documents.id
    shopId: uuid().notNull().references(() => shops.id),
    orderId: uuid().notNull().references(() => purchaseOrders.id),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('purchase_receipts_order').on(t.orderId)],
);

import { sql } from 'drizzle-orm';
import { bigint, index, integer, pgTable, timestamp, unique, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { baseColumns } from '../../../db/columns.js';
import { products, variants } from '../../catalogue/product/schemas/product.schema.js';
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

// Which supplier a product is bought from (WS-015; its brand and the supplier's item code are
// on the product since chapter 3). Beside the catalogue, not in it: no terminal has a use for
// it, so it is not on the row the feed copies and setting it raises no revision.
export const productSuppliers = pgTable(
  'product_suppliers',
  {
    productId: uuid().primaryKey().references(() => products.id),
    shopId: uuid().notNull().references(() => shops.id),
    supplierId: uuid().notNull().references(() => suppliers.id),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('product_suppliers_supplier').on(t.supplierId)],
);

// Goods sent back to a supplier (WS-058). The return IS a stock-out document (chapter 8): its
// id is that document's id, and what left, at what value, is there. This row says to whom it
// went, under which number, and what the supplier owes for it.
export const supplierReturns = pgTable(
  'supplier_returns',
  {
    id: uuid().primaryKey(), // = stock_documents.id
    shopId: uuid().notNull().references(() => shops.id),
    supplierId: uuid().notNull().references(() => suppliers.id),
    serial: integer().notNull(),
    number: varchar({ length: 16 }).notNull(), // SR-000001, counted per shop
    receiptId: uuid().references(() => purchaseReceipts.id), // the delivery the goods came with, when someone says so
    amount: bigint({ mode: 'number' }).notNull(), // poisha: the goods at the moving average cost they left at
    note: varchar({ length: 150 }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid().references(() => employees.id),
  },
  (t) => [unique('supplier_returns_shop_serial').on(t.shopId, t.serial), index('supplier_returns_shop').on(t.shopId, t.createdAt)],
);

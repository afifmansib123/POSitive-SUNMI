import { bigint, boolean, index, integer, jsonb, pgTable, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import { accounts } from '../../identity/auth/schemas/account.schema.js';
import { shops } from '../../organization/shop/schemas/shop.schema.js';

// One push of the owner's product list into one shop (HQ-010, HQ-012: "pushed to each shop as a
// tracked task"). This row IS the task: it is written when the push starts, counted up while it
// works, and says at the end what it made, linked, changed, left alone and could not do.
// Its id comes from the page that started it, so starting the same push twice starts it once.
export interface PushFault { name: string; problem: 'barcode_elsewhere' | 'short_code_taken' | 'two_products' | 'name_taken'; detail?: string }
export const cataloguePushes = pgTable(
  'catalogue_pushes',
  {
    id: uuid().primaryKey(),
    groupId: uuid().notNull(),
    sourceShopId: uuid().notNull().references(() => shops.id), // the shop that keeps the list
    targetShopId: uuid().notNull().references(() => shops.id), // the shop it is written into
    prices: boolean().notNull(), // were prices pushed too, or only what the products are
    status: varchar({ length: 8 }).notNull().default('running'), // running | done | failed
    sourceRev: bigint({ mode: 'number' }).notNull(), // the list's revision when it was read
    products: integer().notNull().default(0), // how many the list holds
    handled: integer().notNull().default(0), // how many of them this push has got to
    created: integer().notNull().default(0), // made new in the shop
    linked: integer().notNull().default(0), // the shop had it already (same barcode): now tied to the list
    updated: integer().notNull().default(0), // tied before, and brought to what the list says
    unchanged: integer().notNull().default(0),
    retired: integer().notNull().default(0), // gone from the list: taken off sale in the shop
    failed: integer().notNull().default(0), // not written at all
    categories: integer().notNull().default(0), // categories, units and VAT items made or changed
    faultCount: integer().notNull().default(0),
    faults: jsonb().$type<PushFault[]>().notNull().default([]), // the first 200
    error: varchar({ length: 300 }), // why it failed, when it did
    createdBy: uuid().references(() => accounts.id),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index('catalogue_pushes_target').on(t.targetShopId, t.createdAt), index('catalogue_pushes_group').on(t.groupId, t.createdAt)],
);
export type CataloguePush = typeof cataloguePushes.$inferSelect;

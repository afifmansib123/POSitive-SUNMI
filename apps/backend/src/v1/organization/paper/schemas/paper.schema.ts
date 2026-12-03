import type { StationRules } from '@positive/documents';
import { boolean, index, integer, jsonb, pgTable, unique, uuid, varchar } from 'drizzle-orm/pg-core';
import { baseColumns } from '../../../../db/columns.js';
import { shops } from '../../shop/schemas/shop.schema.js';

// Chapter 29: what a shop's paper looks like, where it prints, and the shop's pictures.
// None of it is catalogue: nothing here changes what is sold or at what price, so it has no
// revision and its own small feed (GET /paper/current).

// A picture of the shop's. The row says what it is; the bytes are in the picture store
// (picture-store.ts) under `storageKey`. A picture is never changed: a new one is a new row.
export const pictures = pgTable(
  'pictures',
  {
    ...baseColumns,
    shopId: uuid().notNull().references(() => shops.id),
    use: varchar({ length: 20 }).notNull(), // logo | receipt | display_idle | display_payment
    name: varchar({ length: 120 }).notNull(), // what the file was called, for the person looking at the list
    contentType: varchar({ length: 20 }).notNull(), // image/png | image/jpeg, read from the bytes
    bytes: integer().notNull(),
    width: integer().notNull(),
    height: integer().notNull(),
    sortOrder: integer().notNull().default(0), // the order the customer's display shows them in
    storageKey: varchar({ length: 200 }).notNull(),
  },
  (t) => [index('pictures_shop').on(t.shopId, t.use, t.sortOrder)],
);
export type Picture = typeof pictures.$inferSelect;

// The shop's own copy of a document's template for one paper width. No row: the system's.
export const receiptTemplates = pgTable(
  'receipt_templates',
  {
    ...baseColumns,
    shopId: uuid().notNull().references(() => shops.id),
    document: varchar({ length: 20 }).notNull(), // sale | credit_note | shift
    paper: integer().notNull(), // 58 | 80
    logo: boolean().notNull(),
    header: varchar({ length: 300 }),
    footer: varchar({ length: 300 }),
    hidden: jsonb().$type<string[]>().notNull(),
    footPictureId: uuid().references(() => pictures.id),
    footQr: varchar({ length: 300 }),
  },
  (t) => [unique('receipt_templates_one').on(t.shopId, t.document, t.paper)],
);

// A station: which of the till's documents print by themselves, and in how many copies.
// A terminal belongs to one (terminals.station_id) or to none.
export const receiptStations = pgTable(
  'receipt_stations',
  {
    ...baseColumns,
    shopId: uuid().notNull().references(() => shops.id),
    name: varchar({ length: 60 }).notNull(),
    rules: jsonb().$type<StationRules>().notNull(),
  },
  (t) => [unique('receipt_stations_shop_name').on(t.shopId, t.name)],
);

import { integer, pgTable, timestamp, unique, uuid, varchar } from 'drizzle-orm/pg-core';
import { baseColumns } from '../../../../db/columns.js';
import { shops } from '../../shop/schemas/shop.schema.js';

export const terminals = pgTable(
  'terminals',
  {
    ...baseColumns,
    shopId: uuid().notNull().references(() => shops.id),
    // The Sunmi serial number. One device belongs to one shop.
    serial: varchar({ length: 40 }).notNull().unique(),
    // Short code inside the shop, printed in invoice numbers: T1, T2, ...
    code: varchar({ length: 4 }).notNull(),
    name: varchar({ length: 60 }).notNull(),
    deviceType: varchar({ length: 12 }).notNull(), // counter | handheld
    appVersion: varchar({ length: 20 }),
    // Wrong PINs are counted per terminal, because a PIN alone says who the employee is.
    pinFailCount: integer().notNull().default(0),
    pinLockedUntil: timestamp({ withTimezone: true }),
  },
  (t) => [unique('terminals_shop_code').on(t.shopId, t.code)],
);

export type Terminal = typeof terminals.$inferSelect;

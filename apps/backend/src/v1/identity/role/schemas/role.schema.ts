import { bigint, boolean, integer, jsonb, pgTable, unique, uuid, varchar } from 'drizzle-orm/pg-core';
import { baseColumns } from '../../../../db/columns.js';
import { shops } from '../../../organization/shop/schemas/shop.schema.js';

export const roles = pgTable(
  'roles',
  {
    ...baseColumns,
    shopId: uuid().notNull().references(() => shops.id),
    key: varchar({ length: 32 }).notNull(), // shop_manager | cashier | floor_staff | stock_keeper | custom_xxx
    name: varchar({ length: 60 }).notNull(),
    isSystem: boolean().notNull().default(false),
    permissions: jsonb().$type<string[]>().notNull().default([]),
    // The four discount limits. null = no limit. Percent is a whole number 0-100.
    // Amounts are in minor units (poisha), like all money in the system.
    itemDiscountPercent: integer(),
    itemDiscountAmount: bigint({ mode: 'number' }),
    orderDiscountPercent: integer(),
    orderDiscountAmount: bigint({ mode: 'number' }),
  },
  (t) => [unique('roles_shop_key').on(t.shopId, t.key)],
);

export type Role = typeof roles.$inferSelect;

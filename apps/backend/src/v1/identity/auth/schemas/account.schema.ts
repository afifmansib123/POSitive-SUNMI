import { boolean, pgTable, primaryKey, uuid, varchar } from 'drizzle-orm/pg-core';
import { baseColumns } from '../../../../db/columns.js';
import { shops } from '../../../organization/shop/schemas/shop.schema.js';

// A sign-in identity (phone or e-mail with password). Not the same as an employee:
// an owner has one account for two shops; a cashier may have no account at all, only a PIN.
export const accounts = pgTable('accounts', {
  ...baseColumns,
  name: varchar({ length: 120 }).notNull(),
  phone: varchar({ length: 20 }).unique(),
  email: varchar({ length: 160 }).unique(),
  passwordHash: varchar({ length: 200 }).notNull(),
});

// Which shops an account may enter.
export const accountShops = pgTable(
  'account_shops',
  {
    accountId: uuid().notNull().references(() => accounts.id),
    shopId: uuid().notNull().references(() => shops.id),
    isOwner: boolean().notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.shopId] })],
);

export type Account = typeof accounts.$inferSelect;

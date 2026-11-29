import { pgTable, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import { employees } from '../../../organization/employee/schemas/employee.schema.js';
import { shops } from '../../../organization/shop/schemas/shop.schema.js';

// A manager typed their PIN to allow ONE action (a refund, a void, a price change...).
export const pinAuthorisations = pgTable('pin_authorisations', {
  id: uuid().primaryKey().defaultRandom(),
  shopId: uuid().notNull().references(() => shops.id),
  authorisedBy: uuid().notNull().references(() => employees.id),
  permission: varchar({ length: 60 }).notNull(),
  expiresAt: timestamp({ withTimezone: true }).notNull(),
  usedAt: timestamp({ withTimezone: true }),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

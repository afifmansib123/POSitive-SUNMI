import { pgTable, primaryKey, unique, uuid, varchar } from 'drizzle-orm/pg-core';
import { baseColumns } from '../../../../db/columns.js';
import { accounts } from '../../../identity/auth/schemas/account.schema.js';
import { roles } from '../../../identity/role/schemas/role.schema.js';
import { shops } from '../../shop/schemas/shop.schema.js';

export const employees = pgTable(
  'employees',
  {
    ...baseColumns,
    shopId: uuid().notNull().references(() => shops.id),
    // Set when the employee can also sign in to the back office. Fixed once created.
    accountId: uuid().references(() => accounts.id),
    // 5 characters, counted per shop. 00001 is the manager.
    staffNo: varchar({ length: 5 }).notNull(),
    name: varchar({ length: 120 }).notNull(),
    // The PIN is never stored. This is HMAC(pepper, shopId:pin): the same PIN always gives
    // the same value, so the database can keep PINs unique in a shop and find the employee by PIN.
    pinHmac: varchar({ length: 64 }).notNull(),
    // The same PIN proven a second way, for terminals with no connection: a random salt and
    // PBKDF2(pin, salt), both hex (password.ts, pinOffline). Null for a PIN set before chapter 17:
    // that employee cannot sign in offline until the PIN is set again.
    pinSalt: varchar({ length: 32 }),
    pinVerifier: varchar({ length: 64 }),
    status: varchar({ length: 12 }).notNull().default('enabled'), // inactive | enabled | disabled
  },
  (t) => [unique('employees_shop_staff_no').on(t.shopId, t.staffNo), unique('employees_shop_pin').on(t.shopId, t.pinHmac)],
);

export const employeeRoles = pgTable(
  'employee_roles',
  {
    employeeId: uuid().notNull().references(() => employees.id, { onDelete: 'cascade' }),
    roleId: uuid().notNull().references(() => roles.id),
  },
  (t) => [primaryKey({ columns: [t.employeeId, t.roleId] })],
);

export type Employee = typeof employees.$inferSelect;

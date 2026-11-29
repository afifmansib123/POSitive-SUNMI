import { bigint, boolean, index, pgTable, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { baseColumns } from '../../../../db/columns.js';
import { employees } from '../../../organization/employee/schemas/employee.schema.js';
import { shops } from '../../../organization/shop/schemas/shop.schema.js';
import { terminals } from '../../../organization/terminal/schemas/terminal.schema.js';

// A shift is one person's turn at one cash drawer: opened with a float, closed with a count.
//
// Its id is made up by the TERMINAL, not by the database. A shift can be opened with no
// connection; the terminal already needs the id to put on its sales, and sends the shift later.
// Sending it twice finds the same id and changes nothing.
export const shifts = pgTable(
  'shifts',
  {
    ...baseColumns,
    shopId: uuid().notNull().references(() => shops.id),
    terminalId: uuid().notNull().references(() => terminals.id),
    openedBy: uuid().references(() => employees.id),
    openedAt: timestamp({ withTimezone: true }).notNull(), // the terminal's clock
    openingFloat: bigint({ mode: 'number' }).notNull(), // cash in the drawer at the start, poisha
    closedBy: uuid().references(() => employees.id),
    closedAt: timestamp({ withTimezone: true }),
    countedCash: bigint({ mode: 'number' }), // what the cashier counted at the end
    closeNote: varchar({ length: 200 }),
    // true: it happened while the terminal had no connection and was uploaded afterwards.
    offline: boolean().notNull().default(false),
  },
  (t) => [
    // The database itself refuses a second open shift on one terminal.
    uniqueIndex('shifts_one_open').on(t.terminalId).where(sql`${t.closedAt} is null`),
    index('shifts_shop_opened').on(t.shopId, t.openedAt),
  ],
);

// Cash that enters or leaves the drawer without a sale, and every time the drawer is opened by hand.
export const shiftCashMovements = pgTable(
  'shift_cash_movements',
  {
    id: uuid().primaryKey(), // from the terminal, like the shift's
    shopId: uuid().notNull().references(() => shops.id),
    shiftId: uuid().notNull().references(() => shifts.id),
    type: varchar({ length: 8 }).notNull(), // in | out | drawer (opened, nothing moved)
    amount: bigint({ mode: 'number' }).notNull(),
    reason: varchar({ length: 200 }).notNull(),
    employeeId: uuid().references(() => employees.id),
    at: timestamp({ withTimezone: true }).notNull(),
    offline: boolean().notNull().default(false),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('shift_cash_movements_shift').on(t.shiftId)],
);

export type Shift = typeof shifts.$inferSelect;

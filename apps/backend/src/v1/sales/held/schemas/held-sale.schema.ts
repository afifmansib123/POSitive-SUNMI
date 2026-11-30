import { sql } from 'drizzle-orm';
import { bigint, index, integer, jsonb, pgTable, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import { employees } from '../../../organization/employee/schemas/employee.schema.js';
import { shops } from '../../../organization/shop/schemas/shop.schema.js';
import { terminals } from '../../../organization/terminal/schemas/terminal.schema.js';

// A sale that was parked: the customer went back for something, the next one is served
// meanwhile (POS-059).
//
// It is NOT a sale. It has no invoice number, moves no stock, carries no VAT and appears in no
// report. It is a basket with a name, kept where the shop's other terminal can see it. What it
// holds is what the cashier put in (items, quantities, discounts), not prices: whoever brings
// it back prices it again, with the prices of that moment.
//
// Its id comes from the terminal, like a sale's: a basket can be parked with no connection.
// "The first terminal to retrieve it takes it": taken_at is set once, by one update that only
// matches a row not yet taken. The database decides the race, not the code around it.
export const heldSales = pgTable(
  'held_sales',
  {
    id: uuid().primaryKey(),
    shopId: uuid().notNull().references(() => shops.id),
    terminalId: uuid().notNull().references(() => terminals.id), // where it was parked
    heldBy: uuid().references(() => employees.id),
    name: varchar({ length: 60 }).notNull(), // what the cashier called it: "blue shirt", "Mr Karim"
    basket: jsonb().notNull(),
    lines: integer().notNull(),
    total: bigint({ mode: 'number' }).notNull(), // as priced when it was parked: for the list only
    heldAt: timestamp({ withTimezone: true }).notNull(), // the terminal's clock
    takenByTerminalId: uuid().references(() => terminals.id),
    takenBy: uuid().references(() => employees.id),
    takenAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('held_sales_waiting').on(t.shopId, t.heldAt).where(sql`${t.takenAt} is null`)],
);

export type HeldSale = typeof heldSales.$inferSelect;

import { boolean, index, integer, pgTable, text, timestamp, unique, uuid, varchar } from 'drizzle-orm/pg-core';
import { baseColumns } from '../../../../db/columns.js';
import { accounts } from '../../../identity/auth/schemas/account.schema.js';
import { receiptStations } from '../../paper/schemas/paper.schema.js';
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
    // The receipt station this terminal prints by (chapter 29). None: the system's rules.
    stationId: uuid().references(() => receiptStations.id),
    // What the terminal last said about itself (chapter 41, REL-03 and REL-09): the app it
    // runs, when it was last heard, how many documents it still holds and since when. Written
    // by the terminal's own hello, which does not raise `version`: nobody edited anything.
    appVersion: varchar({ length: 20 }),
    lastSeenAt: timestamp({ withTimezone: true }),
    waiting: integer().notNull().default(0),
    waitingSince: timestamp({ withTimezone: true }),
    // The terminal's own sign-in (chapter 41). A manager activates the device once; it then
    // holds a token that names this row and this number. Raising the number signs it out.
    // The token belongs to an account made for the device alone, which can enter this one
    // shop, owns nothing and has no way to sign in.
    activatedAt: timestamp({ withTimezone: true }),
    tokenVersion: integer().notNull().default(0),
    deviceAccountId: uuid().references(() => accounts.id),
    // Wrong PINs are counted per terminal, because a PIN alone says who the employee is.
    pinFailCount: integer().notNull().default(0),
    pinLockedUntil: timestamp({ withTimezone: true }),
  },
  (t) => [unique('terminals_shop_code').on(t.shopId, t.code)],
);

export type Terminal = typeof terminals.$inferSelect;

// Errors the app caught on a terminal, sent with its next hello (REL-09: "crash and error
// reports per terminal and version"). The id is made on the terminal: sent twice, stored once.
export const terminalErrors = pgTable(
  'terminal_errors',
  {
    id: uuid().primaryKey(),
    shopId: uuid().notNull().references(() => shops.id),
    terminalId: uuid().notNull().references(() => terminals.id),
    appVersion: varchar({ length: 20 }),
    at: timestamp({ withTimezone: true }).notNull(),
    fatal: boolean().notNull().default(false),
    message: varchar({ length: 500 }).notNull(),
    stack: text(),
    receivedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('terminal_errors_terminal').on(t.terminalId, t.at)],
);

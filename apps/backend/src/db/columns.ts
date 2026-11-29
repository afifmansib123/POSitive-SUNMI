import { integer, timestamp, uuid } from 'drizzle-orm/pg-core';

// Columns every table gets.
// version: raised by 1 on every edit; an edit that carries an old version is rejected,
// so two people cannot overwrite each other.
export const baseColumns = {
  id: uuid().primaryKey().defaultRandom(),
  version: integer().notNull().default(1),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
};

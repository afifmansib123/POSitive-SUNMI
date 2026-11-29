import { integer, jsonb, pgTable, primaryKey, timestamp, varchar } from 'drizzle-orm/pg-core';

export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    // Who sent it (shop id, or account id outside a shop) + the key the client made up.
    scope: varchar({ length: 40 }).notNull(),
    key: varchar({ length: 80 }).notNull(),
    // Fingerprint of method + path + body, to catch a key reused for something else.
    requestHash: varchar({ length: 64 }).notNull(),
    status: varchar({ length: 12 }).notNull(), // in_progress | done
    responseStatus: integer(),
    responseBody: jsonb(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.scope, t.key] })],
);

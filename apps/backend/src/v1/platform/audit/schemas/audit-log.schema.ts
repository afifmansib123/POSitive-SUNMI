import { index, jsonb, pgTable, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';

// Who did what, to what, from which device. Rows are only ever added.
export const auditLog = pgTable(
  'audit_log',
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: uuid(),
    accountId: uuid(),
    employeeId: uuid(),
    terminalId: uuid(),
    action: varchar({ length: 60 }).notNull(), // e.g. employee.disable
    entity: varchar({ length: 40 }).notNull(), // e.g. employee
    entityId: varchar({ length: 60 }),
    before: jsonb(),
    after: jsonb(),
    at: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.shopId, t.at)],
);

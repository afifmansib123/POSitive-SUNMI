import { bigint, date, integer, jsonb, pgTable, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { employees } from '../../../organization/employee/schemas/employee.schema.js';
import { shops } from '../../../organization/shop/schemas/shop.schema.js';
import { paymentMethods } from '../../method/schemas/payment-method.schema.js';

export interface ReconciliationDifference {
  // not_at_provider   we recorded a payment the provider does not list
  // not_at_pos        the provider lists a payment we have no record of
  // amount_differs    both have it, for different amounts
  // fee_differs       the provider charged another fee than the contract rate predicted
  // duplicate         the same reference twice, on either side
  // paid_without_sale the customer paid a code and no sale was completed
  type: 'not_at_provider' | 'not_at_pos' | 'amount_differs' | 'fee_differs' | 'duplicate' | 'paid_without_sale';
  reference: string;
  invoiceNo?: string;
  pos?: number;
  provider?: number;
}

// One method, one day, compared with the provider's records. Uploading again for the same
// method and day replaces the earlier comparison.
export const reconciliations = pgTable(
  'reconciliations',
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: uuid().notNull().references(() => shops.id),
    methodId: uuid().notNull().references(() => paymentMethods.id),
    day: date().notNull(), // a calendar day in Dhaka
    source: varchar({ length: 10 }).notNull(), // file | provider
    createdBy: uuid().references(() => employees.id),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    posPayments: integer().notNull(),
    providerRecords: integer().notNull(),
    matched: integer().notNull(),
    posGross: bigint({ mode: 'number' }).notNull(),
    providerGross: bigint({ mode: 'number' }).notNull(),
    expectedFee: bigint({ mode: 'number' }).notNull(),
    actualFee: bigint({ mode: 'number' }).notNull(),
    differences: jsonb().$type<ReconciliationDifference[]>().notNull(),
  },
  (t) => [uniqueIndex('reconciliations_shop_method_day').on(t.shopId, t.methodId, t.day)],
);

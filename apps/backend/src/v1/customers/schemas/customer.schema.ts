import { bigint, index, pgTable, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { baseColumns } from '../../../db/columns.js';
import { shops } from '../../organization/shop/schemas/shop.schema.js';

// A customer the shop knows by name and phone (POS-150, WS-070).
//
// phone          eleven digits, 01712345678 (normalisePhone). One customer per phone.
// code           what a customer card carries: C0000123, numbered by the shop.
// creditBalance  the store credit this customer holds, in poisha. It is never written alone:
//                every change is one UPDATE here and one row in store_credit_entries, in the
//                same transaction (StoreCreditService.change). So the balance is always the
//                sum of the entries, and reading it costs nothing.
// groupId        whose customer this is: the group of the owner's shops (shops.group_id,
//                chapter 37). One customer record serves both shops (POS-154): the phone and
//                the code are unique in the group, and the balance is one balance.
// shopId         the shop that wrote the customer down. Nothing is decided by it any more.
export const customers = pgTable(
  'customers',
  {
    ...baseColumns,
    // The default is for the migration only, as on shops: every insert names the group.
    groupId: uuid().notNull().default(sql`gen_random_uuid()`),
    shopId: uuid().notNull().references(() => shops.id),
    code: varchar({ length: 12 }).notNull(),
    name: varchar({ length: 120 }).notNull(),
    phone: varchar({ length: 11 }).notNull(),
    note: varchar({ length: 300 }),
    creditBalance: bigint({ mode: 'number' }).notNull().default(0),
    deletedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    uniqueIndex('customers_group_phone').on(t.groupId, t.phone).where(sql`${t.deletedAt} is null`),
    uniqueIndex('customers_group_code').on(t.groupId, t.code),
    index('customers_group_name').on(t.groupId, sql`lower(${t.name})`),
  ],
);

// The store credit ledger (WS-081): every issue and every use, never changed afterwards.
//   refund      credit given instead of money, by a credit note        amount > 0, refundId
//   sale        credit spent as a payment of a sale                    amount < 0, saleId
//   adjustment  a manager put it right by hand, with a reason          either sign, reason
// Credit is never sold: there is no entry type for buying it.
export const STORE_CREDIT_TYPES = ['refund', 'sale', 'adjustment'] as const;
export const storeCreditEntries = pgTable(
  'store_credit_entries',
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: uuid().notNull().references(() => shops.id), // the shop where it happened
    customerId: uuid().notNull().references(() => customers.id),
    type: varchar({ length: 12 }).$type<(typeof STORE_CREDIT_TYPES)[number]>().notNull(),
    amount: bigint({ mode: 'number' }).notNull(), // + issued, - used
    balanceAfter: bigint({ mode: 'number' }).notNull(), // what the UPDATE on the customer gave back
    saleId: uuid(),
    refundId: uuid(),
    employeeId: uuid(), // who was at the till; for an adjustment in the back office, who was signed in there
    accountId: uuid(), // an adjustment by an owner, who is no employee
    reason: varchar({ length: 200 }),
    at: timestamp({ withTimezone: true }).notNull(), // when it happened (the terminal's clock for a sale or refund)
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('store_credit_customer').on(t.customerId, t.createdAt),
    index('store_credit_shop_at').on(t.shopId, t.at),
    // A sale or a refund moves a customer's credit once. A repeat of the document cannot do it again.
    uniqueIndex('store_credit_sale').on(t.saleId).where(sql`${t.saleId} is not null`),
    uniqueIndex('store_credit_refund').on(t.refundId).where(sql`${t.refundId} is not null`),
  ],
);

export type Customer = typeof customers.$inferSelect;
export type StoreCreditEntry = typeof storeCreditEntries.$inferSelect;

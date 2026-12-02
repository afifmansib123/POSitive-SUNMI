import { bigint, boolean, index, integer, pgTable, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { baseColumns } from '../../../../db/columns.js';
import { shops } from '../../../organization/shop/schemas/shop.schema.js';

// The TYPE of a method decides what a payment by it must carry and what stands behind it.
//   cash             tendered and change; counted in the drawer
//   record           the cashier writes down that it happened: bank transfer, the printed Bangla QR
//   card_manual      keyed on the bank's own card terminal; approval code and last four digits typed in
//   qr_dynamic       a QR code for the exact amount, from the payment provider
//   card_integrated  the amount is sent to the card terminal through the acquirer
//   store_credit     the customer's own credit, held by the backend (chapter 35). No money moves.
// The first three work with no connection. The provider's two need the provider; store credit
// needs the backend, because only the backend knows the balance.
export const METHOD_TYPES = ['cash', 'record', 'card_manual', 'qr_dynamic', 'card_integrated', 'store_credit'] as const;
export type MethodType = (typeof METHOD_TYPES)[number];
export const PROVIDER_TYPES: readonly MethodType[] = ['qr_dynamic', 'card_integrated'];

// A way of paying that this shop accepts. A shop names its own: "bKash (printed QR)", "City Bank card".
// It travels to the terminals in the catalogue feed, so it has rev and deletedAt.
export const paymentMethods = pgTable(
  'payment_methods',
  {
    ...baseColumns,
    shopId: uuid().notNull().references(() => shops.id),
    type: varchar({ length: 16 }).$type<MethodType>().notNull(),
    name: varchar({ length: 60 }).notNull(),
    nameBn: varchar({ length: 60 }),
    enabled: boolean().notNull().default(true),
    sortOrder: integer().notNull().default(0), // the order of the buttons on the payment screen
    // The provider's fee in basis points (150 = 1.5%), from the shop's contract. There is no
    // built-in default: whoever adds a method must enter it, and 0 is a normal value.
    feeRate: integer().notNull(),
    // Does the provider give its fee back when a payment is refunded? (Used by refunds, chapter 7.)
    feeReturnedOnRefund: boolean().notNull().default(false),
    requiresReference: boolean().notNull().default(false), // record methods: must the cashier type a reference?
    isSystem: boolean().notNull().default(false), // cash
    rev: bigint({ mode: 'number' }).notNull(),
    deletedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    uniqueIndex('payment_methods_shop_name').on(t.shopId, sql`lower(${t.name})`).where(sql`${t.deletedAt} is null`),
    index('payment_methods_shop_rev').on(t.shopId, t.rev, t.id),
    // A shop has one store credit method or none.
    uniqueIndex('payment_methods_store_credit').on(t.shopId).where(sql`${t.type} = 'store_credit' and ${t.deletedAt} is null`),
  ],
);

export type PaymentMethod = typeof paymentMethods.$inferSelect;

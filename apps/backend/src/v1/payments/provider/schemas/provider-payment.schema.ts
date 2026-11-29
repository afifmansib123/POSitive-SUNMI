import { bigint, index, pgTable, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import { employees } from '../../../organization/employee/schemas/employee.schema.js';
import { shops } from '../../../organization/shop/schemas/shop.schema.js';
import { terminals } from '../../../organization/terminal/schemas/terminal.schema.js';
import { paymentMethods } from '../../method/schemas/payment-method.schema.js';

// Our record of one payment we asked the provider to collect: a QR code shown, a card amount sent.
// It exists BEFORE the sale does: the customer pays first, and only a paid one can settle a sale.
//
// id            from the terminal, like a sale's
// saleId        the sale this payment is for. Only that sale can use it
// status        pending -> paid | cancelled | failed | expired. Only the provider's word moves it
// attachedAt    set when the sale was stored. A paid payment that never gets attached is money
//               received for no sale; reconciliation lists it
export const providerPayments = pgTable(
  'provider_payments',
  {
    id: uuid().primaryKey(),
    shopId: uuid().notNull().references(() => shops.id),
    terminalId: uuid().notNull().references(() => terminals.id),
    methodId: uuid().notNull().references(() => paymentMethods.id),
    employeeId: uuid().references(() => employees.id),
    saleId: uuid().notNull(),
    amount: bigint({ mode: 'number' }).notNull(),
    status: varchar({ length: 12 }).notNull().default('pending'),
    providerRef: varchar({ length: 80 }).notNull(), // the provider's own id for it
    // What the customer's screen shows: for a QR method, the text of the code.
    display: varchar({ length: 600 }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp({ withTimezone: true }),
    paidAt: timestamp({ withTimezone: true }),
    attachedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index('provider_payments_shop_created').on(t.shopId, t.createdAt), index('provider_payments_ref').on(t.providerRef)],
);

export type ProviderPayment = typeof providerPayments.$inferSelect;

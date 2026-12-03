import { bigint, boolean, index, integer, jsonb, pgTable, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type { RefundAmounts } from '@positive/pricing';
import { employees } from '../../../organization/employee/schemas/employee.schema.js';
import { shops } from '../../../organization/shop/schemas/shop.schema.js';
import { terminals } from '../../../organization/terminal/schemas/terminal.schema.js';
import { type SaleApproval, type SaleFlag, saleLines, sales } from '../../sale/schemas/sale.schema.js';
import { shifts } from '../../shift/schemas/shift.schema.js';

// A refund is a document of its own, the credit note. The sale it belongs to is not touched:
// "how much of this sale has come back" is always the sum of its refunds.
//
// Like a sale it is made on the terminal: its id and its number come from there, it may have
// been made offline, and once stored it is never edited.
export const refunds = pgTable(
  'refunds',
  {
    id: uuid().primaryKey(),
    shopId: uuid().notNull().references(() => shops.id),
    terminalId: uuid().notNull().references(() => terminals.id),
    shiftId: uuid().notNull().references(() => shifts.id),
    employeeId: uuid().references(() => employees.id),
    saleId: uuid().notNull().references(() => sales.id),
    // POS-134: the shop that SOLD it, when that is another shop of the same owner. Empty for the
    // ordinary return. The credit note, the money and the stock are this shop's (shopId); the
    // sale stays the other's, and what this shop gave back for it is what the two settle (HQ-023).
    otherShopId: uuid().references(() => shops.id),
    // refund: goods back, money back.  exchange: goods back, the credit goes towards a new sale.
    kind: varchar({ length: 12 }).notNull().default('refund'),

    creditNoteNo: varchar({ length: 34 }).notNull(), // DH01-T1-2627-CN000012
    fiscalYear: varchar({ length: 4 }).notNull(),
    serial: integer().notNull(),
    numberRepeat: boolean().notNull().default(false),

    refundedAt: timestamp({ withTimezone: true }).notNull(), // the terminal's clock
    receivedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    offline: boolean().notNull().default(false),
    reason: varchar({ length: 200 }).notNull(),

    amount: bigint({ mode: 'number' }).notNull(),
    base: bigint({ mode: 'number' }).notNull(),
    sd: bigint({ mode: 'number' }).notNull(),
    vat: bigint({ mode: 'number' }).notNull(),
    total: bigint({ mode: 'number' }).notNull(), // what goes back to the customer

    approvals: jsonb().$type<SaleApproval[]>().notNull().default([]),
    flagged: boolean().notNull().default(false),
    flags: jsonb().$type<SaleFlag[]>().notNull().default([]),
    reviewedBy: uuid().references(() => employees.id),
    reviewedAt: timestamp({ withTimezone: true }),
    reviewNote: varchar({ length: 200 }),
    requestHash: varchar({ length: 64 }).notNull(),
  },
  (t) => [
    uniqueIndex('refunds_shop_number').on(t.shopId, t.creditNoteNo).where(sql`not ${t.numberRepeat}`),
    index('refunds_sequence').on(t.terminalId, t.fiscalYear, t.serial),
    index('refunds_sale').on(t.saleId),
    index('refunds_shift').on(t.shiftId),
    index('refunds_other_shop').on(t.otherShopId, t.refundedAt).where(sql`${t.otherShopId} is not null`),
  ],
);

// One returned line: which line of the sale, how much of it, and every amount given back.
export const refundLines = pgTable(
  'refund_lines',
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: uuid().notNull().references(() => shops.id),
    refundId: uuid().notNull().references(() => refunds.id),
    saleId: uuid().notNull().references(() => sales.id),
    // Empty only when an offline refund named a line the sale does not have.
    saleLineId: uuid().references(() => saleLines.id),
    lineNo: integer().notNull(),
    lineId: varchar({ length: 40 }).notNull(), // the terminal's id of the sale line
    quantity: integer().notNull(), // thousandths returned
    // The goods: back on the shelf, or written off as damaged (stock, chapter 8).
    stock: varchar({ length: 10 }).notNull().default('restock'),
    amounts: jsonb().$type<RefundAmounts>().notNull(), // gross, the three discounts, amount, base, sd, vat, total
    vat: bigint({ mode: 'number' }).notNull(),
    total: bigint({ mode: 'number' }).notNull(),
  },
  (t) => [index('refund_lines_refund').on(t.refundId), index('refund_lines_sale_line').on(t.saleLineId)],
);

// How the money went back. One row per route.
//   cash, record, card_manual   done at the counter
//   qr_dynamic, card_integrated sent to the provider; `status` says whether it got through
//   exchange                    not paid out: a credit towards the new sale of an exchange
export const refundPayments = pgTable(
  'refund_payments',
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: uuid().notNull().references(() => shops.id),
    refundId: uuid().notNull().references(() => refunds.id),
    shiftId: uuid().notNull().references(() => shifts.id),
    methodId: uuid(),
    method: varchar({ length: 20 }).notNull(),
    methodName: varchar({ length: 60 }).notNull(),
    amount: bigint({ mode: 'number' }).notNull(),
    rounding: integer().notNull().default(0), // cash only, as on a sale
    reference: varchar({ length: 80 }),
    originalPaymentId: uuid(), // the payment of the sale this gives back
    // done | pending (the provider did not answer; try again) | failed
    status: varchar({ length: 10 }).notNull().default('done'),
    providerRefundRef: varchar({ length: 100 }),
    attempts: integer().notNull().default(0),
    // PAY-12: the part of the provider's fee expected back, when the method returns its fee on a refund.
    feeReturned: bigint({ mode: 'number' }).notNull().default(0),
    // exchange only: the new sale this credit is for, and when that sale took it.
    exchangeSaleId: uuid(),
    usedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index('refund_payments_refund').on(t.refundId), index('refund_payments_shift').on(t.shiftId, t.method), index('refund_payments_original').on(t.originalPaymentId)],
);

// An invoice number the terminal issued and then did not use: the card was declined after the
// number was taken, the customer walked away. TAX-05: a number is never skipped, so the
// terminal reports it, with a reason, and it stays in the books marked void.
export const voids = pgTable(
  'voids',
  {
    id: uuid().primaryKey(),
    shopId: uuid().notNull().references(() => shops.id),
    terminalId: uuid().notNull().references(() => terminals.id),
    employeeId: uuid().references(() => employees.id),
    invoiceNo: varchar({ length: 32 }).notNull(),
    fiscalYear: varchar({ length: 4 }).notNull(),
    serial: integer().notNull(),
    reason: varchar({ length: 200 }).notNull(),
    total: bigint({ mode: 'number' }).notNull().default(0), // what the abandoned sale would have been
    voidedAt: timestamp({ withTimezone: true }).notNull(),
    receivedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    offline: boolean().notNull().default(false),
    flags: jsonb().$type<SaleFlag[]>().notNull().default([]),
  },
  (t) => [uniqueIndex('voids_shop_invoice').on(t.shopId, t.invoiceNo), index('voids_sequence').on(t.terminalId, t.fiscalYear, t.serial)],
);

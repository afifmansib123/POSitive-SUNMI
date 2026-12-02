import { bigint, boolean, index, integer, jsonb, pgTable, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type { Cart, VatSummary } from '@positive/pricing';
import { customers } from '../../../customers/schemas/customer.schema.js';
import { employees } from '../../../organization/employee/schemas/employee.schema.js';
import { shops } from '../../../organization/shop/schemas/shop.schema.js';
import { terminals } from '../../../organization/terminal/schemas/terminal.schema.js';
import { shifts } from '../../shift/schemas/shift.schema.js';

// Why a sale was flagged for the manager. A flagged sale is stored exactly as it was sold.
export interface SaleFlag {
  code: string; // price_changed, does_not_add_up, invoice_repeat, approval_missing, ...
  lineId?: string;
  detail?: unknown;
}
export interface SaleApproval {
  permission: string;
  authorisationId?: string;
  approvedBy?: string;
}

// A sale, as the terminal sold it.
//
// id            made up by the terminal. It is also what makes sending the sale twice harmless.
// invoiceNo     issued by the terminal: DH01-T2-2627-000123. The backend only checks it.
// the amounts   copied from the terminal's result, never recomputed here. Refunds read them.
// There are no version and no updatedAt columns: an issued invoice is never edited.
export const sales = pgTable(
  'sales',
  {
    id: uuid().primaryKey(),
    shopId: uuid().notNull().references(() => shops.id),
    terminalId: uuid().notNull().references(() => terminals.id),
    shiftId: uuid().notNull().references(() => shifts.id),
    employeeId: uuid().references(() => employees.id), // who sold. Empty only if an offline sale named an unknown employee
    salespersonId: uuid().references(() => employees.id), // who served the customer, when that is someone else

    invoiceNo: varchar({ length: 32 }).notNull(),
    fiscalYear: varchar({ length: 4 }).notNull(), // 2627 = July 2026 to June 2027
    serial: integer().notNull(),
    // Set when an offline sale arrived with a number another sale already has. Both are kept.
    invoiceRepeat: boolean().notNull().default(false),

    soldAt: timestamp({ withTimezone: true }).notNull(), // the terminal's clock
    receivedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    offline: boolean().notNull().default(false),
    priceRev: bigint({ mode: 'number' }).notNull(), // the catalogue revision the terminal priced with
    engine: integer().notNull(), // the version of the pricing rules
    pricesIncludeVat: boolean().notNull(),

    // Three statuses, kept apart: what happened to the sale, to the money, to the goods.
    status: varchar({ length: 12 }).notNull().default('completed'),
    paymentStatus: varchar({ length: 12 }).notNull().default('paid'),
    fulfilmentStatus: varchar({ length: 12 }).notNull().default('fulfilled'),

    gross: bigint({ mode: 'number' }).notNull(),
    promotionDiscount: bigint({ mode: 'number' }).notNull(),
    manualDiscount: bigint({ mode: 'number' }).notNull(),
    orderDiscount: bigint({ mode: 'number' }).notNull(),
    orderPromotionDiscount: bigint({ mode: 'number' }).notNull(),
    orderManualDiscount: bigint({ mode: 'number' }).notNull(),
    orderPromotionId: uuid(),
    amount: bigint({ mode: 'number' }).notNull(),
    base: bigint({ mode: 'number' }).notNull(),
    sd: bigint({ mode: 'number' }).notNull(),
    vat: bigint({ mode: 'number' }).notNull(),
    total: bigint({ mode: 'number' }).notNull(),
    vatSummary: jsonb().$type<VatSummary[]>().notNull(),
    orderDiscountGiven: jsonb().$type<Cart['discount']>(), // what the cashier asked for: 5%, or 50.00

    // The customer this sale was made to (POS-056), if the cashier attached one. Not the same as
    // the buyer below: that is a name and a BIN for the tax invoice, typed for one sale.
    customerId: uuid().references(() => customers.id),
    buyerName: varchar({ length: 120 }),
    buyerBin: varchar({ length: 13 }),
    note: varchar({ length: 200 }),
    approvals: jsonb().$type<SaleApproval[]>().notNull().default([]),

    flagged: boolean().notNull().default(false),
    flags: jsonb().$type<SaleFlag[]>().notNull().default([]),
    reviewedBy: uuid().references(() => employees.id),
    reviewedAt: timestamp({ withTimezone: true }),
    reviewNote: varchar({ length: 200 }),

    // A fingerprint of the request, to tell "the same sale sent again" from "another sale with this id".
    requestHash: varchar({ length: 64 }).notNull(),
  },
  (t) => [
    // One number, one sale. This index, not a lock, is what keeps two sales from sharing a number.
    uniqueIndex('sales_shop_invoice').on(t.shopId, t.invoiceNo).where(sql`not ${t.invoiceRepeat}`),
    index('sales_sequence').on(t.terminalId, t.fiscalYear, t.serial),
    index('sales_shop_sold').on(t.shopId, t.soldAt),
    index('sales_shift').on(t.shiftId),
    index('sales_customer').on(t.customerId, t.soldAt).where(sql`${t.customerId} is not null`),
    index('sales_flagged').on(t.shopId).where(sql`${t.flagged} and ${t.reviewedAt} is null`),
  ],
);

// One line, with every number the pricing engine gave it (PricedLine in packages/pricing)
// and the names as they were when it was sold.
export const saleLines = pgTable(
  'sale_lines',
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: uuid().notNull().references(() => shops.id),
    saleId: uuid().notNull().references(() => sales.id),
    lineNo: integer().notNull(), // 1, 2, 3 in cart order
    lineId: varchar({ length: 40 }).notNull(), // the terminal's id for the line
    // No foreign keys on purpose: an offline sale must be storable whatever it names.
    variantId: uuid(),
    productId: uuid(),
    name: varchar({ length: 120 }).notNull(),
    nameBn: varchar({ length: 120 }),
    variantName: varchar({ length: 60 }).notNull().default(''),
    open: boolean().notNull().default(false), // an item typed at the till, not from the catalogue
    packBarcodeId: uuid(),

    quantity: integer().notNull(), // thousandths
    price: bigint({ mode: 'number' }).notNull(),
    per: integer().notNull(),
    priceChanged: boolean().notNull(),
    gross: bigint({ mode: 'number' }).notNull(),
    promotionId: uuid(),
    promotionDiscount: bigint({ mode: 'number' }).notNull(),
    manualDiscount: bigint({ mode: 'number' }).notNull(),
    orderDiscount: bigint({ mode: 'number' }).notNull(),
    amount: bigint({ mode: 'number' }).notNull(),
    vatItemId: uuid(),
    vatRate: integer().notNull(),
    sdRate: integer().notNull(),
    exempt: boolean().notNull(),
    base: bigint({ mode: 'number' }).notNull(),
    sd: bigint({ mode: 'number' }).notNull(),
    vat: bigint({ mode: 'number' }).notNull(),
    total: bigint({ mode: 'number' }).notNull(),
    discountGiven: jsonb().$type<Cart['discount']>(),
    // What the goods of this line cost the shop: quantity x the moving average cost at the moment of the sale.
    cost: bigint({ mode: 'number' }),
  },
  (t) => [uniqueIndex('sale_lines_sale_no').on(t.saleId, t.lineNo), index('sale_lines_variant').on(t.shopId, t.variantId)],
);

// One payment of a sale. Several of them, by different methods, may settle one sale.
//
// amount     what this payment settles of the sale's total. The amounts of a sale add up to its total.
// rounding   cash only: what cash rounding added (+) or took off (-). The drawer holds amount + rounding.
// gross / fee / net   for methods with a provider fee: gross is the amount, the fee is EXPECTED
//            from the method's rate at the moment of the sale, until the provider's own record
//            arrives in reconciliation and actualFee is filled in.
export const salePayments = pgTable(
  'sale_payments',
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: uuid().notNull().references(() => shops.id),
    saleId: uuid().notNull().references(() => sales.id),
    shiftId: uuid().notNull().references(() => shifts.id),
    // No foreign key: an offline sale is stored even if it names a method that is gone.
    methodId: uuid(),
    method: varchar({ length: 20 }).notNull(), // the method's type: cash, record, card_manual, ...
    methodName: varchar({ length: 60 }).notNull().default('Cash'), // as it was called when the sale was made
    amount: bigint({ mode: 'number' }).notNull(),
    tendered: bigint({ mode: 'number' }), // cash handed over
    change: bigint({ mode: 'number' }), // cash given back
    rounding: integer().notNull().default(0),
    reference: varchar({ length: 80 }), // record methods: the transaction id the cashier typed
    approvalCode: varchar({ length: 12 }), // card: from the bank's slip
    last4: varchar({ length: 4 }), // card: the last four digits. No other card data is ever stored
    providerPaymentId: uuid(),
    feeRate: integer().notNull().default(0),
    expectedFee: bigint({ mode: 'number' }).notNull().default(0),
    actualFee: bigint({ mode: 'number' }), // from the provider's settlement record
    net: bigint({ mode: 'number' }).notNull().default(0), // amount - the fee known so far
    settledAt: timestamp({ withTimezone: true }),
    reconciliationId: uuid(),
  },
  (t) => [
    index('sale_payments_sale').on(t.saleId),
    index('sale_payments_shift').on(t.shiftId, t.method),
    index('sale_payments_method_reference').on(t.shopId, t.methodId, t.reference),
  ],
);

export type Sale = typeof sales.$inferSelect;

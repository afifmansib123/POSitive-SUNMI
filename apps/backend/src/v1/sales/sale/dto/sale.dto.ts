import { z } from 'zod';
import { cartDto } from '../../../pricing/check/pricing.dto.js';

const money = z.number().int().min(0).max(9_999_999_999);
const rate = z.number().int().min(0).max(10_000);
const id = z.string().min(1).max(40);

// Every field of PricedLine and Totals (packages/pricing, types.ts). The sale stores them all.
const pricedLine = z.object({
  id, variantId: z.uuid().nullable(), quantity: z.number().int().min(1).max(1_000_000_000),
  price: money, per: z.number().int().min(1).max(1_000_000_000), priceChanged: z.boolean(), gross: money,
  promotionId: z.uuid().nullable(), promotionDiscount: money, manualDiscount: money, orderDiscount: money, amount: money,
  vatItemId: z.uuid().nullable(), vatRate: rate, sdRate: rate, exempt: z.boolean(),
  base: money, sd: money, vat: money, total: money,
});
const vatSummary = z.object({ vatItemId: z.uuid().nullable(), vatRate: rate, sdRate: rate, exempt: z.boolean(), base: money, sd: money, vat: money });
const totals = z.object({
  gross: money, promotionDiscount: money, manualDiscount: money, orderDiscount: money,
  orderPromotionDiscount: money, orderManualDiscount: money, orderPromotionId: z.uuid().nullable(),
  amount: money, base: money, sd: money, vat: money, total: money, byVat: z.array(vatSummary).max(50),
});
export const resultDto = z.object({
  engine: z.number().int().min(1), pricesIncludeVat: z.boolean(),
  lines: z.array(pricedLine).min(1).max(500), totals,
  problems: z.array(z.object({ lineId: id, code: z.string().max(20) })).max(500).default([]),
});

// One payment. Which of the optional fields it needs is decided by the TYPE of its method
// (SalePaymentService, chapter 6): cash needs tendered and change, a card its approval code, ...
// In an exchange, a payment may instead take up the credit of the refund that went before it:
// exchangeRefundId in place of methodId.
const payment = z.object({
  methodId: z.uuid().optional(),
  exchangeRefundId: z.uuid().optional(),
  amount: money.min(1), // what it settles of the total
  tendered: money.optional(),
  change: money.optional(),
  rounding: z.number().int().min(-500).max(500).default(0), // cash rounding: + or -
  reference: z.string().trim().min(1).max(80).optional(),
  approvalCode: z.string().regex(/^[A-Za-z0-9]{1,12}$/).optional(),
  last4: z.string().regex(/^\d{4}$/).optional(),
  providerPaymentId: z.uuid().optional(),
}).refine((p) => Boolean(p.methodId) !== Boolean(p.exchangeRefundId), { message: 'give either methodId or exchangeRefundId' });

export const saleDto = z.object({
  shiftId: z.uuid(),
  employeeId: z.uuid(),
  salespersonId: z.uuid().optional(),
  offline: z.boolean().default(false),
  invoiceNo: z.string().min(8).max(32),
  priceRev: z.number().int().min(0), // the catalogue revision the terminal had when it priced
  cart: cartDto, // cart.at is the time of the sale
  result: resultDto,
  payments: z.array(payment).max(10),
  customerId: z.uuid().optional(), // the customer the cashier attached (chapter 35)
  buyer: z.object({ name: z.string().trim().min(1).max(120), bin: z.string().regex(/^\d{13}$/, 'A BIN is 13 digits') }).optional(),
  // A manager's go-ahead for something the cashier may not do alone.
  //   online:  authorisationId, from POST /pin/authorise (chapter 2); it is used up by this sale
  //   offline: approvedBy, the manager whose PIN the terminal checked against its local copy
  approvals: z.array(z.object({
    permission: z.enum(['DISCOUNT_OVER_LIMIT', 'PRICE_CHANGE', 'OVERSELL']), authorisationId: z.uuid().optional(), approvedBy: z.uuid().optional(),
  })).max(4).default([]),
  note: z.string().trim().max(200).optional(),
  // What each line was called on the receipt the terminal printed, by the cart line's id.
  // A sale made offline may arrive after a product was renamed; the invoice in the customer's
  // hand says the old name, and so must the stored one (TAX-09). Left out, the lines get the
  // names the catalogue has when the sale arrives.
  names: z.record(id, z.object({ name: z.string().trim().min(1).max(160), nameBn: z.string().trim().max(160).nullable().optional() })).optional(),
});
export type SaleDto = z.infer<typeof saleDto>;

export const listSalesDto = z.object({
  shiftId: z.uuid().optional(),
  terminalId: z.uuid().optional(),
  customerId: z.uuid().optional(), // what one customer bought (WS-070)
  flagged: z.enum(['open', 'reviewed', 'all']).optional(), // open = flagged and not yet reviewed
  offline: z.enum(['true', 'false']).optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export const reviewDto = z.object({ note: z.string().trim().min(1).max(200) });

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

// Chapter 6 adds the other methods to this union.
const payment = z.object({ method: z.literal('cash'), amount: money, tendered: money, change: money });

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
  buyer: z.object({ name: z.string().trim().min(1).max(120), bin: z.string().regex(/^\d{13}$/, 'A BIN is 13 digits') }).optional(),
  // A manager's go-ahead for something the cashier may not do alone.
  //   online:  authorisationId, from POST /pin/authorise (chapter 2); it is used up by this sale
  //   offline: approvedBy, the manager whose PIN the terminal checked against its local copy
  approvals: z.array(z.object({
    permission: z.enum(['DISCOUNT_OVER_LIMIT', 'PRICE_CHANGE']), authorisationId: z.uuid().optional(), approvedBy: z.uuid().optional(),
  })).max(4).default([]),
  note: z.string().trim().max(200).optional(),
});
export type SaleDto = z.infer<typeof saleDto>;

export const listSalesDto = z.object({
  shiftId: z.uuid().optional(),
  terminalId: z.uuid().optional(),
  flagged: z.enum(['open', 'reviewed', 'all']).optional(), // open = flagged and not yet reviewed
  offline: z.enum(['true', 'false']).optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export const reviewDto = z.object({ note: z.string().trim().min(1).max(200) });

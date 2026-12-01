import { z } from 'zod';

const money = z.number().int().min(0).max(9_999_999_999);
const who = { employeeId: z.uuid(), offline: z.boolean().default(false) };
const approvals = z.array(z.object({ permission: z.enum(['REFUND', 'VOID']), authorisationId: z.uuid().optional(), approvedBy: z.uuid().optional() })).max(2).default([]);

// The amounts of one returned line, as the terminal worked them out with refundLine().
const amounts = z.object({
  gross: money, promotionDiscount: money, manualDiscount: money, orderDiscount: money, amount: money, base: money, sd: money, vat: money, total: money,
});

// How one part of the money goes back. Exactly one of the two is given:
//   methodId         a method of the shop (cash from the drawer, a transfer, back through the provider)
//   exchangeSaleId   nothing is paid out; the amount is a credit towards that new sale
const payment = z
  .object({
    methodId: z.uuid().optional(),
    exchangeSaleId: z.uuid().optional(),
    amount: money.min(1),
    rounding: z.number().int().min(-500).max(500).default(0), // cash only
    reference: z.string().trim().min(1).max(80).optional(),
    originalPaymentId: z.uuid().optional(), // the payment of the sale that is being given back
  })
  .refine((p) => Boolean(p.methodId) !== Boolean(p.exchangeSaleId), { message: 'give either methodId or exchangeSaleId' });

export const refundDto = z.object({
  ...who,
  saleId: z.uuid(),
  shiftId: z.uuid(),
  kind: z.enum(['refund', 'exchange']).default('refund'),
  creditNoteNo: z.string().min(10).max(34),
  refundedAt: z.iso.datetime({ offset: true }),
  reason: z.string().trim().min(1).max(200),
  lines: z
    .array(z.object({ lineId: z.string().min(1).max(40), quantity: z.number().int().min(1).max(1_000_000_000), stock: z.enum(['restock', 'write_off']).default('restock'), amounts }))
    .min(1).max(500)
    .refine((lines) => new Set(lines.map((l) => l.lineId)).size === lines.length, { message: 'a line of the sale appears twice' }),
  totals: z.object({ amount: money, base: money, sd: money, vat: money, total: money }),
  payments: z.array(payment).max(10),
  approvals,
});
export type RefundDto = z.infer<typeof refundDto>;

export const voidDto = z.object({
  ...who,
  invoiceNo: z.string().min(8).max(32),
  voidedAt: z.iso.datetime({ offset: true }),
  reason: z.string().trim().min(1).max(200),
  total: money.default(0),
  approvals,
});
export type VoidDto = z.infer<typeof voidDto>;

// A payment that was started and given up (chapter 22): part of the money had been taken when
// the sale was cancelled. No invoice number was issued, so this is not a void; it is the record
// of what the cashier says was handed back, for whoever reconciles the day.
export const abandonedDto = z.object({
  ...who,
  at: z.iso.datetime({ offset: true }),
  reason: z.string().trim().min(1).max(200),
  total: money, // what the sale would have come to
  payments: z.array(z.object({
    methodId: z.uuid(), amount: money.min(1),
    reference: z.string().trim().min(1).max(80).optional(), approvalCode: z.string().regex(/^[A-Za-z0-9]{1,12}$/).optional(), last4: z.string().regex(/^\d{4}$/).optional(),
  })).min(1).max(10),
  approvals,
});
export type AbandonedDto = z.infer<typeof abandonedDto>;

export const listRefundsDto = z.object({
  saleId: z.uuid().optional(),
  shiftId: z.uuid().optional(),
  flagged: z.enum(['open', 'reviewed', 'all']).optional(),
  pending: z.enum(['true']).optional(), // refunds with money still to be sent through the provider
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

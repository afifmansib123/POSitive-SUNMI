import { z } from 'zod';

const money = z.number().int().min(0).max(9_999_999_999);
const discount = z.object({ type: z.enum(['percent', 'amount']), value: money });

const line = z.object({
  id: z.string().min(1).max(40),
  quantity: z.number().int().min(1).max(1_000_000_000), // thousandths
  variantId: z.uuid().optional(),
  packBarcodeId: z.uuid().optional(),
  open: z.object({ name: z.string().trim().min(1).max(120), price: money, vatItemId: z.uuid().optional() }).optional(),
  manualPrice: money.optional(),
  discount: discount.optional(),
});

export const cartDto = z.object({
  at: z.iso.datetime({ offset: true }),
  lines: z.array(line).min(1).max(500),
  discount: discount.optional(),
});

// What the terminal computed. Only the fields the comparison reads are named.
const pricedLine = z.object({
  id: z.string().min(1).max(40),
  quantity: z.number().int(),
  price: money, per: z.number().int().min(1),
  gross: money, promotionId: z.uuid().nullable(), promotionDiscount: money, manualDiscount: money, orderDiscount: money, amount: money,
  vatRate: z.number().int(), sdRate: z.number().int(), exempt: z.boolean(),
  base: money, sd: money, vat: money, total: money,
});

export const checkDto = z.object({
  cart: cartDto,
  submitted: z.object({ lines: z.array(pricedLine).max(500), totals: z.object({ total: money }) }).optional(),
});
export type CheckDto = z.infer<typeof checkDto>;

import { z } from 'zod';
import { cartDto } from '../../../pricing/check/pricing.dto.js';

const at = z.iso.datetime({ offset: true });

// What was in the basket, as the cashier put it there: the same shape a sale's cart has, so the
// terminal that brings it back can hand it to the pricing engine unchanged.
export const holdDto = z.object({
  employeeId: z.uuid(),
  name: z.string().trim().min(1).max(60),
  heldAt: at,
  total: z.number().int().min(0).max(9_999_999_999),
  cart: cartDto,
  buyer: z.object({ name: z.string().trim().min(1).max(120), bin: z.string().regex(/^\d{13}$/, 'A BIN is 13 digits') }).optional(),
});
export const takeDto = z.object({ employeeId: z.uuid(), takenAt: at });

export type HoldDto = z.infer<typeof holdDto>;
export type TakeDto = z.infer<typeof takeDto>;

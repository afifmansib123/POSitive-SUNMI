import { z } from 'zod';

// Sending: where to, and how much of what. Quantities are thousandths, above zero.
export const transferDto = z
  .object({
    toShopId: z.uuid(),
    note: z.string().trim().min(1).max(200).optional(),
    lines: z.array(z.object({ variantId: z.uuid(), quantity: z.number().int().min(1).max(1_000_000_000_000) })).min(1).max(500),
  })
  .superRefine((d, ctx) => {
    if (new Set(d.lines.map((l) => l.variantId)).size !== d.lines.length) ctx.addIssue({ code: 'custom', path: ['lines'], message: 'a product is on the transfer twice' });
  });
export type TransferDto = z.infer<typeof transferDto>;

// Receiving: for EVERY line, how much arrived. Nothing is assumed: a line left out is refused,
// so nobody confirms goods they did not count. Zero is an answer.
export const receiveDto = z.object({
  note: z.string().trim().min(1).max(200).optional(),
  lines: z.array(z.object({ lineNo: z.number().int().min(1), received: z.number().int().min(0).max(1_000_000_000_000) })).min(1).max(500),
});
export type ReceiveDto = z.infer<typeof receiveDto>;

export const listTransfersDto = z.object({
  direction: z.enum(['in', 'out']).optional(),
  status: z.enum(['in_transit', 'received', 'cancelled']).optional(),
  page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type ListTransfersDto = z.infer<typeof listTransfersDto>;

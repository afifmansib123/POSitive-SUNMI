import { z } from 'zod';

const quantity = z.number().int().min(0).max(1_000_000_000_000); // thousandths
const line = z.object({
  variantId: z.uuid(),
  quantity, // in, out, loss: how much (above zero). stocktake: what was counted (zero is a count)
  unitCost: z.number().int().min(0).max(9_999_999_999).optional(), // stock-in: poisha for one unit
  batchNo: z.string().trim().min(1).max(40).optional(),
  expiry: z.iso.date().optional(),
});

export const stockDocumentDto = z
  .object({
    type: z.enum(['in', 'out', 'loss', 'stocktake']),
    reason: z.string().trim().min(1).max(200).optional(),
    hold: z.boolean().default(false), // a stocktake still being counted: keep it, change nothing yet
    lines: z.array(line).min(1).max(2000),
  })
  .superRefine((d, ctx) => {
    if (d.type !== 'stocktake' && d.hold) ctx.addIssue({ code: 'custom', path: ['hold'], message: 'only a stocktake can be held' });
    if ((d.type === 'loss' || d.type === 'out') && !d.reason) ctx.addIssue({ code: 'custom', path: ['reason'], message: 'say why the stock leaves' });
    d.lines.forEach((l, i) => {
      if (d.type !== 'stocktake' && l.quantity === 0) ctx.addIssue({ code: 'custom', path: ['lines', i, 'quantity'], message: 'must be above zero' });
      if (d.type === 'in' && l.unitCost === undefined) ctx.addIssue({ code: 'custom', path: ['lines', i, 'unitCost'], message: 'stock coming in needs its cost' });
      if (d.type !== 'in' && (l.unitCost !== undefined || l.batchNo || l.expiry)) ctx.addIssue({ code: 'custom', path: ['lines', i], message: 'cost, batch and expiry belong to stock coming in' });
    });
    if (d.type === 'stocktake' && new Set(d.lines.map((l) => l.variantId)).size !== d.lines.length) ctx.addIssue({ code: 'custom', path: ['lines'], message: 'a product is counted twice' });
  });
export type StockDocumentDto = z.infer<typeof stockDocumentDto>;

export const listStockDto = z.object({
  search: z.string().trim().max(60).optional(),
  filter: z.enum(['all', 'low', 'negative', 'sold_out']).default('all'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});
export const levelPatchDto = z.object({ minStock: quantity.nullable().optional(), reorderQuantity: quantity.min(1).nullable().optional(), soldOut: z.boolean().optional() });
export const levelsSinceDto = z.object({ since: z.iso.datetime({ offset: true }).optional(), cursor: z.string().max(80).optional(), limit: z.coerce.number().int().min(1).max(5000).default(5000) });
export const expiringDto = z.object({ days: z.coerce.number().int().min(0).max(3650).default(30) });

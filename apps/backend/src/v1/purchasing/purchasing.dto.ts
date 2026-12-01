import { z } from 'zod';

const text = (max: number) => z.string().trim().min(1).max(max);
// null takes a detail away; a field that is not sent stays (chapter 25)
const supplierFields = { name: text(120), phone: text(20).nullish(), address: text(300).nullish(), note: text(300).nullish() };
export const supplierDto = z.object(supplierFields);
export const updateSupplierDto = z.object(supplierFields).partial().extend({ version: z.number().int().min(1) });

const quantity = z.number().int().min(1).max(1_000_000_000_000); // thousandths, above zero
const cost = z.number().int().min(0).max(9_999_999_999);
const orderFields = {
  supplierId: z.uuid(),
  note: text(300).nullish(),
  lines: z.array(z.object({ variantId: z.uuid(), quantity, unitCost: cost })).min(1).max(1000)
    .refine((lines) => new Set(lines.map((l) => l.variantId)).size === lines.length, { message: 'a product is on the order twice' }),
};
export const orderDto = z.object(orderFields);
// An edit of a draft sends the whole order again, with the version it was read at.
export const updateOrderDto = z.object({ ...orderFields, version: z.number().int().min(1) });
export const versionDto = z.object({ version: z.number().int().min(1) });
export const listOrdersDto = z.object({ status: z.enum(['draft', 'sent', 'received', 'cancelled']).optional(), supplierId: z.uuid().optional(), page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(50) });

// What arrived: lines of the order, how much of each, at what it really cost.
export const receiveDto = z.object({
  lines: z.array(z.object({ lineId: z.uuid(), quantity, unitCost: cost, batchNo: z.string().trim().min(1).max(40).optional(), expiry: z.iso.date().optional() })).min(1).max(1000)
    .refine((lines) => new Set(lines.map((l) => l.lineId)).size === lines.length, { message: 'a line is received twice' }),
});

// Goods going back: to whom, what, and optionally the delivery they came with. No cost: the
// stock says what they are worth.
export const supplierReturnDto = z.object({
  supplierId: z.uuid(),
  receiptId: z.uuid().optional(),
  note: text(150).optional(),
  lines: z.array(z.object({ variantId: z.uuid(), quantity })).min(1).max(1000)
    .refine((lines) => new Set(lines.map((l) => l.variantId)).size === lines.length, { message: 'a product is returned twice' }),
});
export const listReturnsDto = z.object({ supplierId: z.uuid().optional(), page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(50) });
export const productSupplierDto = z.object({ supplierId: z.uuid().nullable() });

export type SupplierReturnDto = z.infer<typeof supplierReturnDto>;
export type SupplierDto = z.infer<typeof supplierDto>;
export type UpdateSupplierDto = z.infer<typeof updateSupplierDto>;
export type OrderDto = z.infer<typeof orderDto>;
export type UpdateOrderDto = z.infer<typeof updateOrderDto>;
export type ReceiveDto = z.infer<typeof receiveDto>;

import { z } from 'zod';
import { BARCODE_PATTERN } from '../barcode.js';

// 99,999,999.99 taka in poisha: the largest amount the system accepts anywhere.
export const MAX_AMOUNT = 9_999_999_999;
const money = z.number().int().min(0).max(MAX_AMOUNT);
const status = z.enum(['on_sale', 'off_sale']);

export const barcodeDto = z.object({
  // Leave out the code to have one generated.
  code: z.string().regex(BARCODE_PATTERN, 'A barcode is 5 to 14 digits').optional(),
  // Thousandths of the unit: 1000 = one piece, 24000 = a carton of 24.
  quantity: z.number().int().min(1).max(100_000_000).default(1000),
  packPrice: money.nullish(),
});

export const variantDto = z.object({
  name: z.string().trim().max(60).default(''),
  price: money,
  cost: money.nullish(),
  isDefault: z.boolean().default(false),
  status: status.default('on_sale'),
  barcodes: z.array(barcodeDto).max(20).default([]),
});

const productFields = {
  name: z.string().trim().min(1).max(120),
  nameBn: z.string().trim().max(120).nullish(),
  categoryId: z.uuid(),
  unitId: z.uuid(),
  priceMethod: z.enum(['piece', 'weight']),
  brand: z.string().trim().max(60).nullish(),
  supplierItemCode: z.string().trim().max(40).nullish(),
  shortCode: z.string().trim().regex(/^[A-Za-z0-9]{1,12}$/, '1 to 12 letters or digits').nullish(),
  imageUrl: z.url().max(300).nullish(),
  status,
};

export const createProductDto = z
  .object({
    ...productFields,
    // Defaults belong to creating only. On an edit, a field that is not sent must stay as it is.
    priceMethod: productFields.priceMethod.default('piece'),
    status: status.default('on_sale'),
    variants: z.array(variantDto).min(1).max(50),
  })
  .superRefine((p, ctx) => {
    // Rules that look at several variants at once.
    if (p.variants.filter((v) => v.isDefault).length !== 1) {
      ctx.addIssue({ code: 'custom', path: ['variants'], message: 'Exactly one variant must be the default' });
    }
    if (p.variants.length > 1) {
      const names = p.variants.map((v) => v.name.toLowerCase());
      if (names.some((n) => n === '') || new Set(names).size !== names.length) {
        ctx.addIssue({ code: 'custom', path: ['variants'], message: 'With several variants each needs its own name' });
      }
    }
    const codes = p.variants.flatMap((v) => v.barcodes.map((b) => b.code)).filter((c): c is string => Boolean(c));
    if (new Set(codes).size !== codes.length) {
      ctx.addIssue({ code: 'custom', path: ['variants'], message: 'The same barcode appears twice' });
    }
  });

// Variants and barcodes have their own routes; this edits the product itself.
export const updateProductDto = z.object(productFields).partial().extend({ version: z.number().int().min(1) });

export const addVariantDto = variantDto.extend({ name: z.string().trim().min(1).max(60) });
export const updateVariantDto = z.object({
  version: z.number().int().min(1),
  name: z.string().trim().max(60).optional(),
  price: money.optional(),
  cost: money.nullish(),
  isDefault: z.literal(true).optional(), // you make a variant the default; the old default steps down by itself
  status: status.optional(),
});

// `was`: the price the sender saw when it worked out the new one. Sent, it must still be the
// price, or nothing at all is changed (the back office's batch price change, chapter 26).
export const batchPriceDto = z.object({
  items: z.array(z.object({ variantId: z.uuid(), price: money, was: money.optional() })).min(1).max(5000),
});
export const batchStatusDto = z.object({ productIds: z.array(z.uuid()).min(1).max(1000), status });

export const listProductsDto = z.object({
  search: z.string().trim().max(120).optional(),
  categoryId: z.uuid().optional(),
  status: status.optional(),
  // The back office's list shows what is on the shelf beside each variant (WS-010).
  stock: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

export type CreateProductDto = z.infer<typeof createProductDto>;
export type UpdateProductDto = z.infer<typeof updateProductDto>;
export type VariantDto = z.infer<typeof variantDto>;
export type BarcodeDto = z.infer<typeof barcodeDto>;
export type UpdateVariantDto = z.infer<typeof updateVariantDto>;
export type ListProductsDto = z.infer<typeof listProductsDto>;

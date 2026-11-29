import { z } from 'zod';

const common = {
  name: z.string().trim().min(1).max(80),
  priority: z.number().int().min(1).max(999),
  startsAt: z.iso.datetime({ offset: true }),
  endsAt: z.iso.datetime({ offset: true }).nullish(),
};
const percent = z.number().int().min(1).max(99);
const ids = z.array(z.uuid()).min(1).max(2000);

// One shape per type. The field `type` tells zod which shape to check the rest against,
// so "category_percent without categoryIds" is refused before any code of ours runs.
export const promotionDto = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('special_price'), ...common,
    prices: z.array(z.object({ variantId: z.uuid(), price: z.number().int().min(0).max(9_999_999_999) })).min(1).max(2000),
  }),
  z.object({ type: z.literal('product_percent'), ...common, percent, productIds: ids }),
  z.object({ type: z.literal('category_percent'), ...common, percent, categoryIds: ids }),
  z.object({ type: z.literal('order_percent'), ...common, percent }),
]);
export type PromotionDto = z.infer<typeof promotionDto>;

// Defaults only when creating (chapter 3's rule): an edit must not reset what it did not send.
export const createPromotionDto = z.preprocess(
  (v) => (v && typeof v === 'object' && !('priority' in v) ? { ...v, priority: 100 } : v),
  promotionDto,
);
// An edit sends the whole promotion again, plus the version it was read at.
export const updatePromotionDto = z.intersection(promotionDto, z.object({ version: z.number().int().min(1) }));
export type UpdatePromotionDto = z.infer<typeof updatePromotionDto>;

export const listPromotionsDto = z.object({ status: z.enum(['pending', 'running', 'finished']).optional() });

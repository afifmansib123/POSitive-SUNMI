import { and, eq, inArray, isNull, or } from 'drizzle-orm';
import type { Db } from '../../db/db.module.js';
import type { Tx } from '../catalogue/catalogue-writer.js';
import { variants } from '../catalogue/product/schemas/product.schema.js';

// The same things in another shop of the owner.
//
// Two shops hold the same product when both rows are tied to the same row of the owner's list
// (chapter 38): the list's own row has no source, a pushed copy points at it. So "which row of
// the list is this" is `source ?? id`, in the shop that keeps the list and in every other.
// Given variants of any shop, this answers which variant of `toShopId` each of them is there:
// a map from the variant asked about to the variant in that shop. What that shop does not
// have from the list is not in the map.
//
// It is the ONLY place two shops' products are matched after a push tied them: a transfer
// (chapter 39) and a return at the other shop (chapter 40) both ask here. The rows asked about
// may be deleted since (a sale of last year); the rows answered with are not.
export async function counterparts(db: Db | Tx, variantIds: string[], toShopId: string): Promise<Map<string, string>> {
  const ids = [...new Set(variantIds)];
  if (!ids.length) return new Map();
  const asked = await db.select({ id: variants.id, sourceId: variants.sourceId }).from(variants).where(inArray(variants.id, ids));
  const keys = [...new Set(asked.map((v) => v.sourceId ?? v.id))];
  if (!keys.length) return new Map();
  const there = await db.select({ id: variants.id, sourceId: variants.sourceId }).from(variants)
    .where(and(eq(variants.shopId, toShopId), isNull(variants.deletedAt), or(inArray(variants.id, keys), inArray(variants.sourceId, keys))));
  const byKey = new Map(there.map((v) => [v.sourceId ?? v.id, v.id]));
  return new Map(asked.flatMap((v) => { const to = byKey.get(v.sourceId ?? v.id); return to ? [[v.id, to] as [string, string]] : []; }));
}

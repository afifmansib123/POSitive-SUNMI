import { Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, gt, ilike, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { AppError } from '../../common/app-error.js';
import type { RequestContext } from '../../common/request-context.js';
import { type Db, InjectDb } from '../../db/db.module.js';
import { products, variants } from '../catalogue/product/schemas/product.schema.js';
import { units } from '../catalogue/unit/schemas/unit.schema.js';
import { AuditService } from '../platform/audit/audit.service.js';
import { PushService } from '../platform/push/push.service.js';
import { stockBatches, stockLevels, stockMovements } from './schemas/stock.schema.js';

// Levels changed in the last moments before `since` are sent again (see levelsSince).
const OVERLAP_MS = 60_000;

@Injectable()
export class StockQueryService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly push: PushService,
  ) {}

  // The stock list of the back office: every variant on sale or with stock, with its value at cost.
  async list(shopId: string, q: { search?: string; filter: 'all' | 'low' | 'negative' | 'sold_out'; page: number; pageSize: number }) {
    const quantity = sql<number>`coalesce(${stockLevels.quantity}, 0)`;
    const where = and(
      eq(variants.shopId, shopId), isNull(variants.deletedAt), isNull(products.deletedAt),
      q.search ? or(ilike(products.name, `%${q.search}%`), ilike(products.nameBn, `%${q.search}%`), ilike(variants.name, `%${q.search}%`)) : undefined,
      q.filter === 'negative' ? lt(stockLevels.quantity, 0) : undefined,
      q.filter === 'low' ? and(isNotNull(stockLevels.minStock), lte(stockLevels.quantity, stockLevels.minStock)) : undefined,
      q.filter === 'sold_out' ? eq(stockLevels.soldOut, true) : undefined,
    );
    const from = () => this.db.select({
      variantId: variants.id, productId: products.id, name: products.name, nameBn: products.nameBn, variantName: variants.name,
      quantity: quantity.mapWith(Number), avgCost: sql<number>`coalesce(${stockLevels.avgCost}, 0)`.mapWith(Number),
      // value = what is there x what a unit cost. Stock that is not there has no value.
      value: sql<number>`round(greatest(coalesce(${stockLevels.quantity}, 0), 0) * coalesce(${stockLevels.avgCost}, 0) / 1000.0)`.mapWith(Number),
      minStock: stockLevels.minStock, soldOut: sql<boolean>`coalesce(${stockLevels.soldOut}, false)`,
      unit: units.symbol, // what the quantity is counted in (the back office writes "12.5 kg")
    }).from(variants).innerJoin(products, eq(products.id, variants.productId)).innerJoin(units, eq(units.id, products.unitId))
      .leftJoin(stockLevels, and(eq(stockLevels.variantId, variants.id), eq(stockLevels.shopId, shopId)));
    const items = await from().where(where).orderBy(asc(products.name), asc(variants.name), asc(variants.id)).limit(q.pageSize).offset((q.page - 1) * q.pageSize);
    const [totals] = await this.db
      .select({ total: count(), value: sql<number>`coalesce(sum(round(greatest(coalesce(${stockLevels.quantity}, 0), 0) * coalesce(${stockLevels.avgCost}, 0) / 1000.0)), 0)`.mapWith(Number) })
      .from(variants).innerJoin(products, eq(products.id, variants.productId))
      .leftJoin(stockLevels, and(eq(stockLevels.variantId, variants.id), eq(stockLevels.shopId, shopId)))
      .where(where);
    return { items, total: totals!.total, value: totals!.value, page: q.page, pageSize: q.pageSize };
  }

  // One variant as the list shows it: what it is called, its unit, level, cost and value. For
  // the page that explains a level by its movements (chapter 24).
  async one(shopId: string, variantId: string) {
    const [row] = await this.db.select({
      variantId: variants.id, productId: products.id, name: products.name, nameBn: products.nameBn, variantName: variants.name, unit: units.symbol,
      quantity: sql<number>`coalesce(${stockLevels.quantity}, 0)`.mapWith(Number), avgCost: sql<number>`coalesce(${stockLevels.avgCost}, 0)`.mapWith(Number),
      value: sql<number>`round(greatest(coalesce(${stockLevels.quantity}, 0), 0) * coalesce(${stockLevels.avgCost}, 0) / 1000.0)`.mapWith(Number),
      minStock: stockLevels.minStock, soldOut: sql<boolean>`coalesce(${stockLevels.soldOut}, false)`,
    }).from(variants).innerJoin(products, eq(products.id, variants.productId)).innerJoin(units, eq(units.id, products.unitId))
      .leftJoin(stockLevels, and(eq(stockLevels.variantId, variants.id), eq(stockLevels.shopId, shopId)))
      .where(and(eq(variants.id, variantId), eq(variants.shopId, shopId)));
    if (!row) throw new AppError('NOT_FOUND');
    return row;
  }

  // The ledger of one variant, newest first: why the level is what it is.
  movements(shopId: string, variantId: string, limit = 200) {
    return this.db.select().from(stockMovements).where(and(eq(stockMovements.shopId, shopId), eq(stockMovements.variantId, variantId))).orderBy(desc(stockMovements.createdAt), desc(stockMovements.id)).limit(limit);
  }

  batches(shopId: string, variantId: string) {
    return this.db.select().from(stockBatches).where(and(eq(stockBatches.shopId, shopId), eq(stockBatches.variantId, variantId), gt(stockBatches.remaining, 0))).orderBy(sql`${stockBatches.expiry} asc nulls last`, asc(stockBatches.receivedAt));
  }

  // Dated goods still on the shelf whose date falls within `days` from today (or has passed).
  expiring(shopId: string, days: number) {
    return this.db
      .select({ batchId: stockBatches.id, variantId: stockBatches.variantId, name: products.name, variantName: variants.name, batchNo: stockBatches.batchNo, expiry: stockBatches.expiry, remaining: stockBatches.remaining })
      .from(stockBatches).innerJoin(variants, eq(variants.id, stockBatches.variantId)).innerJoin(products, eq(products.id, variants.productId))
      .where(and(eq(stockBatches.shopId, shopId), gt(stockBatches.remaining, 0), isNotNull(stockBatches.expiry), sql`${stockBatches.expiry} <= (now() at time zone 'Asia/Dhaka')::date + ${days}::int`))
      .orderBy(asc(stockBatches.expiry), asc(products.name));
  }

  // What terminals fetch to show stock and "sold out" (POS-035, POS-038).
  //
  // Not the catalogue feed, on purpose. The catalogue's revision counter makes changes of a shop
  // wait in line; stock changes with every sale, and sales must not wait in line. So this feed
  // goes by time: "the levels changed since I last asked". Chapter 3 rejected time for the
  // catalogue because a change can be missed for ever; here that is cured cheaply, because a
  // level is a whole value, not a difference: everything changed in the last minute before
  // `since` is sent again, and receiving a level twice does no harm.
  async levelsSince(shopId: string, since: string | undefined, limit: number, cursor?: string) {
    const at = new Date(); // taken BEFORE reading: what changes while we read is fetched next time
    const from = since ? new Date(new Date(since).getTime() - OVERLAP_MS) : null;
    // A page that is full is continued by `cursor`: the exact place the page ended, as the
    // database's own timestamp (to the microsecond) and the variant id. Time alone cannot say
    // where a page ended when thousands of levels changed in the same instant (one stocktake,
    // one import): the next page would begin with the same rows again, for ever.
    const [afterAt, afterId] = cursor ? cursor.split('|') : [];
    if (cursor && (!afterAt || !/^[0-9a-f-]{36}$/i.test(afterId ?? '') || Number.isNaN(Date.parse(afterAt)))) throw new AppError('VALIDATION', [{ path: 'cursor', message: 'not a cursor this server gave out' }]);
    const levels = (await this.db.execute(sql`
      select variant_id as "variantId", quantity::float8 as quantity, sold_out as "soldOut",
             to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "updatedAt"
      from stock_levels
      where shop_id = ${shopId}
        ${from ? sql`and updated_at >= ${from}` : sql``}
        ${cursor ? sql`and (updated_at, variant_id) > (${afterAt}::timestamptz, ${afterId}::uuid)` : sql``}
      order by updated_at, variant_id limit ${limit}`)).rows as { variantId: string; quantity: number; soldOut: boolean; updatedAt: string }[];
    const more = levels.length === limit;
    const last = levels.at(-1);
    // more: call again with the same `since` and this cursor. Done: keep `since` for next time.
    return { levels, more, cursor: more ? `${last!.updatedAt}|${last!.variantId}` : null, since: more ? (since ?? null) : at.toISOString() };
  }

  // Mark sold out by hand, set the level below which a variant counts as low, or how much of it
  // is ordered at a time. What is not sent stays as it is.
  async patch(ctx: RequestContext, variantId: string, patch: { minStock?: number | null; reorderQuantity?: number | null; soldOut?: boolean }) {
    const shopId = ctx.shopId!;
    const [variant] = await this.db.select({ id: variants.id }).from(variants).where(and(eq(variants.id, variantId), eq(variants.shopId, shopId), isNull(variants.deletedAt)));
    if (!variant) throw new AppError('NOT_FOUND');
    const set = { ...(patch.minStock !== undefined ? { minStock: patch.minStock } : {}), ...(patch.reorderQuantity !== undefined ? { reorderQuantity: patch.reorderQuantity } : {}), ...(patch.soldOut !== undefined ? { soldOut: patch.soldOut } : {}), updatedAt: sql`clock_timestamp()` };
    const [level] = await this.db.insert(stockLevels).values({ shopId, variantId, ...set }).onConflictDoUpdate({ target: [stockLevels.shopId, stockLevels.variantId], set }).returning();
    await this.audit.record(ctx, { action: 'stock.level', entity: 'variant', entityId: variantId, after: patch });
    if (patch.soldOut !== undefined) this.push.publish(shopId, 'stock.changed', { variantIds: [variantId] });
    return level!;
  }
}

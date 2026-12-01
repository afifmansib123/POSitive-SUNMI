import { Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { CatalogueWriter, type Tx } from '../../catalogue/catalogue-writer.js';
import { categories } from '../../catalogue/category/schemas/category.schema.js';
import { products, variants } from '../../catalogue/product/schemas/product.schema.js';
import { AuditService } from '../../platform/audit/audit.service.js';
import type { PromotionDto, UpdatePromotionDto } from './dto/promotion.dto.js';
import { type Promotion, promotionItems, promotions } from './schemas/promotion.schema.js';

export type PromotionStatus = 'pending' | 'running' | 'finished';

// The status is not stored. It is what the two dates say at this moment.
export function promotionStatus(p: { startsAt: Date; endsAt: Date | null }, now = new Date()): PromotionStatus {
  if (now < p.startsAt) return 'pending';
  if (p.endsAt && now >= p.endsAt) return 'finished';
  return 'running';
}

@Injectable()
export class PromotionService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly writer: CatalogueWriter,
    private readonly audit: AuditService,
  ) {}

  private live(shopId: string) {
    return and(eq(promotions.shopId, shopId), isNull(promotions.deletedAt));
  }

  private withStatus = (p: Promotion) => ({ ...p, status: promotionStatus(p) });

  // `covers`: how many variants, products or categories each names (0 for a whole-order one).
  async list(shopId: string, status?: PromotionStatus) {
    const rows = await this.db.select().from(promotions).where(this.live(shopId)).orderBy(desc(promotions.startsAt), promotions.name);
    const counts = await this.db
      .select({ promotionId: promotionItems.promotionId, n: sql<number>`count(*)::int` })
      .from(promotionItems)
      .where(and(eq(promotionItems.shopId, shopId), isNull(promotionItems.deletedAt)))
      .groupBy(promotionItems.promotionId);
    const covers = new Map(counts.map((c) => [c.promotionId, c.n]));
    return rows.map((p) => ({ ...this.withStatus(p), covers: covers.get(p.id) ?? 0 })).filter((p) => !status || p.status === status);
  }

  // One promotion with what it covers, each item with the name a person knows it by. A product
  // or category that was deleted since is still named: the promotion's history stays readable.
  // `normalPrice` is the variant's price today, beside the special one.
  async get(shopId: string, id: string) {
    const [promotion] = await this.db.select().from(promotions).where(and(eq(promotions.id, id), this.live(shopId)));
    if (!promotion) throw new AppError('NOT_FOUND');
    const items = await this.db
      .select({
        id: promotionItems.id, variantId: promotionItems.variantId, productId: promotionItems.productId, categoryId: promotionItems.categoryId, price: promotionItems.price,
        name: sql<string | null>`coalesce(${products.name}, ${categories.name})`,
        nameBn: sql<string | null>`coalesce(${products.nameBn}, ${categories.nameBn})`,
        variantName: variants.name,
        normalPrice: variants.price,
      })
      .from(promotionItems)
      .leftJoin(variants, eq(variants.id, promotionItems.variantId))
      .leftJoin(products, sql`${products.id} = coalesce(${promotionItems.productId}, ${variants.productId})`)
      .leftJoin(categories, eq(categories.id, promotionItems.categoryId))
      .where(and(eq(promotionItems.promotionId, id), isNull(promotionItems.deletedAt)))
      .orderBy(sql`coalesce(${products.name}, ${categories.name})`, variants.name);
    return { ...this.withStatus(promotion), items };
  }

  // Every id a promotion names must be a live row of this shop, and named once.
  private async checkIds(tx: Tx, shopId: string, table: PgTable, path: string, ids: string[]) {
    const t = table as PgTable & { id: PgColumn; shopId: PgColumn; deletedAt: PgColumn };
    if (new Set(ids).size !== ids.length) throw new AppError('VALIDATION', [{ path, message: 'the same id twice' }]);
    const found = await tx.select({ id: t.id }).from(t).where(and(eq(t.shopId, shopId), isNull(t.deletedAt), inArray(t.id, ids)));
    if (found.length !== ids.length) throw new AppError('VALIDATION', [{ path, message: 'unknown id' }]);
  }

  // Turn the DTO into the two kinds of row, after checking it.
  private async prepare(tx: Tx, shopId: string, dto: PromotionDto) {
    const startsAt = new Date(dto.startsAt);
    const endsAt = dto.endsAt ? new Date(dto.endsAt) : null;
    if (endsAt && endsAt <= startsAt) throw new AppError('VALIDATION', [{ path: 'endsAt', message: 'must be after startsAt' }]);

    let items: { variantId?: string; productId?: string; categoryId?: string; price?: number }[] = [];
    if (dto.type === 'special_price') {
      await this.checkIds(tx, shopId, variants, 'prices', dto.prices.map((p) => p.variantId));
      items = dto.prices;
    } else if (dto.type === 'product_percent') {
      await this.checkIds(tx, shopId, products, 'productIds', dto.productIds);
      items = dto.productIds.map((productId) => ({ productId }));
    } else if (dto.type === 'category_percent') {
      await this.checkIds(tx, shopId, categories, 'categoryIds', dto.categoryIds);
      items = dto.categoryIds.map((categoryId) => ({ categoryId }));
    }
    const row = { type: dto.type, name: dto.name, priority: dto.priority, startsAt, endsAt, percent: dto.type === 'special_price' ? null : dto.percent };
    return { row, items };
  }

  async create(ctx: RequestContext, dto: PromotionDto) {
    const shopId = ctx.shopId!;
    return this.writer.write(shopId, async (tx, rev) => {
      const { row, items } = await this.prepare(tx, shopId, dto);
      const [promotion] = await tx.insert(promotions).values({ ...row, shopId, rev }).returning();
      if (items.length) await tx.insert(promotionItems).values(items.map((i) => ({ ...i, shopId, promotionId: promotion!.id, rev })));
      await this.audit.record(ctx, { action: 'promotion.create', entity: 'promotion', entityId: promotion!.id, after: { ...promotion, items } }, tx);
      return this.withStatus(promotion!);
    });
  }

  // Only a promotion that has not started can be edited: once it runs, sales have been priced
  // with it, and those sales must stay explainable. To change a running one: end it, make a new one.
  async update(ctx: RequestContext, id: string, dto: UpdatePromotionDto) {
    const shopId = ctx.shopId!;
    return this.writer.write(shopId, async (tx, rev) => {
      const mine = and(eq(promotions.id, id), this.live(shopId));
      const [before] = await tx.select().from(promotions).where(mine);
      if (!before) throw new AppError('NOT_FOUND');
      if (promotionStatus(before) !== 'pending') throw new AppError('PROMOTION_NOT_PENDING');
      const { row, items } = await this.prepare(tx, shopId, dto);
      const [after] = await tx
        .update(promotions)
        .set({ ...row, rev, version: sql`${promotions.version} + 1`, updatedAt: new Date() })
        .where(and(mine, eq(promotions.version, dto.version)))
        .returning();
      if (!after) throw new AppError('VERSION_CONFLICT');
      // The old items are marked deleted (so terminals drop them) and the new ones are added.
      await tx.update(promotionItems).set({ deletedAt: new Date(), rev }).where(and(eq(promotionItems.promotionId, id), isNull(promotionItems.deletedAt)));
      if (items.length) await tx.insert(promotionItems).values(items.map((i) => ({ ...i, shopId, promotionId: id, rev })));
      await this.audit.record(ctx, { action: 'promotion.update', entity: 'promotion', entityId: id, before, after: { ...after, items } }, tx);
      return this.withStatus(after);
    });
  }

  // Ending = setting the end to now. Nothing else changes, so old sales still find their promotion.
  async end(ctx: RequestContext, id: string) {
    return this.writer.write(ctx.shopId!, async (tx, rev) => {
      const mine = and(eq(promotions.id, id), this.live(ctx.shopId!));
      const [before] = await tx.select().from(promotions).where(mine);
      if (!before) throw new AppError('NOT_FOUND');
      if (promotionStatus(before) !== 'running') throw new AppError('PROMOTION_NOT_RUNNING');
      const [after] = await tx
        .update(promotions)
        .set({ endsAt: new Date(), rev, version: sql`${promotions.version} + 1`, updatedAt: new Date() })
        .where(mine)
        .returning();
      await this.audit.record(ctx, { action: 'promotion.end', entity: 'promotion', entityId: id, before, after }, tx);
      return this.withStatus(after!);
    });
  }

  async remove(ctx: RequestContext, id: string) {
    return this.writer.write(ctx.shopId!, async (tx, rev) => {
      const mine = and(eq(promotions.id, id), this.live(ctx.shopId!));
      const [promotion] = await tx.select().from(promotions).where(mine);
      if (!promotion) throw new AppError('NOT_FOUND');
      if (promotionStatus(promotion) !== 'pending') throw new AppError('PROMOTION_NOT_PENDING');
      const now = new Date();
      await tx.update(promotions).set({ deletedAt: now, rev }).where(mine);
      await tx.update(promotionItems).set({ deletedAt: now, rev }).where(and(eq(promotionItems.promotionId, id), isNull(promotionItems.deletedAt)));
      await this.audit.record(ctx, { action: 'promotion.delete', entity: 'promotion', entityId: id, before: promotion }, tx);
      return { deleted: true };
    });
  }
}

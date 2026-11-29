import { Injectable } from '@nestjs/common';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { AuditService } from '../../platform/audit/audit.service.js';
import { vatItems } from '../../pricing/vat-item/schemas/vat-item.schema.js';
import { CatalogueWriter, type Tx, uniqueViolation } from '../catalogue-writer.js';
import { products } from '../product/schemas/product.schema.js';
import { categories } from './schemas/category.schema.js';

interface CategoryInput {
  name: string;
  nameBn?: string | null;
  vatItemId?: string | null;
}

@Injectable()
export class CategoryService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly writer: CatalogueWriter,
    private readonly audit: AuditService,
  ) {}

  private live(shopId: string) {
    return and(eq(categories.shopId, shopId), isNull(categories.deletedAt));
  }

  // A category may only point at a VAT item of its own shop that still exists.
  private async checkVatItem(tx: Tx, shopId: string, vatItemId: string | null | undefined) {
    if (!vatItemId) return;
    const [item] = await tx.select({ id: vatItems.id }).from(vatItems).where(and(eq(vatItems.id, vatItemId), eq(vatItems.shopId, shopId), isNull(vatItems.deletedAt)));
    if (!item) throw new AppError('VALIDATION', [{ path: 'vatItemId', message: 'unknown VAT item' }]);
  }

  list(shopId: string) {
    return this.db.select().from(categories).where(this.live(shopId)).orderBy(categories.sortOrder, categories.name);
  }

  async create(ctx: RequestContext, dto: CategoryInput) {
    try {
      return await this.writer.write(ctx.shopId!, async (tx, rev) => {
        await this.checkVatItem(tx, ctx.shopId!, dto.vatItemId);
        // A new category goes to the end of the list.
        const [{ last }] = (await tx
          .select({ last: sql<number>`coalesce(max(${categories.sortOrder}), 0)::int` })
          .from(categories)
          .where(this.live(ctx.shopId!))) as [{ last: number }];
        const [category] = await tx.insert(categories).values({ ...dto, shopId: ctx.shopId!, sortOrder: last + 1, rev }).returning();
        await this.audit.record(ctx, { action: 'category.create', entity: 'category', entityId: category!.id, after: category }, tx);
        return category!;
      });
    } catch (e) {
      if (uniqueViolation(e) === 'categories_shop_name') throw new AppError('CATEGORY_NAME_TAKEN');
      throw e;
    }
  }

  async update(ctx: RequestContext, id: string, dto: Partial<CategoryInput> & { version: number }) {
    const { version, ...patch } = dto;
    try {
      return await this.writer.write(ctx.shopId!, async (tx, rev) => {
        const mine = and(eq(categories.id, id), this.live(ctx.shopId!));
        const [before] = await tx.select().from(categories).where(mine);
        if (!before) throw new AppError('NOT_FOUND');
        await this.checkVatItem(tx, ctx.shopId!, patch.vatItemId);
        const [after] = await tx
          .update(categories)
          .set({ ...patch, rev, version: sql`${categories.version} + 1`, updatedAt: new Date() })
          .where(and(mine, eq(categories.version, version)))
          .returning();
        if (!after) throw new AppError('VERSION_CONFLICT');
        await this.audit.record(ctx, { action: 'category.update', entity: 'category', entityId: id, before, after }, tx);
        return after;
      });
    } catch (e) {
      if (uniqueViolation(e) === 'categories_shop_name') throw new AppError('CATEGORY_NAME_TAKEN');
      throw e;
    }
  }

  // The list of ids in the order the manager dragged them into.
  async reorder(ctx: RequestContext, ids: string[]) {
    return this.writer.write(ctx.shopId!, async (tx, rev) => {
      const found = await tx.select({ id: categories.id }).from(categories).where(and(this.live(ctx.shopId!), inArray(categories.id, ids)));
      if (found.length !== new Set(ids).size) throw new AppError('VALIDATION', [{ path: 'ids', message: 'unknown category' }]);
      for (const [i, id] of ids.entries()) {
        await tx.update(categories).set({ sortOrder: i + 1, rev }).where(eq(categories.id, id));
      }
      return tx.select().from(categories).where(this.live(ctx.shopId!)).orderBy(categories.sortOrder, categories.name);
    });
  }

  async remove(ctx: RequestContext, id: string) {
    return this.writer.write(ctx.shopId!, async (tx, rev) => {
      const mine = and(eq(categories.id, id), this.live(ctx.shopId!));
      const [category] = await tx.select().from(categories).where(mine);
      if (!category) throw new AppError('NOT_FOUND');
      const [used] = await tx.select({ id: products.id }).from(products).where(and(eq(products.categoryId, id), isNull(products.deletedAt))).limit(1);
      if (used) throw new AppError('CATEGORY_HAS_PRODUCTS');
      await tx.update(categories).set({ deletedAt: new Date(), rev }).where(mine);
      await this.audit.record(ctx, { action: 'category.delete', entity: 'category', entityId: id, before: category }, tx);
      return { deleted: true };
    });
  }
}

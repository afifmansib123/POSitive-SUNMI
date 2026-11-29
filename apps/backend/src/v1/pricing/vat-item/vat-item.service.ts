import { Injectable } from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { CatalogueWriter, uniqueViolation } from '../../catalogue/catalogue-writer.js';
import { categories } from '../../catalogue/category/schemas/category.schema.js';
import { AuditService } from '../../platform/audit/audit.service.js';
import { vatItems } from './schemas/vat-item.schema.js';

export interface VatItemInput {
  name: string;
  nameBn?: string | null;
  rate: number;
  sdRate: number;
  exempt: boolean;
}

// An exempt item charges nothing. Refusing the combination here means no report ever has to
// decide what "exempt at 5%" was supposed to mean.
function checkExempt(item: { exempt: boolean; rate: number; sdRate: number }) {
  if (item.exempt && (item.rate !== 0 || item.sdRate !== 0)) {
    throw new AppError('VALIDATION', [{ path: 'rate', message: 'an exempt item has rate 0 and no supplementary duty' }]);
  }
}

@Injectable()
export class VatItemService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly writer: CatalogueWriter,
    private readonly audit: AuditService,
  ) {}

  private live(shopId: string) {
    return and(eq(vatItems.shopId, shopId), isNull(vatItems.deletedAt));
  }

  list(shopId: string) {
    return this.db.select().from(vatItems).where(this.live(shopId)).orderBy(sql`${vatItems.isSystem} desc`, vatItems.name);
  }

  async create(ctx: RequestContext, dto: VatItemInput) {
    checkExempt(dto);
    try {
      return await this.writer.write(ctx.shopId!, async (tx, rev) => {
        const key = `custom_${randomBytes(4).toString('hex')}`;
        const [item] = await tx.insert(vatItems).values({ ...dto, key, shopId: ctx.shopId!, rev }).returning();
        await this.audit.record(ctx, { action: 'vat_item.create', entity: 'vat_item', entityId: item!.id, after: item }, tx);
        return item!;
      });
    } catch (e) {
      if (uniqueViolation(e) === 'vat_items_shop_name') throw new AppError('VAT_ITEM_NAME_TAKEN');
      throw e;
    }
  }

  // The rate of a built-in item can be changed (the government does that), its key and its
  // exempt flag cannot: `exempt` is not in the update DTO.
  async update(ctx: RequestContext, id: string, dto: Partial<Omit<VatItemInput, 'exempt'>> & { version: number }) {
    const { version, ...patch } = dto;
    try {
      return await this.writer.write(ctx.shopId!, async (tx, rev) => {
        const mine = and(eq(vatItems.id, id), this.live(ctx.shopId!));
        const [before] = await tx.select().from(vatItems).where(mine);
        if (!before) throw new AppError('NOT_FOUND');
        checkExempt({ ...before, ...patch });
        const [after] = await tx
          .update(vatItems)
          .set({ ...patch, rev, version: sql`${vatItems.version} + 1`, updatedAt: new Date() })
          .where(and(mine, eq(vatItems.version, version)))
          .returning();
        if (!after) throw new AppError('VERSION_CONFLICT');
        await this.audit.record(ctx, { action: 'vat_item.update', entity: 'vat_item', entityId: id, before, after }, tx);
        return after;
      });
    } catch (e) {
      if (uniqueViolation(e) === 'vat_items_shop_name') throw new AppError('VAT_ITEM_NAME_TAKEN');
      throw e;
    }
  }

  async remove(ctx: RequestContext, id: string) {
    return this.writer.write(ctx.shopId!, async (tx, rev) => {
      const mine = and(eq(vatItems.id, id), this.live(ctx.shopId!));
      const [item] = await tx.select().from(vatItems).where(mine);
      if (!item) throw new AppError('NOT_FOUND');
      if (item.isSystem) throw new AppError('VAT_ITEM_SYSTEM');
      const [used] = await tx.select({ id: categories.id }).from(categories).where(and(eq(categories.vatItemId, id), isNull(categories.deletedAt))).limit(1);
      if (used) throw new AppError('VAT_ITEM_IN_USE');
      await tx.update(vatItems).set({ deletedAt: new Date(), rev }).where(mine);
      await this.audit.record(ctx, { action: 'vat_item.delete', entity: 'vat_item', entityId: id, before: item }, tx);
      return { deleted: true };
    });
  }
}

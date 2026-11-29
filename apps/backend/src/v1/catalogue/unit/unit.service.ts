import { Injectable } from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { AuditService } from '../../platform/audit/audit.service.js';
import { CatalogueWriter, uniqueViolation } from '../catalogue-writer.js';
import { products } from '../product/schemas/product.schema.js';
import { units } from './schemas/unit.schema.js';
import type { UnitInput } from './unit.defaults.js';

@Injectable()
export class UnitService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly writer: CatalogueWriter,
    private readonly audit: AuditService,
  ) {}

  private live(shopId: string) {
    return and(eq(units.shopId, shopId), isNull(units.deletedAt));
  }

  list(shopId: string) {
    return this.db.select().from(units).where(this.live(shopId)).orderBy(units.name);
  }

  async create(ctx: RequestContext, dto: UnitInput) {
    try {
      return await this.writer.write(ctx.shopId!, async (tx, rev) => {
        const [unit] = await tx.insert(units).values({ ...dto, shopId: ctx.shopId!, rev }).returning();
        await this.audit.record(ctx, { action: 'unit.create', entity: 'unit', entityId: unit!.id, after: unit }, tx);
        return unit!;
      });
    } catch (e) {
      if (uniqueViolation(e) === 'units_shop_name') throw new AppError('UNIT_NAME_TAKEN');
      throw e;
    }
  }

  async update(ctx: RequestContext, id: string, dto: Partial<UnitInput> & { version: number }) {
    const { version, ...patch } = dto;
    try {
      return await this.writer.write(ctx.shopId!, async (tx, rev) => {
        const mine = and(eq(units.id, id), this.live(ctx.shopId!));
        const [before] = await tx.select().from(units).where(mine);
        if (!before) throw new AppError('NOT_FOUND');
        const [after] = await tx
          .update(units)
          .set({ ...patch, rev, version: sql`${units.version} + 1`, updatedAt: new Date() })
          .where(and(mine, eq(units.version, version)))
          .returning();
        if (!after) throw new AppError('VERSION_CONFLICT');
        await this.audit.record(ctx, { action: 'unit.update', entity: 'unit', entityId: id, before, after }, tx);
        return after;
      });
    } catch (e) {
      if (uniqueViolation(e) === 'units_shop_name') throw new AppError('UNIT_NAME_TAKEN');
      throw e;
    }
  }

  async remove(ctx: RequestContext, id: string) {
    return this.writer.write(ctx.shopId!, async (tx, rev) => {
      const mine = and(eq(units.id, id), this.live(ctx.shopId!));
      const [unit] = await tx.select().from(units).where(mine);
      if (!unit) throw new AppError('NOT_FOUND');
      const [used] = await tx.select({ id: products.id }).from(products).where(and(eq(products.unitId, id), isNull(products.deletedAt))).limit(1);
      if (used) throw new AppError('UNIT_IN_USE');
      await tx.update(units).set({ deletedAt: new Date(), rev }).where(mine);
      await this.audit.record(ctx, { action: 'unit.delete', entity: 'unit', entityId: id, before: unit }, tx);
      return { deleted: true };
    });
  }
}

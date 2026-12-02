import { Injectable } from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { env } from '../../../config/env.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { CatalogueWriter, uniqueViolation } from '../../catalogue/catalogue-writer.js';
import { AuditService } from '../../platform/audit/audit.service.js';
import { type MethodType, paymentMethods, PROVIDER_TYPES } from './schemas/payment-method.schema.js';

export interface PaymentMethodInput {
  type: Exclude<MethodType, 'cash'>;
  name: string;
  nameBn?: string | null;
  enabled: boolean;
  sortOrder?: number;
  feeRate: number;
  feeReturnedOnRefund: boolean;
  requiresReference: boolean;
}
type Patch = Partial<Omit<PaymentMethodInput, 'type'>> & { version: number };

@Injectable()
export class PaymentMethodService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly writer: CatalogueWriter,
    private readonly audit: AuditService,
  ) {}

  private live(shopId: string) {
    return and(eq(paymentMethods.shopId, shopId), isNull(paymentMethods.deletedAt));
  }

  list(shopId: string) {
    return this.db.select().from(paymentMethods).where(this.live(shopId)).orderBy(paymentMethods.sortOrder, paymentMethods.name);
  }

  // Payment methods are part of what a terminal must hold to sell, so they go through the
  // catalogue writer: same revision counter, same feed, same push as products and promotions.
  async create(ctx: RequestContext, dto: PaymentMethodInput) {
    // A method that needs a provider cannot exist where no provider is configured.
    if (PROVIDER_TYPES.includes(dto.type) && env.PAYMENT_PROVIDER === 'none') throw new AppError('PAYMENT_PROVIDER_UNAVAILABLE');
    if (dto.type === 'store_credit') this.plain(dto);
    try {
      return await this.writer.write(ctx.shopId!, async (tx, rev) => {
        const [{ last }] = (await tx.select({ last: sql<number>`coalesce(max(${paymentMethods.sortOrder}), 0)::int` }).from(paymentMethods).where(this.live(ctx.shopId!))) as [{ last: number }];
        const [method] = await tx.insert(paymentMethods).values({ ...dto, sortOrder: dto.sortOrder ?? last + 1, shopId: ctx.shopId!, rev }).returning();
        await this.audit.record(ctx, { action: 'payment_method.create', entity: 'payment_method', entityId: method!.id, after: method }, tx);
        return method!;
      });
    } catch (e) {
      if (uniqueViolation(e) === 'payment_methods_shop_name') throw new AppError('PAYMENT_METHOD_NAME_TAKEN');
      if (uniqueViolation(e) === 'payment_methods_store_credit') throw new AppError('STORE_CREDIT_METHOD_EXISTS');
      throw e;
    }
  }

  // Store credit is the shop's own: nobody charges a fee for it and there is nothing to type.
  private plain(m: { feeRate?: number; feeReturnedOnRefund?: boolean; requiresReference?: boolean }) {
    if ((m.feeRate ?? 0) !== 0 || m.feeReturnedOnRefund || m.requiresReference) throw new AppError('VALIDATION', [{ path: 'feeRate', message: 'store credit has no fee and no reference' }]);
  }

  // The type never changes: payments already taken by this method were checked by its rules.
  // A new fee rate applies to payments from now on; each payment keeps the rate it was taken at.
  async update(ctx: RequestContext, id: string, dto: Patch) {
    const { version, ...patch } = dto;
    try {
      return await this.writer.write(ctx.shopId!, async (tx, rev) => {
        const mine = and(eq(paymentMethods.id, id), this.live(ctx.shopId!));
        const [before] = await tx.select().from(paymentMethods).where(mine);
        if (!before) throw new AppError('NOT_FOUND');
        // Cash can be renamed and moved in the list. Nothing else about it can change.
        if (before.type === 'store_credit') this.plain(patch);
        if (before.isSystem && (patch.enabled === false || (patch.feeRate ?? 0) !== 0 || patch.requiresReference || patch.feeReturnedOnRefund)) throw new AppError('PAYMENT_METHOD_SYSTEM');
        const [after] = await tx
          .update(paymentMethods)
          .set({ ...patch, rev, version: sql`${paymentMethods.version} + 1`, updatedAt: new Date() })
          .where(and(mine, eq(paymentMethods.version, version)))
          .returning();
        if (!after) throw new AppError('VERSION_CONFLICT');
        await this.audit.record(ctx, { action: 'payment_method.update', entity: 'payment_method', entityId: id, before, after }, tx);
        return after;
      });
    } catch (e) {
      if (uniqueViolation(e) === 'payment_methods_shop_name') throw new AppError('PAYMENT_METHOD_NAME_TAKEN');
      throw e;
    }
  }

  // Deleting hides the method from the terminals. Payments taken by it keep its name and type.
  async remove(ctx: RequestContext, id: string) {
    return this.writer.write(ctx.shopId!, async (tx, rev) => {
      const mine = and(eq(paymentMethods.id, id), this.live(ctx.shopId!));
      const [method] = await tx.select().from(paymentMethods).where(mine);
      if (!method) throw new AppError('NOT_FOUND');
      if (method.isSystem) throw new AppError('PAYMENT_METHOD_SYSTEM');
      await tx.update(paymentMethods).set({ deletedAt: new Date(), rev }).where(mine);
      await this.audit.record(ctx, { action: 'payment_method.delete', entity: 'payment_method', entityId: id, before: method }, tx);
      return { deleted: true };
    });
  }
}

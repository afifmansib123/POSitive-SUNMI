import { Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { accountShops } from '../../identity/auth/schemas/account.schema.js';
import { DEFAULT_ROLES } from '../../identity/permission/permissions.js';
import { roles } from '../../identity/role/schemas/role.schema.js';
import { AuditService } from '../../platform/audit/audit.service.js';
import { PushService } from '../../platform/push/push.service.js';
import { insertDefaultUnits } from '../../catalogue/unit/unit.defaults.js';
import { insertDefaultVatItems } from '../../pricing/vat-item/vat-item.defaults.js';
import { insertDefaultPaymentMethods } from '../../payments/method/payment-method.defaults.js';
import type { CreateShopDto, UpdateShopDto } from './dto/shop.dto.js';
import { shops } from './schemas/shop.schema.js';
import { ShopRepository } from './shop.repository.js';

@Injectable()
export class ShopService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly repo: ShopRepository,
    private readonly audit: AuditService,
    private readonly push: PushService,
  ) {}

  // A new shop, its owner and its starting roles are created together or not at all.
  async create(ctx: RequestContext, dto: CreateShopDto) {
    return this.db.transaction(async (tx) => {
      // The shops of one owner are a group (chapter 37). An owner's second shop joins the group
      // of their first; a first shop is a group of its own, under its own id.
      const [first] = await tx
        .select({ groupId: shops.groupId })
        .from(accountShops).innerJoin(shops, eq(shops.id, accountShops.shopId))
        .where(and(eq(accountShops.accountId, ctx.accountId), eq(accountShops.isOwner, true)))
        .orderBy(shops.createdAt, shops.id).limit(1);
      const id = randomUUID();
      const shop = await this.repo.insert({ ...dto, id, groupId: first?.groupId ?? id }, tx);
      if (!shop) throw new AppError('SHOP_CODE_TAKEN');
      await tx.insert(accountShops).values({ accountId: ctx.accountId, shopId: shop.id, isOwner: true });
      await tx.insert(roles).values(
        DEFAULT_ROLES.map((r) => ({
          shopId: shop.id,
          key: r.key,
          name: r.name,
          isSystem: true,
          permissions: [...r.permissions],
          itemDiscountPercent: r.limits[0],
          itemDiscountAmount: r.limits[1],
          orderDiscountPercent: r.limits[2],
          orderDiscountAmount: r.limits[3],
        })),
      );
      await insertDefaultUnits(tx, shop.id);
      await insertDefaultVatItems(tx, shop.id);
      await insertDefaultPaymentMethods(tx, shop.id);
      shop.catalogueRev = 1;
      await this.audit.record({ ...ctx, shopId: shop.id }, { action: 'shop.create', entity: 'shop', entityId: shop.id, after: shop }, tx);
      return shop;
    });
  }

  async get(shopId: string) {
    const shop = await this.repo.findById(shopId);
    if (!shop) throw new AppError('NOT_FOUND');
    return shop;
  }

  async update(ctx: RequestContext, dto: UpdateShopDto) {
    const before = await this.get(ctx.shopId!);
    const { version, ...patch } = dto;
    const after = await this.repo.update(before.id, version, patch);
    if (!after) throw new AppError('VERSION_CONFLICT');
    await this.audit.record(ctx, { action: 'shop.update', entity: 'shop', entityId: after.id, before, after });
    this.push.publish(after.id, 'shop.changed', { version: after.version });
    return after;
  }
}

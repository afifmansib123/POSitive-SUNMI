import { Injectable } from '@nestjs/common';
import { and, count, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { shops } from '../../organization/shop/schemas/shop.schema.js';
import { AuditService } from '../../platform/audit/audit.service.js';
import { CatalogueWriter, type Tx, uniqueViolation } from '../catalogue-writer.js';
import { categories } from '../category/schemas/category.schema.js';
import { units } from '../unit/schemas/unit.schema.js';
import { stockLevels } from '../../stock/schemas/stock.schema.js';
import { internalBarcode } from './barcode.js';
import type { BarcodeDto, CreateProductDto, ListProductsDto, UpdateProductDto, UpdateVariantDto, VariantDto } from './dto/product.dto.js';
import { productFilter } from './product-search.js';
import { barcodes, products, variants } from './schemas/product.schema.js';

type Reader = Pick<Db, 'select'>;

@Injectable()
export class ProductService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly writer: CatalogueWriter,
    private readonly audit: AuditService,
  ) {}

  // ---------- reading ----------

  // Products with their live variants, each variant with its live barcodes.
  private async assemble(db: Reader, productIds: string[]) {
    if (productIds.length === 0) return [];
    const ps = await db.select().from(products).where(inArray(products.id, productIds));
    const vs = await db.select().from(variants).where(and(inArray(variants.productId, productIds), isNull(variants.deletedAt))).orderBy(desc(variants.isDefault), variants.createdAt, variants.name);
    const bs = vs.length
      ? await db.select().from(barcodes).where(and(inArray(barcodes.variantId, vs.map((v) => v.id)), isNull(barcodes.deletedAt))).orderBy(barcodes.quantity, barcodes.createdAt)
      : [];
    const byId = new Map(ps.map((p) => [p.id, p]));
    return productIds
      .filter((id) => byId.has(id))
      .map((id) => ({
        ...byId.get(id)!,
        variants: vs.filter((v) => v.productId === id).map((v) => ({ ...v, barcodes: bs.filter((b) => b.variantId === v.id) })),
      }));
  }

  async get(shopId: string, id: string, db: Reader = this.db) {
    const [row] = await db.select({ id: products.id }).from(products).where(and(eq(products.id, id), eq(products.shopId, shopId), isNull(products.deletedAt)));
    if (!row) throw new AppError('NOT_FOUND');
    return (await this.assemble(db, [id]))[0]!;
  }

  // ---------- checks shared by create and update ----------

  private async checkCategoryAndUnit(tx: Tx, shopId: string, p: { categoryId?: string; unitId?: string; priceMethod?: string }, current?: { unitId: string; priceMethod: string }) {
    if (p.categoryId) {
      const [c] = await tx.select({ id: categories.id }).from(categories).where(and(eq(categories.id, p.categoryId), eq(categories.shopId, shopId), isNull(categories.deletedAt)));
      if (!c) throw new AppError('VALIDATION', [{ path: 'categoryId', message: 'unknown category' }]);
    }
    const unitId = p.unitId ?? current?.unitId;
    const priceMethod = p.priceMethod ?? current?.priceMethod;
    if (p.unitId || p.priceMethod) {
      const [u] = await tx.select().from(units).where(and(eq(units.id, unitId!), eq(units.shopId, shopId), isNull(units.deletedAt)));
      if (!u) throw new AppError('VALIDATION', [{ path: 'unitId', message: 'unknown unit' }]);
      if (priceMethod === 'weight' && !u.gramsPerUnit) {
        throw new AppError('VALIDATION', [{ path: 'unitId', message: 'a product sold by weight needs a weight unit (g or kg)' }]);
      }
    }
  }

  private async insertBarcodes(tx: Tx, shopId: string, variantId: string, rev: number, list: BarcodeDto[]) {
    if (list.length === 0) return;
    const given = list.map((b) => b.code).filter((c): c is string => Boolean(c));
    if (given.length) {
      // Say WHICH product already has the code; the manager needs to know.
      const [taken] = await tx
        .select({ code: barcodes.code, product: products.name })
        .from(barcodes)
        .innerJoin(variants, eq(variants.id, barcodes.variantId))
        .innerJoin(products, eq(products.id, variants.productId))
        .where(and(eq(barcodes.shopId, shopId), inArray(barcodes.code, given), isNull(barcodes.deletedAt)));
      if (taken) throw new AppError('BARCODE_TAKEN', taken);
    }
    const rows = [];
    for (const b of list) {
      let code = b.code;
      if (!code) {
        const [seq] = await tx.update(shops).set({ barcodeSeq: sql`${shops.barcodeSeq} + 1` }).where(eq(shops.id, shopId)).returning({ n: shops.barcodeSeq });
        code = internalBarcode(seq!.n);
      }
      rows.push({ shopId, variantId, code, quantity: b.quantity, packPrice: b.packPrice ?? null, rev });
    }
    await tx.insert(barcodes).values(rows);
  }

  private async insertVariant(tx: Tx, shopId: string, productId: string, rev: number, v: VariantDto) {
    const [variant] = await tx
      .insert(variants)
      .values({ shopId, productId, name: v.name, price: v.price, cost: v.cost ?? null, isDefault: v.isDefault, status: v.status, rev })
      .returning();
    await this.insertBarcodes(tx, shopId, variant!.id, rev, v.barcodes);
    return variant!;
  }

  private translate(e: unknown): never {
    const constraint = uniqueViolation(e);
    if (constraint === 'barcodes_shop_code') throw new AppError('BARCODE_TAKEN');
    if (constraint === 'products_shop_short_code') throw new AppError('SHORT_CODE_TAKEN');
    throw e;
  }

  // ---------- products ----------

  async create(ctx: RequestContext, dto: CreateProductDto) {
    const shopId = ctx.shopId!;
    const { variants: variantDtos, ...fields } = dto;
    return this.writer
      .write(shopId, async (tx, rev) => {
        await this.checkCategoryAndUnit(tx, shopId, fields);
        const [product] = await tx.insert(products).values({ ...fields, shopId, rev }).returning();
        for (const v of variantDtos) await this.insertVariant(tx, shopId, product!.id, rev, v);
        const view = await this.get(shopId, product!.id, tx);
        await this.audit.record(ctx, { action: 'product.create', entity: 'product', entityId: view.id, after: view }, tx);
        return view;
      })
      .catch((e) => this.translate(e));
  }

  async update(ctx: RequestContext, id: string, dto: UpdateProductDto) {
    const shopId = ctx.shopId!;
    const { version, ...patch } = dto;
    return this.writer
      .write(shopId, async (tx, rev) => {
        const before = await this.get(shopId, id, tx);
        await this.checkCategoryAndUnit(tx, shopId, patch, before);
        const [saved] = await tx
          .update(products)
          .set({ ...patch, rev, version: sql`${products.version} + 1`, updatedAt: new Date() })
          .where(and(eq(products.id, id), eq(products.version, version)))
          .returning();
        if (!saved) throw new AppError('VERSION_CONFLICT');
        const after = await this.get(shopId, id, tx);
        await this.audit.record(ctx, { action: 'product.update', entity: 'product', entityId: id, before, after }, tx);
        return after;
      })
      .catch((e) => this.translate(e));
  }

  // Nothing is removed from the database: product, variants and barcodes are marked deleted
  // with the new rev, which is how terminals learn that they are gone. The barcodes become free.
  async remove(ctx: RequestContext, id: string) {
    const shopId = ctx.shopId!;
    return this.writer.write(shopId, async (tx, rev) => {
      const before = await this.get(shopId, id, tx);
      const gone = { deletedAt: new Date(), rev };
      const variantIds = before.variants.map((v) => v.id);
      await tx.update(barcodes).set(gone).where(and(inArray(barcodes.variantId, variantIds), isNull(barcodes.deletedAt)));
      await tx.update(variants).set(gone).where(and(eq(variants.productId, id), isNull(variants.deletedAt)));
      await tx.update(products).set(gone).where(eq(products.id, id));
      await this.audit.record(ctx, { action: 'product.delete', entity: 'product', entityId: id, before }, tx);
      return { deleted: true };
    });
  }

  // ---------- variants and barcodes ----------

  private async liveVariant(tx: Tx, shopId: string, variantId: string) {
    const [v] = await tx.select().from(variants).where(and(eq(variants.id, variantId), eq(variants.shopId, shopId), isNull(variants.deletedAt)));
    if (!v) throw new AppError('NOT_FOUND');
    return v;
  }

  async addVariant(ctx: RequestContext, productId: string, dto: VariantDto) {
    const shopId = ctx.shopId!;
    return this.writer
      .write(shopId, async (tx, rev) => {
        const product = await this.get(shopId, productId, tx);
        if (product.variants.some((v) => v.name.toLowerCase() === dto.name.toLowerCase())) {
          throw new AppError('VALIDATION', [{ path: 'name', message: 'this product already has a variant with that name' }]);
        }
        if (dto.isDefault) await tx.update(variants).set({ isDefault: false, rev }).where(and(eq(variants.productId, productId), eq(variants.isDefault, true)));
        const variant = await this.insertVariant(tx, shopId, productId, rev, dto);
        await this.audit.record(ctx, { action: 'variant.create', entity: 'variant', entityId: variant.id, after: variant }, tx);
        return this.get(shopId, productId, tx);
      })
      .catch((e) => this.translate(e));
  }

  async updateVariant(ctx: RequestContext, variantId: string, dto: UpdateVariantDto) {
    const shopId = ctx.shopId!;
    const { version, ...patch } = dto;
    return this.writer.write(shopId, async (tx, rev) => {
      const before = await this.liveVariant(tx, shopId, variantId);
      // The old default steps down first: the database allows only one default per product.
      if (patch.isDefault && !before.isDefault) {
        await tx.update(variants).set({ isDefault: false, rev }).where(and(eq(variants.productId, before.productId), eq(variants.isDefault, true)));
      }
      const [after] = await tx
        .update(variants)
        .set({ ...patch, rev, version: sql`${variants.version} + 1`, updatedAt: new Date() })
        .where(and(eq(variants.id, variantId), eq(variants.version, version)))
        .returning();
      if (!after) throw new AppError('VERSION_CONFLICT');
      // A price change gets its own audit action, so "who changed this price" is one filter.
      const action = patch.price !== undefined && patch.price !== before.price ? 'variant.price' : 'variant.update';
      await this.audit.record(ctx, { action, entity: 'variant', entityId: variantId, before, after }, tx);
      return this.get(shopId, before.productId, tx);
    });
  }

  async removeVariant(ctx: RequestContext, variantId: string) {
    const shopId = ctx.shopId!;
    return this.writer.write(shopId, async (tx, rev) => {
      const variant = await this.liveVariant(tx, shopId, variantId);
      const product = await this.get(shopId, variant.productId, tx);
      if (product.variants.length === 1) throw new AppError('VARIANT_LAST');
      if (variant.isDefault) throw new AppError('VARIANT_IS_DEFAULT');
      const gone = { deletedAt: new Date(), rev };
      await tx.update(barcodes).set(gone).where(and(eq(barcodes.variantId, variantId), isNull(barcodes.deletedAt)));
      await tx.update(variants).set(gone).where(eq(variants.id, variantId));
      await this.audit.record(ctx, { action: 'variant.delete', entity: 'variant', entityId: variantId, before: variant }, tx);
      return this.get(shopId, variant.productId, tx);
    });
  }

  async addBarcode(ctx: RequestContext, variantId: string, dto: BarcodeDto) {
    const shopId = ctx.shopId!;
    return this.writer
      .write(shopId, async (tx, rev) => {
        const variant = await this.liveVariant(tx, shopId, variantId);
        await this.insertBarcodes(tx, shopId, variantId, rev, [dto]);
        await this.audit.record(ctx, { action: 'barcode.create', entity: 'variant', entityId: variantId, after: dto }, tx);
        return this.get(shopId, variant.productId, tx);
      })
      .catch((e) => this.translate(e));
  }

  async removeBarcode(ctx: RequestContext, barcodeId: string) {
    const shopId = ctx.shopId!;
    return this.writer.write(shopId, async (tx, rev) => {
      const [barcode] = await tx.select().from(barcodes).where(and(eq(barcodes.id, barcodeId), eq(barcodes.shopId, shopId), isNull(barcodes.deletedAt)));
      if (!barcode) throw new AppError('NOT_FOUND');
      await tx.update(barcodes).set({ deletedAt: new Date(), rev }).where(eq(barcodes.id, barcodeId));
      await this.audit.record(ctx, { action: 'barcode.delete', entity: 'variant', entityId: barcode.variantId, before: barcode }, tx);
      return { deleted: true };
    });
  }

  // ---------- batch tools ----------

  // All prices change, or none: one unknown variant stops the whole batch.
  async batchPrice(ctx: RequestContext, items: { variantId: string; price: number; was?: number }[]) {
    const shopId = ctx.shopId!;
    return this.writer.write(shopId, async (tx, rev) => {
      const ids = items.map((i) => i.variantId);
      if (new Set(ids).size !== ids.length) throw new AppError('VALIDATION', [{ path: 'items', message: 'the same variant twice' }]);
      const found = new Map((await tx.select().from(variants).where(and(eq(variants.shopId, shopId), inArray(variants.id, ids), isNull(variants.deletedAt)))).map((v) => [v.id, v]));
      if (found.size !== ids.length) throw new AppError('VALIDATION', [{ path: 'items', message: 'unknown variant in the list' }]);
      // Someone changed a price since the sender looked: its new prices were worked out from old
      // ones. All or nothing: a list half applied is a list nobody saw.
      const moved = items.filter((i) => i.was !== undefined && found.get(i.variantId)!.price !== i.was);
      if (moved.length) throw new AppError('VERSION_CONFLICT', { variants: moved.length });
      const changes = items
        .map((item) => ({ variantId: item.variantId, before: found.get(item.variantId)!.price, after: item.price }))
        .filter((c) => c.before !== c.after);
      // A thousand prices in one statement. Measured on the test database with 5,000 prices:
      // 2.6 s as one update per price, 0.12 s this way.
      for (let i = 0; i < changes.length; i += 1000) {
        const rows = sql.join(changes.slice(i, i + 1000).map((c) => sql`(${c.variantId}::uuid, ${c.after}::bigint)`), sql`, `);
        await tx.execute(sql`update variants set price = n.price, rev = ${rev}, version = version + 1, updated_at = now() from (values ${rows}) as n(id, price) where variants.id = n.id`);
      }
      await this.audit.record(ctx, { action: 'variant.batch_price', entity: 'variant', after: changes }, tx);
      return { changed: changes.length };
    });
  }

  async batchStatus(ctx: RequestContext, productIds: string[], status: 'on_sale' | 'off_sale') {
    const shopId = ctx.shopId!;
    return this.writer.write(shopId, async (tx, rev) => {
      const mine = and(eq(products.shopId, shopId), inArray(products.id, productIds), isNull(products.deletedAt));
      const found = await tx.select({ id: products.id }).from(products).where(mine);
      if (found.length !== new Set(productIds).size) throw new AppError('VALIDATION', [{ path: 'productIds', message: 'unknown product in the list' }]);
      await tx.update(products).set({ status, rev, version: sql`${products.version} + 1`, updatedAt: new Date() }).where(mine);
      await this.audit.record(ctx, { action: 'product.batch_status', entity: 'product', after: { productIds, status } }, tx);
      return { changed: found.length };
    });
  }

  // ---------- finding ----------

  async list(shopId: string, filter: ListProductsDto) {
    const where = productFilter(this.db, shopId, filter);
    const [{ total }] = (await this.db.select({ total: count() }).from(products).where(where)) as [{ total: number }];
    const page = await this.db
      .select({ id: products.id })
      .from(products)
      .where(where)
      .orderBy(products.name, products.id)
      .limit(filter.pageSize)
      .offset((filter.page - 1) * filter.pageSize);
    const items = await this.assemble(this.db, page.map((p) => p.id));
    if (!filter.stock) return { total, page: filter.page, pageSize: filter.pageSize, items };
    // Only read here, never worked out: the level is what StockService.move left (chapter 8).
    const ids = items.flatMap((p) => p.variants.map((v) => v.id));
    const levels = ids.length ? await this.db.select({ variantId: stockLevels.variantId, quantity: stockLevels.quantity }).from(stockLevels).where(and(eq(stockLevels.shopId, shopId), inArray(stockLevels.variantId, ids))) : [];
    const stock = new Map(levels.map((l) => [l.variantId, Number(l.quantity)]));
    return { total, page: filter.page, pageSize: filter.pageSize, items: items.map((p) => ({ ...p, variants: p.variants.map((v) => ({ ...v, stock: stock.get(v.id) ?? 0 })) })) };
  }

  // What does this barcode sell? Used by the back office and by price check.
  async lookup(shopId: string, code: string) {
    const [hit] = await this.db
      .select({ barcode: barcodes, variant: variants, product: products })
      .from(barcodes)
      .innerJoin(variants, eq(variants.id, barcodes.variantId))
      .innerJoin(products, eq(products.id, variants.productId))
      .where(and(eq(barcodes.shopId, shopId), eq(barcodes.code, code), isNull(barcodes.deletedAt)));
    if (!hit) throw new AppError('NOT_FOUND');
    return { ...hit, sellable: hit.product.status === 'on_sale' && hit.variant.status === 'on_sale' };
  }
}

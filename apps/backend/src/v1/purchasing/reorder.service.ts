import { Injectable } from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { AppError } from '../../common/app-error.js';
import type { RequestContext } from '../../common/request-context.js';
import { type Db, InjectDb } from '../../db/db.module.js';
import { products } from '../catalogue/product/schemas/product.schema.js';
import { AuditService } from '../platform/audit/audit.service.js';
import { dhakaDay, rangeOf } from '../reports/range.js';
import { PurchasingService } from './purchasing.service.js';
import { productSuppliers, suppliers } from './schemas/purchasing.schema.js';

export interface Suggestion {
  variantId: string; productId: string; name: string; nameBn: string | null; variantName: string; unit: string; itemCode: string | null;
  quantity: number; minStock: number; reorderQuantity: number | null; avgCost: number;
  soldLast30: number; dailySales: number; onOrder: number; suggested: number | null;
}
const DAYS = 30;

// What to order (WS-060), and from whom (WS-015).
// It only reads: levels as stock movements left them, sale lines as sales stored them, order
// lines as chapter 30 keeps them. "Low" is the stock list's own rule: a minimum is set and the
// level is at or below it.
@Injectable()
export class ReorderService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly purchasing: PurchasingService,
  ) {}

  // ---------- the supplier of a product ----------

  async supplierOf(shopId: string, productId: string) {
    const [product] = await this.db.select({ id: products.id }).from(products).where(and(eq(products.id, productId), eq(products.shopId, shopId), isNull(products.deletedAt)));
    if (!product) throw new AppError('NOT_FOUND');
    const [row] = await this.db
      .select({ supplierId: suppliers.id, supplierName: suppliers.name })
      .from(productSuppliers).innerJoin(suppliers, and(eq(suppliers.id, productSuppliers.supplierId), isNull(suppliers.deletedAt)))
      .where(eq(productSuppliers.productId, productId));
    return { productId, supplierId: row?.supplierId ?? null, supplierName: row?.supplierName ?? null };
  }

  // One row per product, written in one statement: the last word wins, as with a minimum stock.
  // The catalogue is not touched (no revision, nothing for a terminal to fetch).
  async setSupplier(ctx: RequestContext, productId: string, supplierId: string | null) {
    const shopId = ctx.shopId!;
    const before = await this.supplierOf(shopId, productId);
    if (supplierId) {
      const [supplier] = await this.db.select({ id: suppliers.id }).from(suppliers).where(and(eq(suppliers.id, supplierId), eq(suppliers.shopId, shopId), isNull(suppliers.deletedAt)));
      if (!supplier) throw new AppError('VALIDATION', [{ path: 'supplierId', message: 'unknown supplier' }]);
      await this.db.insert(productSuppliers).values({ productId, shopId, supplierId }).onConflictDoUpdate({ target: productSuppliers.productId, set: { supplierId, updatedAt: new Date() } });
    } else {
      await this.db.delete(productSuppliers).where(and(eq(productSuppliers.productId, productId), eq(productSuppliers.shopId, shopId)));
    }
    await this.audit.record(ctx, { action: 'product.supplier', entity: 'product', entityId: productId, before: { supplierId: before.supplierId }, after: { supplierId } });
    return this.supplierOf(shopId, productId);
  }

  // ---------- what to order ----------

  // Everything at or below its minimum, grouped by supplier (those without one last).
  //   soldLast30  what sales of the last 30 days (Dhaka days, today included) took of it
  //   dailySales  that, divided by 30 and rounded to a thousandth
  //   onOrder     what is on a draft or sent order and has not arrived
  //   suggested   the reorder quantity; without one, what is missing up to the minimum; nothing
  //               while any of it is on order: it has been asked for already
  async suggestions(shopId: string, now = new Date()) {
    const range = rangeOf(dhakaDay(new Date(now.getTime() - (DAYS - 1) * 86_400_000)), dhakaDay(now), now);
    const rows = (await this.db.execute(sql`
      select v.id as "variantId", p.id as "productId", p.name, p.name_bn as "nameBn", v.name as "variantName", u.symbol as unit, p.supplier_item_code as "itemCode",
             l.quantity::float8 as quantity, l.min_stock::float8 as "minStock", l.reorder_quantity::float8 as "reorderQuantity", l.avg_cost::float8 as "avgCost",
             s.id as "supplierId", s.name as "supplierName",
             coalesce((select sum(sl.quantity) from sale_lines sl join sales sa on sa.id = sl.sale_id
                        where sl.variant_id = v.id and sa.shop_id = ${shopId} and sa.sold_at >= ${range.start} and sa.sold_at < ${range.end}), 0)::float8 as "soldLast30",
             coalesce((select sum(greatest(ol.quantity - ol.received, 0)) from purchase_order_lines ol join purchase_orders o on o.id = ol.order_id
                        where ol.variant_id = v.id and o.shop_id = ${shopId} and o.status in ('draft', 'sent')), 0)::float8 as "onOrder"
      from stock_levels l
      join variants v on v.id = l.variant_id and v.deleted_at is null
      join products p on p.id = v.product_id and p.deleted_at is null
      join units u on u.id = p.unit_id
      left join product_suppliers ps on ps.product_id = p.id
      left join suppliers s on s.id = ps.supplier_id and s.deleted_at is null
      where l.shop_id = ${shopId} and l.min_stock is not null and l.quantity <= l.min_stock
      order by lower(s.name) nulls last, p.name, v.name, v.id`)).rows as (Omit<Suggestion, 'dailySales' | 'suggested'> & { supplierId: string | null; supplierName: string | null })[];

    const groups: { supplierId: string | null; supplierName: string | null; items: Suggestion[] }[] = [];
    for (const { supplierId, supplierName, ...row } of rows) {
      const missing = row.minStock - row.quantity;
      const item: Suggestion = {
        ...row,
        dailySales: Math.round(row.soldLast30 / DAYS),
        suggested: row.onOrder > 0 ? null : (row.reorderQuantity ?? (missing > 0 ? missing : null)),
      };
      const last = groups.at(-1);
      if (last && last.supplierId === supplierId) last.items.push(item);
      else groups.push({ supplierId, supplierName, items: [item] });
    }
    return { from: range.from, to: range.to, days: DAYS, groups };
  }

  // The list of one supplier becomes a draft order in one step: every item with a suggestion,
  // at what the stock cost last. A draft: someone reads it, corrects it and sends it.
  async draft(ctx: RequestContext, supplierId: string) {
    const { groups } = await this.suggestions(ctx.shopId!);
    const lines = (groups.find((g) => g.supplierId === supplierId)?.items ?? [])
      .filter((i) => i.suggested !== null)
      .map((i) => ({ variantId: i.variantId, quantity: i.suggested!, unitCost: i.avgCost }));
    if (!lines.length) throw new AppError('NOTHING_TO_ORDER');
    return this.purchasing.createOrder(ctx, { supplierId, note: 'From the list of what to order', lines });
  }
}

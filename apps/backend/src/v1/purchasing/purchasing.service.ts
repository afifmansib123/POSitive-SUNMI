import { Injectable } from '@nestjs/common';
import { and, count, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { AppError } from '../../common/app-error.js';
import type { RequestContext } from '../../common/request-context.js';
import { type Db, InjectDb } from '../../db/db.module.js';
import { type Tx, uniqueViolation } from '../catalogue/catalogue-writer.js';
import { products, variants } from '../catalogue/product/schemas/product.schema.js';
import { units } from '../catalogue/unit/schemas/unit.schema.js';
import { AuditService } from '../platform/audit/audit.service.js';
import { stockDocuments } from '../stock/schemas/stock.schema.js';
import { StockDocumentService } from '../stock/stock-document.service.js';
import { costOf } from '../stock/stock.service.js';
import type { OrderDto, ReceiveDto, SupplierDto, UpdateOrderDto, UpdateSupplierDto } from './purchasing.dto.js';
import { purchaseOrderLines, purchaseOrders, purchaseReceipts, suppliers } from './schemas/purchasing.schema.js';

type Order = typeof purchaseOrders.$inferSelect;

// Suppliers, purchase orders and receiving (WS-055 to WS-057).
// An order moves no stock. Stock arrives when goods are received against it, and a receipt is
// a stock-in document of chapter 8, made by StockDocumentService inside whose transaction the
// order's own figures change. There is no second way of bringing stock in.
@Injectable()
export class PurchasingService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly stockDocuments: StockDocumentService,
  ) {}

  // ---------- suppliers ----------

  suppliers(shopId: string) {
    return this.db.select().from(suppliers).where(and(eq(suppliers.shopId, shopId), isNull(suppliers.deletedAt))).orderBy(sql`lower(${suppliers.name})`);
  }

  async createSupplier(ctx: RequestContext, dto: SupplierDto) {
    try {
      const [supplier] = await this.db.insert(suppliers).values({ ...dto, shopId: ctx.shopId! }).returning();
      await this.audit.record(ctx, { action: 'supplier.create', entity: 'supplier', entityId: supplier!.id, after: supplier });
      return supplier!;
    } catch (e) {
      if (uniqueViolation(e) === 'suppliers_shop_name') throw new AppError('SUPPLIER_NAME_TAKEN');
      throw e;
    }
  }

  async updateSupplier(ctx: RequestContext, id: string, dto: UpdateSupplierDto) {
    const { version, ...patch } = dto;
    const mine = and(eq(suppliers.id, id), eq(suppliers.shopId, ctx.shopId!), isNull(suppliers.deletedAt));
    const [before] = await this.db.select().from(suppliers).where(mine);
    if (!before) throw new AppError('NOT_FOUND');
    try {
      const [after] = await this.db.update(suppliers).set({ ...patch, version: sql`${suppliers.version} + 1`, updatedAt: new Date() }).where(and(mine, eq(suppliers.version, version))).returning();
      if (!after) throw new AppError('VERSION_CONFLICT');
      await this.audit.record(ctx, { action: 'supplier.update', entity: 'supplier', entityId: id, before, after });
      return after;
    } catch (e) {
      if (uniqueViolation(e) === 'suppliers_shop_name') throw new AppError('SUPPLIER_NAME_TAKEN');
      throw e;
    }
  }

  // A supplier with an order that is still open is not deleted: someone is waiting for goods.
  async removeSupplier(ctx: RequestContext, id: string) {
    const mine = and(eq(suppliers.id, id), eq(suppliers.shopId, ctx.shopId!), isNull(suppliers.deletedAt));
    const [supplier] = await this.db.select().from(suppliers).where(mine);
    if (!supplier) throw new AppError('NOT_FOUND');
    const [open] = await this.db.select({ id: purchaseOrders.id }).from(purchaseOrders).where(and(eq(purchaseOrders.supplierId, id), inArray(purchaseOrders.status, ['draft', 'sent']))).limit(1);
    if (open) throw new AppError('SUPPLIER_IN_USE');
    await this.db.update(suppliers).set({ deletedAt: new Date() }).where(mine);
    await this.audit.record(ctx, { action: 'supplier.delete', entity: 'supplier', entityId: id, before: supplier });
    return { deleted: true };
  }

  // ---------- orders ----------

  // What an order is worth: each line's quantity at its expected cost, added up as stock is valued.
  private value = (lines: { quantity: number; unitCost: number }[]) => lines.reduce((total, l) => total + costOf(l.quantity, l.unitCost), 0);

  async orders(shopId: string, q: { status?: Order['status']; supplierId?: string; page: number; pageSize: number }) {
    const where = and(eq(purchaseOrders.shopId, shopId), q.status ? eq(purchaseOrders.status, q.status) : undefined, q.supplierId ? eq(purchaseOrders.supplierId, q.supplierId) : undefined);
    const [{ total }] = (await this.db.select({ total: count() }).from(purchaseOrders).where(where)) as [{ total: number }];
    const rows = await this.db
      .select({ order: purchaseOrders, supplierName: suppliers.name })
      .from(purchaseOrders).innerJoin(suppliers, eq(suppliers.id, purchaseOrders.supplierId))
      .where(where).orderBy(desc(purchaseOrders.serial)).limit(q.pageSize).offset((q.page - 1) * q.pageSize);
    const lines = rows.length ? await this.db.select().from(purchaseOrderLines).where(inArray(purchaseOrderLines.orderId, rows.map((r) => r.order.id))) : [];
    const items = rows.map((r) => {
      const mine = lines.filter((l) => l.orderId === r.order.id);
      return { ...r.order, supplierName: r.supplierName, lines: mine.length, value: this.value(mine), arrived: mine.filter((l) => l.received >= l.quantity).length };
    });
    return { items, total, page: q.page, pageSize: q.pageSize };
  }

  // One order with its lines named, what has arrived of each, and the stock-ins that brought it.
  async order(shopId: string, id: string) {
    const [row] = await this.db
      .select({ order: purchaseOrders, supplierName: suppliers.name, supplierPhone: suppliers.phone, supplierAddress: suppliers.address })
      .from(purchaseOrders).innerJoin(suppliers, eq(suppliers.id, purchaseOrders.supplierId))
      .where(and(eq(purchaseOrders.id, id), eq(purchaseOrders.shopId, shopId)));
    if (!row) throw new AppError('NOT_FOUND');
    const lines = await this.db
      .select({
        id: purchaseOrderLines.id, lineNo: purchaseOrderLines.lineNo, variantId: purchaseOrderLines.variantId, quantity: purchaseOrderLines.quantity, unitCost: purchaseOrderLines.unitCost, received: purchaseOrderLines.received,
        name: products.name, nameBn: products.nameBn, variantName: variants.name, unit: units.symbol,
      })
      .from(purchaseOrderLines)
      .innerJoin(variants, eq(variants.id, purchaseOrderLines.variantId)).innerJoin(products, eq(products.id, variants.productId)).leftJoin(units, eq(units.id, products.unitId))
      .where(eq(purchaseOrderLines.orderId, id)).orderBy(purchaseOrderLines.lineNo);
    const receipts = await this.db
      .select({ id: purchaseReceipts.id, createdAt: purchaseReceipts.createdAt, lines: stockDocuments.lines, value: stockDocuments.value })
      .from(purchaseReceipts).innerJoin(stockDocuments, eq(stockDocuments.id, purchaseReceipts.id))
      .where(eq(purchaseReceipts.orderId, id)).orderBy(purchaseReceipts.createdAt);
    return { ...row.order, supplierName: row.supplierName, supplierPhone: row.supplierPhone, supplierAddress: row.supplierAddress, value: this.value(lines), lines, receipts };
  }

  // The supplier and every variant an order names must be live rows of this shop.
  private async check(tx: Pick<Db, 'select'>, shopId: string, dto: OrderDto) {
    const [supplier] = await tx.select({ id: suppliers.id }).from(suppliers).where(and(eq(suppliers.id, dto.supplierId), eq(suppliers.shopId, shopId), isNull(suppliers.deletedAt)));
    if (!supplier) throw new AppError('VALIDATION', [{ path: 'supplierId', message: 'unknown supplier' }]);
    const ids = dto.lines.map((l) => l.variantId);
    const known = await tx.select({ id: variants.id }).from(variants).where(and(eq(variants.shopId, shopId), isNull(variants.deletedAt), inArray(variants.id, ids)));
    if (known.length !== ids.length) throw new AppError('VALIDATION', [{ path: 'lines', message: 'unknown product' }]);
  }

  private lineRows = (shopId: string, orderId: string, dto: OrderDto) => dto.lines.map((l, i) => ({ shopId, orderId, lineNo: i + 1, variantId: l.variantId, quantity: l.quantity, unitCost: l.unitCost }));

  // The next number of the shop. Two orders made at the same moment would take the same one: the
  // unique index refuses the second, and it takes the next. No lock on the shop.
  async createOrder(ctx: RequestContext, dto: OrderDto) {
    const shopId = ctx.shopId!;
    await this.check(this.db, shopId, dto);
    for (let attempt = 0; ; attempt++) {
      try {
        const id = await this.db.transaction(async (tx) => {
          const [{ last }] = (await tx.select({ last: sql<number>`coalesce(max(${purchaseOrders.serial}), 0)::int` }).from(purchaseOrders).where(eq(purchaseOrders.shopId, shopId))) as [{ last: number }];
          const serial = last + 1;
          const [order] = await tx.insert(purchaseOrders).values({ shopId, supplierId: dto.supplierId, serial, number: `PO-${String(serial).padStart(6, '0')}`, note: dto.note ?? null, createdBy: ctx.employeeId ?? null }).returning();
          await tx.insert(purchaseOrderLines).values(this.lineRows(shopId, order!.id, dto));
          await this.audit.record(ctx, { action: 'purchase_order.create', entity: 'purchase_order', entityId: order!.id, after: { number: order!.number, lines: dto.lines.length } }, tx);
          return order!.id;
        });
        return this.order(shopId, id);
      } catch (e) {
        if (uniqueViolation(e) === 'purchase_orders_shop_serial' && attempt < 5) continue;
        throw e;
      }
    }
  }

  // Only a draft is changed: once sent, the supplier has it as it was.
  async updateOrder(ctx: RequestContext, id: string, dto: UpdateOrderDto) {
    const shopId = ctx.shopId!;
    await this.check(this.db, shopId, dto);
    await this.db.transaction(async (tx) => {
      const mine = and(eq(purchaseOrders.id, id), eq(purchaseOrders.shopId, shopId));
      const [before] = await tx.select().from(purchaseOrders).where(mine);
      if (!before) throw new AppError('NOT_FOUND');
      if (before.status !== 'draft') throw new AppError('PURCHASE_ORDER_STATE');
      const [after] = await tx.update(purchaseOrders).set({ supplierId: dto.supplierId, note: dto.note ?? null, version: sql`${purchaseOrders.version} + 1`, updatedAt: new Date() }).where(and(mine, eq(purchaseOrders.version, dto.version), eq(purchaseOrders.status, 'draft'))).returning();
      if (!after) throw new AppError('VERSION_CONFLICT');
      await tx.delete(purchaseOrderLines).where(eq(purchaseOrderLines.orderId, id));
      await tx.insert(purchaseOrderLines).values(this.lineRows(shopId, id, dto));
      await this.audit.record(ctx, { action: 'purchase_order.update', entity: 'purchase_order', entityId: id, after: { lines: dto.lines.length } }, tx);
    });
    return this.order(shopId, id);
  }

  // draft -> sent; draft or sent -> cancelled, unless something has arrived: then the order is
  // closed by receiving the rest or left as it is, never called "cancelled".
  // One UPDATE decides: it names the states it may leave, so two people cannot both succeed.
  async setState(ctx: RequestContext, id: string, version: number, to: 'sent' | 'cancelled') {
    const shopId = ctx.shopId!;
    const mine = and(eq(purchaseOrders.id, id), eq(purchaseOrders.shopId, shopId));
    const [before] = await this.db.select().from(purchaseOrders).where(mine);
    if (!before) throw new AppError('NOT_FOUND');
    const from: Order['status'][] = to === 'sent' ? ['draft'] : ['draft', 'sent'];
    if (!from.includes(before.status)) throw new AppError('PURCHASE_ORDER_STATE');
    if (to === 'cancelled') {
      const [arrived] = await this.db.select({ id: purchaseReceipts.id }).from(purchaseReceipts).where(eq(purchaseReceipts.orderId, id)).limit(1);
      if (arrived) throw new AppError('PURCHASE_ORDER_STATE');
    }
    const [after] = await this.db
      .update(purchaseOrders)
      .set({ status: to, sentAt: to === 'sent' ? new Date() : before.sentAt, version: sql`${purchaseOrders.version} + 1`, updatedAt: new Date() })
      .where(and(mine, eq(purchaseOrders.version, version), inArray(purchaseOrders.status, from)))
      .returning();
    if (!after) throw new AppError('VERSION_CONFLICT');
    await this.audit.record(ctx, { action: `purchase_order.${to}`, entity: 'purchase_order', entityId: id, before: { status: before.status }, after: { status: to } });
    return this.order(shopId, id);
  }

  async removeOrder(ctx: RequestContext, id: string) {
    const mine = and(eq(purchaseOrders.id, id), eq(purchaseOrders.shopId, ctx.shopId!));
    const [order] = await this.db.select().from(purchaseOrders).where(mine);
    if (!order) throw new AppError('NOT_FOUND');
    if (order.status !== 'draft') throw new AppError('PURCHASE_ORDER_STATE');
    await this.db.transaction(async (tx) => {
      await tx.delete(purchaseOrderLines).where(eq(purchaseOrderLines.orderId, id));
      const gone = await tx.delete(purchaseOrders).where(and(mine, eq(purchaseOrders.status, 'draft'))).returning({ id: purchaseOrders.id });
      if (!gone.length) throw new AppError('PURCHASE_ORDER_STATE');
      await this.audit.record(ctx, { action: 'purchase_order.delete', entity: 'purchase_order', entityId: id, before: { number: order.number } }, tx);
    });
    return { deleted: true };
  }

  // ---------- receiving ----------

  // Goods arrive against a sent order. The stock comes in through the stock-in document
  // (StockService.move: level, moving average, batches), and in that same transaction the
  // order learns what arrived. Sent again with the same id, nothing happens twice: the stock
  // document is already there and its transaction, with this part in it, does not run again.
  // More may arrive than was ordered; an order is received when every line has its quantity.
  async receive(ctx: RequestContext, orderId: string, receiptId: string, dto: ReceiveDto) {
    const shopId = ctx.shopId!;
    const [order] = await this.db.select().from(purchaseOrders).where(and(eq(purchaseOrders.id, orderId), eq(purchaseOrders.shopId, shopId)));
    if (!order) throw new AppError('NOT_FOUND');
    const lines = await this.db.select().from(purchaseOrderLines).where(eq(purchaseOrderLines.orderId, orderId));
    const [again] = await this.db.select({ id: purchaseReceipts.id }).from(purchaseReceipts).where(and(eq(purchaseReceipts.id, receiptId), eq(purchaseReceipts.orderId, orderId)));
    if (!again && order.status !== 'sent') throw new AppError('PURCHASE_ORDER_STATE');
    const arrived = dto.lines.map((l) => ({ ...l, line: lines.find((x) => x.id === l.lineId) }));
    if (arrived.some((a) => !a.line)) throw new AppError('VALIDATION', [{ path: 'lines', message: 'a line that is not on this order' }]);

    await this.stockDocuments.put(
      ctx, receiptId,
      { type: 'in', hold: false, reason: `${order.number}`, lines: arrived.map((a) => ({ variantId: a.line!.variantId, quantity: a.quantity, unitCost: a.unitCost, ...(a.batchNo ? { batchNo: a.batchNo } : {}), ...(a.expiry ? { expiry: a.expiry } : {}) })) },
      async (tx: Tx) => {
        // Still sent? One UPDATE asks and answers, so an order cancelled this instant refuses the goods.
        const [held] = await tx.update(purchaseOrders).set({ updatedAt: new Date() }).where(and(eq(purchaseOrders.id, orderId), eq(purchaseOrders.status, 'sent'))).returning({ id: purchaseOrders.id });
        if (!held) throw new AppError('PURCHASE_ORDER_STATE');
        await tx.insert(purchaseReceipts).values({ id: receiptId, shopId, orderId });
        for (const a of [...arrived].sort((x, y) => (x.lineId < y.lineId ? -1 : 1))) {
          await tx.update(purchaseOrderLines).set({ received: sql`${purchaseOrderLines.received} + ${a.quantity}` }).where(eq(purchaseOrderLines.id, a.lineId));
        }
        const [{ missing }] = (await tx.select({ missing: sql<number>`count(*) filter (where ${purchaseOrderLines.received} < ${purchaseOrderLines.quantity})::int` }).from(purchaseOrderLines).where(eq(purchaseOrderLines.orderId, orderId))) as [{ missing: number }];
        await tx.update(purchaseOrders).set({ status: missing === 0 ? 'received' : 'sent', version: sql`${purchaseOrders.version} + 1` }).where(eq(purchaseOrders.id, orderId));
      },
    );
    return this.order(shopId, orderId);
  }
}

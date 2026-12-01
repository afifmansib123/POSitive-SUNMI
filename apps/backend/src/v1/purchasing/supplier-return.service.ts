import { Injectable } from '@nestjs/common';
import { and, count, desc, eq, isNull, sql } from 'drizzle-orm';
import { AppError } from '../../common/app-error.js';
import type { RequestContext } from '../../common/request-context.js';
import { type Db, InjectDb } from '../../db/db.module.js';
import { type Tx, uniqueViolation } from '../catalogue/catalogue-writer.js';
import { products, variants } from '../catalogue/product/schemas/product.schema.js';
import { units } from '../catalogue/unit/schemas/unit.schema.js';
import { stockDocuments, stockMovements } from '../stock/schemas/stock.schema.js';
import { StockDocumentService } from '../stock/stock-document.service.js';
import { costOf } from '../stock/stock.service.js';
import type { SupplierReturnDto } from './purchasing.dto.js';
import { purchaseOrders, purchaseReceipts, supplierReturns, suppliers } from './schemas/purchasing.schema.js';

// Goods sent back to a supplier (WS-058).
// A return IS a stock-out document of chapter 8, as a receipt is a stock-in: the level and the
// stock's value fall at the moving average cost and the dated batches are reduced, all by
// StockService.move. In that document's transaction a row is stored that says to whom the
// goods went, under which number, and what they were worth: what the supplier owes for them.
@Injectable()
export class SupplierReturnService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly stockDocuments: StockDocumentService,
  ) {}

  async list(shopId: string, q: { supplierId?: string; page: number; pageSize: number }) {
    const where = and(eq(supplierReturns.shopId, shopId), q.supplierId ? eq(supplierReturns.supplierId, q.supplierId) : undefined);
    const items = await this.db
      .select({ id: supplierReturns.id, number: supplierReturns.number, supplierId: supplierReturns.supplierId, supplierName: suppliers.name, createdAt: supplierReturns.createdAt, lines: stockDocuments.lines, amount: supplierReturns.amount, note: supplierReturns.note })
      .from(supplierReturns).innerJoin(suppliers, eq(suppliers.id, supplierReturns.supplierId)).innerJoin(stockDocuments, eq(stockDocuments.id, supplierReturns.id))
      .where(where).orderBy(desc(supplierReturns.serial)).limit(q.pageSize).offset((q.page - 1) * q.pageSize);
    const [{ total, amount }] = (await this.db.select({ total: count(), amount: sql<number>`coalesce(sum(${supplierReturns.amount}), 0)`.mapWith(Number) }).from(supplierReturns).where(where)) as [{ total: number; amount: number }];
    return { items, total, amount, page: q.page, pageSize: q.pageSize };
  }

  // One return: to whom, and each line at what the stock valued it when it left.
  async get(shopId: string, id: string) {
    const [row] = await this.db
      .select({ ret: supplierReturns, supplierName: suppliers.name, supplierPhone: suppliers.phone, supplierAddress: suppliers.address, orderId: purchaseReceipts.orderId, orderNumber: purchaseOrders.number })
      .from(supplierReturns).innerJoin(suppliers, eq(suppliers.id, supplierReturns.supplierId))
      .leftJoin(purchaseReceipts, eq(purchaseReceipts.id, supplierReturns.receiptId)).leftJoin(purchaseOrders, eq(purchaseOrders.id, purchaseReceipts.orderId))
      .where(and(eq(supplierReturns.id, id), eq(supplierReturns.shopId, shopId)));
    if (!row) throw new AppError('NOT_FOUND');
    const moved = await this.db
      .select({ variantId: stockMovements.variantId, quantity: stockMovements.quantity, unitCost: stockMovements.unitCost, name: products.name, nameBn: products.nameBn, variantName: variants.name, unit: units.symbol })
      .from(stockMovements)
      .innerJoin(variants, eq(variants.id, stockMovements.variantId)).innerJoin(products, eq(products.id, variants.productId)).leftJoin(units, eq(units.id, products.unitId))
      .where(and(eq(stockMovements.documentId, id), eq(stockMovements.shopId, shopId))).orderBy(products.name, variants.name, variants.id);
    const lines = moved.map((m) => ({ ...m, quantity: Math.abs(m.quantity), value: costOf(m.quantity, m.unitCost) }));
    return { ...row.ret, supplierName: row.supplierName, supplierPhone: row.supplierPhone, supplierAddress: row.supplierAddress, orderId: row.orderId, orderNumber: row.orderNumber, lines };
  }

  // Stored under the id its sender made; sent again, it is answered from what is stored.
  // The number is the shop's next, found as an order's is: the unique constraint refuses a
  // second with the same serial, the whole document rolls back, and it is tried again.
  async put(ctx: RequestContext, id: string, dto: SupplierReturnDto) {
    const shopId = ctx.shopId!;
    const [supplier] = await this.db.select().from(suppliers).where(and(eq(suppliers.id, dto.supplierId), eq(suppliers.shopId, shopId), isNull(suppliers.deletedAt)));
    if (!supplier) throw new AppError('VALIDATION', [{ path: 'supplierId', message: 'unknown supplier' }]);
    if (dto.receiptId) {
      // "these came with that delivery": the delivery must be one of this supplier's
      const [receipt] = await this.db.select({ id: purchaseReceipts.id }).from(purchaseReceipts).innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseReceipts.orderId))
        .where(and(eq(purchaseReceipts.id, dto.receiptId), eq(purchaseReceipts.shopId, shopId), eq(purchaseOrders.supplierId, dto.supplierId)));
      if (!receipt) throw new AppError('VALIDATION', [{ path: 'receiptId', message: 'not a delivery of this supplier' }]);
    }
    const document = { type: 'out' as const, hold: false, reason: `Returned to ${supplier.name}${dto.note ? `: ${dto.note}` : ''}`.slice(0, 200), lines: dto.lines };
    for (let attempt = 0; ; attempt++) {
      try {
        await this.stockDocuments.put(ctx, id, document, async (tx: Tx) => {
          const [{ last }] = (await tx.select({ last: sql<number>`coalesce(max(${supplierReturns.serial}), 0)::int` }).from(supplierReturns).where(eq(supplierReturns.shopId, shopId))) as [{ last: number }];
          // what left, at what the stock valued it: the document's own value, which move() made
          const [doc] = await tx.select({ value: stockDocuments.value }).from(stockDocuments).where(eq(stockDocuments.id, id));
          await tx.insert(supplierReturns).values({ id, shopId, supplierId: dto.supplierId, serial: last + 1, number: `SR-${String(last + 1).padStart(6, '0')}`, receiptId: dto.receiptId ?? null, amount: Math.abs(doc!.value), note: dto.note ?? null, createdBy: ctx.employeeId ?? null });
        });
        break;
      } catch (e) {
        if (uniqueViolation(e) === 'supplier_returns_shop_serial' && attempt < 5) continue;
        throw e;
      }
    }
    return this.get(shopId, id);
  }
}

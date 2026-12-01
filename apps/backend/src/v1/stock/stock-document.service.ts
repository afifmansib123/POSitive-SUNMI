import { Injectable } from '@nestjs/common';
import { and, count, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { AppError } from '../../common/app-error.js';
import type { RequestContext } from '../../common/request-context.js';
import { type Db, InjectDb } from '../../db/db.module.js';
import type { Tx } from '../catalogue/catalogue-writer.js';
import { products, variants } from '../catalogue/product/schemas/product.schema.js';
import { units } from '../catalogue/unit/schemas/unit.schema.js';
import { AuditService } from '../platform/audit/audit.service.js';
import { PushService } from '../platform/push/push.service.js';
import type { StockDocumentDto } from './dto/stock.dto.js';
import { stockDocumentLines, stockDocuments, stockLevels } from './schemas/stock.schema.js';
import { costOf, type Move, StockService } from './stock.service.js';

@Injectable()
export class StockDocumentService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly stock: StockService,
    private readonly audit: AuditService,
    private readonly push: PushService,
  ) {}

  // PUT /stock-documents/:id
  //   in         goods arrive, at a cost, perhaps with a batch number and an expiry date
  //   out, loss  goods leave without a sale, with a reason
  //   stocktake  somebody counted; the books are corrected to the count
  // A document changes stock exactly once. Sent again it answers with what is stored. Only a
  // stocktake that is still held may be sent again with other lines.
  //
  // `also`: what must be stored with the document or not at all (chapter 30: an order learning what
  // arrived against it). It runs inside the document's transaction, once, when the document is
  // stored; a document sent again is answered from what is stored and `also` does not run.
  async put(ctx: RequestContext, id: string, dto: StockDocumentDto, also?: (tx: Tx) => Promise<void>) {
    const shopId = ctx.shopId!;
    const requestHash = createHash('sha256').update(JSON.stringify(dto)).digest('hex');
    const [existing] = await this.db.select().from(stockDocuments).where(eq(stockDocuments.id, id));
    if (existing) {
      if (existing.shopId !== shopId) throw new AppError('NOT_FOUND');
      if (existing.requestHash === requestHash) return this.get(shopId, id);
      if (existing.status !== 'held' || dto.type !== 'stocktake') throw new AppError('STOCK_DOCUMENT_SUBMITTED');
    }
    const ids = [...new Set(dto.lines.map((l) => l.variantId))];
    const known = await this.db.select({ id: variants.id }).from(variants).where(and(eq(variants.shopId, shopId), isNull(variants.deletedAt), inArray(variants.id, ids)));
    if (known.length !== ids.length) throw new AppError('VALIDATION', [{ path: 'lines', message: 'unknown product' }]);

    const now = new Date();
    const changed = await this.db.transaction(async (tx) => {
      // One row decides who goes first when the same document arrives twice at once.
      const [doc] = await tx
        .insert(stockDocuments)
        .values({ id, shopId, type: dto.type, status: dto.hold ? 'held' : 'submitted', reason: dto.reason ?? null, createdBy: ctx.employeeId ?? null, terminalId: ctx.terminalId ?? null, requestHash, lines: dto.lines.length, submittedAt: dto.hold ? null : now })
        .onConflictDoUpdate({ target: stockDocuments.id, set: { status: dto.hold ? 'held' : 'submitted', reason: dto.reason ?? null, requestHash, lines: dto.lines.length, submittedAt: dto.hold ? null : now }, setWhere: eq(stockDocuments.status, 'held') })
        .returning({ id: stockDocuments.id });
      if (!doc) return null; // it was submitted by the other request in the meantime
      await tx.delete(stockDocumentLines).where(eq(stockDocumentLines.documentId, id)); // a held count being replaced
      const lines = dto.lines.map((l, i) => ({ documentId: id, lineNo: i + 1, variantId: l.variantId, quantity: l.quantity, unitCost: l.unitCost ?? null, batchNo: l.batchNo ?? null, expiry: l.expiry ?? null, systemQuantity: null as number | null, difference: null as number | null }));
      let value = 0;

      if (dto.type === 'stocktake' && !dto.hold) {
        // Correct the books to the count. Each level is locked while it is read, so a sale that
        // slips in between "read" and "correct" cannot be lost. Sorted, like every stock change.
        const moves: Move[] = [];
        for (const line of [...lines].sort((a, b) => (a.variantId < b.variantId ? -1 : 1))) {
          await tx.insert(stockLevels).values({ shopId, variantId: line.variantId }).onConflictDoNothing();
          const [level] = await tx.select({ quantity: stockLevels.quantity }).from(stockLevels).where(and(eq(stockLevels.shopId, shopId), eq(stockLevels.variantId, line.variantId))).for('update');
          line.systemQuantity = level!.quantity;
          line.difference = line.quantity - level!.quantity;
          if (line.difference !== 0) moves.push({ variantId: line.variantId, quantity: line.difference, type: 'stocktake', note: `counted ${line.quantity / 1000}, books said ${level!.quantity / 1000}` });
        }
        for (const m of await this.stock.move(tx, shopId, id, now, moves)) value += Math.sign(moves.find((x) => x.variantId === m.variantId)!.quantity) * costOf(moves.find((x) => x.variantId === m.variantId)!.quantity, m.unitCost);
      } else if (dto.type !== 'stocktake') {
        const sign = dto.type === 'in' ? 1 : -1;
        const type = dto.type === 'in' ? 'stock_in' : dto.type === 'out' ? 'stock_out' : 'loss';
        const moved = await this.stock.move(tx, shopId, id, now, dto.lines.map((l) => ({
          variantId: l.variantId, quantity: sign * l.quantity, type,
          ...(dto.type === 'in' ? { unitCost: l.unitCost!, batch: { batchNo: l.batchNo, expiry: l.expiry } } : {}),
          ...(dto.reason ? { note: dto.reason } : {}),
        })));
        moved.forEach((m, i) => { value += sign * costOf(dto.lines[i]!.quantity, m.unitCost); });
      }
      await tx.insert(stockDocumentLines).values(lines);
      await tx.update(stockDocuments).set({ value }).where(eq(stockDocuments.id, id));
      if (also) await also(tx);
      await this.audit.record(ctx, { action: `stock.${dto.type}${dto.hold ? '.hold' : ''}`, entity: 'stock_document', entityId: id, after: { lines: lines.length, value, reason: dto.reason } }, tx);
      return dto.hold ? [] : ids;
    });
    if (changed === null) return this.get(shopId, id);
    if (changed.length) this.push.publish(shopId, 'stock.changed', { variantIds: changed.slice(0, 200) });
    return this.get(shopId, id);
  }

  async get(shopId: string, id: string) {
    const [doc] = await this.db.select().from(stockDocuments).where(and(eq(stockDocuments.id, id), eq(stockDocuments.shopId, shopId)));
    if (!doc) throw new AppError('NOT_FOUND');
    const { requestHash: _, ...rest } = doc;
    // Each line with what it is called, so a document can be read by a person (chapter 24). A
    // product deleted since still has its name: rows are marked, never removed.
    const lines = await this.db
      .select({ line: stockDocumentLines, name: products.name, nameBn: products.nameBn, variantName: variants.name, unit: units.symbol })
      .from(stockDocumentLines)
      .leftJoin(variants, eq(variants.id, stockDocumentLines.variantId)).leftJoin(products, eq(products.id, variants.productId)).leftJoin(units, eq(units.id, products.unitId))
      .where(eq(stockDocumentLines.documentId, id)).orderBy(stockDocumentLines.lineNo);
    return { ...rest, items: lines.map(({ line, ...names }) => ({ ...line, ...names })) };
  }

  async list(shopId: string, q: { type?: string; status?: string; page: number; pageSize: number }) {
    const where = and(eq(stockDocuments.shopId, shopId), q.type ? eq(stockDocuments.type, q.type) : undefined, q.status ? eq(stockDocuments.status, q.status) : undefined);
    const [{ total }] = (await this.db.select({ total: count() }).from(stockDocuments).where(where)) as [{ total: number }];
    const items = await this.db
      .select({ id: stockDocuments.id, type: stockDocuments.type, status: stockDocuments.status, reason: stockDocuments.reason, lines: stockDocuments.lines, value: stockDocuments.value, createdAt: stockDocuments.createdAt, submittedAt: stockDocuments.submittedAt })
      .from(stockDocuments).where(where).orderBy(desc(stockDocuments.createdAt), sql`${stockDocuments.id}`).limit(q.pageSize).offset((q.page - 1) * q.pageSize);
    return { items, total, page: q.page, pageSize: q.pageSize };
  }
}

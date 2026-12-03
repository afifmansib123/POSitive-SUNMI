import { Injectable } from '@nestjs/common';
import { and, count, desc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { createHash } from 'node:crypto';
import { AppError } from '../../common/app-error.js';
import type { RequestContext } from '../../common/request-context.js';
import { type Db, InjectDb } from '../../db/db.module.js';
import { uniqueViolation } from '../catalogue/catalogue-writer.js';
import { products, variants } from '../catalogue/product/schemas/product.schema.js';
import { units } from '../catalogue/unit/schemas/unit.schema.js';
import { employees } from '../organization/employee/schemas/employee.schema.js';
import { shops } from '../organization/shop/schemas/shop.schema.js';
import { AuditService } from '../platform/audit/audit.service.js';
import { PushService } from '../platform/push/push.service.js';
import type { ListTransfersDto, ReceiveDto, TransferDto } from './dto/transfer.dto.js';
import { type CarriedBatch, stockTransferLines, stockTransfers } from './schemas/transfer.schema.js';
import { costOf, type Move, StockService } from './stock.service.js';

// What arrived of one line, spread over the dated goods it left with: the earliest expiry is
// filled first, what has no date last. Pure, so it can be read and tested by itself.
//   sent 20 = 12 of batch A + 8 undated, 18 arrived  ->  12 of A, 6 undated
export function arrived(received: number, batches: CarriedBatch[]): { batchNo: string | null; expiry: string | null; quantity: number }[] {
  const parts: { batchNo: string | null; expiry: string | null; quantity: number }[] = [];
  let left = received;
  for (const b of batches) {
    if (left <= 0) break;
    const take = Math.min(left, b.quantity);
    parts.push({ batchNo: b.batchNo, expiry: b.expiry, quantity: take });
    left -= take;
  }
  if (left > 0) parts.push({ batchNo: null, expiry: null, quantity: left });
  return parts;
}

// Goods between the shops of one owner (WS-061, AC-29).
//
//   send     the stock leaves the sending shop, at that shop's average cost. From now it is
//            "in transit": in neither shop.
//   receive  the other shop says, line by line, how much arrived. That much enters its stock, at
//            the cost it left with and with its batch and expiry. What did not arrive is written
//            on the transfer as the difference and enters nobody's stock.
//   cancel   the sender takes it back while nobody has received it.
//
// Every change of stock goes through StockService.move, like a sale's or a stock document's, with
// the transfer's id as the document. A transfer changes each shop's stock exactly once: the
// state is changed by one UPDATE ... WHERE status = 'in_transit', and only the request whose
// UPDATE found the row goes on.
@Injectable()
export class TransferService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly stock: StockService,
    private readonly audit: AuditService,
    private readonly push: PushService,
  ) {}

  private async groupOf(shopId: string) {
    const [row] = await this.db.select({ groupId: shops.groupId }).from(shops).where(eq(shops.id, shopId));
    return row!.groupId;
  }

  // GET /stock-transfers/shops: where this shop can send to. The other shops of the same owner.
  async shops(shopId: string) {
    return this.db.select({ id: shops.id, code: shops.code, name: shops.name, nameBn: shops.nameBn }).from(shops)
      .where(and(eq(shops.groupId, await this.groupOf(shopId)), ne(shops.id, shopId))).orderBy(shops.createdAt, shops.id);
  }

  // PUT /stock-transfers/:id: send. The id is the sender's, so the same transfer sent twice is
  // sent once.
  async send(ctx: RequestContext, id: string, dto: TransferDto) {
    const shopId = ctx.shopId!;
    const requestHash = createHash('sha256').update(JSON.stringify(dto)).digest('hex');
    const [existing] = await this.db.select().from(stockTransfers).where(eq(stockTransfers.id, id));
    if (existing) {
      if (existing.fromShopId !== shopId) throw new AppError('NOT_FOUND');
      if (existing.requestHash === requestHash) return this.get(shopId, id);
      throw new AppError('STOCK_DOCUMENT_SUBMITTED');
    }
    const groupId = await this.groupOf(shopId);
    const [to] = await this.db.select({ id: shops.id, code: shops.code }).from(shops).where(and(eq(shops.id, dto.toShopId), eq(shops.groupId, groupId), ne(shops.id, shopId)));
    if (!to) throw new AppError('VALIDATION', [{ path: 'toShopId', message: 'not another shop of this owner' }]);

    // What is sent, in the sender's catalogue.
    const ids = dto.lines.map((l) => l.variantId);
    const mine = await this.db.select({ id: variants.id, sourceId: variants.sourceId, name: products.name, variantName: variants.name })
      .from(variants).innerJoin(products, eq(products.id, variants.productId))
      .where(and(eq(variants.shopId, shopId), isNull(variants.deletedAt), inArray(variants.id, ids)));
    if (mine.length !== ids.length) throw new AppError('VALIDATION', [{ path: 'lines', message: 'unknown product' }]);
    // The same thing in the receiver's catalogue. Two shops hold the same product when both rows
    // are tied to the same row of the owner's list (chapter 38): the list's own row has no
    // source, a pushed copy points at it. So "which row of the list" is source ?? id on both sides.
    const keyOf = new Map(mine.map((v) => [v.id, v.sourceId ?? v.id]));
    const keys = [...new Set(keyOf.values())];
    const theirs = await this.db.select({ id: variants.id, sourceId: variants.sourceId }).from(variants)
      .where(and(eq(variants.shopId, to.id), isNull(variants.deletedAt), or(inArray(variants.id, keys), inArray(variants.sourceId, keys))));
    const there = new Map(theirs.map((v) => [v.sourceId ?? v.id, v.id]));
    const untied = dto.lines.map((l, i) => ({ i, v: mine.find((m) => m.id === l.variantId)! })).filter(({ v }) => !there.has(keyOf.get(v.id)!));
    if (untied.length) throw new AppError('TRANSFER_NOT_TIED', untied.map(({ i, v }) => ({ path: `lines.${i}`, message: [v.name, v.variantName].filter(Boolean).join(' ') })));

    const now = new Date();
    // The number is the group's next, found as a supplier return's is: the unique constraint
    // refuses a second with the same serial, everything rolls back, and it is tried again.
    for (let attempt = 0; ; attempt++) {
      try {
        await this.db.transaction(async (tx) => {
          const [{ last }] = (await tx.select({ last: sql<number>`coalesce(max(${stockTransfers.serial}), 0)::int` }).from(stockTransfers).where(eq(stockTransfers.groupId, groupId))) as [{ last: number }];
          const number = `TR-${String(last + 1).padStart(6, '0')}`;
          await tx.insert(stockTransfers).values({ id, groupId, fromShopId: shopId, toShopId: to.id, serial: last + 1, number, note: dto.note ?? null, lines: dto.lines.length, value: 0, sentBy: ctx.employeeId ?? null, sentAt: now, requestHash });
          const moved = await this.stock.move(tx, shopId, id, now, dto.lines.map((l): Move => ({ variantId: l.variantId, quantity: -l.quantity, type: 'transfer_out', note: `${number} to ${to.code}` })));
          let value = 0;
          await tx.insert(stockTransferLines).values(dto.lines.map((l, i) => {
            value += costOf(l.quantity, moved[i]!.unitCost);
            return { transferId: id, lineNo: i + 1, fromVariantId: l.variantId, toVariantId: there.get(keyOf.get(l.variantId)!)!, quantity: l.quantity, unitCost: moved[i]!.unitCost, batches: moved[i]!.taken };
          }));
          await tx.update(stockTransfers).set({ value }).where(eq(stockTransfers.id, id));
          await this.audit.record(ctx, { action: 'stock.transfer.send', entity: 'stock_transfer', entityId: id, after: { number, to: to.code, lines: dto.lines.length, value } }, tx);
        });
        break;
      } catch (e) {
        if (uniqueViolation(e) === 'stock_transfers_pkey') return this.get(shopId, id); // the same transfer, sent twice at once
        if (uniqueViolation(e) === 'stock_transfers_group_serial' && attempt < 5) continue;
        throw e;
      }
    }
    this.push.publish(shopId, 'stock.changed', { variantIds: ids.slice(0, 200) });
    return this.get(shopId, id);
  }

  // PUT /stock-transfers/:id/receive, asked by the shop the goods were sent to.
  async receive(ctx: RequestContext, id: string, dto: ReceiveDto) {
    const shopId = ctx.shopId!;
    const [transfer] = await this.db.select().from(stockTransfers).where(and(eq(stockTransfers.id, id), eq(stockTransfers.toShopId, shopId)));
    if (!transfer) throw new AppError('NOT_FOUND');
    const lines = await this.db.select().from(stockTransferLines).where(eq(stockTransferLines.transferId, id)).orderBy(stockTransferLines.lineNo);
    const said = new Map(dto.lines.map((l) => [l.lineNo, l.received]));
    const faults = [
      ...(said.size !== dto.lines.length ? [{ path: 'lines', message: 'a line is given twice' }] : []),
      ...lines.filter((l) => !said.has(l.lineNo)).map((l) => ({ path: `lines.${l.lineNo}`, message: 'say how much arrived' })),
      ...lines.filter((l) => (said.get(l.lineNo) ?? 0) > l.quantity).map((l) => ({ path: `lines.${l.lineNo}`, message: 'more than was sent' })),
      ...dto.lines.filter((l) => !lines.some((x) => x.lineNo === l.lineNo)).map((l) => ({ path: `lines.${l.lineNo}`, message: 'no such line' })),
    ];
    if (faults.length) throw new AppError('VALIDATION', faults);
    // Received already, with the same figures: the same request again. Anything else is too late.
    const same = () => transfer.status === 'received' && lines.every((l) => l.received === said.get(l.lineNo));
    if (transfer.status !== 'in_transit') {
      if (same()) return this.get(shopId, id);
      throw new AppError('TRANSFER_NOT_IN_TRANSIT');
    }

    const now = new Date();
    const done = await this.db.transaction(async (tx) => {
      const receivedValue = lines.reduce((t, l) => t + costOf(said.get(l.lineNo)!, l.unitCost), 0);
      const [mine] = await tx.update(stockTransfers)
        .set({ status: 'received', receivedBy: ctx.employeeId ?? null, receivedAt: now, receiveNote: dto.note ?? null, receivedValue, differenceValue: transfer.value - receivedValue })
        .where(and(eq(stockTransfers.id, id), eq(stockTransfers.status, 'in_transit'))).returning({ id: stockTransfers.id });
      if (!mine) return false; // received or taken back by another request in the meantime
      const moves: Move[] = [];
      for (const l of lines) {
        const got = said.get(l.lineNo)!;
        await tx.update(stockTransferLines).set({ received: got, difference: l.quantity - got }).where(eq(stockTransferLines.id, l.id));
        for (const part of arrived(got, l.batches)) moves.push({ variantId: l.toVariantId, quantity: part.quantity, type: 'transfer_in', unitCost: l.unitCost, batch: { batchNo: part.batchNo, expiry: part.expiry }, note: transfer.number });
      }
      await this.stock.move(tx, shopId, id, now, moves);
      await this.audit.record(ctx, { action: 'stock.transfer.receive', entity: 'stock_transfer', entityId: id, after: { number: transfer.number, receivedValue, differenceValue: transfer.value - receivedValue } }, tx);
      return true;
    });
    if (!done) {
      const [again] = await this.db.select({ status: stockTransfers.status }).from(stockTransfers).where(eq(stockTransfers.id, id));
      const stored = await this.db.select().from(stockTransferLines).where(eq(stockTransferLines.transferId, id));
      if (again!.status === 'received' && stored.every((l) => l.received === said.get(l.lineNo))) return this.get(shopId, id);
      throw new AppError('TRANSFER_NOT_IN_TRANSIT');
    }
    this.push.publish(shopId, 'stock.changed', { variantIds: lines.map((l) => l.toVariantId).slice(0, 200) });
    return this.get(shopId, id);
  }

  // PUT /stock-transfers/:id/cancel, asked by the sender: the goods never left after all. They
  // come back at the cost they left with, with their batch and expiry.
  async cancel(ctx: RequestContext, id: string) {
    const shopId = ctx.shopId!;
    const [transfer] = await this.db.select().from(stockTransfers).where(and(eq(stockTransfers.id, id), eq(stockTransfers.fromShopId, shopId)));
    if (!transfer) throw new AppError('NOT_FOUND');
    if (transfer.status === 'cancelled') return this.get(shopId, id);
    if (transfer.status !== 'in_transit') throw new AppError('TRANSFER_NOT_IN_TRANSIT');
    const lines = await this.db.select().from(stockTransferLines).where(eq(stockTransferLines.transferId, id)).orderBy(stockTransferLines.lineNo);
    const now = new Date();
    const done = await this.db.transaction(async (tx) => {
      const [mine] = await tx.update(stockTransfers).set({ status: 'cancelled', cancelledAt: now }).where(and(eq(stockTransfers.id, id), eq(stockTransfers.status, 'in_transit'))).returning({ id: stockTransfers.id });
      if (!mine) return false;
      const moves: Move[] = lines.flatMap((l) => arrived(l.quantity, l.batches).map((part): Move => ({ variantId: l.fromVariantId, quantity: part.quantity, type: 'transfer_out', unitCost: l.unitCost, batch: { batchNo: part.batchNo, expiry: part.expiry }, note: `${transfer.number} taken back` })));
      await this.stock.move(tx, shopId, id, now, moves);
      await this.audit.record(ctx, { action: 'stock.transfer.cancel', entity: 'stock_transfer', entityId: id, after: { number: transfer.number } }, tx);
      return true;
    });
    if (!done) {
      const [again] = await this.db.select({ status: stockTransfers.status }).from(stockTransfers).where(eq(stockTransfers.id, id));
      if (again!.status !== 'cancelled') throw new AppError('TRANSFER_NOT_IN_TRANSIT');
      return this.get(shopId, id);
    }
    this.push.publish(shopId, 'stock.changed', { variantIds: lines.map((l) => l.fromVariantId).slice(0, 200) });
    return this.get(shopId, id);
  }

  // One transfer, for either of its two shops. Each shop reads the lines under the names of its
  // own catalogue; `side` says which of the two is asking.
  async get(shopId: string, id: string) {
    const from = alias(shops, 'from_shop'), to = alias(shops, 'to_shop'), sender = alias(employees, 'sender'), receiver = alias(employees, 'receiver');
    const [row] = await this.db
      .select({ t: stockTransfers, fromCode: from.code, fromName: from.name, toCode: to.code, toName: to.name, sentByName: sender.name, receivedByName: receiver.name })
      .from(stockTransfers).innerJoin(from, eq(from.id, stockTransfers.fromShopId)).innerJoin(to, eq(to.id, stockTransfers.toShopId))
      .leftJoin(sender, eq(sender.id, stockTransfers.sentBy)).leftJoin(receiver, eq(receiver.id, stockTransfers.receivedBy))
      .where(and(eq(stockTransfers.id, id), or(eq(stockTransfers.fromShopId, shopId), eq(stockTransfers.toShopId, shopId))));
    if (!row) throw new AppError('NOT_FOUND');
    const { requestHash: _, ...t } = row.t;
    const side = t.fromShopId === shopId ? ('from' as const) : ('to' as const);
    const variantId = side === 'from' ? stockTransferLines.fromVariantId : stockTransferLines.toVariantId;
    const items = await this.db
      .select({ line: stockTransferLines, name: products.name, nameBn: products.nameBn, variantName: variants.name, unit: units.symbol })
      .from(stockTransferLines).leftJoin(variants, eq(variants.id, variantId)).leftJoin(products, eq(products.id, variants.productId)).leftJoin(units, eq(units.id, products.unitId))
      .where(eq(stockTransferLines.transferId, id)).orderBy(stockTransferLines.lineNo);
    return {
      ...t, side, from: { id: t.fromShopId, code: row.fromCode, name: row.fromName }, to: { id: t.toShopId, code: row.toCode, name: row.toName },
      sentByName: row.sentByName, receivedByName: row.receivedByName,
      items: items.map(({ line, ...names }) => ({ lineNo: line.lineNo, variantId: side === 'from' ? line.fromVariantId : line.toVariantId, quantity: line.quantity, unitCost: line.unitCost, batches: line.batches, received: line.received, difference: line.difference, ...names })),
    };
  }

  // GET /stock-transfers: what this shop sent and what was sent to it, newest first.
  async list(shopId: string, q: ListTransfersDto) {
    const from = alias(shops, 'from_shop'), to = alias(shops, 'to_shop');
    const where = and(
      q.direction === 'out' ? eq(stockTransfers.fromShopId, shopId) : q.direction === 'in' ? eq(stockTransfers.toShopId, shopId) : or(eq(stockTransfers.fromShopId, shopId), eq(stockTransfers.toShopId, shopId)),
      q.status ? eq(stockTransfers.status, q.status) : undefined,
    );
    const [{ total }] = (await this.db.select({ total: count() }).from(stockTransfers).where(where)) as [{ total: number }];
    const items = await this.db
      .select({ id: stockTransfers.id, number: stockTransfers.number, status: stockTransfers.status, fromShopId: stockTransfers.fromShopId, toShopId: stockTransfers.toShopId, fromCode: from.code, fromName: from.name, toCode: to.code, toName: to.name, lines: stockTransfers.lines, value: stockTransfers.value, differenceValue: stockTransfers.differenceValue, sentAt: stockTransfers.sentAt, receivedAt: stockTransfers.receivedAt })
      .from(stockTransfers).innerJoin(from, eq(from.id, stockTransfers.fromShopId)).innerJoin(to, eq(to.id, stockTransfers.toShopId))
      .where(where).orderBy(desc(stockTransfers.sentAt), desc(stockTransfers.serial)).limit(q.pageSize).offset((q.page - 1) * q.pageSize);
    return { items: items.map((t) => ({ ...t, side: t.fromShopId === shopId ? 'from' : 'to' })), total, page: q.page, pageSize: q.pageSize };
  }
}

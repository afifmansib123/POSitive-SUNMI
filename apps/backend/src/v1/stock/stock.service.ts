import { Injectable } from '@nestjs/common';
import { and, asc, eq, gt, sql } from 'drizzle-orm';
import { mulDiv } from '@positive/pricing';
import type { Tx } from '../catalogue/catalogue-writer.js';
import { type MovementType, stockBatches, stockDocumentLines, stockDocuments, stockLevels, stockMovements } from './schemas/stock.schema.js';

export interface Move {
  variantId: string;
  quantity: number; // signed thousandths: + in, - out
  type: MovementType;
  unitCost?: number; // given for stock coming in at a known cost; it changes the average
  batch?: { batchNo?: string | null; expiry?: string | null }; // stock-in only
  note?: string;
}
export interface Moved {
  variantId: string;
  quantity: number; // the level afterwards
  avgCost: number;
  unitCost: number; // what this movement was valued at
  wentNegative: boolean;
  // For stock going out: the dated goods it was taken from, earliest expiry first. What a
  // transfer needs to let them arrive with their batch and expiry (chapter 39).
  taken: { batchNo: string | null; expiry: string | null; quantity: number }[];
}

// The one way stock changes. Sales, refunds and stock documents all call move(), inside their
// own transaction, so the stock change is saved or undone together with the document.
@Injectable()
export class StockService {
  // No shop-wide lock (the rule since chapter 5). Two sales of one shop may run together.
  // What must not happen is two sales of the SAME variant each reading "10 left" and each writing
  // "9": so the level is never read and then written. One statement does both,
  //     update ... set quantity = quantity + (-1)
  // and the database makes two such statements on one row happen one after the other.
  // That statement also holds the row until the transaction ends. Two sales that hold rows the
  // other one wants would wait for each other for ever (a deadlock), so the variants are always
  // taken in the same order: sorted by id.
  async move(tx: Tx, shopId: string, documentId: string, at: Date, moves: Move[]): Promise<Moved[]> {
    const ordered = moves.map((m, i) => ({ m, i })).sort((a, b) => (a.m.variantId < b.m.variantId ? -1 : a.m.variantId > b.m.variantId ? 1 : a.i - b.i));
    const out: Moved[] = new Array(moves.length);

    for (const { m, i } of ordered) {
      const incoming = m.quantity > 0 && m.unitCost !== undefined;
      // Stock coming in at a cost moves the average: (what is there x old average + what comes x its cost) / both.
      // Stock that is not there (a negative level) carries no value into that sum.
      const average = incoming
        ? sql`case when greatest(${stockLevels.quantity}, 0) + ${m.quantity} = 0 then ${stockLevels.avgCost}
               else round((greatest(${stockLevels.quantity}, 0) * ${stockLevels.avgCost} + ${m.quantity}::numeric * ${m.unitCost!}) / (greatest(${stockLevels.quantity}, 0) + ${m.quantity})) end`
        : sql`${stockLevels.avgCost}`;
      const [level] = await tx
        .insert(stockLevels)
        .values({ shopId, variantId: m.variantId, quantity: m.quantity, avgCost: incoming ? m.unitCost! : 0, updatedAt: sql`clock_timestamp()` })
        .onConflictDoUpdate({
          target: [stockLevels.shopId, stockLevels.variantId],
          set: { quantity: sql`${stockLevels.quantity} + ${m.quantity}`, avgCost: average, updatedAt: sql`clock_timestamp()` },
        })
        .returning({ quantity: stockLevels.quantity, avgCost: stockLevels.avgCost });
      const unitCost = incoming ? m.unitCost! : level!.avgCost;

      let taken: Moved['taken'] = [];
      if (m.quantity < 0) taken = await this.takeFromBatches(tx, shopId, m.variantId, -m.quantity);
      else if (m.batch && (m.batch.batchNo || m.batch.expiry)) {
        await tx.insert(stockBatches).values({ shopId, variantId: m.variantId, batchNo: m.batch.batchNo ?? null, expiry: m.batch.expiry ?? null, received: m.quantity, remaining: m.quantity, unitCost, documentId, receivedAt: at });
      }
      await tx.insert(stockMovements).values({ shopId, variantId: m.variantId, type: m.type, quantity: m.quantity, balanceAfter: level!.quantity, unitCost, documentId, note: m.note ?? null, at });
      out[i] = { variantId: m.variantId, quantity: level!.quantity, avgCost: level!.avgCost, unitCost, wentNegative: m.quantity < 0 && level!.quantity < 0, taken };
    }
    return out;
  }

  // The one time rows of the ledger are removed: the opening stock of a trial import, taken back
  // (chapter 24, WS-030). The caller has made sure nothing else ever moved these variants, so
  // the level each of them had was this document's alone: it goes back to nothing, and the
  // movements, batches and lines go. The document stays, marked 'wiped', so its id is not used again.
  async erase(tx: Tx, shopId: string, documentId: string) {
    const [doc] = await tx.select({ type: stockDocuments.type }).from(stockDocuments).where(and(eq(stockDocuments.id, documentId), eq(stockDocuments.shopId, shopId))).for('update');
    if (!doc) return;
    if (doc.type !== 'opening') throw new Error('only an opening document can be erased');
    await tx.execute(sql`update stock_levels set quantity = 0, avg_cost = 0, updated_at = clock_timestamp()
      where shop_id = ${shopId} and variant_id in (select variant_id from stock_movements where document_id = ${documentId})`);
    await tx.delete(stockBatches).where(and(eq(stockBatches.shopId, shopId), eq(stockBatches.documentId, documentId)));
    await tx.delete(stockMovements).where(and(eq(stockMovements.shopId, shopId), eq(stockMovements.documentId, documentId)));
    await tx.delete(stockDocumentLines).where(eq(stockDocumentLines.documentId, documentId));
    await tx.update(stockDocuments).set({ status: 'wiped', lines: 0, value: 0 }).where(eq(stockDocuments.id, documentId));
  }

  // Earliest expiry first, then oldest received; batches without a date last (WS-040 to WS-042).
  // If the batches hold less than goes out, they are simply emptied: the level is the truth,
  // the batches say which dated goods are still on the shelf.
  private async takeFromBatches(tx: Tx, shopId: string, variantId: string, quantity: number) {
    const batches = await tx
      .select({ id: stockBatches.id, remaining: stockBatches.remaining, batchNo: stockBatches.batchNo, expiry: stockBatches.expiry })
      .from(stockBatches)
      .where(and(eq(stockBatches.shopId, shopId), eq(stockBatches.variantId, variantId), gt(stockBatches.remaining, 0)))
      .orderBy(sql`${stockBatches.expiry} asc nulls last`, asc(stockBatches.receivedAt), asc(stockBatches.id));
    let left = quantity;
    const taken: Moved['taken'] = [];
    for (const b of batches) {
      if (left <= 0) break;
      const take = Math.min(left, b.remaining);
      await tx.update(stockBatches).set({ remaining: b.remaining - take }).where(eq(stockBatches.id, b.id));
      taken.push({ batchNo: b.batchNo, expiry: b.expiry, quantity: take });
      left -= take;
    }
    return taken;
  }
}

// What `quantity` thousandths cost at `unitCost` poisha per unit.
export const costOf = (quantity: number, unitCost: number) => mulDiv(Math.abs(quantity), unitCost, 1000);

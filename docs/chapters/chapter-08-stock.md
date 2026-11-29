# Chapter 8: Stock

The shop now knows what it has. Every sale takes its goods off the shelf in the same transaction that stores it, refunds put them back, and stock documents (goods in, goods out, loss, stocktake) do the rest. Each change is written twice: as a line in a ledger that is never edited, and as the new level.

Tag `ch08`. 19 new end-to-end tests (161 in all). One commit before it, `ch07 fix`, repairs a test of chapter 7.

**How to read this chapter.** As before: each step says why, gives the commands in order, shows one file in full, then lists the files written the same way so you can open and compare them, and ends with a check.

```bash
git diff --stat ch07 ch08
git show ch08:apps/backend/src/v1/stock/stock.service.ts
```

All paths below are inside `apps/backend/`.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| Stock falls at settlement, in the same transaction, whatever the number of lines (WS-049) | 8.2, 8.3 |
| Sales are created without a per-shop lock (POS-060 to POS-062) | 8.2 |
| An offline sale deducts even below zero; negative stock is listed (OFF-07, OFF-08) | 8.3 |
| Stock check: allow, warn, require PIN, or block, per shop (POS-036) | 8.3 |
| Moving average cost per product per shop, used by every stock document (WS-052) | 8.2 |
| Stock-in, stock-out, loss, stocktake with hold and submit, document lists, movement log (WS-043 to WS-048) | 8.4 |
| Batches with expiry, consumed earliest first (WS-040 to WS-042) | 8.2 |
| Stock list with cost and value, low stock, expiry (WS-040) | 8.5 |
| Price and stock check, mark sold out (POS-035, POS-038) | 8.5 |
| Refund: stock back or written off (POS-122) | 8.3 |
| Stock documents wait for the connection (OFF-02) | 8.4 |

Not in this chapter: suppliers, purchase orders and supplier returns (chapter 16), transfers between shops (chapter 20), reorder suggestions (chapter 16), Excel export and the alerts (back-office chapters).

| Step | What it does | The file to understand |
| --- | --- | --- |
| 8.1 | The models: a ledger and a level | `stock.schema.ts` |
| 8.2 | The one way stock changes | `stock.service.ts` |
| 8.3 | Sales and refunds move stock | `SaleService.checkAndStore`, the stock part |
| 8.4 | Stock documents | `stock-document.service.ts` |
| 8.5 | Reading stock, and what terminals fetch | `stock-query.service.ts` |
| 8.6 | The routes, the demo, the tests | `stock.e2e-spec.ts` |

---

## 8.1 The models: a ledger and a level

**Why.** "How many do we have?" must be answered instantly, at every scan. "Why do we have that many?" must be answerable months later. One table cannot do both well, so stock is kept twice: a **ledger** of movements, one row per change, never edited; and a **level** per variant, which is the sum of that ledger, kept up to date in the same transaction.

**Commands**

```bash
mkdir -p src/v1/stock/schemas src/v1/stock/dto
# write the schema, add it to src/db/schema.ts, add `cost` to saleLines, then:
pnpm db:generate --name stock
pnpm db:migrate
```

**The file to understand:** `src/v1/stock/schemas/stock.schema.ts`.

```ts
import { bigint, boolean, date, index, integer, pgTable, primaryKey, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import { employees } from '../../organization/employee/schemas/employee.schema.js';
import { shops } from '../../organization/shop/schemas/shop.schema.js';

// Stock is kept twice, on purpose.
//   stock_movements  the ledger: one row for every change, never edited. It explains.
//   stock_levels     the figure: how much there is now. It answers fast.
// Every change writes both in one transaction, so the level is always the sum of its movements.

// How much of one variant one shop has. Quantities are thousandths, like everywhere, and MAY BE
// NEGATIVE: an offline sale is deducted even when the books say nothing is left (OFF-07).
export const stockLevels = pgTable(
  'stock_levels',
  {
    shopId: uuid().notNull().references(() => shops.id),
    // No foreign key to variants: a row is made by the first movement, and a sale never waits on the catalogue.
    variantId: uuid().notNull(),
    quantity: bigint({ mode: 'number' }).notNull().default(0),
    // Moving average cost of one unit, in poisha. Changed by stock coming in at a cost, by nothing else.
    avgCost: bigint({ mode: 'number' }).notNull().default(0),
    minStock: bigint({ mode: 'number' }), // at or below this the variant is "low"; empty = not watched
    soldOut: boolean().notNull().default(false), // marked by hand at the till (POS-038)
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.shopId, t.variantId] }), index('stock_levels_shop_updated').on(t.shopId, t.updatedAt)],
);

export const MOVEMENT_TYPES = ['sale', 'refund', 'stock_in', 'stock_out', 'loss', 'stocktake'] as const;
export type MovementType = (typeof MOVEMENT_TYPES)[number];

export const stockMovements = pgTable(
  'stock_movements',
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: uuid().notNull().references(() => shops.id),
    variantId: uuid().notNull(),
    type: varchar({ length: 12 }).$type<MovementType>().notNull(),
    quantity: bigint({ mode: 'number' }).notNull(), // + in, - out
    balanceAfter: bigint({ mode: 'number' }).notNull(),
    unitCost: bigint({ mode: 'number' }).notNull(), // what one unit was valued at in this movement
    documentId: uuid().notNull(), // the sale, the refund or the stock document that caused it
    note: varchar({ length: 200 }),
    at: timestamp({ withTimezone: true }).notNull(), // when it happened (the terminal's clock for a sale)
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('stock_movements_variant').on(t.shopId, t.variantId, t.createdAt), index('stock_movements_document').on(t.documentId)],
);

// Goods that came in together, with their expiry date. Going out, the earliest expiry is taken first.
export const stockBatches = pgTable(
  'stock_batches',
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: uuid().notNull().references(() => shops.id),
    variantId: uuid().notNull(),
    batchNo: varchar({ length: 40 }),
    expiry: date(),
    received: bigint({ mode: 'number' }).notNull(),
    remaining: bigint({ mode: 'number' }).notNull(),
    unitCost: bigint({ mode: 'number' }).notNull(),
    documentId: uuid().notNull(),
    receivedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [index('stock_batches_variant').on(t.shopId, t.variantId, t.expiry)],
);

// Stock-in, stock-out, loss and stocktake. The id comes from whoever makes the document
// (handheld or back office), so sending it twice changes nothing.
export const stockDocuments = pgTable(
  'stock_documents',
  {
    id: uuid().primaryKey(),
    shopId: uuid().notNull().references(() => shops.id),
    type: varchar({ length: 10 }).notNull(), // in | out | loss | stocktake
    // held: a stocktake that is still being counted; it has changed nothing yet.
    status: varchar({ length: 10 }).notNull().default('submitted'),
    reason: varchar({ length: 200 }),
    createdBy: uuid().references(() => employees.id),
    terminalId: uuid(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    submittedAt: timestamp({ withTimezone: true }),
    lines: integer().notNull().default(0),
    value: bigint({ mode: 'number' }).notNull().default(0), // what the document moved, at cost (signed)
    requestHash: varchar({ length: 64 }).notNull(),
  },
  (t) => [index('stock_documents_shop').on(t.shopId, t.createdAt)],
);

export const stockDocumentLines = pgTable(
  'stock_document_lines',
  {
    id: uuid().primaryKey().defaultRandom(),
    documentId: uuid().notNull().references(() => stockDocuments.id),
    lineNo: integer().notNull(),
    variantId: uuid().notNull(),
    quantity: bigint({ mode: 'number' }).notNull(), // in, out, loss: how much. stocktake: what was counted
    unitCost: bigint({ mode: 'number' }), // stock-in: what one unit cost
    batchNo: varchar({ length: 40 }),
    expiry: date(),
    // stocktake, filled at submit: what the books said, and the correction made
    systemQuantity: bigint({ mode: 'number' }),
    difference: bigint({ mode: 'number' }),
  },
  (t) => [index('stock_document_lines_document').on(t.documentId)],
);
```

What to notice:

- `stock_levels.quantity` **may be negative**. That is a requirement, not an accident (OFF-07).
- `stock_levels` has no foreign key to `variants`, like sale lines: nothing about stock may make a sale wait or fail.
- The migration ends with a hand-written line again: the shop manager of existing shops gets the new permission `OVERSELL`.

**Also changed:** `sale_lines.cost` (what the goods of the line cost the shop); permission `OVERSELL` for POS and handheld; two error codes, range 20xxxx; push action `stock.changed`.

---

## 8.2 The one way stock changes

**Why.** Sales, refunds and four kinds of stock document all change stock. If each did it its own way, one of them would forget the ledger, or the batches, or the order of locking. So there is one function, `move()`, and everything calls it inside its own transaction.

Two problems are solved in it, and both come from many sales happening at once.

**Lost updates.** Two sales of the same soap run together. Each reads "10 left", each writes "9". One bar has vanished from the books. The cure is never to read and then write: one statement says `quantity = quantity − 1`, and the database makes two such statements on one row happen one after the other.

**Deadlock.** That statement holds its row until the transaction ends. Sale A holds soap and wants tea; sale B holds tea and wants soap; both wait for ever. The cure is to always take rows in the same order: `move()` sorts by variant id first. Then B wants soap first too, waits for A, and both finish.

**The file to understand:** `src/v1/stock/stock.service.ts`.

```ts
import { Injectable } from '@nestjs/common';
import { and, asc, eq, gt, sql } from 'drizzle-orm';
import { mulDiv } from '@positive/pricing';
import type { Tx } from '../catalogue/catalogue-writer.js';
import { type MovementType, stockBatches, stockLevels, stockMovements } from './schemas/stock.schema.js';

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

      if (m.quantity < 0) await this.takeFromBatches(tx, shopId, m.variantId, -m.quantity);
      else if (m.batch && (m.batch.batchNo || m.batch.expiry)) {
        await tx.insert(stockBatches).values({ shopId, variantId: m.variantId, batchNo: m.batch.batchNo ?? null, expiry: m.batch.expiry ?? null, received: m.quantity, remaining: m.quantity, unitCost, documentId, receivedAt: at });
      }
      await tx.insert(stockMovements).values({ shopId, variantId: m.variantId, type: m.type, quantity: m.quantity, balanceAfter: level!.quantity, unitCost, documentId, note: m.note ?? null, at });
      out[i] = { variantId: m.variantId, quantity: level!.quantity, avgCost: level!.avgCost, unitCost, wentNegative: m.quantity < 0 && level!.quantity < 0 };
    }
    return out;
  }

  // Earliest expiry first, then oldest received; batches without a date last (WS-040 to WS-042).
  // If the batches hold less than goes out, they are simply emptied: the level is the truth,
  // the batches say which dated goods are still on the shelf.
  private async takeFromBatches(tx: Tx, shopId: string, variantId: string, quantity: number) {
    const batches = await tx
      .select({ id: stockBatches.id, remaining: stockBatches.remaining })
      .from(stockBatches)
      .where(and(eq(stockBatches.shopId, shopId), eq(stockBatches.variantId, variantId), gt(stockBatches.remaining, 0)))
      .orderBy(sql`${stockBatches.expiry} asc nulls last`, asc(stockBatches.receivedAt), asc(stockBatches.id));
    let left = quantity;
    for (const b of batches) {
      if (left <= 0) break;
      const take = Math.min(left, b.remaining);
      await tx.update(stockBatches).set({ remaining: b.remaining - take }).where(eq(stockBatches.id, b.id));
      left -= take;
    }
  }
}

// What `quantity` thousandths cost at `unitCost` poisha per unit.
export const costOf = (quantity: number, unitCost: number) => mulDiv(Math.abs(quantity), unitCost, 1000);
```

What to notice:

- **`insert ... on conflict do update`** makes the level row on the first movement and changes it on every later one, in one statement.
- **The moving average** changes only when stock comes in at a cost: (what is there × old average + what arrives × its cost) ÷ both. Stock going out is valued at the average and does not change it. `greatest(quantity, 0)`: stock that is not there carries no value into the sum.
- **Batches** are a second view of the same goods. Going out, the earliest expiry is emptied first. If the batches hold less than goes out, they are simply emptied; the level is the truth.
- **`clock_timestamp()`**, not `now()`: `now()` is the time the transaction *started*. Step 8.5 needs the time the row really changed.

---

## 8.3 Sales and refunds move stock

**The code to understand:** the stock part of `checkAndStore()` in `src/v1/sales/sale/sale.service.ts`. It replaced the comment `STOCK (chapter 8)` that chapter 5 left.

```ts
        // Stock falls here, in the sale's own transaction (WS-049): a sale that is not stored
        // deducts nothing, and one that is stored has deducted everything. Open-price lines and
        // items the catalogue does not know have no stock.
        const stocked = result.lines.filter((l) => l.variantId && names.has(l.variantId));
        const moved = await this.stock.move(tx, shopId, id, soldAt, stocked.map((l) => ({ variantId: l.variantId!, quantity: -l.quantity, type: 'sale' as const })));
        const costs = new Map(stocked.map((l, i) => [l.id, costOf(l.quantity, moved[i]!.unitCost)]));
        const short = [...new Map(moved.filter((m) => m.wentNegative).map((m) => [m.variantId, m.quantity])).entries()].map(([variantId, quantity]) => ({ variantId, quantity }));
        if (short.length) {
          // The sale took a variant below zero. An OFFLINE sale is past choosing: it is stored
          // and listed for the manager (OFF-07, OFF-08). Online the shop's policy decides.
          if (dto.offline) all.push({ code: 'stock_negative', detail: { short } });
          else if (oversell.policy === 'block') throw new AppError('STOCK_INSUFFICIENT', { short });
          else if (oversell.policy === 'pin' && !oversell.allowed) throw new OversellNeedsApproval(short);
        }
```

and, just before the transaction:

```ts
    // What to do if the sale takes stock below zero (POS-036, setting stock.oversell_policy):
    // allow and warn let it through (the warning is the terminal's job), pin wants someone who
    // may oversell, block refuses. Read NOW, before the transaction: see the note on store().
    const oversell = {
      policy: (await this.settings.all(shopId)).find((s) => s.key === 'stock.oversell_policy')!.value as string,
      allowed: Boolean(employeeId && (await this.pins.grants(employeeId)).permissions.includes(permissionCode(ctx.client, 'OVERSELL'))),
    };
    // Inside the transaction below, every query goes through `tx`. A query through `this.db`
    // would ask the pool for a SECOND connection while holding the first; twenty sales doing that
    // at once take every connection and wait for each other for ever.
```

What to notice:

- **A sale that is not stored deducts nothing.** Stock moves first inside the transaction; if anything after it fails (the number is taken, the policy says block), everything is undone together.
- **The oversell policy** is the shop's setting from chapter 2, finally used. Offline it does not apply: the goods left the shop hours ago, so the sale is stored and flagged `stock_negative` (OFF-07, OFF-08).
- **`OversellNeedsApproval`.** Only inside the transaction is it known that stock went below zero; a manager's approval cannot be used up in there. So the transaction throws, is undone, the approval is used up outside, and the sale is stored again with the go-ahead.
- **The cost of goods sold** is written on each sale line (`cost`), from the average at that moment. Reports of profit (chapter 9) read it; they never have to guess what something cost on the day.

**Written the same way:** `RefundService`, where chapter 7 left its `STOCK` comment. Goods marked `restock` come back; goods marked `write_off` come back and leave again as a `loss`, so the ledger shows both.

---

## 8.4 Stock documents

**Why.** Four documents, one shape: an id from whoever makes it, lines, and an effect that happens exactly once.

A **stocktake** has two lives. *Held*, it is a count in progress: stored, changing nothing, replaceable. *Submitted*, the books are corrected to the count, and the correction is measured against what the books said **at that moment**, not when counting began. That matters: a sale during the count must not be undone by the count.

**The file to understand:** `src/v1/stock/stock-document.service.ts`.

```ts
import { Injectable } from '@nestjs/common';
import { and, count, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { AppError } from '../../common/app-error.js';
import type { RequestContext } from '../../common/request-context.js';
import { type Db, InjectDb } from '../../db/db.module.js';
import { variants } from '../catalogue/product/schemas/product.schema.js';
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
  async put(ctx: RequestContext, id: string, dto: StockDocumentDto) {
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
    const lines = await this.db.select().from(stockDocumentLines).where(eq(stockDocumentLines.documentId, id)).orderBy(stockDocumentLines.lineNo);
    return { ...rest, items: lines };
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
```

What to notice:

- **`onConflictDoUpdate ... setWhere status = 'held'`**: the first statement of the transaction decides who goes on when the same document arrives twice at once. The loser gets no row back and answers with what is stored.
- **`.for('update')`** in the stocktake reads each level and locks it, so the difference is computed against a number no sale can change until the correction is saved. Sorted, like every stock change.
- Stock documents have no `offline` field and use the ordinary `@RequirePermission`: the requirements make them wait for a connection (OFF-02).

**Written around it:** `stock/dto/stock.dto.ts`. One DTO for the four types; `superRefine` holds the rules that depend on the type (a cost for stock-in, a reason for out and loss, only a stocktake can be held or count zero).

---

## 8.5 Reading stock, and what terminals fetch

**The file to understand:** `src/v1/stock/stock-query.service.ts`.

```ts
import { Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, gt, gte, ilike, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { AppError } from '../../common/app-error.js';
import type { RequestContext } from '../../common/request-context.js';
import { type Db, InjectDb } from '../../db/db.module.js';
import { products, variants } from '../catalogue/product/schemas/product.schema.js';
import { AuditService } from '../platform/audit/audit.service.js';
import { PushService } from '../platform/push/push.service.js';
import { stockBatches, stockLevels, stockMovements } from './schemas/stock.schema.js';

// Levels changed in the last moments before `since` are sent again (see levelsSince).
const OVERLAP_MS = 60_000;

@Injectable()
export class StockQueryService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly push: PushService,
  ) {}

  // The stock list of the back office: every variant on sale or with stock, with its value at cost.
  async list(shopId: string, q: { search?: string; filter: 'all' | 'low' | 'negative' | 'sold_out'; page: number; pageSize: number }) {
    const quantity = sql<number>`coalesce(${stockLevels.quantity}, 0)`;
    const where = and(
      eq(variants.shopId, shopId), isNull(variants.deletedAt), isNull(products.deletedAt),
      q.search ? or(ilike(products.name, `%${q.search}%`), ilike(products.nameBn, `%${q.search}%`), ilike(variants.name, `%${q.search}%`)) : undefined,
      q.filter === 'negative' ? lt(stockLevels.quantity, 0) : undefined,
      q.filter === 'low' ? and(isNotNull(stockLevels.minStock), lte(stockLevels.quantity, stockLevels.minStock)) : undefined,
      q.filter === 'sold_out' ? eq(stockLevels.soldOut, true) : undefined,
    );
    const from = () => this.db.select({
      variantId: variants.id, productId: products.id, name: products.name, nameBn: products.nameBn, variantName: variants.name,
      quantity: quantity.mapWith(Number), avgCost: sql<number>`coalesce(${stockLevels.avgCost}, 0)`.mapWith(Number),
      // value = what is there x what a unit cost. Stock that is not there has no value.
      value: sql<number>`round(greatest(coalesce(${stockLevels.quantity}, 0), 0) * coalesce(${stockLevels.avgCost}, 0) / 1000.0)`.mapWith(Number),
      minStock: stockLevels.minStock, soldOut: sql<boolean>`coalesce(${stockLevels.soldOut}, false)`,
    }).from(variants).innerJoin(products, eq(products.id, variants.productId))
      .leftJoin(stockLevels, and(eq(stockLevels.variantId, variants.id), eq(stockLevels.shopId, shopId)));
    const items = await from().where(where).orderBy(asc(products.name), asc(variants.name), asc(variants.id)).limit(q.pageSize).offset((q.page - 1) * q.pageSize);
    const [totals] = await this.db
      .select({ total: count(), value: sql<number>`coalesce(sum(round(greatest(coalesce(${stockLevels.quantity}, 0), 0) * coalesce(${stockLevels.avgCost}, 0) / 1000.0)), 0)`.mapWith(Number) })
      .from(variants).innerJoin(products, eq(products.id, variants.productId))
      .leftJoin(stockLevels, and(eq(stockLevels.variantId, variants.id), eq(stockLevels.shopId, shopId)))
      .where(where);
    return { items, total: totals!.total, value: totals!.value, page: q.page, pageSize: q.pageSize };
  }

  // The ledger of one variant, newest first: why the level is what it is.
  movements(shopId: string, variantId: string, limit = 200) {
    return this.db.select().from(stockMovements).where(and(eq(stockMovements.shopId, shopId), eq(stockMovements.variantId, variantId))).orderBy(desc(stockMovements.createdAt), desc(stockMovements.id)).limit(limit);
  }

  batches(shopId: string, variantId: string) {
    return this.db.select().from(stockBatches).where(and(eq(stockBatches.shopId, shopId), eq(stockBatches.variantId, variantId), gt(stockBatches.remaining, 0))).orderBy(sql`${stockBatches.expiry} asc nulls last`, asc(stockBatches.receivedAt));
  }

  // Dated goods still on the shelf whose date falls within `days` from today (or has passed).
  expiring(shopId: string, days: number) {
    return this.db
      .select({ batchId: stockBatches.id, variantId: stockBatches.variantId, name: products.name, variantName: variants.name, batchNo: stockBatches.batchNo, expiry: stockBatches.expiry, remaining: stockBatches.remaining })
      .from(stockBatches).innerJoin(variants, eq(variants.id, stockBatches.variantId)).innerJoin(products, eq(products.id, variants.productId))
      .where(and(eq(stockBatches.shopId, shopId), gt(stockBatches.remaining, 0), isNotNull(stockBatches.expiry), sql`${stockBatches.expiry} <= (now() at time zone 'Asia/Dhaka')::date + ${days}::int`))
      .orderBy(asc(stockBatches.expiry), asc(products.name));
  }

  // What terminals fetch to show stock and "sold out" (POS-035, POS-038).
  //
  // Not the catalogue feed, on purpose. The catalogue's revision counter makes changes of a shop
  // wait in line; stock changes with every sale, and sales must not wait in line. So this feed
  // goes by time: "the levels changed since I last asked". Chapter 3 rejected time for the
  // catalogue because a change can be missed for ever; here that is cured cheaply, because a
  // level is a whole value, not a difference: everything changed in the last minute before
  // `since` is sent again, and receiving a level twice does no harm.
  async levelsSince(shopId: string, since: string | undefined, limit: number) {
    const at = new Date(); // taken BEFORE reading: what changes while we read is fetched next time
    const from = since ? new Date(new Date(since).getTime() - OVERLAP_MS) : null;
    const levels = await this.db
      .select({ variantId: stockLevels.variantId, quantity: stockLevels.quantity, soldOut: stockLevels.soldOut, updatedAt: stockLevels.updatedAt })
      .from(stockLevels)
      .where(and(eq(stockLevels.shopId, shopId), from ? gte(stockLevels.updatedAt, from) : undefined))
      .orderBy(asc(stockLevels.updatedAt), asc(stockLevels.variantId))
      .limit(limit);
    // Full page: there may be more, so the next call starts at the last row we gave out.
    const next = levels.length === limit ? new Date(levels.at(-1)!.updatedAt.getTime() + OVERLAP_MS) : at;
    return { levels, since: next.toISOString(), more: levels.length === limit };
  }

  // Mark sold out by hand, or set the level below which a variant counts as low.
  async patch(ctx: RequestContext, variantId: string, patch: { minStock?: number | null; soldOut?: boolean }) {
    const shopId = ctx.shopId!;
    const [variant] = await this.db.select({ id: variants.id }).from(variants).where(and(eq(variants.id, variantId), eq(variants.shopId, shopId), isNull(variants.deletedAt)));
    if (!variant) throw new AppError('NOT_FOUND');
    const set = { ...(patch.minStock !== undefined ? { minStock: patch.minStock } : {}), ...(patch.soldOut !== undefined ? { soldOut: patch.soldOut } : {}), updatedAt: sql`clock_timestamp()` };
    const [level] = await this.db.insert(stockLevels).values({ shopId, variantId, ...set }).onConflictDoUpdate({ target: [stockLevels.shopId, stockLevels.variantId], set }).returning();
    await this.audit.record(ctx, { action: 'stock.level', entity: 'variant', entityId: variantId, after: patch });
    if (patch.soldOut !== undefined) this.push.publish(shopId, 'stock.changed', { variantIds: [variantId] });
    return level!;
  }
}
```

What to notice: **`levelsSince` is a feed by time, and the comment above it says why that is right here when chapter 3 rejected it.** The catalogue feed's revision counter makes changes of one shop wait in line; stock changes with every sale and sales must not wait in line. A feed by time can miss a change that was saved late; for the catalogue that would be a wrong price for ever. For stock it is cured cheaply: a level is a whole value, so everything from the last minute before `since` is simply sent again.

---

## 8.6 The routes, the demo, the tests

**The file to understand:** `src/v1/stock/stock.controller.ts`.

```ts
import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { AppError } from '../../common/app-error.js';
import { Ctx, type RequestContext, RequirePermission } from '../../common/request-context.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { expiringDto, levelPatchDto, levelsSinceDto, listStockDto, type StockDocumentDto, stockDocumentDto } from './dto/stock.dto.js';
import { StockDocumentService } from './stock-document.service.js';
import { StockQueryService } from './stock-query.service.js';

const listDocumentsDto = z.object({
  type: z.enum(['in', 'out', 'loss', 'stocktake']).optional(), status: z.enum(['held', 'submitted']).optional(),
  page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
const shop = (ctx: RequestContext) => {
  if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
  return ctx.shopId;
};
const Id = (name = 'id') => Param(name, ParseUUIDPipe);

// Reading stock needs a shop only: every terminal shows it. Stock documents need
// STOCK_DOCUMENTS (handheld and back office). They wait for a connection (OFF-02), so unlike
// sales they carry no `offline` field and the ordinary permission guard is enough.
@Controller()
export class StockController {
  constructor(
    private readonly documents: StockDocumentService,
    private readonly stock: StockQueryService,
  ) {}

  @Get('stock')
  list(@Ctx() ctx: RequestContext, @Query(new ZodPipe(listStockDto)) q: z.infer<typeof listStockDto>) {
    return this.stock.list(shop(ctx), q);
  }
  @Get('stock/levels')
  levels(@Ctx() ctx: RequestContext, @Query(new ZodPipe(levelsSinceDto)) q: z.infer<typeof levelsSinceDto>) {
    return this.stock.levelsSince(shop(ctx), q.since, q.limit);
  }
  @Get('stock/expiring')
  expiring(@Ctx() ctx: RequestContext, @Query(new ZodPipe(expiringDto)) q: z.infer<typeof expiringDto>) {
    return this.stock.expiring(shop(ctx), q.days);
  }
  @Get('stock/:variantId/movements')
  movements(@Ctx() ctx: RequestContext, @Id('variantId') variantId: string) {
    return this.stock.movements(shop(ctx), variantId);
  }
  @Get('stock/:variantId/batches')
  batches(@Ctx() ctx: RequestContext, @Id('variantId') variantId: string) {
    return this.stock.batches(shop(ctx), variantId);
  }
  // Sold out is marked at the till by whoever sells; the low-stock level is a stock keeper's.
  @Patch('stock/:variantId/sold-out') @RequirePermission('SELL')
  soldOut(@Ctx() ctx: RequestContext, @Id('variantId') variantId: string, @Body(new ZodPipe(levelPatchDto.pick({ soldOut: true }).required())) dto: { soldOut: boolean }) {
    return this.stock.patch(ctx, variantId, dto);
  }
  @Patch('stock/:variantId') @RequirePermission('STOCK_DOCUMENTS')
  patch(@Ctx() ctx: RequestContext, @Id('variantId') variantId: string, @Body(new ZodPipe(levelPatchDto)) dto: z.infer<typeof levelPatchDto>) {
    return this.stock.patch(ctx, variantId, dto);
  }

  @Get('stock-documents')
  listDocuments(@Ctx() ctx: RequestContext, @Query(new ZodPipe(listDocumentsDto)) q: z.infer<typeof listDocumentsDto>) {
    return this.documents.list(shop(ctx), q);
  }
  @Get('stock-documents/:id')
  getDocument(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.documents.get(shop(ctx), id);
  }
  @Put('stock-documents/:id') @RequirePermission('STOCK_DOCUMENTS')
  putDocument(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(stockDocumentDto)) dto: StockDocumentDto) {
    return this.documents.put(ctx, id, dto);
  }
}
```

`scripts/sell-demo.ts` now receives a hundred bars before it sells, and prints the shelf at the end. With the backend running:

```bash
pnpm sell:demo
# Received 100 bars of Demo soap at 30.00
# ...
# Demo soap on the shelf: 100 before, 94 now, worth 2820.00 at an average cost of 30.00
```

Seven sold (2 + 1 + 1 + 3), one came back: 94.

**What the 19 tests in `test/stock.e2e-spec.ts` cover**

| Group | Tests |
| --- | --- |
| Stock coming in | Level and moving average; a document sent three times at once changes stock once; what is refused, and from whom |
| A sale takes its stock with it | Level, ledger and cost on the line, a weighed item, an open-price line; a refused sale takes nothing, a repeated one takes once; forty sales at once with lines in opposite orders, all counted, ledger equal to level |
| Goods that come back | Back to the shelf; back and out again as a loss |
| Selling what is not there | Warn lets it through and lists it; block refuses and keeps nothing; pin asks once; offline it is stored and flagged; stock arriving on a negative level |
| Leaving without a sale | Out and loss, with a reason, at average cost |
| Batches | Earliest expiry first; the expiring list |
| Stocktake | Held and recounted; submitted against the books of that moment; done once |
| What terminals see | Levels changed since last asked, in pages; sold out marked and pushed; low stock |

**The earlier test files were changed in one place each**: their shops now receive stock before they sell. Their tests are about prices, payments and refunds; without stock every offline sale in them would carry a `stock_negative` flag that has nothing to do with what they test. No expectation was changed.

**Check for the whole chapter**

```bash
pnpm --filter @positive/pricing test                          # 79 tests
cd apps/backend
pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e     # 14 unit tests, 161 end-to-end tests
```

---

## Mistakes found while building

| What went wrong | How it showed | Fix |
| --- | --- | --- |
| Inside the sale's transaction, the oversell check read the shop's setting through the connection pool | The test that sends 24 sales at once hung until it timed out: every sale held one connection and waited for a second, and there were no more | The setting and the employee's permissions are read before the transaction. Inside it, every query goes through `tx`. It is now a rule in `CLAUDE.md` |
| A manager's approval cannot be used up inside that transaction either | Same cause | The transaction throws `OversellNeedsApproval`, is undone, and the sale is stored again after the approval is used |
| Chapter 7's test of two racing refunds claimed to fill the gap in the credit note sequence when the second request won, and did not: its check read a counter that `submit()` had already moved | About one run in twenty of the whole suite failed. I had reported the suite as stable after twelve clean runs; twelve was not enough to see it | Its own commit, `ch07 fix`. The repaired branch was then forced to run by delaying the first request, to see it pass |

## Routes added in this chapter

| Route | Notes |
| --- | --- |
| `PUT /v1/stock-documents/:id` | `STOCK_DOCUMENTS`. `{ type: in/out/loss/stocktake, reason?, hold?, lines: [{ variantId, quantity, unitCost?, batchNo?, expiry? }] }` |
| `GET /v1/stock-documents?type=&status=`, `GET /v1/stock-documents/:id` | |
| `GET /v1/stock?search=&filter=all/low/negative/sold_out` | With average cost and value; `value` is the total of the filter |
| `GET /v1/stock/levels?since=&limit=` | What terminals fetch. Pass the `since` of the last answer |
| `GET /v1/stock/:variantId/movements`, `GET /v1/stock/:variantId/batches` | The ledger; dated goods still on the shelf |
| `GET /v1/stock/expiring?days=` | Batches whose date falls within so many days |
| `PATCH /v1/stock/:variantId/sold-out` | `SELL`. `{ soldOut }` |
| `PATCH /v1/stock/:variantId` | `STOCK_DOCUMENTS`. `{ minStock?, soldOut? }` |
| `PUT /v1/sales/:id` | Now deducts stock; may answer `STOCK_INSUFFICIENT`, or `APPROVAL_REQUIRED` for `OVERSELL`; lines carry `cost` |

## Versions pinned in this chapter

No new packages.

## Alternatives rejected

| Instead of | I considered | Why not |
| --- | --- | --- |
| A ledger and a level | Only a ledger, summed when asked | Summing thousands of movements at every scan. Only a level: nobody can say afterwards why it is what it is |
| `quantity = quantity − x` in one statement | Read the level, then write it | Two sales at once both read the old value; one deduction is lost |
| Rows taken in sorted order | Taking them in the order of the sale's lines | Two sales with the same goods in opposite order wait for each other for ever |
| Row locks per variant | A lock per shop while stock moves | The requirement: sales of one shop do not wait in line |
| Negative stock allowed | Refusing a sale below zero | An offline sale has happened. And the books are often wrong where the shelf is right |
| Moving average cost | First-in-first-out costing | The requirements name moving average (WS-052). FIFO needs every sale matched to a purchase |
| Cost written on the sale line | Looking up the cost when reporting | The average moves; last month's profit would change every time stock arrives |
| A stocktake corrected against the books at submit | Against the books when counting began | Sales during the count would be undone by it |
| A stock feed by time, with an overlap | Putting levels in the catalogue feed | The catalogue's counter is taken under a shop lock; stock changes with every sale |
| Reading settings before the transaction | Passing the transaction to every service | Fewer places that must remember; and a transaction should be short |

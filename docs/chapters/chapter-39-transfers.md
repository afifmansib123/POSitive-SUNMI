# Chapter 39: Goods between the shops

The owner has two shops, and goods go from one to the other in a van. This chapter builds the paper for that van: a **transfer**. Sending takes the stock out of the sending shop at once, at that shop's average cost. From then until the other shop says what arrived, the goods are **on the way**: in neither shop's stock, and the owner sees them as such. Receiving puts what arrived into the receiving shop, at the cost it left with and with its batch and expiry; what did not arrive is written on the transfer as the difference.

Tag `ch39`. Two tables (migration `0015_stock_transfers`), two new kinds of stock movement, seven routes, four pages. Nothing in `apps/pos` changes.

**How to read this chapter.** No device; Docker and Google Chrome.

```bash
git diff --stat ch38 ch39
git show ch39:apps/backend/src/v1/stock/transfer.service.ts
```

Paths in steps 39.1 to 39.5 are inside `apps/backend/`, in 39.6 and 39.7 inside `apps/web/`, unless they start with another top folder.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| WS-061: a transfer document with three states: sent, in transit, received | 39.1 (see "the states" below) |
| ... stock leaves the sending shop on send and enters the receiving shop on confirmation | 39.3 |
| ... at the sending shop's moving average cost, keeping batch and expiry | 39.2, 39.3 |
| ... shortages on receipt are recorded as a difference | 39.3 |
| ... A4 print | 39.6 |
| HQ-019: stock of each item in each shop; transfers in transit | 39.5, 39.6 |
| AC-29: send 20 from shop one to shop two, receive 18: shop one falls by 20 on send, shop two rises by 18 on receipt, a difference of 2 is recorded, and the owner view showed 20 in transit in between | 39.4 (backend), 39.7 (in a browser) |

**"Between the shops" was cut in two, and this is the first half.** The plan's chapter 39 held transfers and also returns taken at the other shop with the amounts the shops then owe each other (HQ-023, POS-134, AC-18, the rest of AC-36). Those are a different subject (money and a till, not stock and a van), and their proof needs a device at the returns screen. They are the next chapter, 40, together with the transfer by scan on the handheld (HH-009). Every chapter after moved up by one: push and release 41, the hand tests 42, the payment gateways 43; chapter 29 stays the last thing built before the hand tests.

**The decisions**

1. **One row for the whole journey.** Not a stock document in each shop joined by an id. The goods are the same goods, and "on the way" is a fact about the journey, not about either shop. The row has a sending shop, a receiving shop and a state; each shop reads it under the names of its own catalogue.
2. **The states are `in_transit`, `received` and `cancelled`.** The requirement says "sent, in transit, received". A transfer that is sent IS in transit the moment it is stored, so "sent" is not a state a row could be found in; it is the event, with its time and its sender. `cancelled` is added: the sender takes back a transfer nobody has received (the van never left).
3. **The same product in two shops is the one tied to the same row of the owner's list** (chapter 38). No second way of matching was written. A product the receiving shop does not have from the list cannot be sent: the answer names it and says to push the list first.
4. **The receiver must answer every line.** No line is assumed to have arrived in full. Zero is an answer; more than was sent is refused.
5. **What did not arrive is the transfer's difference and nothing else.** It left the sender's stock on send and enters nobody's. It is not booked as a "loss" of either shop: whose loss it is, is a question for the customer.
6. **Whoever may write stock documents may send, receive and take back** (`STOCK_DOCUMENTS`, back office and handheld). No new right.

Not in this chapter, and why:

- **Returns at the other shop and the amounts to settle**: chapter 40, see above.
- **A screen on the handheld** (HH-009, transfer by scan): the routes accept a handheld today and the backend test receives as a stock keeper on one; the screen is chapter 40, where a device is on the cable anyway.
- **Asking for goods** (a shop requests, the other approves): the requirements name a transfer that is sent, not one that is asked for.
- **Sending part of a transfer back.** The receiver receives what came and writes a new transfer for what goes back.
- **A draft.** A transfer is written and sent; there is nothing to hold. A stocktake is held because counting takes a day; loading a van does not happen in the back office.

| Step | What it does | The file to understand |
| --- | --- | --- |
| 39.1 | The transfer and its lines | `src/v1/stock/schemas/transfer.schema.ts` |
| 39.2 | Stock that leaves says which dated goods it took | `src/v1/stock/stock.service.ts` (one function) |
| 39.3 | Send, receive, take back | `src/v1/stock/transfer.service.ts` |
| 39.4 | Every outcome, as a test | `test/transfers.e2e-spec.ts` |
| 39.5 | The owner: what is on the way, and each thing in every shop | `src/v1/owner/owner.service.ts` (two functions) |
| 39.6 | The pages | `src/app/(office)/stock/transfers/TransferView.tsx` |
| 39.7 | Checked in a browser | `e2e/15-transfers.spec.ts` |

---

## 39.1 The transfer and its lines

**Why.** The row is the journey. Everything that must still be true a year later is written on it when it happens: what one unit cost when it left, which batches it was taken from, how much arrived.

**Commands.**

```bash
cd apps/backend
npx drizzle-kit generate --name stock_transfers     # writes drizzle/0015_stock_transfers.sql
pnpm db:migrate
```

**The file to understand:** `src/v1/stock/schemas/transfer.schema.ts`.

```ts
import { bigint, index, integer, jsonb, pgTable, timestamp, unique, uuid, varchar } from 'drizzle-orm/pg-core';
import { employees } from '../../organization/employee/schemas/employee.schema.js';
import { shops } from '../../organization/shop/schemas/shop.schema.js';

// Goods sent from one shop of an owner to another (WS-061, AC-29).
//
// One row for the whole journey, not a document in each shop: the goods are the same goods, and
// "in transit" is a fact about the row, not about either shop. Three states:
//   in_transit  sent: the stock has left the sending shop and is nowhere yet
//   received    the other shop said what arrived; that much entered its stock
//   cancelled   taken back by the sender before anybody received it; the stock is the sender's again
// Its id comes from whoever writes it, so sending it twice sends it once. Its number, TR-000001,
// is counted per group: both shops speak of the same paper.
export const TRANSFER_STATES = ['in_transit', 'received', 'cancelled'] as const;
export type TransferState = (typeof TRANSFER_STATES)[number];
// Which dated goods a line took with it, so they arrive with their batch and expiry (WS-061).
export interface CarriedBatch { batchNo: string | null; expiry: string | null; quantity: number }

export const stockTransfers = pgTable(
  'stock_transfers',
  {
    id: uuid().primaryKey(),
    groupId: uuid().notNull(),
    fromShopId: uuid().notNull().references(() => shops.id),
    toShopId: uuid().notNull().references(() => shops.id),
    serial: integer().notNull(),
    number: varchar({ length: 16 }).notNull(),
    status: varchar({ length: 10 }).$type<TransferState>().notNull().default('in_transit'),
    note: varchar({ length: 200 }),
    lines: integer().notNull(),
    // Money at the SENDING shop's moving average cost when the goods left. The receiving shop
    // takes them in at that cost; nothing is valued again on the way.
    value: bigint({ mode: 'number' }).notNull(), // what was sent
    receivedValue: bigint({ mode: 'number' }).notNull().default(0), // what arrived
    differenceValue: bigint({ mode: 'number' }).notNull().default(0), // sent and not arrived: lost on the way
    sentBy: uuid().references(() => employees.id),
    sentAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    receivedBy: uuid().references(() => employees.id),
    receivedAt: timestamp({ withTimezone: true }),
    receiveNote: varchar({ length: 200 }),
    cancelledAt: timestamp({ withTimezone: true }),
    requestHash: varchar({ length: 64 }).notNull(),
  },
  (t) => [unique('stock_transfers_group_serial').on(t.groupId, t.serial), index('stock_transfers_from').on(t.fromShopId, t.sentAt), index('stock_transfers_to').on(t.toShopId, t.sentAt)],
);

export const stockTransferLines = pgTable(
  'stock_transfer_lines',
  {
    id: uuid().primaryKey().defaultRandom(),
    transferId: uuid().notNull().references(() => stockTransfers.id),
    lineNo: integer().notNull(),
    // The same thing has a row in each shop's catalogue (chapter 38): the sender's and the receiver's.
    fromVariantId: uuid().notNull(),
    toVariantId: uuid().notNull(),
    quantity: bigint({ mode: 'number' }).notNull(), // sent, thousandths
    unitCost: bigint({ mode: 'number' }).notNull(), // the sender's average cost of one unit when it left
    batches: jsonb().$type<CarriedBatch[]>().notNull().default([]),
    received: bigint({ mode: 'number' }), // empty until the other shop has said
    difference: bigint({ mode: 'number' }), // sent - received
  },
  (t) => [index('stock_transfer_lines_transfer').on(t.transferId)],
);
export type StockTransfer = typeof stockTransfers.$inferSelect;
export type StockTransferLine = typeof stockTransferLines.$inferSelect;
```

**What to notice.**

- **The id comes from whoever writes the transfer**, as a sale's and a stock document's does. The route is a `PUT` under that id: a second press sends nothing a second time.
- **The number is the group's**, `TR-000001` and up, not each shop's: both shops and the owner speak of one paper by one number.
- **A line names two variants**: the sender's row and the receiver's row of the same thing. They are found once, on send. A later push that re-ties something cannot change what a stored transfer meant.
- **`unit_cost` and `batches` are on the line**, not looked up on receipt. The sender's average cost will have moved by the time the van arrives.
- **`value`, `received_value`, `difference_value`** are money at that cost. The third is the first less the second, so the three always add up, to the poisha.
- **`received` is empty until the receiver has spoken.** Empty and zero are different answers.

**Around it.**

| File | What changed |
| --- | --- |
| `src/v1/stock/schemas/stock.schema.ts` | two movement types, `transfer_out` and `transfer_in` |
| `packages/error-codes` | `TRANSFER_NOT_TIED` (200003), `TRANSFER_NOT_IN_TRANSIT` (200004), English and Bangla |
| `src/db/schema.ts` | exports the new tables |

## 39.2 Stock that leaves says which dated goods it took

**Why.** "Keeping batch and expiry". When stock leaves a shop, `StockService.move` already takes it from the dated batches, earliest expiry first (chapter 8). It never said which ones, because a sale does not care. A transfer does: the milk that arrives must expire on the day it would have expired where it came from.

**The part to understand:** in `src/v1/stock/stock.service.ts`, the function that empties batches. It now returns what it took, and `move` hands that back as `taken` on each line of its answer.

```ts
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
```

And what is done with it on the other side, in `src/v1/stock/transfer.service.ts`: a function with no database in it.

```ts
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
```

**What to notice.**

- **Nothing about how stock leaves changed.** The same rows are emptied in the same order; the function only tells. Every earlier test of stock passes untouched.
- **Batches can hold less than what leaves** (stock was received without a date, or the level went below what the batches say). The rest of the line is simply undated, and arrives undated.
- **When less arrives than left, the shortage falls on the latest date.** `arrived` fills the earliest expiry first. Nobody knows which carton fell off the van; assuming the oldest goods arrived is the careful assumption, because the receiving shop will then sell them first. It is a question for the customer whether the receiver should say.

**Check.**

```bash
pnpm vitest run src/v1/stock/transfer.spec.ts
```

```text
 Tests  4 passed (4)
```

## 39.3 Send, receive, take back

**Why.** Three things can happen to a transfer and each changes one shop's stock exactly once. The rule of chapter 8 holds: stock changes only through `StockService.move`, inside the transaction of the document that causes it. Here the document is the transfer and its id is on every movement.

**The file to understand:** `src/v1/stock/transfer.service.ts`, the three functions that change something.

```ts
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
```

**What to notice.**

- **`source ?? id` on both sides.** The list's own row has no `source_id`; a pushed copy points at the list's row. So "which row of the list is this" is the same expression in the shop that keeps the list and in every other, and the transfer works in both directions with one piece of code. A product a shop made for itself has a key nobody else has, and is refused.
- **Only one request receives.** `update ... where status = 'in_transit' returning` is the first statement of the transaction. Of three requests at once, one gets the row back; the other two get nothing, and are answered from what is then stored: the same figures are the same request again (200), other figures are too late (`TRANSFER_NOT_IN_TRANSIT`). No lock is taken by hand and no row is read and then written.
- **Sending twice at once**: both try to insert the same id; the second gets the database's refusal for the primary key and is answered with the stored transfer. Two different transfers at once may reach for the same number: the unique constraint on (group, serial) refuses one, everything it did rolls back, including the stock, and it tries again with the next number.
- **The receiving shop's average cost moves** as for any stock that comes in at a cost. The goods are not valued again: they arrive at what the sender's books said one unit was worth.
- **One `transfer_in` movement for each batch of a line**, so each dated part gets its own batch row in the receiving shop.
- **Taking back** is the same movement type with a plus sign and the note "taken back", at the cost it left with. The batches come back as new rows with the old number and date; the emptied rows are not filled again, because other stock may have been taken from them in between.
- **Sending more than the books say is allowed**, as for every stock document: the level is what the books believe, and a shop that found a carton the books lack must be able to send it. The level goes below zero and says so.
- **Each shop's terminals are told** (`stock.changed`) when its own stock changed: the sender on send and on taking back, the receiver on receipt.

**Around it.**

| File | What it holds |
| --- | --- |
| `src/v1/stock/dto/transfer.dto.ts` | what a send and a receipt must say; a product twice on one transfer is refused |
| `src/v1/stock/stock.controller.ts` | the routes; `stock-transfers/shops` is declared before `stock-transfers/:id` |
| `src/v1/v1.module.ts` | `TransferService` |

## 39.4 Every outcome, as a test

**Why.** The figures were worked out by hand first and are in the comments: 50 at 30.00 and 50 at 40.00 is an average of 35.00; 20 sent is 700.00; 18 arrived is 630.00 and 70.00 did not.

**The part to understand:** `test/transfers.e2e-spec.ts`, the scenario of AC-29.

```ts
describe('send 20, receive 18 (AC-29)', () => {
  const id = randomUUID();
  it('sending: the stock leaves shop one at its average cost, and is in neither shop', async () => {
    const sent = await send(one, two, [{ variantId: soap, quantity: 20000 }], id);
    expect(sent.status).toBe(200);
    // 20 x 35.00 = 700.00
    expect(sent.body.data).toMatchObject({ id, number: 'TR-000001', status: 'in_transit', side: 'from', lines: 1, value: 70000, receivedValue: 0, differenceValue: 0, from: { code: 'TRF1' }, to: { code: 'TRF2' } });
    expect(sent.body.data.requestHash).toBeUndefined();
    expect(sent.body.data.items).toMatchObject([{ lineNo: 1, variantId: soap, name: 'Soap', quantity: 20000, unitCost: 3500, received: null, difference: null }]);
    expect(await level(one, soap)).toEqual([80000, 3500]);
    expect(await level(two, await there(two, soap))).toBe(null);
    expect(await moves(one, id)).toEqual([['transfer_out', -20000, 80000, 3500, 'TR-000001 to TRF2']]);
  });

  it('the owner sees 20 on the way', async () => {
    const view = (await call('get', '/owner/view', owner)).body.data;
    expect(view.transit).toMatchObject({ count: 1, value: 70000, items: [{ id, number: 'TR-000001', fromCode: 'TRF1', toCode: 'TRF2', lines: 1, value: 70000 }] });
    const row = await across('soap');
    expect(row.shops.map((s: any) => s.code)).toEqual(['TRF1', 'TRF2', 'TRF3']);
    // 80 in shop one, none yet in shop two, shop three does not have the product, 20 on the way: still 100
    expect(row.items).toEqual([{ key: soap, name: 'Soap', variantName: '', unit: 'pc', byShop: { [one.id]: 80000, [two.id]: 0, [three.id]: null }, inTransit: 20000, total: 100000 }]);
  });

  it('the receiving shop reads it under its own product, and both find it in their lists', async () => {
    const got = (await call('get', `/stock-transfers/${id}`, two.who)).body.data;
    expect(got).toMatchObject({ side: 'to', status: 'in_transit' });
    expect(got.items[0].variantId).toBe(await there(two, soap));
    expect((await call('get', '/stock-transfers?direction=in&status=in_transit', two.who)).body.data).toMatchObject({ total: 1, items: [{ id, side: 'to', fromCode: 'TRF1' }] });
    expect((await call('get', '/stock-transfers?direction=out', two.who)).body.data.total).toBe(0);
    expect((await call('get', '/stock-transfers', one.who)).body.data).toMatchObject({ total: 1, items: [{ id, side: 'from', toCode: 'TRF2' }] });
  });

  it('receiving 18: shop two gains 18, the 2 are written down as the difference', async () => {
    const got = await receive(two, id, [[1, 18000]], keeper); // the stock keeper, on the handheld
    expect(got.status).toBe(200);
    // 18 x 35.00 = 630.00 arrived; 70.00 did not
    expect(got.body.data).toMatchObject({ status: 'received', side: 'to', value: 70000, receivedValue: 63000, differenceValue: 7000, receivedByName: 'Keeper' });
    expect(got.body.data.items).toMatchObject([{ quantity: 20000, received: 18000, difference: 2000 }]);
    const mine = await there(two, soap);
    expect(await level(two, mine)).toEqual([18000, 3500]);
    expect(await level(one, soap)).toEqual([80000, 3500]); // nothing more happens to the sender
    expect(await moves(two, id)).toEqual([['transfer_in', 18000, 18000, 3500, 'TR-000001']]);
    const row = await across('soap');
    expect(row.items[0]).toMatchObject({ byShop: { [one.id]: 80000, [two.id]: 18000 }, inTransit: 0, total: 98000 });
    expect((await call('get', '/owner/view', owner)).body.data.transit).toEqual({ count: 0, value: 0, items: [] });
  });

  it('the ledger of each shop says where the goods went', async () => {
    expect((await call('get', `/stock/${soap}/movements`, one.who)).body.data[0]).toMatchObject({ type: 'transfer_out', quantity: -20000, balanceAfter: 80000 });
    expect((await call('get', `/stock/${await there(two, soap)}/movements`, two.who)).body.data[0]).toMatchObject({ type: 'transfer_in', quantity: 18000, balanceAfter: 18000 });
  });
});
```

**What the file covers.**

| Outcome | Test |
| --- | --- |
| Send 20, receive 18, with the owner's view in between and after | "send 20, receive 18 (AC-29)", five tests |
| The receiver's own average cost moves: 10 at 260.00 and 10 arriving at 200.00 make 230.00 | "the receiver takes the goods in at the sender's cost" |
| 12 of batch A and 8 of batch B leave; 18 arrive as 12 of A and 6 of B | "dated goods leave earliest expiry first and arrive with their batch and date" |
| A product the other shop lacks is named and nothing moves; a shop's own product; a shop never pushed to | "a product the other shop does not have from the list" |
| After a push it can be sent, and sent back from the copy to the list's own row | "after a push it can" |
| To itself, to somebody else's shop, no lines, zero, an unknown product, a product twice | "a request that says too little or the wrong thing" |
| A cashier; another account in the shop's name | "whoever may not" |
| A line left out, more than was sent, a line that is not there, a line twice | "every line must be answered" |
| The sender, a third shop of the owner and a stranger cannot receive or read it; the receiver cannot take back | "only the shop it was sent to receives it" |
| Received three times at once: once. Nothing arrived of a line: no movement. Other figures later: refused | "said three times at once it is received once" |
| Sent three times at once: once, one number. Taken back: the stock returns; taken back twice; received afterwards: refused | "a transfer sent three times at once is sent once" |
| Dated goods taken back have their dates | "dated goods taken back have their dates again" |
| Five transfers at once get five numbers in a row | "five transfers sent together" |
| More than the books say | "more than the books say can be sent" |
| The owner's stock in every shop, paged, a shop's own product in one column; another owner sees nothing of it | "the owner, across the shops", three tests |

**Check.**

```bash
pnpm vitest run --config ./vitest.config.e2e.ts test/transfers.e2e-spec.ts
```

```text
 ✓ test/transfers.e2e-spec.ts (23 tests)
     ✓ an owner with three shops and a list, pushed into the second; somebody else
 Test Files  1 passed (1)
      Tests  23 passed (23)
```

## 39.5 The owner: what is on the way, and each thing in every shop

**Why.** HQ-019. While a van is on the road the owner's stock is smaller in every shop's report, and nothing would say where it went. The owner's view gets one more part, `transit`; and a new question is answered, `GET /owner/stock`: how much of each thing has every shop.

**The part to understand:** in `src/v1/owner/owner.service.ts`.

```ts
  // Goods on their way between the shops (HQ-019, AC-29): sent, and received by nobody yet.
  // They are in no shop's stock, so without this line the owner's stock would simply be smaller
  // while a van is on the road. Not a figure of the chosen days: what is on the way NOW.
  private async transit(shopIds: string[]) {
    const from = alias(shops, 'from_shop'), to = alias(shops, 'to_shop');
    const items = await this.db
      .select({ id: stockTransfers.id, number: stockTransfers.number, fromCode: from.code, fromName: from.name, toCode: to.code, toName: to.name, lines: stockTransfers.lines, value: stockTransfers.value, sentAt: stockTransfers.sentAt })
      .from(stockTransfers).innerJoin(from, eq(from.id, stockTransfers.fromShopId)).innerJoin(to, eq(to.id, stockTransfers.toShopId))
      .where(and(inArray(stockTransfers.fromShopId, shopIds), eq(stockTransfers.status, 'in_transit'))).orderBy(asc(stockTransfers.sentAt), asc(stockTransfers.serial));
    return { count: items.length, value: items.reduce((t, x) => t + x.value, 0), items: items.slice(0, 50) };
  }

  // GET /owner/stock: each thing, with how much of it every shop has and how much is on the way
  // (HQ-019). "The same thing" in two shops is two rows tied to one row of the owner's list
  // (chapter 38), so the key of a line is source ?? id. A product a shop keeps for itself is
  // a line that only that shop has an amount in.
  async stock(accountId: string, q: { search?: string; page: number; pageSize: number }) {
    const mine = await this.shops(accountId);
    if (!mine.length) throw new AppError('NO_SHOP_ACCESS');
    const shopList = mine.map((s) => ({ id: s.id, code: s.code, name: s.name, nameBn: s.nameBn }));
    const inShops = sql`(${sql.join(mine.map((s) => sql`${s.id}::uuid`), sql`, `)})`;
    const like = q.search ? `%${q.search.toLowerCase().replace(/[%_\\]/g, '\\$&')}%` : null;
    const page = (await this.db.execute(sql`
      select coalesce(v.source_id, v.id) as key,
             coalesce(max(p.name) filter (where v.source_id is null), min(p.name)) as name,
             coalesce(max(v.name) filter (where v.source_id is null), min(v.name)) as "variantName",
             min(u.symbol) as unit, (count(*) over ())::int as total
      from variants v join products p on p.id = v.product_id left join units u on u.id = p.unit_id
      where v.shop_id in ${inShops} and v.deleted_at is null and p.deleted_at is null
        ${like ? sql`and (lower(p.name) like ${like} or lower(coalesce(p.name_bn, '')) like ${like} or lower(coalesce(p.short_code, '')) like ${like})` : sql``}
      group by 1 order by 2, 1 limit ${q.pageSize} offset ${(q.page - 1) * q.pageSize}`)).rows as { key: string; name: string; variantName: string; unit: string | null; total: number }[];
    if (!page.length) return { shops: shopList, items: [], total: 0, page: q.page, pageSize: q.pageSize };
    const keys = sql`(${sql.join(page.map((r) => sql`${r.key}::uuid`), sql`, `)})`;
    const held = (await this.db.execute(sql`
      select coalesce(v.source_id, v.id) as key, v.shop_id as "shopId", coalesce(sum(l.quantity), 0)::bigint as quantity
      from variants v left join stock_levels l on l.shop_id = v.shop_id and l.variant_id = v.id
      where v.shop_id in ${inShops} and v.deleted_at is null and coalesce(v.source_id, v.id) in ${keys} group by 1, 2`)).rows as { key: string; shopId: string; quantity: string }[];
    const onTheWay = (await this.db.execute(sql`
      select coalesce(v.source_id, v.id) as key, sum(tl.quantity)::bigint as quantity
      from stock_transfer_lines tl join stock_transfers t on t.id = tl.transfer_id and t.status = 'in_transit' join variants v on v.id = tl.from_variant_id
      where t.from_shop_id in ${inShops} and coalesce(v.source_id, v.id) in ${keys} group by 1`)).rows as { key: string; quantity: string }[];
    const items = page.map((r) => {
      const byShop = Object.fromEntries(mine.map((s) => [s.id, null as number | null])); // null: this shop does not have it
      for (const h of held) if (h.key === r.key) byShop[h.shopId] = Number(h.quantity);
      const inTransit = Number(onTheWay.find((t) => t.key === r.key)?.quantity ?? 0);
      return { key: r.key, name: r.name, variantName: r.variantName, unit: r.unit, byShop, inTransit, total: Object.values(byShop).reduce<number>((t, x) => t + (x ?? 0), 0) + inTransit };
    });
    return { shops: shopList, items, total: page[0]!.total, page: q.page, pageSize: q.pageSize };
  }
}
```

**What to notice.**

- **`transit` is not a figure of the days asked for.** The view's other figures are about a range of days; what is on the way is about now. The page says so.
- **The rule of the owner's view stands**: no second way of working out a figure a shop's report has. The quantities are the shops' own `stock_levels`; what is on the way is the lines of transfers not yet received. Nothing is estimated.
- **A line is a row of the list**, by the same `source ?? id` as in 39.3. Three queries whatever the size: the page of keys, the levels for those keys, what is on the way for those keys.
- **Empty is not zero.** A shop that does not have the product has no figure (`null`); a shop that has it and holds none has 0. The page shows the difference.
- **`total` counts what is on the way.** 80 here, 0 there, 20 on the road: the owner still has 100.

## 39.6 The pages

**Why.** A stock keeper in shop one sends; a stock keeper in shop two counts what came off the van and types it in. Both read the same transfer, each from their side.

**The file to understand:** `src/app/(office)/stock/transfers/TransferView.tsx`.

```tsx
'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, explain } from '@/lib/api';
import { parseQuantity, quantityText } from '@/lib/money';
import { Button, Field, Notice } from '@/ui/bits';
import { useWords } from '@/ui/Words';
import { STATE } from './TransferList';
import type { Transfer, TransferLine } from './types';

const dated = (l: TransferLine) => l.batches.map((b) => [b.batchNo, b.expiry].filter(Boolean).join(' ')).filter(Boolean).join(', ');

// A transfer as it is stored. While it is on the way, the shop it was sent to says here how
// much of every line arrived, and the shop that sent it can take it back. Nothing is worked out
// on this page except "sent less arrived" while the form is being filled in; what is stored is
// the backend's.
export function TransferView({ transfer: x }: { transfer: Transfer }) {
  const { t, name, money, quantity, when, can, lang } = useWords();
  const router = useRouter();
  const [arrived, setArrived] = useState<string[]>(() => x.items.map(() => ''));
  const [wrong, setWrong] = useState<boolean[]>([]);
  const [asked, setAsked] = useState<'receive' | 'cancel' | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const onTheWay = x.status === 'in_transit';
  const receiving = onTheWay && x.side === 'to' && can('STOCK_DOCUMENTS');
  const read = (i: number) => { const q = parseQuantity(arrived[i] ?? ''); return q === null || q > x.items[i]!.quantity ? null : q; };
  const short = x.items.filter((l, i) => { const q = read(i); return q !== null && q < l.quantity; }).length;

  const act = async (what: 'receive' | 'cancel') => {
    setSaid(null);
    if (what === 'receive') {
      const bad = x.items.map((_, i) => read(i) === null);
      setWrong(bad);
      if (bad.some(Boolean)) return setAsked(null);
    }
    if (asked !== what) return setAsked(what);
    setBusy(true);
    try {
      await api('PUT', `/stock-transfers/${x.id}/${what}`, what === 'receive' ? { lines: x.items.map((l, i) => ({ lineNo: l.lineNo, received: read(i)! })) } : {});
      setAsked(null);
      router.refresh();
    } catch (err) {
      setSaid(explain(err, lang));
      setAsked(null);
      router.refresh(); // somebody else may have received it or taken it back
    }
    setBusy(false);
  };
  const shop = (s: { name: string; code: string }) => `${s.name} (${s.code})`;

  return (
    <>
      <p><Link href="/stock/transfers" data-testid="back">{t('trBack')}</Link></p>
      {onTheWay ? <Notice id="on-the-way" bad={false}>{x.side === 'from' ? t('trWaiting', { shop: shop(x.to) }) : t('trIncoming', { shop: shop(x.from) })}</Notice> : null}
      <section className="card" data-testid="transfer" data-state={x.status} data-side={x.side}>
        <div className="bar">
          <h2 className="grow" data-testid="transfer-title">{t('trTitle')} {x.number}</h2>
          <Link className="button" data-testid="transfer-print" href={`/stock/transfers/${x.id}/print`}>{t('pOnPaper')}</Link>
        </div>
        <div className="grid">
          <div className="field"><span>{t('colState')}</span><output data-testid="transfer-state">{t(STATE[x.status])}</output></div>
          <div className="field"><span>{t('trFrom')}</span><output data-testid="transfer-from">{shop(x.from)}</output></div>
          <div className="field"><span>{t('trTo')}</span><output data-testid="transfer-to">{shop(x.to)}</output></div>
          <div className="field"><span>{t('trSentAt')}</span><output>{when(x.sentAt)}{x.sentByName ? ` · ${x.sentByName}` : ''}</output></div>
          {x.receivedAt ? <div className="field"><span>{t('trReceivedAt')}</span><output data-testid="transfer-received-at">{when(x.receivedAt)}{x.receivedByName ? ` · ${x.receivedByName}` : ''}</output></div> : null}
          <div className="field"><span>{t('trValue')}</span><output data-testid="transfer-value">৳ {money(x.value)}</output></div>
          {x.status === 'received' ? <div className="field"><span>{t('trDifferenceValue')}</span><output data-testid="transfer-difference" className={x.differenceValue ? 'bad' : ''}>৳ {money(x.differenceValue)}</output></div> : null}
          {x.note ? <div className="field"><span>{t('colNote')}</span><output data-testid="transfer-note">{x.note}</output></div> : null}
        </div>
        <div className="scroll">
          <table data-testid="lines">
            <thead>
              <tr>
                <th>{t('colName')}</th><th className="num">{t('trSentQty')}</th><th className="num">{t('colUnitCost')}</th><th>{t('colBatch')}</th>
                {x.status === 'received' ? <><th className="num">{t('trArrived')}</th><th className="num">{t('trShort')}</th></> : null}
                {receiving ? <th>{t('trArrived')}</th> : null}
              </tr>
            </thead>
            <tbody>
              {x.items.map((l, i) => (
                <tr key={l.lineNo} data-testid="line">
                  <td>{name(l.name ?? '?', l.nameBn)}{l.variantName ? <span className="muted"> {l.variantName}</span> : null}</td>
                  <td className="num">{quantity(l.quantity)} {l.unit ?? ''}</td>
                  <td className="num">{money(l.unitCost)}</td>
                  <td>{dated(l)}</td>
                  {x.status === 'received' ? <><td className="num">{quantity(l.received ?? 0)}</td><td className={`num ${l.difference ? 'bad' : ''}`}>{quantity(l.difference ?? 0)}</td></> : null}
                  {receiving ? <td><Field id={`arrived-${i}`} label={t('trArrived')} value={arrived[i] ?? ''} onChange={(v) => { setAsked(null); setArrived(arrived.map((a, n) => (n === i ? v : a))); }} error={wrong[i] ? t('trNeedArrived') : null} disabled={busy} numeric width="short" /></td> : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {said ? <Notice id="transfer-said" bad>{said}</Notice> : null}
        {receiving ? (
          <>
            {asked === 'receive' && short ? <Notice id="short-note" bad>{t('trShortNote', { n: short })}</Notice> : null}
            <div className="bar">
              {asked === 'receive' ? (
                <>
                  <Button id="receive-yes" kind="danger" disabled={busy} onClick={() => void act('receive')}>{t('trReallyReceive')}</Button>
                  <Button id="receive-no" kind="quiet" disabled={busy} onClick={() => setAsked(null)}>{t('cancel')}</Button>
                </>
              ) : (
                <>
                  <Button id="receive" kind="main" disabled={busy} onClick={() => void act('receive')}>{t('trReceive')}</Button>
                  <Button id="all-arrived" disabled={busy} onClick={() => { setWrong([]); setArrived(x.items.map((l) => quantityText(l.quantity))); }}>{t('trAllArrived')}</Button>
                </>
              )}
            </div>
          </>
        ) : null}
        {onTheWay && x.side === 'from' && can('STOCK_DOCUMENTS') ? (
          <div className="bar">
            {asked === 'cancel' ? (
              <>
                <Button id="take-back-yes" kind="danger" disabled={busy} onClick={() => void act('cancel')}>{t('trReallyCancel')}</Button>
                <Button id="take-back-no" kind="quiet" disabled={busy} onClick={() => setAsked(null)}>{t('cancel')}</Button>
              </>
            ) : <Button id="take-back" disabled={busy} onClick={() => void act('cancel')}>{t('trCancel')}</Button>}
          </div>
        ) : null}
      </section>
    </>
  );
}

// The same transfer on A4 (WS-061): what travels with the goods, with a place for both shops to sign.
export function TransferSheet({ transfer: x }: { transfer: Transfer }) {
  const { t, money, quantity, when, name } = useWords();
  const done = x.status === 'received';
  return (
    <>
      <div className="bar no-print">
        <Link href={`/stock/transfers/${x.id}`} data-testid="back">{t('trBackToOne')}</Link>
        <span className="grow" />
        <Button id="print" kind="main" onClick={() => window.print()}>{t('sPrint')}</Button>
      </div>
      <article className="sheet" data-testid="transfer-sheet">
        <header>
          <div>
            <h1 data-testid="sheet-shop">{x.from.name}</h1>
            <p>{t('trFrom')}: {x.from.name} ({x.from.code})</p>
            <p data-testid="sheet-to">{t('trTo')}: {x.to.name} ({x.to.code})</p>
          </div>
          <div className="right">
            <h2>{t('trTitle')}</h2>
            <p data-testid="sheet-number"><strong>{x.number}</strong></p>
            <p>{when(x.sentAt)}</p>
            <p data-testid="sheet-state">{t(STATE[x.status])}</p>
          </div>
        </header>
        <table>
          <thead><tr><th>#</th><th>{t('sDescription')}</th><th>{t('colBatch')}</th><th className="num">{t('trSentQty')}</th><th className="num">{t('colUnitCost')}</th><th className="num">{t('trArrived')}</th></tr></thead>
          <tbody>
            {x.items.map((l) => (
              <tr key={l.lineNo} data-testid="sheet-line">
                <td>{l.lineNo}</td><td>{name(l.name ?? '?', l.nameBn)}{l.variantName ? ` ${l.variantName}` : ''}</td><td>{dated(l)}</td>
                <td className="num">{quantity(l.quantity)} {l.unit ?? ''}</td><td className="num">{money(l.unitCost)}</td>
                <td className="num">{done ? quantity(l.received ?? 0) : ''}</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr data-testid="sheet-total"><td colSpan={4}>{t('trValue')}</td><td className="num">৳ {money(x.value)}</td><td /></tr></tfoot>
        </table>
        {x.note ? <section data-testid="sheet-note"><p>{x.note}</p></section> : null}
        <section className="signatures">
          <p>{t('trSentBy')}: {x.sentByName ?? ''} ____________________</p>
          <p>{t('trReceivedBy')}: {x.receivedByName ?? ''} ____________________</p>
        </section>
        <footer>{t('trSheetFoot')}</footer>
      </article>
    </>
  );
}
```

**What to notice.**

- **The arrived fields start empty.** A field that already says 20 gets confirmed without a count. "All of it arrived" fills them, and is a button somebody must choose to press.
- **It asks before it acts**, three times over: sending, receiving and taking back each need a second press, and the second button says what will happen. When lines are short, the notice before the second press says how many and what becomes of the difference.
- **After a refusal the page is fetched again**: somebody else may have received the transfer or taken it back while this page was open, and the buttons must go.
- **Who sees which buttons** is decided by `side` and by `can('STOCK_DOCUMENTS')`. That only decides what is shown; the backend decides again.
- **The A4 sheet** says both shops, the number, each line with its batch and cost, and has a line for each shop to sign. Its foot says what it is not: not a sale and not an invoice. No VAT is on it; goods moving between two shops of one owner are not sold.

**Around it.**

| File | What it holds |
| --- | --- |
| `src/app/(office)/stock/transfers/page.tsx`, `TransferList.tsx` | sent and coming in, filtered by direction and state, in the address |
| `.../transfers/new/page.tsx`, `TransferEditor.tsx` | where to (chosen already when the owner has one other shop), lines by name or barcode with what this shop holds beside each |
| `.../transfers/[id]/page.tsx`, `[id]/print/page.tsx` | one transfer; on paper |
| `src/app/(office)/stock/StockList.tsx` | a third tab, "Transfers" |
| `.../stock/[variantId]/Ledger.tsx`, `reports/Reports.tsx`, `src/lib/types.ts` | the two new movements have names and lead to the transfer |
| `src/app/owner/OwnerView.tsx` | "On the way between the shops" |
| `src/app/owner/stock/page.tsx`, `StockAcross.tsx` | "Stock in every shop" |
| `src/lib/api.ts` | a refused transfer names the products the other shop lacks |
| `src/lib/words.ts` | English and Bangla |

## 39.7 Checked in a browser

**Why.** AC-29 as a person does it: sign in, send from one shop, look as the owner, go into the other shop, receive.

**The part to understand:** `e2e/15-transfers.spec.ts`, the hand-worked figures and the first check.

```ts
// Chapter 39: goods between the shops of one owner (WS-061, HQ-019, AC-29).
//
// Worked out by hand, before the page was opened:
//   the first shop (the list)   Soap 100 pc at 30.00; Milk 30 pc at 80.00, batch B1, expiry 2027-03-01
//   the second shop             the same list, pushed; no stock
//   send 20 soap                the first shop has 80; value 20 x 30.00 = 600.00; 20 are on the way;
//                               the owner still counts 100 (80 + 0 + 20 on the way)
//   receive 18                  the second shop has 18 at 30.00; difference 2 = 60.00;
//                               the owner counts 98, nothing on the way
async function shops() {
  const world = await World.owner();
  const first = await world.shop('First Shop');
  await world.rows([
    { name: 'Soap', category: 'Grocery', price: '40', cost: '30', barcodes: '8939000000017', stock: '100' },
    { name: 'Milk', category: 'Grocery', price: '90', cost: '80', barcodes: '8939000000024', stock: '30', batch: 'B1', expiry: '2027-03-01' },
  ]);
  const second = await world.shop('Second Shop');
  const push = randomUUID();
  await world.call('PUT', `/owner/catalogue/pushes/${push}`, { targetShopId: second.id, prices: true }, null);
  await expect.poll(async () => (await world.call<{ status: string }>('GET', `/owner/catalogue/pushes/${push}`, undefined, null)).status).toBe('done');
  const level = async (shop: { id: string }, name: string) => { world.shopId = shop.id; const [p] = await world.find(name); return (await world.call<{ quantity: number }>('GET', `/stock/${p.variants[0].id}`)).quantity; };
  return { world, first, second, level };
}
const into = async (page: Page, shop: { code: string }, name: string) => {
  await page.goto('/shops');
  await page.getByTestId(`shop-${shop.code}`).click();
  await expect(page.getByTestId('shop-name')).toHaveText(name);
};
const toTransfers = async (page: Page) => { await page.getByTestId('menu-stock').click(); await page.getByTestId('tab-transfers').click(); };
const find = async (page: Page, text: string) => { await page.getByTestId('doc-search').fill(text); await page.getByTestId('doc-search').press('Enter'); };
const cells = (page: Page, name: string) => page.locator(`[data-testid="across-row"][data-name="${name}"] td`).allInnerTexts();
const stockOf = (page: Page, name: string) => page.locator(`[data-testid="stock-row"][data-name="${name}"]`).getByTestId('quantity');

test('send 20, receive 18: the sender loses 20 at once, the receiver gains 18, the 2 are the difference, and the owner sees 20 on the way (AC-29)', async ({ page }) => {
  const { world, first, second, level } = await shops();
  await signIn(page, world.email);
  await into(page, first, 'First Shop');
  await toTransfers(page);
  await expect(page.getByTestId('empty')).toHaveText('No transfers.');

  // the first shop sends
  await page.getByTestId('new-transfer').click();
  await page.getByTestId('transfer-send').click(); // nothing on it yet
  await expect(page.getByTestId('doc-lines-problem')).toHaveText('A document needs at least one line.');
  await find(page, 'Soap');
  await expect(page.getByTestId('line-0-on-hand')).toHaveText('In this shop: 100 pc');
  await page.getByTestId('line-0-quantity').fill('20');
  await page.getByTestId('transfer-send').click();
  expect(await level(first, 'Soap')).toBe(100000); // it asked first: nothing has left
  await page.getByTestId('transfer-send-yes').click();
  await expect(page.getByTestId('transfer-title')).toHaveText('Transfer TR-000001');
  await expect(page.getByTestId('transfer-state')).toHaveText('On the way');
  await expect(page.getByTestId('transfer-to')).toHaveText(`Second Shop (${second.code})`);
  await expect(page.getByTestId('transfer-value')).toHaveText('৳ 600.00');
  await expect(page.getByTestId('on-the-way')).toHaveText(`On its way to Second Shop (${second.code}). It is in neither shop's stock until Second Shop (${second.code}) receives it.`);
  await expect(page.getByTestId('receive')).toHaveCount(0); // the sender does not receive
  expect(await level(first, 'Soap')).toBe(80000);
  expect(await level(second, 'Soap')).toBe(0);

  // the first shop's own pages say so
  await page.getByTestId('back').click();
  await expect(page.getByTestId('transfer-row')).toHaveCount(1); // the list has come: only then are its cells read
  expect(await page.getByTestId('transfer-row').locator('td').allInnerTexts()).toEqual(['TR-000001', expect.any(String), `First Shop (${first.code})`, `Second Shop (${second.code})`, 'On the way', '1', '600.00', '']);
  await page.getByTestId('tab-stock').click();
  await expect(stockOf(page, 'Soap')).toHaveText('80 pc');
  await page.locator('[data-testid="stock-row"][data-name="Soap"]').getByTestId('stock-link').click();
  await expect(page.getByTestId('movement').first()).toContainText('Sent to another shop');
  await page.getByTestId('movement').first().getByTestId('movement-document').click();
  await expect(page.getByTestId('transfer-title')).toHaveText('Transfer TR-000001');

  // the owner: 20 on the way, and still 100 of it altogether
  await page.goto('/owner');
  await expect(page.getByTestId('transit-said')).toHaveText("1 transfer on the way, ৳ 600.00 at cost. It is in no shop's stock until it is received.");
  expect((await page.getByTestId('transit-row').locator('td').allInnerTexts()).filter((_, i) => i !== 1)).toEqual(['TR-000001', `First Shop (${first.code})`, `Second Shop (${second.code})`, '1', '600.00']);
  await page.getByTestId('to-stock').click();
  await expect(page.locator('h1')).toHaveText('Stock in every shop');
  expect(await cells(page, 'Soap')).toEqual(['Soap', '80', '0', '20', '100 pc']);
  expect(await cells(page, 'Milk')).toEqual(['Milk', '30', '0', '', '30 pc']);

  // the second shop receives 18
  await into(page, second, 'Second Shop');
  await toTransfers(page);
  await page.getByTestId('transfer-link').click();
  await expect(page.getByTestId('on-the-way')).toHaveText(`Sent by First Shop (${first.code}). Count what arrived, write it on every line, and receive it.`);
  await expect(page.getByTestId('take-back')).toHaveCount(0); // the receiver does not take back
  await page.getByTestId('receive').click(); // nothing written
  await expect(page.getByTestId('arrived-0-error')).toHaveText('How much arrived: 0 or more, and no more than was sent.');
  await page.getByTestId('arrived-0').fill('21');
  await page.getByTestId('receive').click();
  await expect(page.getByTestId('arrived-0-error')).toBeVisible();
  await page.getByTestId('all-arrived').click();
  await expect(page.getByTestId('arrived-0')).toHaveValue('20');
  await page.getByTestId('arrived-0').fill('18');
  await page.getByTestId('receive').click();
  await expect(page.getByTestId('short-note')).toHaveText("1 line arrived short. What is missing is written on the transfer as the difference and enters no shop's stock.");
  expect(await level(second, 'Soap')).toBe(0); // it asked first
  await page.getByTestId('receive-yes').click();
  await expect(page.getByTestId('transfer-state')).toHaveText('Received');
  await expect(page.getByTestId('transfer-difference')).toHaveText('৳ 60.00');
  expect(await page.getByTestId('line').locator('td').allInnerTexts()).toEqual(['Soap', '20 pc', '30.00', '', '18', '2']);
  await expect(page.getByTestId('receive')).toHaveCount(0);
  expect(await level(second, 'Soap')).toBe(18000);
  expect(await level(first, 'Soap')).toBe(80000);
  await page.getByTestId('menu-stock').click();
  await expect(stockOf(page, 'Soap')).toHaveText('18 pc');
  await page.locator('[data-testid="stock-row"][data-name="Soap"]').getByTestId('stock-link').click();
  await expect(page.getByTestId('movement').first()).toContainText('Arrived from another shop');
  await expect(page.getByTestId('avg-cost')).toHaveText('৳ 30.00');

  // the owner afterwards: nothing on the way, 98 altogether
  await page.goto('/owner');
  await expect(page.getByTestId('transit-none')).toHaveText('Nothing is on the way.');
  await page.goto('/owner/stock?search=soap');
  expect(await cells(page, 'Soap')).toEqual(['Soap', '80', '18', '', '98 pc']);
  await expect(page.getByTestId('across-row')).toHaveCount(1);
});
```

**Check.**

```bash
cd apps/web && pnpm exec playwright test e2e/15-transfers.spec.ts
```

```text
  ✓ e2e/15-transfers.spec.ts:38:1 › send 20, receive 18: the sender loses 20 at once, the receiver gains 18, the 2 are the difference, and the owner sees 20 on the way (AC-29) (2.4s)
  ✓ e2e/15-transfers.spec.ts:122:1 › a product the other shop does not have is refused by name; dated goods are sent with their date, taken back, and printed (1.6s)
  ✓ e2e/15-transfers.spec.ts:172:1 › who may, in Bangla, and on a phone (1.5s)
  82 passed (4.2m)
```

And everything, at the end (`~/.positive-dev/finish.sh`):

```text
== lint
apps/web lint: Found 0 warnings and 0 errors.
apps/backend lint: Found 8 warnings and 0 errors.
== documents
      Tests  44 passed (44)
== pricing
      Tests  82 passed (82)
== web unit
      Tests  37 passed (37)
== e2e 1
 Test Files  20 passed (20)
      Tests  399 passed (399)
== e2e 2
 Test Files  20 passed (20)
      Tests  399 passed (399)
== e2e 3
 Test Files  20 passed (20)
      Tests  399 passed (399)
== backend unit
      Tests  23 passed (23)
== browser
  82 passed (4.2m)
== finished
```

The browser line is the second run: in the first, one of this chapter's three checks failed (see "Mistakes found while building"), the check was corrected, and all 82 were run again by themselves. The 399 backend tests ran three times on the code as committed, but for the two lint warnings named there.

**What was not tested, and where it waits.** A transfer printed on real A4 paper; a real van between two real shops with two people; a second shop's terminal learning of stock that arrived. Hand tests 48 to 50. The handheld has no screen for it yet (chapter 40).

## Routes added

| Route | Who | What |
| --- | --- | --- |
| `GET /v1/stock-transfers/shops` | a shop | the other shops of its owner |
| `GET /v1/stock-transfers?direction=&status=&page=` | a shop | what it sent and what was sent to it |
| `GET /v1/stock-transfers/:id` | either of the two shops | one transfer, under that shop's product names; `side` says which |
| `PUT /v1/stock-transfers/:id` | `STOCK_DOCUMENTS`, the sender | send: `{ toShopId, note?, lines: [{ variantId, quantity }] }` |
| `PUT /v1/stock-transfers/:id/receive` | `STOCK_DOCUMENTS`, the receiver | `{ note?, lines: [{ lineNo, received }] }`, every line |
| `PUT /v1/stock-transfers/:id/cancel` | `STOCK_DOCUMENTS`, the sender | take back while on the way |
| `GET /v1/owner/stock?search=&page=` | an owner, without a shop | each thing in every shop and on the way |
| `GET /v1/owner/view` | (changed) | also `transit: { count, value, items }` |

`TRANSFER_NOT_TIED` (422) with the product names in `details`; `TRANSFER_NOT_IN_TRANSIT` (409); `STOCK_DOCUMENT_SUBMITTED` for an id used again with other lines; `NOT_FOUND` for a transfer of other shops, and for the wrong one of its two shops asking to receive or take back.

## Mistakes found while building

- **Mine, in a test**: I compared the movements of a transfer that was taken back with a shorter list than they are (`toMatchObject` on arrays wants the same length and the same width). The code was right; the expectation now names type, quantity and note.
- **Two lint warnings** for a variable used only to leave a field out (`{ groupId: _, ...s }`). The shops are now listed field by field. Changed while the first of the three end-to-end runs of the finishing script was going; the other two runs and the browser checks ran on the committed code.
- **A filter that would have lied**: the list's state filter first reused the stock documents' word for "any", which reads "Held and submitted". Seen on reading the page's code again; it has its own word.
- **A line value worked out on the sheet.** The first A4 sheet multiplied quantity by cost in the page to show a value for each line. The back office works nothing out that the backend stores; the column went, the total is the stored one.
- **A browser check that passed alone and failed in the full run.** After pressing "Back to the transfers" the check read the cells of the list at once, without waiting for the list to be there, and in the full run it read an empty page. Alone, the page had been quicker. The check now waits for the row and then reads it. The other places where cells are read were gone through: each comes after something on the new page has been waited for. This is the rule of chapter 28 (`allInnerTexts()` does not wait), which `HANDOFF.md` has carried since and which chapter 30 broke once already; this is the third time, and it is mine. It is now in `CLAUDE.md` too, with the sign to know it by: a check that passes alone and fails in the full run.

## Versions pinned in this chapter

None.

## Alternatives rejected

- **A stock document in each shop, joined by an id.** Two rows that must agree, and "on the way" worked out from their disagreement.
- **A fourth state, "sent", before "in transit".** There is no moment at which a transfer is sent and not on the way.
- **Matching the two shops' products by barcode at the time of sending.** Chapter 38 does that once, carefully, and writes a tie. A second matcher would one day disagree with the first.
- **Sending a product the other shop lacks by making it there.** That is a push, with its checks and its record; a van is not the place where a shop's catalogue grows.
- **Filling the arrived fields with what was sent.**
- **Booking the difference as a loss document** of one of the shops. Which one is not known; asked of the customer. The difference is on the transfer, at cost, and can be booked from there.
- **Putting the stock back into the emptied batch rows when a transfer is taken back.** Other stock may have left those rows since.
- **Refusing to send more than the books hold.** Every other stock document allows it, and a shop whose books are wrong must still be able to load the van. Asked of the customer.
- **A new right for transfers.**

## Left open

- **Returns at the other shop and the amounts to settle** (HQ-023, POS-134, AC-18, the rest of AC-36), and **the handheld's transfer by scan** (HH-009): chapter 40.
- **What the difference becomes** in the books of a shop: nothing yet.
- **The receiver cannot say which batch was short.**
- **More arrived than was sent** is refused; the sender must send the rest as a second transfer.
- **The stock report of a shop** counts `transfer_out` and `transfer_in` among its movements, by the report's own grouping; it has no figure of its own for "sent to other shops".
- **The A4 sheet carries the cost of the goods.** A driver reads it. Whether it should is a question for the customer.

## The prompt that builds this chapter

For a Claude session with a terminal on the Mac and the repository at tag `ch38`:

```text
Read HANDOFF.md, CLAUDE.md and docs/chapters/chapter-38-shared-list.md; chapter 8 for
StockService.move, batches and stock documents; chapter 37 for the group and the owner's view;
the Product Requirements WS-061, HQ-019 and AC-29. Build chapter 39, "Goods between the shops",
as one commit "ch39: goods between the shops", tagged ch39, in the owner's name only. Do not
push. No device. Returns at the other shop and the amounts to settle are NOT this chapter.

Decide and write down: a transfer is one row for the whole journey with states in_transit,
received and cancelled; sending takes the stock out of the sender at its average cost; on the
way it is in no shop's stock; receiving puts in what arrived, at that cost, with batch and
expiry, and records the rest as the difference; the same product in two shops is the one tied
to the same row of the owner's list (source ?? id), and a product the receiver lacks is refused
by name; the receiver answers every line; whoever has STOCK_DOCUMENTS may send, receive and
take back.

Backend. (1) Movement types transfer_out and transfer_in. StockService.move returns, for stock
that leaves, the batches it was taken from (`taken`). (2) Tables stock_transfers (id from the
writer, group, from and to shop, serial and number TR-000001 unique per group, status, note,
lines, value, received_value, difference_value, who and when sent and received, cancelled_at,
request hash) and stock_transfer_lines (line no, from and to variant, quantity, unit cost,
batches jsonb, received, difference); migration by drizzle-kit. (3) TransferService: shops();
send (PUT under an id; the same body again answers what is stored, another body is
STOCK_DOCUMENT_SUBMITTED; number by max+1 with a retry on the unique constraint; one
transaction: the row, move out, the lines with cost and batches, the value, audit); receive
(every line, 0 to sent; first statement UPDATE ... WHERE status = 'in_transit' RETURNING; one
transfer_in per batch part through a pure function arrived(received, batches) that fills the
earliest expiry first; the same figures again are answered, others are
TRANSFER_NOT_IN_TRANSIT); cancel (the sender only; the stock back at its cost with its batches);
get (either shop, lines under that shop's names, `side`); list (direction, status). Publish
stock.changed to the shop whose stock changed. (4) OwnerService: `transit` in view(); stock()
for GET /owner/stock (a line per row of the list, a quantity per shop or null, in transit,
total). (5) Errors TRANSFER_NOT_TIED and TRANSFER_NOT_IN_TRANSIT. (6) A unit test of arrived();
test/transfers.e2e-spec.ts with its own e-mails and shop codes: AC-29 with the figures worked
out by hand, cost and batches, every refusal, who may, everything said three times at once.

Back office. A tab "Transfers" on the stock pages; /stock/transfers (list with filters in the
address), /new (where to, lines by name or barcode with what the shop holds), /[id] (the
transfer; for the receiver empty "arrived" fields, "All of it arrived", Receive asked twice
with a notice when lines are short; for the sender "Take it back" asked twice), /[id]/print
(A4, both shops, a line to sign each). The two movements named in the ledger and the reports.
The owner's page: "On the way between the shops"; /owner/stock: "Stock in every shop". Words in
English and Bangla. e2e/15-transfers.spec.ts: AC-29 through the pages; a refused product by
name, dated goods, the sheet, taking back; who may, in Bangla, on a phone.

Finish: type-check, lint, unit tests, the backend's e2e three times, the browser checks;
docs/chapters/chapter-39-transfers.md built with scripts/chapter-doc.py, ending with this
prompt, then the hand-test table and the questions for the customer; HANDOFF.md, CLAUDE.md,
README.md; stop the servers; tell the owner what to push.
```

## Hand tests waiting for the owner (all chapters so far)

Carried forward from chapter 38 and added to. By the owner's word these are done together, in a chapter of their own, the last before the payment gateways; none is waited for before then.

| # | From | Do this | Should happen |
| --- | --- | --- | --- |
| 2 | ch20 | Refund one item; read the printed credit note on 58 mm (80 mm: done 2026-12-02) | Its own number and the invoice's number each on one line, minus amounts, "Paid back in cash" |
| 4 | ch21 | Give a weighed product the item number the shop's label scale prints (as a barcode), set `scale.weight_label_prefix`, scan a real label | A line with the label's weight to the gram |
| 5 | ch21 | Two real terminals: park a sale on one, open Held on the other, take it; then tap it on the first | The second gets the basket; the first says "Already taken at the other terminal" |
| 6 | ch21 | Sell a weighed item, an item not listed and a buyer in one sale; read the receipt on 58 mm (80 mm: done 2026-12-02) | Weight with its unit, the typed name, the buyer's name and BIN |
| 11 | ch22 | Close a shift that had card and transfer payments; read the printed shift report on 58 mm (again, after the fix; 80 mm: done 2026-12-02) | Under "Not in the drawer": each method on a line of its own, under it the number of payments and the amount; "Cash out 0.00" when nothing was taken out; expected cash counts cash only |
| 13 | ch22 | With a real slip from the bank's card terminal: key its approval code and last four digits (AC-22, the POS half) | The sale completes; the slip's figures are on the receipt |
| 14 | ch23 | Sign in to the back office on the Mac; pick the shop; search a product by name and by scanning a barcode into the search box with the gun; switch to Bangla and read a few pages | The product is found both ways; the Bangla reads right (or note what does not) |
| 15 | ch23 | Make a product with a barcode in the back office; on a terminal, wait for the next sync (or sign in again) and scan it. Then change its price in the back office and sell it again | The till sells it at the first price, then at the new one |
| 16 | ch23 | Open the back office on a real phone (same Wi-Fi; start it with `pnpm exec next dev -p 3001 -H 0.0.0.0` and use the Mac's address): the list, a product, categories, the stock list, a stock document | Nothing is cut off; every button can be reached with a thumb |
| 17 | ch23, ch24 | Take the pilot shop's real product list (Excel), with its stock column if it has one, to "Import a list" in a trial shop: match its columns, give the opening day, check, read the rows left out, import, wipe, import again (REL-11, AC-23) | The reasons make sense for that list; after the second import the stock list's value is what it was after the first; note what the list has that the page could not take |
| 18 | ch24 | In the back office write a stock-in of 10 for one product (with the gun in the "Find a product" box). Sell 2 of it at a till. Open the product's line in the stock list | The ledger shows the stock-in and, above it, the sale with the till's time; the level is 8 |
| 19 | ch24 | Count one shelf: Stocktake, add five products by scanning, type what you count, "Keep the count for later"; open it again from the documents, finish, Submit | Held, nothing changes; after Submit each line shows what the books said and the difference, and the stock list shows the counted figures |
| 20 | ch24 | Mark a product "sold out" in the stock list; look at the till after its next sync | The till treats it as sold out (or note what it shows) |
| 21 | ch25 | In the back office give an employee a new PIN (Staff). On a terminal, after its next sync, sign in with the new PIN, then try the old one; the same with the terminal's Wi-Fi off | The new PIN signs in, the old one is refused, with and without a connection |
| 22 | ch25 | In Shop, Settings, change "Cash is rounded to" to 5 taka and "Selling what the books say is not there" to "Refuse". After a terminal's next sync, sell something for cash, and try to sell something with no stock | Cash is rounded to 5 taka; the sale of what is not there is refused |
| 23 | ch25 | In Shop, Payment methods, add "bKash (printed QR)" with its fee and "The cashier must type a reference". Look at the till's payment screen after its next sync; then untick "Offered at the till" and look again | The method is there at its place and asks for a reference; switched off, it is gone |
| 24 | ch25 | Open Staff, Roles (one role opened) and the five tabs of Shop on a real phone, in Bangla; read the words | Nothing wider than the screen; note every word a native reader would change |
| 25 | ch26 | In the back office make a promotion "10% off" one product, starting now. After a terminal's next sync scan that product; then "End it now" in the back office, and after the next sync scan it again | The till takes 10% off and the receipt shows it; after the end it sells at the full price |
| 26 | ch26 | Products, "Change many prices": raise one category by 5%, rounded to the nearest 1 taka; note two of the new prices shown; change them. After a terminal's next sync scan those two products | The till charges exactly the two prices the page showed |
| 27 | ch27 | On a terminal sell a few things, one of them by card, refund one item, close the shift and keep its printed report. In the back office open Reports for today: Overview, Payments, Daily close | Total, the card's total and the cash expected agree with the printed shift report; the daily close says every shift is closed |
| 28 | ch27 | Download the overview and the product list as Excel; open both in Excel or Numbers on the Mac, and one on a phone | Amounts are numbers that can be added up; Bangla names read right; nothing is cut off |
| 29 | ch28 | Open a real sale that has a buyer's name and BIN (one above BDT 25,000) in Sales, "Invoice on A4", and print it on paper from the Mac. Show it to the accountant | One page, nothing cut off, Bangla names readable; note what the accountant says a VAT invoice must also carry |
| 30 | ch28 | Take one day's real statement for bKash or the bank's card terminal (or type one from that day's slips). In Reconcile pick the method and the day and compare | Payments match by their reference; note what the file's columns are called and whether it could be used without editing |
| 31 | ch30 | In Purchasing add a real supplier, write a real order to them (find two products by scanning their barcodes with a gun into the search box), "Save and mark as sent", "On paper", print it on A4 | The scan puts the product on the order; one page with the shop, the supplier, the lines and the total; Bangla product names readable |
| 32 | ch30 | When goods of that order arrive, open the order with the supplier's bill in hand: receive a part at the bill's costs, with a batch and an expiry for one line; later the rest | The order shows what is still to come; Stock shows the new quantities; the product's ledger shows a stock-in named with the order's number; note whether the bill's costs are with or without VAT |
| 33 | ch31 | In the stock list set a minimum for ten products that really sell; on each product's page choose whom it is bought from. After a week of real sales open Purchasing, "To order" | The products at or below their minimum stand under their suppliers; "Sells a day" looks like what the shop knows; type "Order each time" for two, "Make a draft order", read the draft and send it |
| 34 | ch31 | Send real goods back: open the order they came with, "Send some back" on that delivery, type how much, why; "On paper", print it and let the supplier's man sign | Stock falls by what went back; the paper names the supplier, the goods and "Owed by the supplier"; note whether the amount is what the supplier agrees to credit |
| 35 | ch32 | On the handheld sign in, tap "Price check", pull the scanner's trigger on three things from a shelf, one of them on promotion | Each shows its name, price and stock; the promotion shows both prices; nothing appears in the sale; close the sheet, scan again, and it is added |
| 36 | ch32 | With the counter beside it: on the handheld's price check mark a thing sold out; scan it at the counter; then "Back on sale" and scan again | The counter says it is sold out within seconds, and sells it again after |
| 37 | ch33 | On the handheld as floor staff: "Floor", "Receive", pull the trigger on three real things (one of them twice), tap a line and type its cost, a batch and an expiry, "Send" | Each scan adds one; the stock list in the back office shows the new quantities and the batch |
| 38 | ch33 | Count a real shelf: "Floor", "Count", scan twenty things, "Hold"; close the app; next morning (or on a second handheld) take the count up from "Counts on hold", go on, "Send"; sell one of the counted things at the counter in between | The count is where it was left; the differences are posted; the sale made in between is not undone (AC-15) |
| 39 | ch34 | On the handheld: price check, scan a real thing, "Label"; then scan the printed bars with the gun or the handheld's scanner at the till | A slip with the name, the price and bars; the scan sells that thing |
| 40 | ch34 | Write and send a real order in the back office; when it arrives, on the handheld "Floor", "Against an order", pick it, scan what came (leave one line short), type a batch and expiry, "Send", "Print" | The sheet and the slip say what is still to come; the back office shows the order with the same figures and the stock with the batch (AC-14) |
| 41 | ch35 | In the back office, "Customers", "Customers from a file": choose the shop's real customer list (Excel or CSV with the columns Name, Phone and Note) | The notice says how many were added and which rows could not be read; they are in the list with card codes; the same file again adds nobody |
| 42 | ch36 | Print the code `C0000001` as a barcode (Code 128; any barcode maker), and scan it with the gun at the counter and with the handheld's own scanner, with nothing in the basket and again with the customer sheet open | The customer sheet opens with that customer on the sale; in the open sheet the scan names her; a product's barcode scanned in the open sheet is said not to be a card and is not added |
| 43 | ch36 | With paper in the printer, on 80 mm (D3) and 58 mm (V2s): sell to a customer, take one thing back "As store credit", then sell to her again and pay part with "Store credit" | The credit note says "Given as store credit" and "Store credit now" with the same figure as the back office's ledger; the receipt names her and says "Store credit left"; no label breaks badly on either width |
| 44 | ch36 | With a customer who holds credit on the sale, switch the Wi-Fi off, wait for "No connection", open the payment box and choose "Store credit"; then pay in cash | The box says store credit needs a connection and Confirm stays grey; the cash sale goes through and is sent when the Wi-Fi is back |
| 45 | ch36 | On the counter (D3): open "Customer", find one, write a new one down, and pay a sale partly with store credit | The sheet and the payment box are laid out for the wide screen, nothing is cut off, and the customer's display shows the total as before |
| 46 | ch37 | On your own phone: sign in to the back office with the owner's account (it must own two shops), tap "Your shops side by side", then "Yesterday", then "Open" one of the shops | Today's net sales, number of sales and stock for each shop and together, readable without zooming; the tables scroll sideways inside the page; the shop opens, and "Your shops" leads back (AC-20) |
| 47 | ch38 | With a terminal in each of the two shops: change a price in the first shop's back office, open "The shared product list" from "Your shops side by side", press Push for the second shop (prices ticked), and when it says done scan the item on the second shop's terminal | The second shop's terminal sells at the new price within seconds, without anyone touching it; the receipt shows the new price; the first shop's terminal has it too |
| 48 | ch39 | With a real delivery between the two shops: in shop one's back office, "Stock", "Transfers", "Send to another shop"; add what is loaded by scanning it with a gun; send; "On paper", print, give the sheet to the driver. In shop two, count what comes off the van, open the transfer, type what arrived on every line (leave one line short on purpose), "Receive" | Shop one's stock fell when it was sent; shop two's rose by what was typed; the transfer says "Received" with the short line and its value as the difference; "Your shops side by side" showed it under "On the way between the shops" in between and "Stock in every shop" added up before and after |
| 49 | ch39 | Look at the printed transfer sheet of test 48 | One A4 page, both shops, the number, every line with batch and expiry where the goods have them, room for two signatures; decide whether the cost of the goods belongs on a paper the driver carries |
| 50 | ch39 | With a terminal signed in at shop two showing an item at 0 in stock: receive a transfer of that item in shop two's back office | The terminal shows the new stock within seconds, without anyone touching it |

## Questions for the customer (all chapters so far)

By the owner's word of 2026-12-03 these travel with the hand tests: both tables are the end of every chapter document from here on, both are in `HANDOFF.md`, and both are worked through together before the payment gateways. No chapter waits for an answer; what was decided meanwhile is said with each question. The first seven are new in this chapter.

- **Goods that arrive short: whose loss is it?** Today what did not arrive is written on the transfer as the difference, at cost. It left the sending shop's stock and enters nobody's, and it is in no shop's loss report. Should it be booked as a loss of the shop that sent, or of the shop that received, or decided each time?
- **May a shop send more than its books say it has?** It can today, as with every stock document: the level goes below zero and says so. Or should sending be refused when the books hold less?
- **When dated goods arrive short, which batch is short?** The page assumes the latest expiry is missing (the earliest is taken as arrived, so it is sold first). Should the receiving shop say which batch was short?
- **Who may send and who may receive between the shops?** Whoever may write stock documents does both, in the back office (and on the handheld once it has the screen). Should receiving, or taking a transfer back, be a manager's? Should the owner have to approve a transfer?
- **Should a shop be able to ask for goods?** Today the shop that has the goods sends them. A request from the other shop, approved by the sender, is not built.
- **Should the cost of the goods be on the printed transfer?** The A4 sheet shows the cost of one and the value at cost; the driver carries it.
- **A product the other shop does not have** cannot be sent until the owner pushes the list into that shop. Is that right, or should sending it add it there?
- **Which shop keeps the product list?** The owner's first shop, by rule; the list is changed there and pushed into the other. Should the owner be able to choose, or to keep a list that is no shop's?
- **May the second shop have its own prices?** It can today: the owner pushes "without prices" and each shop keeps what it set. If prices must always be the same, the tick goes and prices are always pushed.
- **Should promotions and suppliers be shared too?** A push carries products, variants, barcodes, categories, units and (when asked) prices. Promotions and suppliers stay each shop's own.
- **Should every shop get every product?** A push carries the whole list. A shop that sells only part of it would need a list of its own or categories left out.
- **Who may see the owner's view?** Only whoever owns the shops. A manager who works in both shops signs in to one at a time. Should a role be able to see both?
- **A slip of its own for store credit?** When credit is given the credit note says what the customer holds now, and when it is spent the receipt says what is left. The requirements say 'a store credit slip': are these two papers that slip, or is a separate one wanted?
- **Store credit on a sale a manager allowed, and in an exchange.** The till does not offer store credit on a sale that carries a manager's go-ahead (a discount above the limit, a typed price) or as the payment of an exchange: such sales are not shown to the backend first. Is either needed?
- **Does store credit expire?** The requirements do not say. It does not expire.
- **Who may take a customer off the list?** Adding, changing and deleting a customer are one right, which a cashier has. Should deleting be a manager's?
- **Customer cards.** Every customer has a code (`C0000123`) that a scan will find. Does the shop hand out cards? If it already has cards with numbers of its own, those numbers have to be stored instead.
- **The pilot shop's real product list.** The import was rehearsed on made-up files. A copy of the shop's own list, as early as possible, shows which of its columns the page cannot take (hand test 17).
- **A password of one's own, and an owner's forgotten password.** Whoever may edit staff sets an employee's password; nobody can change their own, and nothing recovers an owner's. Recovery needs e-mail or SMS, which the backend does not send. Which, and when?
- **Checkout layout and shift mode** (WS-111, WS-113) are in the requirements as settings; no till reads either. What should each change at the till?
- **Where do pictures live** (customer-display adverts, later product pictures)? Chapter 29 cannot start its second half without an answer. (Reports were built first, as chapter 27; receipts are chapter 29.)
- **Which form is the pilot shop's VAT invoice?** The A4 page of chapter 28 is titled "VAT invoice" and carries seller, BIN, buyer and each line's VAT. The accountant should see one printed before a customer does (hand test 29).
- **Who reviews a flagged sale, and what must they write?** The backend can record a review; the back office shows flags and has no button yet.
- **Are costs typed with or without VAT?** A cost from a supplier's bill becomes the stock's cost and the profit in the reports. Whether the shop reclaims input VAT decides it: the accountant (hand test 32).
- **Should ordering from suppliers be a right of its own?** Today whoever may write stock documents may order and receive.
- **What a supplier owes is shown and never settled.** Returns add up; nothing takes a credit or a payment off. Does the owner want a supplier account?
- **Sales by staff and by device, and a dashboard** (WS-130 to WS-138 name them). Chapter 9's reports group by neither. Wanted for the pilot? And which three figures should the back office open with?
- **Should a batch price change move pack prices too?** A carton with its own price keeps it when its product goes up by 5%. And should rounding offer "always up" or prices ending in 9?
- **The Bangla of the back office** (`apps/web/src/lib/words.ts`) and of the reasons a row is left out (`ROW_PROBLEMS` in `packages/error-codes`).
- **Which labels does the pilot shop's scale print: weight or price?** Chapter 21 reads weight labels. A price label needs a decision: the line takes the label's total as it stands.
- **Held sales at the end of the day.** Nothing discards a parked basket. Should closing a shift refuse, warn, or clear them?
- **The Bangla wording of the till** (`apps/pos/src/ui/words.ts`), now including the returns screens, and of the credit note (`CN_WORDS` in `packages/documents/src/receipt.ts`).
- **The Bangla wording of the receipt** (`WORDS` in `packages/documents/src/receipt.ts`) is not a native speaker's: correct it. (That the printing itself is right and legible was settled by the owner's photograph in chapter 14.)
- **Hardware still to meet** (none of it blocks chapter 18): a handheld's built-in scanner (the V2s has one; nobody has pulled its trigger with the app running); a generic ESC/POS printer; a label-scale barcode. For chapter 36 the terminal, drawer and scanner are needed together again.
- **A printer that is not ready.** Open the D3's printer cover, press "Print last sale": the screen should say `cover open` and the sale must stay unprinted.
- **The 58 mm paper.** The V2s printed two receipts, a reprint and a shift report in chapter 17. Is the compact layout right and readable?
- **A shift and its cashiers.** Anyone who signs in sells into the open shift. May a second cashier, or must each open their own?
- **A keyboard beside the gun.** Every external keyboard is taken for a scanner (chapter 14, step 14.1), so a USB keyboard cannot be used for typing on a terminal. Does any pilot counter need one? If so the terminal needs a setting naming its scanner.
- **Gate G3 on real power cuts.** Five times during a run of sales: hold the power button until the device is off. Needs the owner's hand and a build that starts without the computer.

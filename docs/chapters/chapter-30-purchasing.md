# Chapter 30: Suppliers, purchase orders and goods arriving

Until now stock came into the shop one way: someone wrote a stock-in document (chapter 8, and its page in chapter 24). That is what happens at the back door, and it says nothing about what was asked for. This chapter adds the part before the door: who the shop buys from, what was ordered from them at what expected cost, and, when the van comes, what of the order arrived and at what it really cost. Receiving is not a second way of bringing stock in. It IS a stock-in document, written by the order page, and in the same transaction the order learns what arrived.

Tag `ch30`. Four tables, one migration (`0010_purchasing`), twelve routes, five pages. Purchasing is built as two chapters: this one, and chapter 31 (supplier returns and reorder suggestions), so the chapters planned after it each moved up by one.

**How to read this chapter.** No device; Docker and Google Chrome.

```bash
git diff --stat ch28 ch30
git show ch30:apps/backend/src/v1/purchasing/purchasing.service.ts
```

Paths in steps 30.1 to 30.3 are inside `apps/backend/`, in 30.4 and 30.5 inside `apps/web/`, unless they start with another top folder.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| Supplier list (WS-055 to WS-057) | 30.1, 30.2, 30.4 |
| Purchase orders with A4 print | 30.2, 30.4 |
| Receiving against an order | 30.3, 30.4 |
| Bangla and English, phone layout, by permission, for the new pages | 30.5 |

Not in this chapter, and why:

- **Supplier returns (WS-058) and reorder suggestions (WS-060)**: chapter 31, its own commit.
- **Brand, supplier and supplier item code on a product (WS-015).** The supplier of a product is what reorder suggestions group by: it comes with them, in chapter 31.
- **What the shop owes a supplier, and paying it.** The requirements ask for no supplier ledger; an order has a value and a receipt has a value, and nothing adds them into a debt.
- **Receiving on the handheld** (scan at the back door): the handheld's chapter. It will send the same `PUT .../receipts/:id`.

| Step | What it does | The file to understand |
| --- | --- | --- |
| 30.1 | Four tables | `src/v1/purchasing/schemas/purchasing.schema.ts` |
| 30.2 | Suppliers and orders at the backend | `src/v1/purchasing/purchasing.service.ts`, `createOrder` |
| 30.3 | Goods arriving: a stock-in that tells its order | the same file, `receive` |
| 30.4 | The pages | `src/app/(office)/purchasing/OrderView.tsx` |
| 30.5 | Checked in a browser | `e2e/10-purchasing.spec.ts` |

---

## 30.1 Four tables

**Why.** A supplier is a name with a phone number. An order is a head and lines, and each line remembers how much of it has arrived. A receipt is one row whose id is the id of the stock-in document that brought the goods: the stock document holds the lines, costs and batches, so the receipt holds nothing but the link.

```bash
cd apps/backend
pnpm db:generate --name purchasing
pnpm db:migrate
```

**The file** (`src/v1/purchasing/schemas/purchasing.schema.ts`):

```ts
import { sql } from 'drizzle-orm';
import { bigint, index, integer, pgTable, timestamp, unique, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { baseColumns } from '../../../db/columns.js';
import { variants } from '../../catalogue/product/schemas/product.schema.js';
import { employees } from '../../organization/employee/schemas/employee.schema.js';
import { shops } from '../../organization/shop/schemas/shop.schema.js';

// Who the shop buys from (WS-055). Deleted means hidden from the lists; orders keep the name.
export const suppliers = pgTable(
  'suppliers',
  {
    ...baseColumns,
    shopId: uuid().notNull().references(() => shops.id),
    name: varchar({ length: 120 }).notNull(),
    phone: varchar({ length: 20 }),
    address: varchar({ length: 300 }),
    note: varchar({ length: 300 }),
    deletedAt: timestamp({ withTimezone: true }),
  },
  (t) => [uniqueIndex('suppliers_shop_name').on(t.shopId, sql`lower(${t.name})`).where(sql`${t.deletedAt} is null`)],
);

// An order to a supplier (WS-056). It moves no stock: it says what is expected, at what cost.
//   draft      being written; can be changed and deleted
//   sent       given to the supplier; goods can be received against it
//   received   every line has arrived in full
//   cancelled  nothing more will come
// Stock arrives by a receipt (below), and only by one.
export const PURCHASE_ORDER_STATES = ['draft', 'sent', 'received', 'cancelled'] as const;
export const purchaseOrders = pgTable(
  'purchase_orders',
  {
    ...baseColumns,
    shopId: uuid().notNull().references(() => shops.id),
    supplierId: uuid().notNull().references(() => suppliers.id),
    // PO-000001, counted per shop. The number is the shop's own; nothing checks it elsewhere.
    serial: integer().notNull(),
    number: varchar({ length: 16 }).notNull(),
    status: varchar({ length: 10 }).$type<(typeof PURCHASE_ORDER_STATES)[number]>().notNull().default('draft'),
    note: varchar({ length: 300 }),
    sentAt: timestamp({ withTimezone: true }),
    createdBy: uuid().references(() => employees.id),
  },
  (t) => [unique('purchase_orders_shop_serial').on(t.shopId, t.serial), index('purchase_orders_shop').on(t.shopId, t.createdAt)],
);

export const purchaseOrderLines = pgTable(
  'purchase_order_lines',
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: uuid().notNull().references(() => shops.id),
    orderId: uuid().notNull().references(() => purchaseOrders.id),
    lineNo: integer().notNull(),
    variantId: uuid().notNull().references(() => variants.id),
    quantity: bigint({ mode: 'number' }).notNull(), // ordered, thousandths
    unitCost: bigint({ mode: 'number' }).notNull(), // expected, poisha for one unit
    received: bigint({ mode: 'number' }).notNull().default(0), // arrived so far, thousandths
  },
  (t) => [index('purchase_order_lines_order').on(t.orderId)],
);

// Goods that arrived against an order (WS-057). The receipt IS a stock-in document (chapter 8):
// its id is that document's id, and the stock, the cost and the batches are there. This row
// only says which order the stock-in belongs to.
export const purchaseReceipts = pgTable(
  'purchase_receipts',
  {
    id: uuid().primaryKey(), // = stock_documents.id
    shopId: uuid().notNull().references(() => shops.id),
    orderId: uuid().notNull().references(() => purchaseOrders.id),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('purchase_receipts_order').on(t.orderId)],
);
```

What to notice:

- **A supplier's name is unique in its shop among those not deleted, whatever its capitals**: a unique index on `lower(name)` with a condition. "Meghna Traders" deleted frees the name; an order written to it keeps pointing at the row and so keeps the name.
- **`serial` and `number`**: the number (`PO-000001`) is what people say; the serial is what the unique constraint watches. Step 30.2 depends on that constraint.
- **`received` on the line** is changed in one statement (`received = received + x`), never read and written back.
- **`purchase_receipts.id` has no default.** It is given: the id the page made, which is also the stock document's id.
- Only suppliers and orders have `version`: they are what a person edits. Lines are replaced whole with their order; a receipt is never edited.

**Written around it**

| File | What to notice |
| --- | --- |
| `drizzle/0010_purchasing.sql` | Generated, not touched. No rows existed that needed data for a new shape |
| `src/db/schema.ts` | One more `export *` |
| `test/global-setup.ts` | The four tables are emptied before a run, before the stock tables they point at |

**Check**

```bash
docker exec positive-sunmi-postgres-1 psql -U positive -d positive_dev -c '\dt purchase*' -c '\dt suppliers'
```

```text
                List of relations
 Schema |         Name         | Type  |  Owner   
--------+----------------------+-------+----------
 public | purchase_order_lines | table | positive
 public | purchase_orders      | table | positive
 public | purchase_receipts    | table | positive
(3 rows)

           List of relations
 Schema |   Name    | Type  |  Owner   
--------+-----------+-------+----------
 public | suppliers | table | positive
(1 row)
```

## 30.2 Suppliers and orders at the backend

**Why.** An order has four states and few ways between them: a draft is written on, sent, or deleted; a sent order receives goods or is cancelled; a received or cancelled order is finished. The supplier has a sent order as it was sent, so only a draft is ever changed.

**The method** (`src/v1/purchasing/purchasing.service.ts`):

```ts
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
```

What to notice:

- **No lock on the shop.** The next number is read and used inside one transaction, and two orders written at the same moment read the same "last". The unique constraint refuses the second, the loop reads again and takes the next. A test writes two at once and gets two numbers. This is the rule of the requirements ("no lock that makes a whole shop wait in line") kept even where nobody sells.
- The supplier and the variants are checked before the transaction starts (`check`), and the order is read back after it ended (`this.order`): inside a transaction every query goes through `tx`.
- `uniqueViolation(e)` names the constraint. Any other error, and a sixth collision, is thrown as it is.

**Written around it**

| File | What to notice |
| --- | --- |
| the same file, `setState` | Sending and cancelling are one conditional UPDATE that names the states it may leave and the version it read. Two people pressing at once: one gets `VERSION_CONFLICT`. An order of which anything arrived is never "cancelled" |
| the same file, `updateOrder`, `removeOrder` | A draft is replaced whole (lines deleted and inserted) under its version; only a draft is deleted |
| the same file, `removeSupplier` | A soft delete, refused with `SUPPLIER_IN_USE` while a draft or sent order names the supplier |
| `src/v1/purchasing/purchasing.dto.ts` | Quantities in thousandths above zero, costs in poisha; a variant once per order; a supplier's details `nullish`: null takes one away, not sent leaves it (chapter 25) |
| `src/v1/purchasing/purchasing.controller.ts` | Reading needs a shop; every change needs `STOCK_DOCUMENTS`, the right that already lets someone bring stock in. `send` and `cancel` are POSTs that create nothing: 200 |
| `packages/error-codes/src/index.ts` | `SUPPLIER_NAME_TAKEN`, `SUPPLIER_IN_USE`, `PURCHASE_ORDER_STATE`, in English and Bangla |

## 30.3 Goods arriving: a stock-in that tells its order

**Why.** Stock changes only through `StockService.move`, inside the transaction of the document that causes it. The document that brings goods in exists: the stock-in. So receiving writes that document, with the lines that arrived at what they really cost, and the order's own figures must change in the same transaction or not at all.

**The method** (the same file; it ends by answering with the order, `return this.order(shopId, orderId)`):

```ts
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
```

What to notice:

- **`stockDocuments.put(ctx, receiptId, {...}, also)`**: the fourth argument is new in this chapter. `put` runs it inside its own transaction, after the stock moved and before the audit line. The level, the moving average, the batch, the receipt row and the order's `received` are stored together or not at all.
- **Sent twice, nothing happens twice.** `put` answers a document it already has from what is stored and does not open the transaction, so `also` does not run. A test sends the same receipt again and reads the same stock; another body under the same id is refused by `put` itself (`STOCK_DOCUMENT_SUBMITTED`).
- **"Still sent?" is an UPDATE, not a SELECT.** It locks the order's row and answers in one statement, so an order cancelled at that instant refuses the goods and the whole stock-in rolls back.
- **The cost that counts is the one that arrived.** The order's `unitCost` is what was expected and stays on the order; the stock-in carries the real one and the moving average follows it. In the test rice ordered at 400.00 arrives at 405.00 and the stock is valued at 405.00; 10 lentils at 95.50 and 15 more at 100.00 are 25 at 98.20.
- The stock document's `reason` is the order's number: the stock ledger of chapter 24 already shows a document's reason, so it now says `PO-000001` without knowing what an order is.
- More may arrive than was ordered. The order is `received` when no line is short.

**Written around it**

| File | What to notice |
| --- | --- |
| `src/v1/stock/stock-document.service.ts`, `put` | `also?: (tx: Tx) => Promise<void>` and one line, `if (also) await also(tx);`. Nothing else about stock documents changed |
| `src/v1/purchasing/purchasing.service.ts`, `order` | The order as a page reads it: lines named, `received` beside `quantity`, and its receipts joined to their stock documents for lines and value |

**Check**

```bash
cd apps/backend && pnpm test:e2e test/purchasing.e2e-spec.ts
```

```text
 ✓ test/purchasing.e2e-spec.ts (15 tests) 718ms
 Test Files  1 passed (1)
      Tests  15 passed (15)
```

## 30.4 The pages

**Why.** Three things a person does: keep the list of suppliers, write an order, and stand at the back door with the order open while the goods are counted.

**The file** (`src/app/(office)/purchasing/OrderView.tsx`):

```tsx
'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, explain } from '@/lib/api';
import { moneyText, parseMoney, parseQuantity, quantityText } from '@/lib/money';
import type { Shop } from '@/lib/types';
import type { Word } from '@/lib/words';
import { Button, Field, Notice, Remove } from '@/ui/bits';
import { useWords } from '@/ui/Words';
import { ORDER_STATE } from './OrderList';
import type { Order, OrderLine } from './types';

const lineName = (l: OrderLine, name: (en: string, bn: string | null) => string) => `${name(l.name, l.nameBn)}${l.variantName ? ` · ${l.variantName}` : ''}`;

// An order that is no longer a draft (or a draft, for someone who may not write on it): what
// was ordered, what has come of it, and the stock-ins that brought it. Nothing is worked out
// here but "still to come", which is ordered less arrived and never below nothing.
export function OrderView({ order: o }: { order: Order }) {
  const { t, money, quantity, when, name, lang, can } = useWords();
  const router = useRouter();
  const edit = can('STOCK_DOCUMENTS');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const act = async (path: string) => {
    setBusy(true);
    setSaid(null);
    try {
      await api('POST', `/purchase-orders/${o.id}/${path}`, { version: o.version });
      router.refresh();
    } catch (err) {
      setSaid(explain(err, lang));
    }
    setBusy(false);
  };
  return (
    <>
      <div className="bar">
        <Link href="/purchasing" data-testid="back">{t('pBackToOrders')}</Link>
        <span className="grow" />
        <Link className="button" data-testid="order-print" href={`/purchasing/${o.id}/print`}>{t('pOnPaper')}</Link>
      </div>
      <section className="card" data-testid="order" data-state={o.status}>
        <h2 data-testid="order-title">{o.number}</h2>
        <div className="grid">
          <div className="field"><span>{t('pSupplier')}</span><output data-testid="order-supplier">{o.supplierName}</output></div>
          <div className="field"><span>{t('colState')}</span><output data-testid="order-state">{t(ORDER_STATE[o.status])}</output></div>
          <div className="field"><span>{t('madeAt')}</span><output>{when(o.createdAt)}</output></div>
          <div className="field"><span>{t('pOrderValue')}</span><output data-testid="order-value">৳ {money(o.value)}</output></div>
          {o.note ? <div className="field long"><span>{t('colNote')}</span><output data-testid="order-note">{o.note}</output></div> : null}
        </div>
        <div className="scroll">
          <table data-testid="lines">
            <thead><tr><th>{t('colName')}</th><th className="num">{t('pOrdered')}</th><th className="num">{t('pArrived')}</th><th className="num">{t('pToCome')}</th><th className="num">{t('colUnitCost')}</th></tr></thead>
            <tbody>
              {o.lines.map((l) => (
                <tr key={l.id} data-testid="line">
                  <td>{lineName(l, name)}</td><td className="num">{quantity(l.quantity)} {l.unit ?? ''}</td><td className="num">{quantity(l.received)}</td>
                  <td className="num">{quantity(Math.max(0, l.quantity - l.received))}</td><td className="num">{money(l.unitCost)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {said ? <Notice id="order-said" bad>{said}</Notice> : null}
        {edit && o.status === 'sent' && o.receipts.length === 0 ? (
          <div className="bar"><span className="grow" /><Remove id="order-cancel" label={t('pCancelOrder')} sure={t('pReallyCancel')} disabled={busy} onConfirm={() => void act('cancel')} /></div>
        ) : null}
      </section>
      {o.receipts.length ? (
        <section className="card" data-testid="receipts">
          <h2>{t('pReceipts')}</h2>
          <div className="scroll">
            <table>
              <thead><tr><th>{t('rWhen')}</th><th className="num">{t('pLines')}</th><th className="num">{t('rValue')}</th></tr></thead>
              <tbody>
                {o.receipts.map((r) => <tr key={r.id} data-testid="receipt"><td><Link href={`/stock/documents/${r.id}`}>{when(r.createdAt)}</Link></td><td className="num">{r.lines}</td><td className="num">{money(r.value)}</td></tr>)}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
      {edit && o.status === 'sent' ? <Receive order={o} /> : null}
    </>
  );
}

// What arrived (WS-057): of each line still open, how much and at what it really cost. It goes
// once, under an id this page made (PUT .../receipts/:id): a second press or a lost answer
// cannot bring the goods in twice. A line left empty did not come. More than was ordered may
// come; the backend takes what the page says arrived.
function Receive({ order: o }: { order: Order }) {
  const { t, name, lang } = useWords();
  const router = useRouter();
  const [id] = useState(() => crypto.randomUUID());
  const open = o.lines.filter((l) => l.received < l.quantity);
  const [rows, setRows] = useState(() => open.map((l) => ({ quantity: quantityText(l.quantity - l.received), unitCost: moneyText(l.unitCost), batchNo: '', expiry: '' })));
  const [problems, setProblems] = useState<Record<string, Word>>({});
  const [said, setSaid] = useState<string | null>(null);
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState(false);
  const change = (i: number, patch: Partial<(typeof rows)[number]>) => { setAsked(false); setRows(rows.map((r, n) => (n === i ? { ...r, ...patch } : r))); };
  const send = async () => {
    const wrong: Record<string, Word> = {};
    const lines = rows.flatMap((r, i) => {
      if (!r.quantity.trim()) return [];
      const quantity = parseQuantity(r.quantity);
      const unitCost = parseMoney(r.unitCost);
      if (!quantity) wrong[`receive-${i}-quantity`] = 'needQuantity';
      if (unitCost === null) wrong[`receive-${i}-cost`] = 'needCost';
      if (r.expiry.trim() && (!/^\d{4}-\d{2}-\d{2}$/.test(r.expiry.trim()) || Number.isNaN(Date.parse(r.expiry.trim())))) wrong[`receive-${i}-expiry`] = 'badDate';
      return [{ lineId: open[i]!.id, quantity: quantity!, unitCost: unitCost!, ...(r.batchNo.trim() ? { batchNo: r.batchNo.trim() } : {}), ...(r.expiry.trim() ? { expiry: r.expiry.trim() } : {}) }];
    });
    if (!lines.length && !Object.keys(wrong).length) wrong.lines = 'pNothingArrived';
    setProblems(wrong);
    setSaid(null);
    if (Object.keys(wrong).length) return setAsked(false);
    if (!asked) return setAsked(true);
    setBusy(true);
    try {
      await api('PUT', `/purchase-orders/${o.id}/receipts/${id}`, { lines });
      router.refresh();
    } catch (err) {
      setSaid(explain(err, lang));
      setAsked(false);
      setBusy(false);
    }
  };
  const wrongAt = (key: string) => (problems[key] ? t(problems[key]) : null);
  return (
    <section className="card" data-testid="receive">
      <h2>{t('pReceive')}</h2>
      <p className="muted">{t('pReceiveHint')}</p>
      {open.map((l, i) => (
        <div className="variant" key={l.id} data-testid="receive-line" data-name={lineName(l, name)}>
          <strong>{lineName(l, name)}</strong>
          <div className="grid">
            <Field id={`receive-${i}-quantity`} label={`${t('pArrivedNow')}${l.unit ? ` (${l.unit})` : ''}`} value={rows[i]!.quantity} onChange={(v) => change(i, { quantity: v })} error={wrongAt(`receive-${i}-quantity`)} disabled={busy} numeric width="short" />
            <Field id={`receive-${i}-cost`} label={t('colUnitCost')} value={rows[i]!.unitCost} onChange={(v) => change(i, { unitCost: v })} error={wrongAt(`receive-${i}-cost`)} disabled={busy} numeric width="short" />
            <Field id={`receive-${i}-batch`} label={t('batchNo')} value={rows[i]!.batchNo} onChange={(v) => change(i, { batchNo: v })} disabled={busy} />
            <Field id={`receive-${i}-expiry`} label={t('expiryDate')} value={rows[i]!.expiry} onChange={(v) => change(i, { expiry: v })} error={wrongAt(`receive-${i}-expiry`)} hint="2027-06-30" disabled={busy} />
          </div>
        </div>
      ))}
      {problems.lines ? <Notice id="receive-problem" bad>{t(problems.lines)}</Notice> : null}
      {said ? <Notice id="receive-said" bad>{said}</Notice> : null}
      <div className="bar">
        {asked ? (
          <>
            <Button id="receive-yes" kind="danger" disabled={busy} onClick={() => void send()}>{t('pReallyReceive')}</Button>
            <Button id="receive-no" kind="quiet" disabled={busy} onClick={() => setAsked(false)}>{t('cancel')}</Button>
          </>
        ) : <Button id="receive-submit" kind="main" disabled={busy} onClick={() => void send()}>{t('pReceiveGoods')}</Button>}
      </div>
    </section>
  );
}

// The order on A4 paper (the sheet and print styles of chapter 28). Costs are the order's own;
// the one sum on it is the order's value, as the backend gave it.
export function OrderSheet({ order: o, shop }: { order: Order; shop: Shop }) {
  const { t, money, quantity, when, name } = useWords();
  return (
    <>
      <div className="bar no-print">
        <Link href={`/purchasing/${o.id}`} data-testid="back">{t('pBackToOrder')}</Link>
        <span className="grow" />
        <Button id="print" kind="main" onClick={() => window.print()}>{t('sPrint')}</Button>
      </div>
      <article className="sheet" data-testid="order-sheet">
        <header>
          <div>
            <h1 data-testid="sheet-shop">{shop.name}</h1>
            {shop.nameBn ? <p>{shop.nameBn}</p> : null}
            {shop.address ? <p>{shop.address}</p> : null}
            {shop.phone ? <p>{t('phone')}: {shop.phone}</p> : null}
          </div>
          <div className="right">
            <h2>{t('pPurchaseOrder')}</h2>
            <p data-testid="sheet-number"><strong>{o.number}</strong></p>
            <p>{when(o.sentAt ?? o.createdAt)}</p>
            {o.status === 'draft' || o.status === 'cancelled' ? <p data-testid="sheet-state"><strong>{t(ORDER_STATE[o.status])}</strong></p> : null}
          </div>
        </header>
        <section data-testid="sheet-supplier">
          <strong>{t('pTo')}</strong>
          <p>{o.supplierName}</p>
          {o.supplierAddress ? <p>{o.supplierAddress}</p> : null}
          {o.supplierPhone ? <p>{t('phone')}: {o.supplierPhone}</p> : null}
        </section>
        <table>
          <thead><tr><th>#</th><th>{t('sDescription')}</th><th className="num">{t('colQuantity')}</th><th className="num">{t('colUnitCost')}</th></tr></thead>
          <tbody>
            {o.lines.map((l) => <tr key={l.id} data-testid="sheet-line"><td>{l.lineNo}</td><td>{lineName(l, name)}</td><td className="num">{quantity(l.quantity)} {l.unit ?? ''}</td><td className="num">{money(l.unitCost)}</td></tr>)}
          </tbody>
          <tfoot><tr data-testid="sheet-total"><td colSpan={3}>{t('rTotal')}</td><td className="num">৳ {money(o.value)}</td></tr></tfoot>
        </table>
        {o.note ? <section data-testid="sheet-note"><strong>{t('colNote')}</strong><p>{o.note}</p></section> : null}
      </article>
    </>
  );
}
```

What to notice:

- **`Receive` makes its id once** (`useState(() => crypto.randomUUID())`) and sends under it. A second press, or an answer lost on the way, sends the same receipt again and the backend answers with what it has. The page that holds the order is keyed by the order's version (`[id]/page.tsx`), so after a receipt the form is a new one with a new id.
- The form offers everything still to come at the order's cost. What the person does is correct it: a quantity, a cost from the bill, a batch. A line left empty did not come.
- **It asks once before the stock changes**, on the button itself, as the stock documents do. No dialog of the browser.
- The only thing worked out on the page is "still to come". Values are the backend's.
- `OrderSheet` is the A4 page: the `.sheet` and print styles of chapter 28, nothing new in `globals.css`. A draft and a cancelled order say so on the paper.

**Written the same way**

| File | What to notice |
| --- | --- |
| `src/app/(office)/purchasing/OrderEditor.tsx` | A draft: supplier, note, lines found by name or by a barcode a scanner types (the search of the stock documents). Saved whole with its version. "Save and mark as sent" saves, then sends what was saved |
| `src/app/(office)/purchasing/Suppliers.tsx` | Rows saved one by one with `useActs` (chapter 25). An emptied detail is sent as null |
| `src/app/(office)/purchasing/OrderList.tsx` | A `Table` of chapter 27: the same rows on the screen and in the Excel file. The state shown is in the address |
| `src/app/(office)/purchasing/[id]/page.tsx` | A draft opens as the editor for someone who may write stock documents, as a page to read for anyone else |
| `src/app/(office)/purchasing/types.ts`, `tabs.ts` | What the pages read; the two tabs, in a file without `'use client'` |
| `src/ui/Frame.tsx`, `src/lib/words.ts` | "Purchasing" in the menu for everyone; 37 new words, English and Bangla |

## 30.5 Checked in a browser

```bash
cd apps/web && pnpm typecheck && pnpm test:browser
```

The figures were written at the top of the file before it ran: rice in stock 40 at 410.00; an order of 20 rice at 395.00 and 5.5 kg onion at 72.50 is worth 8,298.75; 10 rice arriving at 400.00 is a stock-in of 4,000.00 and makes rice 50 at 408.00; then 11 rice and the onion, 4,743.75, and the order is received with 21 of 20.

The new checks (`e2e/10-purchasing.spec.ts`), as they printed on the MacBook Air in Google Chrome, in the full run with the 57 of chapters 23 to 28:

```text
  ✓  10 e2e/10-purchasing.spec.ts:47:1 › suppliers: made, in order of name, a name twice refused, changed, a detail taken away, deleted (963ms)
  ✓  11 e2e/10-purchasing.spec.ts:86:1 › an order: written with what is wrong said, saved as a draft, changed, printed, sent, cancelled; a draft deleted; the list as a file (2.6s)
  ✓  12 e2e/10-purchasing.spec.ts:193:1 › goods arriving: a part at its real cost, then the rest and one more; the stock, its cost and its ledger say so (1.3s)
  ✓  13 e2e/10-purchasing.spec.ts:259:1 › who may: a stock keeper orders and receives; someone without the right reads orders and suppliers and changes nothing (1.5s)
  ✓  14 e2e/10-purchasing.spec.ts:303:1 › purchasing in Bangla, and on a phone (972ms)
```

The whole finishing run:

```text
== typecheck
== lint
apps/web lint: Found 0 warnings and 0 errors.
apps/backend lint: Found 8 warnings and 0 errors.
== documents
      Tests  24 passed (24)
== pricing
      Tests  82 passed (82)
== web unit
      Tests  31 passed (31)
== e2e 1
 Test Files  16 passed (16)
      Tests  301 passed (301)
== e2e 2
 Test Files  16 passed (16)
      Tests  301 passed (301)
== e2e 3
 Test Files  16 passed (16)
      Tests  301 passed (301)
== backend unit
      Tests  19 passed (19)
== browser
REHEARSAL rows: 26667
REHEARSAL file read in the browser: 0.4 s
REHEARSAL checked: 5.8 s
REHEARSAL imported: 39.0 s
REHEARSAL opening stock: 26667 lines, worth 165299557.42
REHEARSAL at the backend: 20000 products, 26667 variants, 36667 barcodes
REHEARSAL the same file again
REHEARSAL file read in the browser: 0.4 s
REHEARSAL checked: 2.7 s
REHEARSAL imported: 3.4 s
REHEARSAL wiped: 2.9 s
REHEARSAL after the wipe, again
REHEARSAL file read in the browser: 0.4 s
REHEARSAL checked: 5.8 s
REHEARSAL imported: 50.1 s
  62 passed (3.6m)
== finished
```

**What was looked at by eye.** Screenshots of the production build: the list of orders, the suppliers, a draft, a sent order with a part received, the order on A4; the sent order and the draft at 390 pixels.

**What was staged or not done.** Suppliers, products and the orders of three of the five checks are made through the API. Nothing was printed on paper. No scanner typed into the order's search box: the check types a barcode and presses Enter, which is what a gun does in the same box of the stock documents (hand test 18). Hand tests 31 and 32.

## Routes added

| Route | What it does |
| --- | --- |
| `GET /v1/suppliers` | The shop's suppliers by name |
| `POST /v1/suppliers`, `PATCH /v1/suppliers/:id`, `DELETE /v1/suppliers/:id` | Made, changed under a version, deleted unless an order is open |
| `GET /v1/purchase-orders` | Orders, the newest first, by state or supplier; each with its supplier's name, value, lines and how many arrived in full |
| `GET /v1/purchase-orders/:id` | One order: lines named, what arrived, its receipts |
| `POST /v1/purchase-orders` | A draft, with the shop's next number |
| `PATCH /v1/purchase-orders/:id`, `DELETE /v1/purchase-orders/:id` | A draft replaced whole; a draft deleted |
| `POST /v1/purchase-orders/:id/send`, `POST /v1/purchase-orders/:id/cancel` | 200; the body is the version |
| `PUT /v1/purchase-orders/:id/receipts/:receiptId` | Goods arriving: a stock-in under that id, and the order's figures with it |

Pages: `/purchasing`, `/purchasing/suppliers`, `/purchasing/new`, `/purchasing/[id]`, `/purchasing/[id]/print`.

## Mistakes found while building

| What | How it showed | What was done |
| --- | --- | --- |
| Mine: a check looked for "Saved" under the supplier's name; the row says it under its own id, so that a rename does not lose it | The first run | The check reads the notice inside the row |
| Mine: a helper of the new checks read a table's cells without waiting for the page, the mistake chapter 28 wrote a rule about | A run that had passed failed the next time, once | The helper waits for its row first; the file was then run three times over |
| Mine: `.sort()` without a comparison in a new backend test | The lint count: 9 warnings where 8 stand | Sorted with `localeCompare`; the finishing run was repeated whole |
| A file copied to the Mac seconds after it was changed arrived as it had been, three times | A fixed check failing in the same way; `grep` for the change found nothing | Wait, then look for the change on the Mac before running (the rule exists; I ran too soon) |

## Versions pinned in this chapter

None.

## Alternatives rejected

| Instead of | I considered | Why not |
| --- | --- | --- |
| Receiving as a stock-in document with a hook | A receiving document of its own that calls `StockService.move` | Two documents that bring stock in: two lists to look at, two prints, two places for batches. The ledger already shows a stock-in with its reason |
| The hook `also` on `put` | Storing the stock-in, then updating the order in a second transaction | A crash between the two leaves stock that arrived against an order that does not know |
| The next number by max + 1 and a unique constraint | A counter row per shop, locked | A lock per shop; and a counter is one more thing that can disagree with what is stored |
| The right `STOCK_DOCUMENTS` | A new right `PURCHASING` | Whoever may write a stock-in can already bring in anything at any cost; a second right would guard a door beside an open one. The owner may want it apart: "Left open" |
| An order changed only as a draft | Editing a sent order | The supplier has the paper. A correction is a cancelled order and a new one, or simply what is typed when the goods arrive |
| Over-receiving accepted | Refusing more than was ordered | The extra bag is in the shop; refusing it would make someone write a second document for one delivery |

## Left open

- **Costs with or without VAT?** A cost typed from a supplier's bill becomes the stock's cost and so the profit in the reports. The page says "Cost of one" and takes what is typed. Whether the pilot shop reclaims input VAT decides which figure belongs there: the owner's accountant.
- **Should ordering be a right of its own**, apart from writing stock documents?
- **An order's lines on the list** show "lines arrived in full", not how much of each. Enough for a list; the order's page has the rest.
- From earlier chapters and still open: where pictures live (chapter 29 waits for it); which form is the VAT invoice; who reviews a flagged sale; an owner's forgotten password; pack prices in a batch change; sales by staff and by device, a dashboard; the Bangla; a real phone; a real shop's list.

## The prompt that builds this chapter

For a Claude session with a terminal on the Mac, the repository at tag `ch28`, Docker running and Google Chrome installed:

```text
Read HANDOFF.md, CLAUDE.md, docs/chapters/chapter-08 (stock documents, StockService.move,
moving average cost), chapter-24 (the stock pages and DocumentEditor), chapter-25 (rows saved
one by one), chapter-27 (Table, ExportButton), chapter-28 (the A4 sheet); the Product
Requirements WS-055 to WS-057. Read stock-document.service.ts (put) and stock.service.ts.

Build chapter 30. One commit "ch30: suppliers, purchase orders and goods arriving", tagged, in
the owner's name, not pushed. Supplier returns and reorder suggestions are chapter 31: not now.

Backend, domain "purchasing", with test/purchasing.e2e-spec.ts (its own e-mails and shop
codes). Tables by a generated migration: suppliers (name unique per shop among the not
deleted, whatever its capitals; phone, address, note; version; soft delete), purchase_orders
(supplier, serial unique per shop, number PO-000001, status draft|sent|received|cancelled,
note, sent_at, version), purchase_order_lines (variant, quantity in thousandths, unit_cost in
poisha, received), purchase_receipts (id = the id of a stock document, order). Routes:
suppliers GET/POST/PATCH/DELETE (delete refused while a draft or sent order names it);
purchase-orders GET (by state, supplier; paged; value, lines, lines arrived), GET :id (lines
named, receipts with their stock documents' lines and value), POST (a draft; the next number
without locking the shop: on a unique violation take the next), PATCH (a draft, whole, with
its version), POST :id/send and :id/cancel (200; one conditional UPDATE; no cancel once
anything arrived), DELETE (a draft), PUT :id/receipts/:receiptId. Every change needs
STOCK_DOCUMENTS. Receiving must be a stock-in document: give StockDocumentService.put an
optional fourth argument that runs inside its transaction once, and in it check by an UPDATE
that the order is still sent, insert the receipt, add to each line's received in one
statement each, and set the order received when no line is short. The stock document's
reason is the order's number. The same receipt sent again must change nothing.

apps/web. Menu "Purchasing" for everyone. /purchasing (orders as a Table with the state in
the address, Excel, "New order" for who may), /purchasing/suppliers (rows saved one by one),
/purchasing/new and /purchasing/[id] (a draft is an editor: supplier, note, lines found by
name or barcode as on a stock document, quantity and expected cost; save, save and send,
delete; anything else is read: lines with ordered, arrived, still to come; receipts linking
to their stock documents; for a sent order a form of what arrived, offered as everything
still to come at the order's costs, with batch and expiry, sent once under an id the page
made, asking once before the stock changes; cancel while nothing arrived),
/purchasing/[id]/print (the A4 sheet of chapter 28). Key the order's page by its version.
No page computes a value.

Checks in e2e/10-purchasing.spec.ts, figures worked out before running: suppliers; an order
written, changed, printed, sent, cancelled, a draft deleted, the list as a file; goods
arriving in part at their real cost and then in full with one more, the stock level, the
moving average, the ledger and the batch; who may; Bangla at 390 pixels. A helper that reads
cells waits for its row first.

Finish as chapter 28 did; the chapter document with this prompt and the hand tests at its end.
In HANDOFF.md the chapters after purchasing move up by one, because purchasing is two.
```

## Hand tests waiting for the owner (all chapters so far)

Carried forward from chapter 28 and added to. By the owner's word of 2026-12-01 these are done together, in a chapter of their own, the last before the payment gateways; none is waited for before then. For rows 14 to 32: `docker compose up -d`, `cd apps/backend && pnpm db:migrate && pnpm dev`, and in a second terminal `cd apps/web && pnpm dev`; then http://localhost:3001, `owner@positive.test` / `owner-password`.

| # | From | Do this | Should happen |
| --- | --- | --- | --- |
| 1 | ch20 | Sell something, then scan the code on its printed receipt with the handheld's own scanner or a gun | Returns opens on that sale (after a manager's PIN for a cashier) |
| 2 | ch20 | Refund one item; read the printed credit note on 58 mm and on 80 mm | Its own number and the invoice's number each on one line, minus amounts, "Paid back in cash" |
| 3 | ch20 | Close a shift that had a cash refund; read the printed shift report | A line for cash refunds; expected cash is float + cash sales - cash refunds |
| 4 | ch21 | Give a weighed product the item number the shop's label scale prints (as a barcode), set `scale.weight_label_prefix`, scan a real label | A line with the label's weight to the gram |
| 5 | ch21 | Two real terminals: park a sale on one, open Held on the other, take it; then tap it on the first | The second gets the basket; the first says "Already taken at the other terminal" |
| 6 | ch21 | Sell a weighed item, an item not listed and a buyer in one sale; read the receipt on 58 mm and 80 mm | Weight with its unit, the typed name, the buyer's name and BIN |
| 7 | ch21 | A sale above BDT 25,000 on the counter terminal (AC-07) | Cash asks for name and BIN first; the invoice prints them |
| 8 | ch22 | On the counter terminal with its drawer: pay one sale all by card, then one part card and part cash (AC-06) | The drawer stays shut for the first and opens for the second; the second receipt shows both payments, the card's last four digits and approval code, and the change |
| 9 | ch22 | Add a card part to a sale, then close the app from the recent-apps list and open it again (AC-11) | After the PIN the payment box is back with the card part; finish it; one sale exists |
| 10 | ch22 | Add a card part, press Cancel, give a reason | A manager's PIN for a cashier; the basket is still there; nothing was sold |
| 11 | ch22 | Close a shift that had card and transfer payments; read the printed shift report on 58 mm (again, after the fix) and on 80 mm | Under "Not in the drawer": each method on a line of its own, under it the number of payments and the amount; "Cash out 0.00" when nothing was taken out; expected cash counts cash only |
| 12 | ch22 | Refund a sale that was paid by card, back by card, with a reference; read the credit note | "Paid back", the card method and the reference; no cash line; the drawer stays shut |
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

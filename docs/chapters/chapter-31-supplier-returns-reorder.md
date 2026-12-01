# Chapter 31: Goods going back to a supplier, and what to order

Chapter 30 brought goods in against an order. This chapter is the other half of purchasing: goods that go back, and the list that says what to ask for next. A return to a supplier is made the way a receipt is, turned round: it IS a stock-out document, and in that document's transaction a row is stored that says to whom the goods went and what they were worth, which is what the supplier owes for them. The list of what to order computes nothing new either: it reads levels, sale lines and order lines as they were stored.

Tag `ch31`. Two tables and one column (migration `0011_supplier_returns_reorder`), seven routes and one that takes more, six pages and a card on the product page.

**How to read this chapter.** No device; Docker and Google Chrome.

```bash
git diff --stat ch30 ch31
git show ch31:apps/backend/src/v1/purchasing/reorder.service.ts
```

Paths in steps 31.1 to 31.3 are inside `apps/backend/`, in 31.4 and 31.5 inside `apps/web/`, unless they start with another top folder.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| A return document against a supplier, optionally linked to a receiving; stock and stock value fall at the moving average cost, and the batch is reduced; A4 print; amount shown as owed by the supplier (WS-058) | 31.1, 31.2, 31.4 |
| Per product: minimum stock and reorder quantity. A list of items at or below minimum, grouped by supplier, becomes a draft purchase order in one step. Average daily sales over the last 30 days beside each item (WS-060) | 31.1, 31.3, 31.4 |
| Brand, supplier and supplier item code on a product (WS-015): brand and item code exist since chapter 3; the supplier is new | 31.1, 31.3, 31.4 |
| Bangla and English, phone layout, by permission, for the new pages | 31.5 |

Not in this chapter, and why:

- **Settling what a supplier owes.** The requirements ask that the amount is shown. Each return shows it and the list adds the returns up; nothing takes a payment or a credit against it, so the sum only grows. "Left open".
- **Ordering by itself.** The list makes a draft when someone presses; nothing is ordered at night.
- **The reorder quantity in the stock list.** It is typed on the list of what to order, where it is used. The minimum stays where chapter 24 put it.

| Step | What it does | The file to understand |
| --- | --- | --- |
| 31.1 | Two tables and a column | `src/v1/purchasing/schemas/purchasing.schema.ts` |
| 31.2 | Goods going back | `src/v1/purchasing/supplier-return.service.ts` |
| 31.3 | What to order, and from whom | `src/v1/purchasing/reorder.service.ts` |
| 31.4 | The pages | `src/app/(office)/purchasing/Reorder.tsx` |
| 31.5 | Checked in a browser | `e2e/11-supply.spec.ts` |

---

## 31.1 Two tables and a column

**Why.** Three facts had no place: whom a product is bought from, how much of it is ordered at a time, and that a certain stock-out went to a certain supplier.

```bash
cd apps/backend
pnpm db:generate --name supplier_returns_reorder
pnpm db:migrate
```

**The table** (`src/v1/purchasing/schemas/purchasing.schema.ts`):

```ts
// Which supplier a product is bought from (WS-015; its brand and the supplier's item code are
// on the product since chapter 3). Beside the catalogue, not in it: no terminal has a use for
// it, so it is not on the row the feed copies and setting it raises no revision.
export const productSuppliers = pgTable(
  'product_suppliers',
  {
    productId: uuid().primaryKey().references(() => products.id),
    shopId: uuid().notNull().references(() => shops.id),
    supplierId: uuid().notNull().references(() => suppliers.id),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('product_suppliers_supplier').on(t.supplierId)],
);
```

What to notice:

- **Not a column of `products`.** A product row is what the terminals copy, and a change to it goes through `CatalogueWriter` and raises the catalogue's revision. No terminal has a use for a supplier. So the link stands beside the catalogue: setting it changes no product, and a test reads the product's `version` and `rev` before and after.
- **No `version`.** It is one fact per product, written in one statement; the last word wins, as with a minimum stock on `stock_levels`. There is nothing to merge.
- A supplier that was deleted is simply not joined: the product then counts as having none.

**Written around it**

| File | What to notice |
| --- | --- |
| the same file, `supplierReturns` | `id` is the stock-out document's id, given by the sender. `serial` and `number` (`SR-000001`) as an order has them. `receiptId`: the delivery the goods came with, when someone says so. `amount`: what left, at the moving average cost it left at |
| `src/v1/stock/schemas/stock.schema.ts` | `reorderQuantity` beside `minStock` on the level |
| `drizzle/0011_supplier_returns_reorder.sql` | Generated, not touched: two tables and `ALTER TABLE "stock_levels" ADD COLUMN "reorder_quantity" bigint`. Rows that exist get no value: "not said" |
| `src/v1/stock/dto/stock.dto.ts`, `stock-query.service.ts` `patch` | `PATCH /stock/:variantId` also takes `reorderQuantity` (above zero, or null). What is not sent stays as it is |

**Check**

```bash
docker exec positive-sunmi-postgres-1 psql -U positive -d positive_dev -c '\dt supplier_returns' -c '\dt product_suppliers' -c '\d stock_levels'
```

```text
              List of relations
 Schema |       Name       | Type  |  Owner   
--------+------------------+-------+----------
 public | supplier_returns | table | positive
(1 row)

               List of relations
 Schema |       Name        | Type  |  Owner   
--------+-------------------+-------+----------
 public | product_suppliers | table | positive
(1 row)

                         Table "public.stock_levels"
      Column      |           Type           | Collation | Nullable | Default 
------------------+--------------------------+-----------+----------+---------
 shop_id          | uuid                     |           | not null | 
 variant_id       | uuid                     |           | not null | 
 quantity         | bigint                   |           | not null | 0
 avg_cost         | bigint                   |           | not null | 0
 min_stock        | bigint                   |           |          | 
 sold_out         | boolean                  |           | not null | false
 updated_at       | timestamp with time zone |           | not null | now()
 reorder_quantity | bigint                   |           |          | 
    "stock_levels_shop_id_variant_id_pk" PRIMARY KEY, btree (shop_id, variant_id)
```

## 31.2 Goods going back

**Why.** Stock leaves through a stock-out document, at the moving average cost, taking dated batches with it: chapter 8 does all three in `StockService.move`. A return to a supplier needs nothing else from the stock; it needs to remember the supplier, a number for the paper, and the value.

**The file** (`src/v1/purchasing/supplier-return.service.ts`):

```ts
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
```

What to notice:

- **`put` calls `stockDocuments.put(ctx, id, document, also)`**, the hook of chapter 30. The row of the return is stored in the stock document's transaction or not at all.
- **The amount is read, not worked out.** Inside `also` the document's `value` is already there: `put` set it from what `move()` valued each line at. The return keeps its size as `amount`. No cost comes from the page: the body has none.
- **The number without a lock**, as an order's: `max + 1` inside the transaction, a unique constraint, and on a collision the whole document rolls back and is sent again. A test writes two returns at once and gets `SR-000002` and `SR-000003`.
- **The cost of what stays does not move.** 30 lentils at 98.50: 4 go back, 26 remain at 98.50. Only stock coming in at a cost changes the average.
- **A delivery named must be that supplier's.** Otherwise the paper would say "came with order PO-000001" to someone who never had that order.
- `get` reads the lines from the stock movements of the document: quantity, and the unit cost each was valued at when it left.
- The stock document's reason is `Returned to <supplier>: <why>`. It is what the stock ledger of chapter 24 shows; it is stored text, in English whatever language the page is read in.

**Check**

```bash
cd apps/backend && pnpm test:e2e test/purchasing.e2e-spec.ts
```

```text
 ✓ test/purchasing.e2e-spec.ts (26 tests) 1003ms
 Test Files  1 passed (1)
      Tests  26 passed (26)
```

Eleven of the 26 are this chapter's. They go on where chapter 30's leave the shop, and say so at the top of the file.

## 31.3 What to order, and from whom

**Why.** A manager who set a minimum wants one page that says: these are at or below it, this is how fast each sells, this much is already on its way, and here is the order.

**The file** (`src/v1/purchasing/reorder.service.ts`):

```ts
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
```

What to notice:

- **It only reads.** "Low" is the stock list's own rule (a minimum is set and the level is at or below it). What sold is the sum of stored sale lines, with the report's own condition for "sold in this shop within the range" and a range from `rangeOf`: thirty Dhaka days, today included. Refunds are not taken off: a refund is its own figure (chapter 9), and how fast something leaves the shelf is what was sold.
- **`dailySales` is thousandths a day**, `Math.round(soldLast30 / 30)`: whole numbers in, a whole number out. 9 soap in 30 days is 300, shown as 0.3.
- **`suggested`**: the reorder quantity; without one, what is missing up to the minimum; nothing at all while any of it is on a draft or sent order. That last rule is what makes the button safe to press twice: the second press finds everything on order and is refused with `NOTHING_TO_ORDER`.
- **`draft` adds no way of making an order.** It calls `PurchasingService.createOrder` with the lines it found, at what the stock cost last. A draft: chapter 30's editor opens on it.
- A test sells 3 soap and sees `soldLast30` rise by 3000; another stores a sale dated 31 days ago and sees it stay.

**Written around it**

| File | What to notice |
| --- | --- |
| `src/v1/purchasing/purchasing.controller.ts` | The new routes. Whose product it is needs `PRODUCTS_EDIT`; a draft and a return need `STOCK_DOCUMENTS`; reading needs a shop |
| `src/v1/purchasing/purchasing.dto.ts` | A return's body: supplier, lines of variant and quantity, a product once; optionally a delivery and why |
| `packages/error-codes/src/index.ts` | `NOTHING_TO_ORDER`, English and Bangla |
| `test/reports.e2e-spec.ts`, the last two tests | They stand there because that file has sales. The shift of its day is closed by then, so the sale is made offline: stored as sold all the same |

**Check**

```bash
cd apps/backend && pnpm test:e2e test/reports.e2e-spec.ts
```

```text
 ✓ test/reports.e2e-spec.ts (20 tests) 790ms
     ✓ is made  400ms
 Test Files  1 passed (1)
      Tests  20 passed (20)
```

## 31.4 The pages

**The file** (`src/app/(office)/purchasing/Reorder.tsx`):

```tsx
'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, explain } from '@/lib/api';
import type { Table } from '@/lib/export';
import { parseQuantity, quantityText } from '@/lib/money';
import { Button, Notice, useReady } from '@/ui/bits';
import { ExportButton } from '@/ui/Report';
import { Tabs } from '@/ui/rows';
import { useWords } from '@/ui/Words';
import { PURCHASING_TABS } from './tabs';
import type { ReorderList, Suggestion } from './types';

// What to order (WS-060). The backend decides what is low, what sold and what to suggest; this
// page shows it, lets a manager say how much of a thing is ordered at a time, and turns one
// supplier's list into a draft order with one press. A draft: it is read and corrected before
// it is sent.
export function Reorder(props: { list: ReorderList }) {
  const { t, lang, can, name, quantity, money } = useWords();
  const router = useRouter();
  const edit = can('STOCK_DOCUMENTS');
  const [list, setList] = useState(props.list);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ at: string; text: string } | null>(null);
  const act = async (at: string, change: () => Promise<void>) => {
    setBusy(true);
    setSaid(null);
    try { await change(); } catch (e) { setSaid({ at, text: explain(e, lang) }); }
    setBusy(false);
  };
  const setQuantity = (i: Suggestion, reorderQuantity: number | null) => act(i.variantId, async () => {
    await api('PATCH', `/stock/${i.variantId}`, { reorderQuantity });
    setList(await api<ReorderList>('GET', '/purchasing/reorder'));
  });
  const order = (supplierId: string) => act(supplierId, async () => {
    const made = await api<{ id: string }>('POST', `/purchasing/reorder/${supplierId}/order`);
    router.push(`/purchasing/${made.id}`);
    router.refresh();
  });
  const label = (i: Suggestion) => `${name(i.name, i.nameBn)}${i.variantName ? ` · ${i.variantName}` : ''}`;
  const tables: Table[] = list.groups.map((g, n) => ({
    id: `reorder-${n}`, title: g.supplierName ?? t('oNoSupplier'),
    head: [t('colName'), t('supplierCode'), t('oInStock'), t('oMinimum'), t('oSellsADay'), t('oOnOrder'), t('oEachTime'), t('oSuggested'), t('colUnitCost')],
    rows: g.items.map((i) => [label(i), i.itemCode ?? '', { quantity: i.quantity }, { quantity: i.minStock }, { quantity: i.dailySales }, { quantity: i.onOrder }, i.reorderQuantity === null ? null : { quantity: i.reorderQuantity }, i.suggested === null ? null : { quantity: i.suggested }, { money: i.avgCost }]),
  }));
  return (
    <>
      <Tabs tabs={PURCHASING_TABS} here="reorder" />
      <div className="bar">
        <p className="muted grow" data-testid="reorder-hint">{t('oHint', { from: list.from, to: list.to })}</p>
        {list.groups.length ? <ExportButton fileName="to-order.xlsx" tables={tables} /> : null}
      </div>
      {list.groups.length === 0 ? <section className="card"><p className="muted" data-testid="nothing-low">{t('oNothingLow')}</p></section> : null}
      {list.groups.map((g) => {
        const id = g.supplierId ?? 'none';
        return (
          <section className="card" key={id} data-testid="reorder-group" data-supplier={g.supplierName ?? ''}>
            <div className="bar">
              <h2 className="grow">{g.supplierName ?? t('oNoSupplier')}</h2>
              {g.supplierId && edit ? <Button id={`order-${g.supplierName}`} kind="main" disabled={busy || !g.items.some((i) => i.suggested !== null)} onClick={() => void order(g.supplierId!)}>{t('oMakeDraft')}</Button> : null}
            </div>
            {g.supplierId ? null : <p className="muted">{t('oNoSupplierHint')}</p>}
            {said?.at === id ? <Notice id="reorder-said" bad>{said.text}</Notice> : null}
            <div className="scroll">
              <table>
                <thead><tr><th>{t('colName')}</th><th className="num">{t('oInStock')}</th><th className="num">{t('oMinimum')}</th><th className="num">{t('oSellsADay')}</th><th className="num">{t('oOnOrder')}</th><th>{t('oEachTime')}</th><th className="num">{t('oSuggested')}</th></tr></thead>
                <tbody>
                  {g.items.map((i) => (
                    <tr key={i.variantId} data-testid="reorder-row" data-name={`${i.name}${i.variantName ? ` ${i.variantName}` : ''}`}>
                      <td><Link href={`/products/${i.productId}`} data-testid="reorder-product">{label(i)}</Link>{i.itemCode ? <span className="muted"> {i.itemCode}</span> : null}</td>
                      <td className={`num ${i.quantity < 0 ? 'bad' : ''}`} data-testid="in-stock">{quantity(i.quantity)} {i.unit}</td>
                      <td className="num" data-testid="minimum">{quantity(i.minStock)}</td>
                      <td className="num" data-testid="sells">{quantity(i.dailySales)}</td>
                      <td className="num" data-testid="on-order">{i.onOrder ? quantity(i.onOrder) : ''}</td>
                      <td>
                        {edit ? <EachTime key={`${i.variantId}:${i.reorderQuantity}`} item={i} busy={busy} onSave={(q) => void setQuantity(i, q)} /> : i.reorderQuantity === null ? '' : quantity(i.reorderQuantity)}
                        {said?.at === i.variantId ? <div className="bad" data-testid="row-said">{said.text}</div> : null}
                      </td>
                      <td className="num" data-testid="suggested">{i.suggested === null ? '' : `${quantity(i.suggested)} ${i.unit}`}{i.suggested === null ? null : <span className="muted"> · ৳ {money(i.avgCost)}</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}
    </>
  );
}

// "Order each time": a quantity, or empty for "not said".
function EachTime({ item, busy, onSave }: { item: Suggestion; busy: boolean; onSave: (q: number | null) => void }) {
  const { t } = useWords();
  const [text, setText] = useState(item.reorderQuantity === null ? '' : quantityText(item.reorderQuantity));
  const [bad, setBad] = useState(false);
  const ready = useReady();
  const save = () => {
    const value = text.trim() ? parseQuantity(text) : null;
    const wrong = text.trim() !== '' && !value; // nothing typed is "not said"; zero is not a quantity to order
    setBad(wrong);
    if (!wrong) onSave(value);
  };
  return (
    <span className="inline">
      <input data-testid="each-time" value={text} inputMode="decimal" aria-label={t('oEachTime')} aria-invalid={bad || undefined} disabled={busy || !ready} onChange={(e) => setText(e.target.value)} />
      <span className="muted">{item.unit}</span>
      <Button id="each-time-save" kind="quiet" disabled={busy} onClick={save}>{t('save')}</Button>
      {bad ? <em className="bad" data-testid="each-time-error">{t('needQuantity')}</em> : null}
    </span>
  );
}
```

What to notice:

- The page decides nothing: which rows, which group, what is suggested and whether the button can do anything all come in the answer. The button is disabled when no row of the group has a suggestion, and the backend refuses the same press anyway.
- "Order each time" is saved by itself, per row, and the list is fetched again: the suggestion beside it is the backend's.
- After "Make a draft order" the person is on the draft, in chapter 30's editor.
- The same rows go to the Excel file, a sheet for each supplier.

**Written the same way**

| File | What to notice |
| --- | --- |
| `src/app/(office)/purchasing/Returns.tsx` | The list with what suppliers owe; a return being written (sent once under an id the page made; asks once before the stock changes; no cost field); one as stored; the A4 sheet with "Owed by the supplier" and a line to sign |
| `src/app/(office)/purchasing/returns/new/page.tsx` | Reached from a delivery (`?order=..&receipt=..`) it starts with that delivery's supplier and lines, nothing typed; a line left empty does not go back |
| `src/app/(office)/purchasing/OrderView.tsx` | Under "What has arrived": "Send some back", a link for each delivery. Outside the table's rows, because chapter 30's check reads a row's cells and clicks its one link |
| `src/app/(office)/products/ProductSupplier.tsx`, `products/[id]/page.tsx` | "Bought from" on the product page, saved by itself: it is not part of the product |
| `src/app/(office)/purchasing/tabs.ts` | Four tabs now. The fourth is called "Goods sent back" (see "Mistakes") |

## 31.5 Checked in a browser

```bash
cd apps/web && pnpm typecheck && pnpm test:browser
```

The figures were written at the top of the file before it ran. After the day of trading of `e2e/trading.ts`: 92 soap, 9 sold in 30 days, 0.3 a day; with a minimum of 100, 8 are missing; told to order 48 at a time, the draft is 48 at 30.00, worth 1,440.00. Rice 50 at 408.00 after a delivery; 3 rice and 0.5 kg onion going back are 1,224.00 + 35.00 = 1,259.00 owed, rice 47 at 408.00 still, 7 left of batch LOT-9.

The new checks (`e2e/11-supply.spec.ts`), as they printed on the MacBook Air in Google Chrome, in the full run with the 62 of chapters 23 to 30:

```text
  ✓  15 e2e/11-supply.spec.ts:54:1 › what to order: what is low, how fast it sells, a supplier given on the product, a quantity said, and a draft order in one step (1.6s)
  ✓  16 e2e/11-supply.spec.ts:118:1 › goods going back: from a delivery, at what the stock is worth; the supplier owes it; on paper; and one written from nothing (1.6s)
  ✓  17 e2e/11-supply.spec.ts:204:1 › who may: someone without the rights reads the list to order and the returns, and changes nothing (1.2s)
  ✓  18 e2e/11-supply.spec.ts:241:1 › what to order and goods going back in Bangla, and on a phone (1.1s)
```

All four passed the first time they ran. The whole finishing run:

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
      Tests  314 passed (314)
== e2e 2
 Test Files  16 passed (16)
      Tests  314 passed (314)
== e2e 3
 Test Files  16 passed (16)
      Tests  314 passed (314)
== backend unit
      Tests  19 passed (19)
== browser
REHEARSAL rows: 26667
REHEARSAL file read in the browser: 0.4 s
REHEARSAL checked: 5.8 s
REHEARSAL imported: 38.5 s
REHEARSAL opening stock: 26667 lines, worth 165299557.42
REHEARSAL at the backend: 20000 products, 26667 variants, 36667 barcodes
REHEARSAL the same file again
REHEARSAL file read in the browser: 0.4 s
REHEARSAL checked: 2.7 s
REHEARSAL imported: 3.3 s
REHEARSAL wiped: 2.9 s
REHEARSAL after the wipe, again
REHEARSAL file read in the browser: 0.4 s
REHEARSAL checked: 5.7 s
REHEARSAL imported: 50.6 s
  66 passed (3.7m)
== finished
```

**What was looked at by eye.** Screenshots of the production build: the list of what to order with a supplier's group and the group without one, the list of returns, a return, the return on A4, a new return, the product page with its supplier; the list of what to order at 390 pixels.

**What was staged or not done.** The sales behind "sells a day" are the nine of the scripted day, not weeks of a shop. Minimums are set through the API in the checks (the stock list's own field is chapter 24's and has its check there). Nothing was printed on paper, and no supplier signed. Hand tests 33 and 34.

## Routes added

| Route | What it does |
| --- | --- |
| `GET /v1/products/:id/supplier`, `PUT /v1/products/:id/supplier` | Whom a product is bought from; `{ supplierId: null }` takes it away. `PRODUCTS_EDIT` to change |
| `GET /v1/purchasing/reorder` | Everything at or below its minimum, by supplier, with what sold in 30 days, what is on order and what is suggested |
| `POST /v1/purchasing/reorder/:supplierId/order` | That supplier's list as a draft order; `NOTHING_TO_ORDER` when there is nothing to put on it |
| `GET /v1/supplier-returns`, `GET /v1/supplier-returns/:id` | The returns with their sum; one with its lines at the cost they left at |
| `PUT /v1/supplier-returns/:id` | Goods going back: a stock-out under that id, and the row that names the supplier |
| `PATCH /v1/stock/:variantId` (changed) | also takes `reorderQuantity` |

Pages: `/purchasing/reorder`, `/purchasing/returns`, `/purchasing/returns/new`, `/purchasing/returns/[id]`, `/purchasing/returns/[id]/print`; a card on `/products/[id]`.

## Mistakes found while building

| What | How it showed | What was done |
| --- | --- | --- |
| Mine: the new tab was called "Returns to suppliers", and chapter 30's check opens the tab "Suppliers" by its name: two links answered | A check that had passed failed in the first run with the new pages | The new code changed, not the check: the tab is "Goods sent back" |
| Mine: "Send some back" was first a new cell in each row of the deliveries | Reading chapter 30's check before running: it reads that row's cells and clicks its one link | The links stand under the table |
| Mine: a new backend test sold through the till's ordinary path in a file whose shift is closed by then | 409 on the first run | The sale is made offline, as a till without a connection would have: it is stored as sold, which is what the test is about |
| Mine: the return's form said "Choose who it is ordered from" for a missing supplier | Writing the check's expected text | Its own words |

## Versions pinned in this chapter

None.

## Alternatives rejected

| Instead of | I considered | Why not |
| --- | --- | --- |
| The supplier of a product beside the catalogue | A `supplierId` column on `products` | Every terminal would fetch every product again for a fact it never reads; and a copied table with a new column needs care on devices that already have it |
| A return as a stock-out with a row beside it | A return document of its own that moves stock | The same reason as for receipts: one way out of the shop, one ledger, one place where batches are taken |
| The amount read from the document | Worked out from the level's average before sending | Between reading and storing, a delivery can change the average. What `move()` used is the only true figure |
| Nothing suggested while any of it is on order | Suggesting the difference | "On order" includes drafts nobody sent; a second draft for the difference is how double orders happen. The row says how much is on order and the manager decides |
| Sales of 30 days, refunds not taken off | Net of refunds | A report's rule: refunds are their own figure. And a refunded item written off did leave the shelf |
| "Order each time" typed on the list to order | A second field in the stock list | The stock list's row is full on a phone already; the quantity is wanted where the suggestion is read |

## Left open

- **What a supplier owes is shown and never settled.** No supplier ledger exists: no payments to suppliers, no credit taken off the next bill. If the owner wants the debt to go down when the supplier makes good, that is a supplier account, and its own chapter.
- **A return is valued at the moving average, not at what that delivery cost.** The requirements say so. A supplier will credit what they charged; the difference is small and real.
- **Stored words in English**: a return's reason in the stock ledger ("Returned to ..."), the note of a draft made from the list. They are data, not labels.
- **Should "sells a day" leave out days with no stock?** Thirty days with ten of them empty-shelved understate how fast a thing sells.
- From earlier chapters and still open: costs with or without VAT; ordering as a right of its own; where pictures live (chapter 29 waits for it); which form is the VAT invoice; who reviews a flagged sale; an owner's forgotten password; pack prices in a batch change; sales by staff and by device, a dashboard; the Bangla; a real phone; a real shop's list.

## The prompt that builds this chapter

For a Claude session with a terminal on the Mac, the repository at tag `ch30`, Docker running and Google Chrome installed:

```text
Read HANDOFF.md, CLAUDE.md, docs/chapters/chapter-30 (the `also` argument of
StockDocumentService.put, createOrder, the order pages), chapter-08 (stock-out, batches, the
moving average), chapter-09 (what a report may do, rangeOf), chapter-24 (minimum stock); the
Product Requirements WS-015, WS-058, WS-060.

Build chapter 31. One commit "ch31: goods going back to a supplier, and what to order",
tagged, in the owner's name, not pushed. Do not edit a passing check: read
e2e/10-purchasing.spec.ts before changing the order page or naming a tab.

Backend, by a generated migration: product_suppliers (product_id primary key, shop, supplier;
NOT a column of products: no terminal needs it and no revision may rise), supplier_returns
(id = a stock document's id, supplier, serial unique per shop, number SR-000001, receipt_id
optional, amount, note), stock_levels.reorder_quantity. Routes: GET/PUT
products/:id/supplier (PRODUCTS_EDIT to change; null takes it away); PATCH stock/:variantId
also takes reorderQuantity; GET purchasing/reorder (variants with a minimum at or below it,
grouped by supplier, those without one last; per item what sales of the last 30 Dhaka days
took, that divided by 30 and rounded to a thousandth, what is on draft or sent orders and has
not arrived, and a suggestion: the reorder quantity, else what is missing up to the minimum,
and nothing while any is on order); POST purchasing/reorder/:supplierId/order (@Idempotent;
a draft through PurchasingService.createOrder at the stock's average cost; NOTHING_TO_ORDER);
supplier-returns GET, GET :id, PUT :id (a stock-out through StockDocumentService.put with the
return's row stored in `also`: the next number without a lock, the amount read from the
document's value; a delivery named must be one of that supplier's). Tests: appended to
test/purchasing.e2e-spec.ts, going on where chapter 30's leave the shop, figures in comments;
what sold in 30 days at the end of test/reports.e2e-spec.ts, which has sales (its shift is
closed by then: sell offline).

apps/web. Two more tabs under Purchasing: "To order" (groups by supplier; per row stock,
minimum, sells a day, on order, "order each time" saved by itself, suggested; "Make a draft
order" per supplier, which lands on the draft; Excel) and "Goods sent back" (the list with
what suppliers owe; a new return: supplier, why, lines by name or barcode with a quantity
and no cost, sent once under the page's own id after asking once; from a delivery
(?order=&receipt=) its supplier and lines are offered empty; a stored return with lines at
the cost they left at, the order it came with, a link to its stock document; the same on the
A4 sheet with "Owed by the supplier" and a line to sign). On the order page a link for each
delivery, outside the table's rows. On the product page a card "Bought from", saved by
itself. Words in English and Bangla. No page computes a figure.

Checks in e2e/11-supply.spec.ts, figures worked out first, on the day of trading for what to
order and on a delivery for what goes back; who may; Bangla at 390 pixels.

Finish as chapter 30 did.
```

## Hand tests waiting for the owner (all chapters so far)

Carried forward from chapter 30 and added to. By the owner's word of 2026-12-01 these are done together, in a chapter of their own, the last before the payment gateways; none is waited for before then. For rows 14 to 34: `docker compose up -d`, `cd apps/backend && pnpm db:migrate && pnpm dev`, and in a second terminal `cd apps/web && pnpm dev`; then http://localhost:3001, `owner@positive.test` / `owner-password`.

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
| 33 | ch31 | In the stock list set a minimum for ten products that really sell; on each product's page choose whom it is bought from. After a week of real sales open Purchasing, "To order" | The products at or below their minimum stand under their suppliers; "Sells a day" looks like what the shop knows; type "Order each time" for two, "Make a draft order", read the draft and send it |
| 34 | ch31 | Send real goods back: open the order they came with, "Send some back" on that delivery, type how much, why; "On paper", print it and let the supplier's man sign | Stock falls by what went back; the paper names the supplier, the goods and "Owed by the supplier"; note whether the amount is what the supplier agrees to credit |

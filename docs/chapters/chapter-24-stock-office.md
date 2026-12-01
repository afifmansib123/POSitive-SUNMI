# Chapter 24: Stock in the back office

The backend has known stock since chapter 8: a level, a ledger, batches, four kinds of document. Until now only tests and a script spoke to it. This chapter gives a manager the pages: what is on the shelf and what it is worth, why a level is what it is, and the documents that change it (goods in, goods out, a loss, a count). And it finishes what chapter 23 began: the shop's list may now say how much of each thing is there, which becomes the shop's opening stock; and an import that was only a trial can be wiped and brought again.

Tag `ch24`. The backend gained one table (a run of the import), one column, four routes and one new kind of stock document (`opening`).

This chapter is the first half of what the plan called chapter 24. The owner agreed to cut it in two; staff, settings, VAT items and reports are chapter 25 now, and every later chapter moved up by one (the plan in `HANDOFF.md` has the new numbers).

**How to read this chapter.** As chapter 23: no device; Docker and Google Chrome.

```bash
git diff --stat ch23 ch24
git show ch24:apps/backend/src/v1/catalogue/import/import.service.ts
```

Paths are inside `apps/web/` unless they start with another top folder.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| Stock list with stock, cost and value; low stock; batches with expiry, earliest first (WS-040 to WS-042, as far as stage 1 goes) | 24.1, 24.2 |
| Stock-in, stock-out, loss, stocktake with hold and submit; document lists; the movement log (WS-043 to WS-047) | 24.2, 24.3 |
| Opening stock with cost, batch and expiry in the import, posted as a dated opening document, so stock value and the movement log start correct (WS-030) | 24.4, 24.5 |
| A trial import can be wiped and repeated (WS-030); a second import gives the same products, barcodes and stock value (AC-23) | 24.5, 24.6, 24.9 |
| The rehearsal of the import, now with stock (REL-11) | 24.9 |

Not in this chapter, and why:

- **The expiry tabs, alerts and batch write-off.** The requirements put them in stage 2 (WS-040 to WS-042: "batch and expiry are recorded and consumed in order from stage 1; the expiry tabs, alerts and batch write-off come in stage 2"). A variant's page shows its batches and their dates.
- **Excel export of the lists and the movement log** (WS-048): with the reports, chapter 25, where exporting is built once for every list.
- **The stock policy and other settings** (WS-052): chapter 25, with the settings page.
- **A supplier on a stock-in, purchase orders, reorder levels as a list** (WS-055 to WS-060): chapter 26. "Low at or below" can be set per variant here.
- **Transfers between shops** (WS-061): chapter 30.
- **Suppliers and customers in the import**: with their chapters (26, 28).
- **A page for a sale or a return** reached from the ledger: chapter 25. The ledger names them; only stock documents are links.

| Step | What it does | The file to understand |
| --- | --- | --- |
| 24.1 | What the stock pages read that the backend did not say | `apps/backend/src/v1/stock/stock-query.service.ts` |
| 24.2 | The stock list, and one variant explained | `src/app/(office)/stock/[variantId]/Ledger.tsx` |
| 24.3 | A stock document written on the web | `src/app/(office)/stock/documents/DocumentEditor.tsx` |
| 24.4 | A run of the import has a name | `apps/backend/src/v1/catalogue/import/schemas/import.schema.ts` |
| 24.5 | Opening stock: posted once, found again | `apps/backend/src/v1/catalogue/import/import.service.ts` |
| 24.6 | A trial, wiped | the same file, `wipe`; `apps/backend/src/v1/stock/stock.service.ts`, `erase` |
| 24.7 | The import page: a day, a line about stock, earlier imports | `src/app/(office)/import/ImportList.tsx` |
| 24.8 | After many rows at once: the database is told to look again | `import.service.ts`, `refreshStatistics` |
| 24.9 | Checked in a browser; the rehearsal with stock | `e2e/5-stock.spec.ts`, `e2e/4-rehearsal.spec.ts` |

---

## 24.1 What the stock pages read that the backend did not say

**Why.** Chapter 8 built the stock list for a caller that knew the catalogue. A person needs two things it did not carry: what a quantity is counted in ("12.5" of what?), and what the lines of a document are called. And the page of one variant needs that variant alone, which no route gave.

**The file to understand:** `apps/backend/src/v1/stock/stock-query.service.ts`, `one`.

```ts
  // One variant as the list shows it: what it is called, its unit, level, cost and value. For
  // the page that explains a level by its movements (chapter 24).
  async one(shopId: string, variantId: string) {
    const [row] = await this.db.select({
      variantId: variants.id, productId: products.id, name: products.name, nameBn: products.nameBn, variantName: variants.name, unit: units.symbol,
      quantity: sql<number>`coalesce(${stockLevels.quantity}, 0)`.mapWith(Number), avgCost: sql<number>`coalesce(${stockLevels.avgCost}, 0)`.mapWith(Number),
      value: sql<number>`round(greatest(coalesce(${stockLevels.quantity}, 0), 0) * coalesce(${stockLevels.avgCost}, 0) / 1000.0)`.mapWith(Number),
      minStock: stockLevels.minStock, soldOut: sql<boolean>`coalesce(${stockLevels.soldOut}, false)`,
    }).from(variants).innerJoin(products, eq(products.id, variants.productId)).innerJoin(units, eq(units.id, products.unitId))
      .leftJoin(stockLevels, and(eq(stockLevels.variantId, variants.id), eq(stockLevels.shopId, shopId)))
      .where(and(eq(variants.id, variantId), eq(variants.shopId, shopId)));
    if (!row) throw new AppError('NOT_FOUND');
    return row;
  }
```

**What to notice.** Nothing is worked out that the list does not already work out the same way: the value is what is there times what a unit cost, and stock that is not there (a level below zero) has no value.

**Around it.**

| File | What changed |
| --- | --- |
| `stock-query.service.ts`, `list` | Each row carries `unit`, the symbol of the product's unit |
| `stock-document.service.ts`, `get` | Each line carries `name`, `nameBn`, `variantName`, `unit`. Joined with LEFT JOIN: a product deleted since still has its name, because rows are marked, never removed |
| `stock.controller.ts` | `GET /stock/:variantId`; the document list can be filtered by `type=opening` and `status=wiped` (steps 24.5, 24.6) |

## 24.2 The stock list, and one variant explained

**The file to understand:** `src/app/(office)/stock/[variantId]/Ledger.tsx`.

```tsx
'use client';

import Link from 'next/link';
import type { Batch, Movement, MovementType, StockRow } from '@/lib/types';
import type { Word } from '@/lib/words';
import { useWords } from '@/ui/Words';

const KIND: Record<MovementType, Word> = { sale: 'mSale', refund: 'mRefund', stock_in: 'mStockIn', stock_out: 'mStockOut', loss: 'mLoss', stocktake: 'mStocktake' };
// A sale's or a return's document is not a page of the back office yet (the reports chapter).
const HAS_PAGE: MovementType[] = ['stock_in', 'stock_out', 'loss', 'stocktake'];

// Only reads: every figure here was stored by StockService.move (chapter 8). The newest first.
export function Ledger({ row, movements, batches }: { row: StockRow; movements: Movement[]; batches: Batch[] }) {
  const { t, name, money, quantity, when } = useWords();
  return (
    <>
      <section className="card">
        <h2 data-testid="stock-title">{name(row.name, row.nameBn)}{row.variantName ? ` · ${row.variantName}` : ''}</h2>
        <div className="grid">
          <div className="field"><span>{t('colQuantity')}</span><output data-testid="level" className={row.quantity < 0 ? 'bad' : ''}>{quantity(row.quantity)} {row.unit}</output></div>
          <div className="field"><span>{t('colAvgCost')}</span><output data-testid="avg-cost">৳ {money(row.avgCost)}</output></div>
          <div className="field"><span>{t('colValue')}</span><output data-testid="value">৳ {money(row.value)}</output></div>
          <div className="field"><span>{t('colMinStock')}</span><output>{row.minStock === null ? t('none') : `${quantity(row.minStock)} ${row.unit}`}</output></div>
        </div>
        <p><Link href={`/products/${row.productId}`} data-testid="to-product">{t('products')}: {name(row.name, row.nameBn)}</Link></p>
      </section>
      <section className="card">
        <h2>{t('movements')}</h2>
        {movements.length === 0 ? <p className="muted" data-testid="no-movements">{t('noMovements')}</p> : (
          <div className="scroll">
            <table data-testid="movements">
              <thead><tr><th>{t('colWhen')}</th><th>{t('colWhat')}</th><th className="num">{t('colChange')}</th><th className="num">{t('colAfter')}</th><th className="num">{t('colUnitCost')}</th><th>{t('colNote')}</th></tr></thead>
              <tbody>
                {movements.map((m) => (
                  <tr key={m.id} data-testid="movement">
                    <td>{when(m.at)}</td>
                    <td>{t(KIND[m.type])}{HAS_PAGE.includes(m.type) ? <> · <Link href={`/stock/documents/${m.documentId}`} data-testid="movement-document">{t('seeDocument')}</Link></> : null}</td>
                    <td className={`num ${m.quantity < 0 ? 'bad' : ''}`}>{m.quantity > 0 ? '+' : ''}{quantity(m.quantity)}</td>
                    <td className="num">{quantity(m.balanceAfter)}</td>
                    <td className="num">{money(m.unitCost)}</td>
                    <td>{m.note ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {batches.length ? (
        <section className="card">
          <h2>{t('batchesOnShelf')}</h2>
          <div className="scroll">
            <table data-testid="batches">
              <thead><tr><th>{t('colBatch')}</th><th>{t('colExpiry')}</th><th className="num">{t('colRemaining')}</th><th className="num">{t('colUnitCost')}</th></tr></thead>
              <tbody>{batches.map((b) => <tr key={b.id} data-testid="batch"><td>{b.batchNo ?? ''}</td><td>{b.expiry ?? ''}</td><td className="num">{quantity(b.remaining)} {row.unit}</td><td className="num">{money(b.unitCost)}</td></tr>)}</tbody>
            </table>
          </div>
        </section>
      ) : null}
    </>
  );
}
```

**What to notice.**

- **The page only reads.** The level, the average cost, the balance after each movement and what each was valued at were all stored by `StockService.move`. "Why is the stock 39?" is answered by rows, not by a calculation.
- **A movement of a stock document is a link to that document;** a sale or a return is named and has no page yet.
- **Times are the shop's** (`when`, by `formatDhaka` of `@positive/documents`): a sale at 01:00 in Dhaka is not shown on the day before because a browser sits elsewhere.

**Around it.**

| File | What is worth noticing |
| --- | --- |
| `src/app/(office)/stock/page.tsx`, `StockList.tsx` | Like the product list: search, the filter (everything, low, below zero, marked sold out) and the page number live in the address. Two things can be changed in a row, neither of them a movement: "low at or below" and "sold out" (`PATCH /stock/:variantId`). After either the page asks the server for the list again |
| `StockList.tsx`, `StockTabs`, `NewDocumentButtons` | The two halves of stock (the shelf, the documents), and the four buttons that only someone with `STOCK_DOCUMENTS` sees |
| `src/ui/Words.tsx` | `quantity` now writes a level below zero with its sign; `when` |
| `src/ui/bits.tsx`, `useReady` | Added at the end of this chapter, for every page: see "A tick that unticked itself" in step 24.9 |

## 24.3 A stock document written on the web

**Why.** Goods arrive with a bill; something breaks; once a month somebody counts. Each is one document that changes stock exactly once (chapter 8). The page's work is to collect its lines and send it in a way that cannot count twice.

**The file to understand:** `src/app/(office)/stock/documents/DocumentEditor.tsx`, sending.

```tsx
  // What the backend will also check (stock.dto.ts), said here beside the field it concerns.
  const send = async (hold: boolean) => {
    const wrong: Record<string, Word> = {};
    if (!lines.length) wrong.lines = 'needLines';
    if ((type === 'out' || type === 'loss') && !reason.trim()) wrong.reason = 'needReason';
    lines.forEach((l, i) => {
      const q = parseQuantity(l.quantity);
      if (q === null || (type !== 'stocktake' && q === 0)) wrong[`line-${i}-quantity`] = type === 'stocktake' ? 'needCount' : 'needQuantity';
      if (type === 'in' && parseMoney(l.unitCost) === null) wrong[`line-${i}-cost`] = 'needCost';
      if (l.expiry.trim() && (!/^\d{4}-\d{2}-\d{2}$/.test(l.expiry.trim()) || Number.isNaN(Date.parse(l.expiry.trim())))) wrong[`line-${i}-expiry`] = 'badDate';
    });
    setProblems(wrong);
    setSaid(null);
    if (Object.keys(wrong).length) return setAsked(false);
    if (!hold && !asked) return setAsked(true);
    setBusy(true);
    try {
      await api('PUT', `/stock-documents/${id}`, {
        type, hold, ...(reason.trim() ? { reason: reason.trim() } : {}),
        lines: lines.map((l) => ({
          variantId: l.variantId, quantity: parseQuantity(l.quantity)!,
          ...(type === 'in' ? { unitCost: parseMoney(l.unitCost)!, ...(l.batchNo.trim() ? { batchNo: l.batchNo.trim() } : {}), ...(l.expiry.trim() ? { expiry: l.expiry.trim() } : {}) } : {}),
        })),
      });
      router.push(`/stock/documents/${id}`);
      router.refresh();
    } catch (err) {
      setSaid({ bad: true, text: explain(err, lang) });
      setAsked(false);
      setBusy(false);
    }
  };
```

**What to notice.**

- **The document's id is made by the page, once, when it opens** (`useState(() => crypto.randomUUID())`), and the document is sent with `PUT /stock-documents/:id`. A second press, or a request whose answer was lost and is sent again, arrives under the same id and is answered with what is stored.
- **Submitting asks once more on the button** ("Submit: the stock changes now"). Any change to a line takes the question back.
- **A stocktake has a second button:** "Keep the count for later" sends the same document with `hold`. A held count changes nothing; its page opens as the editor again (for someone who may), and submitting it then corrects the books to the count. Zero is a count.
- **What is typed is checked beside its field first,** with the shared parsers. The rules themselves (a loss needs a reason, stock coming in needs its cost) are the backend's, in `stock.dto.ts`; the page repeats them only to say them sooner.

**Around it.**

| File | What is worth noticing |
| --- | --- |
| The same file, `find` | One box. A barcode (a scanner gun types into it) names one variant and puts it straight on the document; a name with several answers offers them. Stock coming in is offered at what the last cost |
| `documents/[id]/page.tsx` | A held stocktake and the right to count: the editor. Everything else: `DocumentView`, which shows what was stored, for a stocktake with "books said" and the difference |
| `documents/page.tsx`, `DocumentList.tsx` | The documents, newest first, by kind and state |
| `documents/new/page.tsx` | The kind is in the address (`?type=in`); without the right, the page says so |

## 24.4 A run of the import has a name

**Why.** Chapter 23's import had no memory: rows came, products were made. To wipe "this import" there must be a this. And opening stock should be one document for the whole file, though the file arrives in parts of 500.

**Commands.**

```bash
cd apps/backend
npx drizzle-kit generate --name imports
pnpm db:migrate
```

**The file to understand:** `apps/backend/src/v1/catalogue/import/schemas/import.schema.ts`.

```ts
import { bigint, date, index, integer, pgTable, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import { accounts } from '../../../identity/auth/schemas/account.schema.js';
import { shops } from '../../../organization/shop/schemas/shop.schema.js';

// One run of the import page (chapter 24): a file, sent in parts that all carry this id. It is
// what "this import" means afterwards: the products it made carry the id, the opening stock it
// posted is one stock document with the same id, and a trial run can be wiped by it (WS-030).
// The id comes from the back office, so a part sent twice adds nothing twice.
export const catalogueImports = pgTable(
  'catalogue_imports',
  {
    id: uuid().primaryKey(),
    shopId: uuid().notNull().references(() => shops.id),
    fileName: varchar({ length: 200 }),
    createdBy: uuid().references(() => accounts.id),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    // Added up over the parts.
    rows: integer().notNull().default(0),
    created: integer().notNull().default(0),
    updated: integer().notNull().default(0),
    unchanged: integer().notNull().default(0),
    failed: integer().notNull().default(0),
    // Opening stock: the day it is dated, how many lines, what it is worth at cost. The stock
    // document that holds it has this row's id.
    openingDate: date(),
    stockLines: integer().notNull().default(0),
    stockValue: bigint({ mode: 'number' }).notNull().default(0),
    wipedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index('catalogue_imports_shop').on(t.shopId, t.createdAt)],
);
export type CatalogueImport = typeof catalogueImports.$inferSelect;
```

**What to notice.**

- **The id comes from the back office,** made when the manager presses Import, and every part of the file carries it. The first part makes the row; the others add their counts to it.
- **One id, three uses:** the run's row, `products.import_id` on what it made, and the id of the stock document that holds its opening stock. Nothing has to be looked up to get from one to the other.
- A request without an id still works, as in chapter 23 (the tests and scripts use it); it just leaves nothing to wipe by.

**Around it.**

| File | What changed |
| --- | --- |
| `product.schema.ts` | `importId`, with an index only over the rows that have one |
| `import.dto.ts` | `importId`, `fileName`, `openingDate` beside the rows; three more cells in a row: `stock`, `batch`, `expiry` |
| `drizzle/0009_imports.sql` | Generated. No row that exists needs anything: a product made before has no run |
| `test/global-setup.ts` | The new table is emptied with the others |

## 24.5 Opening stock: posted once, found again

**Why.** Chapter 23 left a rule for whoever came next: a new kind of row needs its own answer to "how is this found again", or the list cannot be imported twice. A product is found by its barcode. A quantity cannot be: 40 bags of rice look like any other 40.

The answer: **a variant gets opening stock only while it has no stock movement at all.** In `apps/backend/src/v1/catalogue/import/import.service.ts`, where one row is decided:

```ts
      // Opening stock: at a cost, in whole units where the unit is counted, and only where no stock has moved yet.
      const stockCost = cost ?? v?.cost ?? undefined;
      const before = v ? movedBy.get(v.id) : undefined;
      const asItIs = Boolean(stock && before && before.n === 1 && before.opening && before.quantity === stock && before.unitCost === stockCost);
      if (stock) {
        if (stockCost === undefined) fault('cost', 'stock_cost_missing');
        if (theUnit && !theUnit.allowsDecimal && stock % 1000 !== 0) fault('stock', 'quantity_whole', stockText);
        if (before && !asItIs) fault('stock', 'stock_already_there');
      }
      if (faults.length) return faults;
```

and where a slice of rows is written:

```ts
      // Opening stock last: its variants exist now. Through StockService.move, like every change of
      // stock (the level, the ledger and the batch together). A check posts nothing: it has counted.
      if (openings.length && !checkOnly) {
        if (docLines === null) {
          await tx.insert(stockDocuments).values({ id: docId, shopId, type: 'opening', status: 'submitted', reason: 'Opening stock', createdBy: how.by ?? null, requestHash: 'import', submittedAt: how.at }).onConflictDoNothing();
          const [doc] = await tx.select().from(stockDocuments).where(eq(stockDocuments.id, docId)).for('update');
          if (!doc || doc.shopId !== shopId || doc.type !== 'opening' || doc.status !== 'submitted') throw new AppError('NOT_FOUND');
          docLines = doc.lines;
        }
        const moves: Move[] = openings.map((o) => ({ variantId: o.variantId, quantity: o.quantity, type: 'stock_in', unitCost: o.unitCost, batch: { batchNo: o.batchNo, expiry: o.expiry }, note: 'Opening stock' }));
        await this.stock.move(tx, shopId, docId, how.at, moves);
        const base = docLines;
        await tx.insert(stockDocumentLines).values(openings.map((o, i) => ({ documentId: docId, lineNo: base + i + 1, variantId: o.variantId, quantity: o.quantity, unitCost: o.unitCost, batchNo: o.batchNo, expiry: o.expiry })));
        docLines += openings.length;
        const value = openings.reduce((a, o) => a + costOf(o.quantity, o.unitCost), 0);
        await tx.update(stockDocuments).set({ lines: docLines, value: sql`${stockDocuments.value} + ${value}` }).where(eq(stockDocuments.id, docId));
        movedOut.push(...openings.map((o) => o.variantId));
      }
```

**What to notice.**

- **Three cases, and no fourth.** No movement yet: the stock is posted. Exactly one movement, an opening of this very quantity and cost: the row finds it as it says and changes nothing, which is what makes a second import harmless. Anything else (it was sold, counted, opened with another figure): the row is left out with "this product already has stock movements; correct its stock with a stocktake". A list is not a way to overwrite the books.
- **It goes through `StockService.move`,** like every change of stock: the level, the average cost, the ledger row and the batch together, in the catalogue's transaction. The import does not write to stock tables itself.
- **One document per run,** of a kind of its own (`opening`), dated the day the manager gives: its movements carry that day, so the movement log begins where the shop's books begin (WS-030). The day cannot be in the future.
- **The cost is the row's cost,** or the cost the variant already has. Stock without a cost is left out: it would have no value, and every later average would be wrong.
- **A check posts nothing.** It counts the lines and their worth and says them. (Posting 27,000 movements only to roll them back would make the check take as long as the import.)
- **Stock needs its own right.** Rows that carry stock are a stock document too: the caller needs `STOCK_DOCUMENTS` besides `PRODUCTS_EDIT`. That is asked before the transaction starts (`before()`), because nothing inside a transaction may read permissions through another connection.

**Around it.** `packages/error-codes`: four more reasons a row can be left out (`stock_cost_missing`, `stock_already_there`, `quantity_whole`, `date_bad`). Chapter 23's test that produces every reason got four more cases; it compares what it saw with the list in the package, so it could not be left as it was.

## 24.6 A trial, wiped

**Why.** WS-030: "a trial import can be wiped and repeated". Before go-live a manager imports, looks, finds the columns were wrong, and wants the shop as it was.

**The file to understand:** `import.service.ts`, `wipe`.

```ts
  // DELETE /products/imports/:id
  // A trial import, taken back (WS-030): the products it made are deleted as any product is
  // (marked, with a new revision, so terminals learn it), and the opening stock it posted is
  // removed as if it had never been. That is only honest while nothing else has happened to
  // those products: one sale, one count, and the run is no trial any more.
  // What it does not undo: changes it made to products that were there before, and the
  // categories it made. Asked twice, it answers with the wiped run.
  async wipe(ctx: RequestContext, id: string) {
    const shopId = ctx.shopId!;
    const wiped = await this.writer.write(shopId, async (tx, rev) => {
      const [run] = await tx.select().from(catalogueImports).where(and(eq(catalogueImports.id, id), eq(catalogueImports.shopId, shopId))).for('update');
      if (!run) throw new AppError('NOT_FOUND');
      if (run.wipedAt) return { run, changed: false };
      const mine = sql`(select v.id from variants v join products p on p.id = v.product_id where p.import_id = ${id} and p.shop_id = ${shopId}
                        union select l.variant_id from stock_document_lines l where l.document_id = ${id})`;
      const [used] = (await tx.execute(sql`select 1 from stock_movements where shop_id = ${shopId} and document_id <> ${id} and variant_id in ${mine} limit 1`)).rows;
      if (used) throw new AppError('IMPORT_IN_USE');
      await this.stock.erase(tx, shopId, id);
      const gone = sql`deleted_at = now(), rev = ${rev}`;
      await tx.execute(sql`update barcodes set ${gone} where deleted_at is null and variant_id in (select v.id from variants v join products p on p.id = v.product_id where p.import_id = ${id} and p.shop_id = ${shopId})`);
      await tx.execute(sql`update variants set ${gone} where deleted_at is null and product_id in (select id from products where import_id = ${id} and shop_id = ${shopId})`);
      const { rowCount } = await tx.execute(sql`update products set ${gone} where deleted_at is null and import_id = ${id} and shop_id = ${shopId}`);
      const [after] = await tx.update(catalogueImports).set({ wipedAt: new Date() }).where(eq(catalogueImports.id, id)).returning();
      await this.audit.record(ctx, { action: 'catalogue.import_wiped', entity: 'product', entityId: id, after: { products: rowCount, stockLines: run.stockLines, stockValue: run.stockValue } }, tx);
      return { run: after!, changed: true };
    });
    if (wiped.changed) { this.push.publish(shopId, 'stock.changed', { variantIds: [] }); await this.refreshStatistics(); }
    return wiped.run;
  }
```

and the one place rows of the ledger are ever removed, `apps/backend/src/v1/stock/stock.service.ts`:

```ts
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
```

**What to notice.**

- **A wipe is only honest for a trial.** One question decides: has anything else ever moved one of this run's products? One sale, one count, and the answer is `IMPORT_IN_USE`: the run is the shop's real stock now, and its ledger is not anybody's to remove.
- **Products go the way any product goes:** marked deleted with a new revision, so terminals are told. Stock does not go that way: its movements, batches and lines are removed and the levels set back to nothing, so that "stock value and the movement log start correct" after the next import, not with an in, an out and an in again. This is the single exception to "the ledger is never edited", it lives in `StockService` beside `move`, and it refuses any document that is not an opening.
- **What a wipe does not undo,** and the page says: a change the run made to a product that was there before (its price stays as the file set it), and the categories the run made.
- **Asked twice it answers the same.** A wiped run cannot be imported into again (`IMPORT_WIPED`); the manager starts a new one, which the page does by itself.

**Check.**

```bash
cd apps/backend && pnpm test:e2e test/opening-stock.e2e-spec.ts
```

```text
 ✓ test/opening-stock.e2e-spec.ts (19 tests) 7734ms
     ✓ the database is told to look at its tables again, as the run doubles; not for a few rows  6750ms
      Tests  19 passed (19)
```

## 24.7 The import page: a day, a line about stock, earlier imports

Written around what chapter 23 built (`ImportList.tsx`, `src/lib/sheet.ts`):

| Where | What changed |
| --- | --- |
| `sheet.ts`, `FIELDS` | Three more things a column can be: opening stock, its batch, its expiry. The list to fill in (`TEMPLATE`) has them. `readFile` carries a date cell of an Excel file as `2027-06-30`; the checks bring dates as text in a CSV, so a real sheet's date cell is still to be seen (hand test 17) |
| Step 2 of the page | When a column is matched to stock: "The day the opening stock is dated", today unless changed, never later |
| Step 3 | "bring in opening stock for 3 rows, worth ৳ 18,815.00 at cost" |
| Step 4 | Every part carries the run's id, the file's name and the day. The run's id is made when Import is pressed |
| Under the steps | "Earlier imports": each run with its counts and its stock, and "Wipe" (asked once more on the button). A refusal is said beside the run |

## 24.8 After many rows at once: the database is told to look again

**Why.** This step exists because of a measurement. Hunting the slow check of chapter 23, I had Postgres log every statement over 0.4 s during the rehearsal (`alter database positive_test set log_min_duration_statement = 400`, then `docker logs`). It did not catch the slow check. It caught something worse: straight after the import of 26,667 variants with their stock, the stock list took **23 seconds, twice** (the page of rows, and the count with the value), every time. A minute later it took a tenth of a second.

The reason is not in the query. Postgres plans a query from what it believes the tables hold, and it looks at a table by itself only some time after it changed. In that minute it still believed `variants` and `stock_levels` nearly empty and chose a plan that is fine for ten rows. A shop's very first minutes with the back office, after its opening import, are exactly that minute.

**The file to understand:** `import.service.ts`, the end of `import()` and `refreshStatistics`.

```ts
    // Each time the run has doubled what it made: 200, 400, 800 ... rows. A file of 27,000 rows
    // in 54 parts is looked at 8 times, not 54.
    const doublings = (rows: number) => (rows < BULK ? -1 : Math.floor(Math.log2(rows / BULK)));
    if (doublings(soFar + result.created + result.stockLines) > doublings(soFar)) await this.refreshStatistics();
```

```ts
  // After many rows arrived at once, tell the database to look at its tables again. It plans
  // every query from what it believes the tables hold, and looks by itself only after a while:
  // in the minute after a shop's first import it still believed them nearly empty, and the stock
  // list of 26,667 variants took 23 seconds, twice (measured in chapter 24's rehearsal). Looking
  // is not free either: 0.4 s on small tables, 1.9 s at 27,000 products; after every part of a
  // file it more than doubled the import (86 s for 35 s). So it is done as the run doubles.
  private async refreshStatistics() {
    await this.db.execute(sql`analyze products, variants, barcodes, stock_levels`);
  }
```

**What to notice.**

- **`analyze` is a statement like any other:** it samples the tables and stores what it found. After it the stock list is planned for the tables as they are.
- **Not after every part.** My first version did that, with a comment that looking costs the same for a large table as for a small one. The log said otherwise (0.4 s rising to 1.9 s), and the import took 86 s instead of 35. So it is done each time the run has doubled what it made: eight times for the rehearsal's 54 parts, and what the database believes is never off by more than a factor of two, which is all a planner needs.
- **Only the tables the slow statement reads,** and barcodes, which the import itself looks up.
- After a wipe too: it changes as many rows as the import made.

**Check.** A test cannot assert "not slow" honestly on a small table. It asserts what was built: after a run passes 200 rows, and again 400, the database reports that it was told to look (`pg_stat_user_tables.last_analyze`), and not for a few rows. The speed is the rehearsal's to show, below.

## 24.9 Checked in a browser; the rehearsal with stock

```bash
cd apps/web && pnpm test:browser
```

The new checks, as they printed on the MacBook Air in Google Chrome (31 in all with chapter 23's, which pass; three of those changed, see below):

```text
@@NEW_CHECKS@@
```

**The rehearsal** now gives every one of its 26,667 rows something on the shelf, wipes the run and brings the file a third time:

```text
@@REHEARSAL@@
```

Read as: the stock value at the backend after the first import is the sum the check worked out from the file, to the poisha; the second import posts nothing and the value is the same; the wipe leaves no product and no stock; the third import gives 20,000 products and the same stock value again. That is AC-23, whole, through the page.

The import takes about 40 s where chapter 23's took 5.9 s. Nearly all of the difference is the opening stock: 26,667 lines through `StockService.move`, which writes a level, a movement and sometimes a batch for each, one after another (34.5 s measured before step 24.8, whose eight looks at the tables add about 5 s; more on the third import, when the tables also hold the 20,000 products the wipe marked deleted). I left it so: it is done once in a shop's life, behind a progress bar, and a faster way would be a second way of changing stock.

**The slow check of chapter 23.** Its first check of the rehearsal once took 41 s instead of 5. It happened once more here, 25 s, again when the browser checks were started by the finishing script straight after the backend's three e2e runs; started by themselves they have not shown it. Looking for it is how step 24.8's 23 seconds were found, which is a different thing: that one was every time, and is gone. I also tried the suspicion chapter 23 wrote down, an index for the import's lookup of products by name: the time of an ordinary check did not move (5.7 s with it and without), so that lookup is not where the time goes, and the index came out again rather than stay in unproven. The slow check itself is still unexplained; "Left open" says what is known.

**A tick that unticked itself.** The last full run of this chapter, on a machine hot from ten minutes of tests, failed one of chapter 23's checks: "tick all" on the product list did nothing. The page had been drawn by the server and its script had not taken over yet; a tick set in that moment is not known to the component when it wakes, and it draws itself unticked. On a slow phone that moment is long enough for a thumb. Now no control is offered before the page is awake (`useReady` in `src/ui/bits.tsx`: disabled for that moment, drawn as it will be), and a new check reads the page as the server sends it, finds the controls disabled and the plain search form not, and ticks a box on a machine made twenty times slower.

**Three of chapter 23's check files changed, and why.** A check was added to the first file (the one above). "The list to fill in can be downloaded, and comes back in as it went out" asserted 16 columns; the list has 19 now, and brings stock, which the check now also reads at the backend. "On a phone nothing is wider than the screen" walks the stock pages too. Neither was changed to let new code pass an old expectation: the thing they describe changed.

**What was looked at by eye.** Screenshots of the development build at 1280 and 390 pixels: the stock list, a variant's page, a stock-in being written with its errors showing.

**What was staged or not done.** As in chapter 23: Chrome driven by a script; files made up for the checks. Nothing was tried with a terminal: that a sale at a till shows in a variant's ledger beside the documents written here, and that the till learns of a wipe, is known from the backend's tests only. No real count was made with the stocktake page.

## Routes added

| Route | What it does |
| --- | --- |
| `GET /v1/stock/:variantId` | One variant with its name, unit, level, average cost and value |
| `GET /v1/products/imports` | The last 20 runs of the import |
| `DELETE /v1/products/imports/:id` | Wipe a trial run (`PRODUCTS_EDIT`); `IMPORT_IN_USE` once anything else moved its products |
| `POST /v1/products/import` and `/check` | Now take `importId`, `fileName`, `openingDate`, and rows with `stock`, `batch`, `expiry`; answer with `stockLines` and `stockValue` |

## Mistakes found while building

| What went wrong | How it showed | Fix |
| --- | --- | --- |
| The browser checks would not start: "Process from config.webServer was not able to start" | The production build type-checks the whole app, the check files too, and one of mine did not compile | The list of rows got its type. The lesson is in the order: `pnpm typecheck` before `pnpm test:browser`; the message says nothing about types |
| A new e2e test asked the audit log for a column it does not have (`created_at`; it is `at`) | The test failed in its own query | The query |
| The stock list took 23 s, twice, in the minute after a large import | Postgres logging every statement over 0.4 s during the rehearsal | Step 24.8: the database is told to look at its tables as the run doubles |
| Telling it after every part more than doubled the import (86 s for 35 s); my comment said looking costs the same at any size | The same log: 0.4 s rising to 1.9 s per look | As the run doubles: eight looks instead of 54. The comment now says what was measured |
| A tick set before the page's script had taken over was undone | One browser check failed once, on a hot machine: "Clicking the checkbox did not change its state" | `useReady`: no control is offered before the page is awake; a check on a machine made twenty times slower |
| Mine: I started a second browser run while one was still going | The second refused to start (its port was taken), and I read the first one's log as the second's for a minute | Nothing was harmed. The rule is in `HANDOFF.md` since chapter 17 and I broke it; `pgrep -f "playwright test"` before starting one |
| An index added on a guess | The rehearsal's slow check (above): I added an index for the lookup by name, and the time did not change | Taken out again, with its migration, before the commit. A guess that the measurement does not support is not a fix |
| Mine, caught on reading before a run: I expected "T-shirt Small" before "T-shirt Large" in the results; the stock list orders by name | Reading `StockQueryService.list` again | The check expects the order the backend gives |

## Versions pinned in this chapter

None.

## Alternatives rejected

| Instead of | I considered | Why not |
| --- | --- | --- |
| Opening stock only where nothing has moved | Setting the level to the file's figure whenever a list is imported | A list would silently overwrite what sales and counts had made of the stock. Correcting stock is what a stocktake is for, and it leaves a record |
| The movements of a wiped trial removed | Reversing them with opposite movements | The requirement is that the log starts correct; a trial that leaves an in and an out on every product for ever does not |
| A wipe refused once anything else moved | Wiping what can be wiped and leaving the rest | Half a wipe leaves a shop nobody can describe |
| A document kind of its own (`opening`) | An ordinary stock-in with a reason "Opening stock" | The import must tell "its one movement is an opening" from "goods came in"; and `erase` must be able to refuse everything else |
| Opening stock through `StockService.move`, 35 s for 27,000 lines | Bulk SQL into levels, movements and batches | A second way of changing stock, for something done once |
| Statistics refreshed as a run doubles | After every part; once at the end; leaving it to the database's own timing | Every part is too dear (measured). The backend does not know which part is the last. Its own timing is what took 23 s |
| The run's id made by the page | An id given out by a "start import" request | One more request and a state to clean up when the manager closes the page; the page's id makes every part repeatable by itself |
| A stocktake's lines typed on one page | Counting sheets printed and keyed in | The handheld counts by scanning (chapter 27); this page is for the office |

## Left open

- **The speed of opening stock** (35 s for 26,667 lines) if a shop's list is much larger than the pilot's.
- **A wipe does not restore** what a run changed on products that were there before; the page says so.
- **Expiry tabs and alerts** (stage 2); **export**; **suppliers on a stock-in**.
- **The slow first check of the rehearsal** (41 s in chapter 23, 25 s here, 5 s otherwise). Known: it only showed when the browser checks followed the backend's e2e runs at once; it is the check of a fresh file, one transaction of 20,000 products; the lookup by name is not it. Not known: what Postgres or the machine is doing then. A shop's own import does not follow three test runs, but an unexplained factor of five in the first thing a new shop does is worth an hour with `auto_explain` before go-live.
- From chapter 23 and still open: the Bangla of the back office; a real phone; a real shop's list.

## The prompt that builds this chapter

For a Claude session with a terminal on the Mac, the repository at tag `ch23` (with its fixes), Docker running and Google Chrome installed:

```text
Read HANDOFF.md, CLAUDE.md, docs/chapters/chapter-08-stock.md and chapter-23-back-office.md; the
Product Requirements WS-030, WS-040 to WS-048, AC-23, REL-11. Read StockService, StockDocumentService,
StockQueryService and ImportService before designing anything. Build chapter 24, "Stock in the
back office", as one commit "ch24: stock in the back office", tagged ch24, in the owner's name
only. Do not push.

Backend. (1) The stock list's rows carry the unit's symbol; GET /stock/:variantId answers one such
row; a stock document's lines carry the product's and variant's names and the unit (left joins).
(2) Table catalogue_imports (id from the client, shop, file name, who, counts added up over the
parts, opening date, stock lines and value, wiped at) and products.import_id; a generated
migration. (3) importDto gains importId, fileName, openingDate (not in the future) and the cells
stock, batch, expiry. In ImportService: a variant gets opening stock only while it has no stock
movement; one movement that is an opening of the same quantity and cost means "unchanged";
anything else is the row problem stock_already_there; stock needs a cost (the row's or the
variant's) and whole numbers where the unit is counted; posted through StockService.move on one
stock document of type 'opening' whose id is the run's, dated the opening day, lines appended
part by part; a check posts nothing and reports stockLines and stockValue; rows with stock need
STOCK_DOCUMENTS as well, asked before the transaction; after a part, when the run has doubled
what it made (200, 400, 800 ... rows), `analyze` the catalogue and stock level tables, or the
stock list is planned for empty tables and takes 23 s after a first import. (4) GET /products/imports;
DELETE /products/imports/:id: refuse with IMPORT_IN_USE if any stock movement of the run's
variants belongs to another document; otherwise StockService.erase (only an opening document:
levels to zero, movements, batches and lines removed, the document marked 'wiped'), the run's
products, variants and barcodes marked deleted in one revision, the run marked wiped; repeatable;
IMPORT_WIPED for a part sent to a wiped run. Tests in test/opening-stock.e2e-spec.ts, and the new
row problems added to the test of chapter 23 that lists every reason.

apps/web. Menu "Stock". /stock (filters in the address; quantity with unit, average cost, value;
"low at or below" and "sold out" changed in the row), /stock/[variantId] (level, ledger with
links to stock documents, batches), /stock/documents (list by kind and state),
/stock/documents/new?type=in|out|loss|stocktake and /stock/documents/[id] (an editor whose
document id is made once by the page and sent by PUT; lines found by name or barcode in one box;
checks beside the fields; Submit asks once more; a stocktake can be held and taken up again; a
view for everything submitted). The import page: stock, batch and expiry columns, the opening
day, the stock line in check and result, the run's id on every part, "Earlier imports" with Wipe.
Words in English and Bangla.

Checks. e2e/5-stock.spec.ts: the list (units, value, search, low, sold out, below zero), a
variant's ledger down to the opening document, a stock-in with every refusal, loss and stock-out,
a stocktake held and submitted, who may, an import with stock wiped and repeated with the same
value and refused once something was counted, Bangla and phone width. The rehearsal with stock on
every row, wiped and imported a third time, timings printed. Run pnpm typecheck before the
browser checks. No control of a page may be usable before the page's script has taken over
(useReady in src/ui/bits.tsx), with a check on a throttled CPU.

Finish as chapter 23 did; the chapter document with this prompt and the hand tests at its end.
```

## Hand tests waiting for the owner (all chapters so far)

Carried forward from chapter 23 and added to. None blocks the next chapter. For rows 14 to 20: `docker compose up -d`, `cd apps/backend && pnpm db:migrate && pnpm dev`, and in a second terminal `cd apps/web && pnpm dev`; then http://localhost:3001, `owner@positive.test` / `owner-password`.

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

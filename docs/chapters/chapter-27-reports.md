# Chapter 27: Reports in the back office, and Excel

Chapter 9 gave the backend seven reports: the business overview, sales by item and by category, payments by method, the VAT report, what waits for a manager, the daily close, and stock. They have been answers to requests ever since. This chapter puts them on the screen, for any days a manager asks for, and builds the Excel export the requirements ask for in three places, once: every report, the product list, the stock list and a variant's movement log can be taken as a file that says what the screen said.

Tag `ch27`. The backend did not change at all: no table, no route, no line. Everything a page shows was already stored and already added up by chapter 9; a page arranges it.

**The order of the plan changed, by the owner's word.** He said to go on without choosing between receipts and reports, so reports came first: they needed no answer from him. He also said that the hand tests are to be "a completely different chapter at last before payment": they are no longer waited for after each chapter but done together, in the chapter before the payment gateways, which was already the one for every acceptance scenario on real devices. The table at the end of this document goes on growing until then. And he said to test what I can myself on the way; what that came to in this chapter is in step 27.7.

**How to read this chapter.** No device; Docker and Google Chrome.

```bash
git diff --stat ch26 ch27
git show ch27:apps/web/src/lib/export.ts
```

Paths are inside `apps/web/` unless they start with another top folder.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| Overview, sales statistics, by day and hour, payments (gross, fee and net per method), discounts, VAT, shifts and daily close (WS-130 to WS-138, WS-140) | 27.3, 27.4 |
| Stock valuation and stock movement (WS-141) | 27.4 |
| Offline sales and sync exceptions (the second half of WS-143) | 27.4 |
| Excel export: of reports (WS-130), of the product list (WS-021), of the stock list and the movement log (WS-048) | 27.1, 27.2, 27.5 |
| Menu by permission, Bangla and English, phone layout, for the new pages (WS-003, WS-005) | 27.7 |

Not in this chapter, and why:

- **Reconciliation** (WS-142: POS collections against the provider's file), **the invoice list, the order list, the A4 invoice** (WS-150 to WS-152), **a page for one sale and for one return**: chapter 28. Chapter 24 said the sale page would come "with the reports"; it comes with the invoices, where a list leads to it.
- **A dashboard** as a page of its own (WS-130 names one): the overview is what opens under "Reports". A dashboard with charts is not built; "Left open".
- **Sales by staff and by device** (named in WS-130 to WS-138): chapter 9's reports do not group by either, and a report here only shows what the backend adds up. They are a question of two more groupings in chapter 9's service, not of a page; "Left open".
- **Receipt templates and customer-display pictures**: chapter 29 now.

| Step | What it does | The file to understand |
| --- | --- | --- |
| 27.1 | A table as cells: drawn on the screen, written to a file | `src/lib/export.ts` |
| 27.2 | The table, the tiles and the button | `src/ui/Report.tsx` |
| 27.3 | Which days: in the address, asked on the server | `src/app/(office)/reports/load.ts` |
| 27.4 | The seven reports | `src/app/(office)/reports/Reports.tsx` |
| 27.5 | The lists as files, whole | `src/app/(office)/products/ProductList.tsx`, `exported` |
| 27.6 | A day of trading for the checks | `e2e/trading.ts` |
| 27.7 | Checked in a browser | `e2e/8-reports.spec.ts` |

---

## 27.1 A table as cells: drawn on the screen, written to a file

**Why.** "Excel export" is asked for by three requirements. Built three times it would be three chances for a file to say something else than the page it came from. So a table is described once, as cells that know what they are (money, a quantity, a rate, a moment), and two things read that description: the component that draws it and the function that writes it.

**Commands.** The Excel writer was a tool of the checks (the rehearsal of chapter 23 makes its file with it). It runs in the browser now, so it moved from `devDependencies` to `dependencies` in `apps/web/package.json`, at the version it had (4.1.1); `pnpm install` changed three lines of the lock file and fetched nothing.

**The file** (`src/lib/export.ts`):

```ts
import { formatDhaka } from '@positive/documents';

// A table as a report shows it and as a file holds it: built once, used by both (WS-021,
// WS-048, WS-130). A page makes its tables out of these cells; `ReportTable` draws them and
// `download` writes the very same rows to an .xlsx file, so a file never says something else
// than the screen did.
//   'text', 42                 as they are
//   { money: 45000 }           whole poisha: drawn the shop's way, a number 450 with two decimals in the file
//   { quantity: 1250 }         whole thousandths: 1.25
//   { rate: 750 }              basis points: 7.5%
//   { when: '2026-12-01T…' }   a moment, in the shop's time
//   { text, href }             a link on the page, its text in the file
export type Cell = string | number | null | { money: number } | { quantity: number } | { rate: number } | { when: string | null } | { text: string; href: string };
export interface Table { id: string; title: string; head: string[]; rows: Cell[][]; foot?: Cell[] }

type FileCell = string | number | null | { value: number; type: NumberConstructor; format: string };

// One cell for the file. Money and quantities become numbers a spreadsheet can add up; they
// are whole poisha and thousandths divided once, here, at the very end, for a reader outside
// the system. Nothing is computed from the result.
export function fileCell(cell: Cell): FileCell {
  if (cell === null || typeof cell === 'string' || typeof cell === 'number') return cell;
  if ('money' in cell) return { value: cell.money / 100, type: Number, format: '0.00' };
  if ('quantity' in cell) return { value: cell.quantity / 1000, type: Number, format: '0.###' };
  if ('rate' in cell) return { value: cell.rate / 10_000, type: Number, format: '0.##%' };
  if ('when' in cell) return cell.when ? formatDhaka(cell.when, { numerals: 'western' }) : null;
  return cell.text;
}

// Every row of a paged list of the backend, 200 at a time: a file holds the whole list, not the
// page of it that is on the screen.
export async function allPages<T>(get: (path: string) => Promise<{ items: T[]; total: number; pageSize: number }>, path: string): Promise<T[]> {
  const all: T[] = [];
  for (let page = 1; ; page++) {
    const got = await get(`${path}${path.includes('?') ? '&' : '?'}pageSize=200&page=${page}`);
    all.push(...got.items);
    if (page * got.pageSize >= got.total || got.items.length === 0) return all;
  }
}

// A sheet's name may hold 31 characters and none of these: \ / ? * [ ] :
const sheetName = (title: string) => title.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31);

export const fileSheets = (tables: Table[]) => tables.map((t) => ({
  sheet: sheetName(t.title),
  data: [t.head, ...t.rows.map((r) => r.map(fileCell)), ...(t.foot ? [t.foot.map(fileCell)] : [])],
  stickyRowsCount: 1,
}));

// The tables as one .xlsx file, a sheet each, handed to the browser as a download.
export async function download(fileName: string, tables: Table[]) {
  const { default: writeExcelFile } = await import('write-excel-file/browser');
  const blob = await writeExcelFile(fileSheets(tables) as never).toBlob();
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(link.href);
}
```

What to notice:

- A cell of money is `{ money: 45000 }`: whole poisha, as everywhere. It becomes the number 450 with two decimals at one place only, `fileCell`, on its way out of the system to a reader who wants to add a column up in a spreadsheet. Nothing is ever computed from that number. The unit test takes every kind of amount there and back to the same poisha.
- A moment is written in the shop's time (Dhaka), by the same function the receipt uses.
- The writer is loaded when the button is pressed (`await import`), not with every page.
- `allPages` exists because a list on the screen is one page of 50; a file must be the list.

**Check**

```bash
cd apps/web && pnpm test
```

```text
 ✓ test/export.test.ts (4 tests) 4ms
 ✓ test/sheet.test.ts (9 tests) 32ms
 ✓ test/money.test.ts (3 tests) 3ms
 ✓ test/prices.test.ts (7 tests) 3ms
 ✓ test/setup.test.ts (8 tests) 4ms
 Test Files  5 passed (5)
      Tests  31 passed (31)
```

## 27.2 The table, the tiles and the button

**The file** (`src/ui/Report.tsx`):

```tsx
'use client';

import Link from 'next/link';
import { useState } from 'react';
import { type Cell, download, type Table } from '@/lib/export';
import { Button } from './bits';
import { useWords } from './Words';

// A report on the screen: tables of cells (lib/export.ts), drawn the shop's way. The same tables
// go to the file, through `ExportButton`.
export function ReportTable({ table, empty }: { table: Table; empty?: string }) {
  const { money, quantity, rate, when } = useWords();
  const show = (cell: Cell) => {
    if (cell === null) return '';
    if (typeof cell === 'string' || typeof cell === 'number') return cell;
    if ('money' in cell) return `${cell.money < 0 ? '-' : ''}${money(Math.abs(cell.money))}`;
    if ('quantity' in cell) return quantity(cell.quantity);
    if ('rate' in cell) return rate(cell.rate);
    if ('when' in cell) return cell.when ? when(cell.when) : '';
    return <Link href={cell.href}>{cell.text}</Link>;
  };
  const numeric = (cell: Cell) => typeof cell === 'number' || (cell !== null && typeof cell === 'object' && ('money' in cell || 'quantity' in cell || 'rate' in cell));
  const sample = table.rows[0] ?? table.foot ?? [];
  return (
    <section className="card" data-testid={`report-${table.id}`}>
      <h2>{table.title}</h2>
      {table.rows.length === 0 && !table.foot ? <p className="muted" data-testid={`${table.id}-empty`}>{empty}</p> : (
        <div className="scroll">
          <table>
            <thead><tr>{table.head.map((h, i) => <th key={i} className={numeric(sample[i] ?? null) ? 'num' : ''}>{h}</th>)}</tr></thead>
            <tbody>
              {table.rows.map((row, r) => <tr key={r} data-testid={`${table.id}-row`}>{row.map((cell, i) => <td key={i} className={numeric(cell) ? 'num' : ''}>{show(cell)}</td>)}</tr>)}
            </tbody>
            {table.foot ? <tfoot><tr data-testid={`${table.id}-foot`}>{table.foot.map((cell, i) => <td key={i} className={numeric(cell) ? 'num' : ''}>{show(cell)}</td>)}</tr></tfoot> : null}
          </table>
        </div>
      )}
    </section>
  );
}

// "Download as Excel": the tables as they are on the screen. `more` fetches what the screen
// shows only a part of (every page of a list) at the moment the button is pressed.
export function ExportButton({ fileName, tables, more }: { fileName: string; tables?: Table[]; more?: () => Promise<Table[]> }) {
  const { t } = useWords();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const go = async () => {
    setBusy(true);
    setFailed(false);
    try {
      await download(fileName, more ? await more() : tables ?? []);
    } catch {
      setFailed(true);
    }
    setBusy(false);
  };
  return (
    <>
      <Button id="export" kind="quiet" disabled={busy} onClick={() => void go()}>{t(busy ? 'exporting' : 'exportExcel')}</Button>
      {failed ? <em className="bad" data-testid="export-failed">{t('exportFailed')}</em> : null}
    </>
  );
}

// The few figures a report leads with.
export function Tiles({ tiles }: { tiles: { id: string; label: string; value: string; note?: string }[] }) {
  return (
    <div className="tiles">
      {tiles.map((tile) => (
        <div key={tile.id} className="tile" data-testid={`tile-${tile.id}`}>
          <span>{tile.label}</span>
          <strong>{tile.value}</strong>
          {tile.note ? <em>{tile.note}</em> : null}
        </div>
      ))}
    </div>
  );
}
```

What to notice:

- `ReportTable` writes numbers the way the shop set them (the numerals and grouping of chapter 23), and an amount below zero with its sign in front.
- A column is right-aligned when its first row holds a number; a table with no rows says so in words (`empty`) instead of showing a head over nothing.
- `ExportButton` takes either the tables as they are on the screen, or `more`: a function that fetches the rest at the moment of pressing. It says when a file could not be made.

## 27.3 Which days: in the address, asked on the server

**Why.** A report is for some days. Those days are in the address (`/reports?from=2026-12-01&to=2026-12-31`), so a report can be bookmarked, sent to someone and reloaded, and so the form that picks them is a plain form that works before the page's script has loaded. What a "day" is was decided in chapter 9: a calendar day in Dhaka. The page passes the days on and never works with a clock.

**The file** (`src/app/(office)/reports/load.ts`):

```ts
import { redirect } from 'next/navigation';
import { backend, load } from '@/lib/backend';
import type { Access } from '@/lib/types';

// What every report page does before it draws: is this person allowed, which days are asked
// for, what does the backend answer. A range the backend refuses (the end before the start,
// more than a year) is not an error of the page: it is said above an empty report.
const DAY = /^\d{4}-\d{2}(-\d{2})?$/;
export const dhakaToday = () => new Date(Date.now() + 6 * 3_600_000).toISOString().slice(0, 10);

export type Loaded<T> = { allowed: false } | { allowed: true; data: T | null; refused: boolean; from: string; to: string; today: string };

export async function loadReport<T extends { from?: string; to?: string; day?: string }>(
  name: string, searchParams: Promise<Record<string, string | string[] | undefined>>, more: (q: Record<string, string>) => Record<string, string> = () => ({}),
): Promise<Loaded<T>> {
  const access = await load<Access>('/auth/access');
  if (!access.permissions.includes('WEB_REPORTS_VIEW')) return { allowed: false };
  const asked = await searchParams;
  const one = (key: string) => (typeof asked[key] === 'string' && DAY.test(asked[key] as string) ? (asked[key] as string) : '');
  const today = dhakaToday();
  const from = one('from') || one('day') || today;
  const to = one('to') || from;
  const text = Object.fromEntries(Object.entries(asked).filter(([, v]) => typeof v === 'string')) as Record<string, string>;
  const query = new URLSearchParams({ ...(name === 'daily-close' ? { day: from } : { from, to }), ...more(text) });
  const answer = await backend<T>(`/reports/${name}?${query}`);
  if (answer.ok) return { allowed: true, data: answer.data, refused: false, from: answer.data.from ?? answer.data.day ?? from, to: answer.data.to ?? answer.data.day ?? to, today };
  if (answer.error === 'UNAUTHENTICATED') redirect('/sign-in?again=1');
  if (answer.error === 'NO_SHOP_ACCESS') redirect('/shops');
  if (answer.error === 'VALIDATION') return { allowed: true, data: null, refused: true, from, to, today };
  throw new Error(answer.error);
}
```

What to notice:

- Whoever may not see reports gets "You are not allowed to use this page", decided here from what the backend says the person may do; the backend refuses the request as well.
- Only something shaped like a day or a month is passed on. Anything else in the address is ignored and the report is today's.
- Days the backend refuses (the last before the first, more than 366) are not an error of the page: the frame says so and shows no report.
- The days shown are the ones the backend answered with. Asked for "2026-12", it answers 1 to 31 December, and those go into the two date fields.

**Written around it**

| File | What to notice |
| --- | --- |
| `src/app/(office)/reports/ReportFrame.tsx` | The tabs carry the days from one report to the next. Four shortcuts (today, yesterday, this month, last month) are links; "today" for them comes from the server |
| `src/app/(office)/reports/tabs.ts` | Without `'use client'`, as chapter 25 learned |
| the seven `page.tsx` | Each is four lines: load, allowed?, frame, report. `items` keeps `by` in the address; `close` takes one day and the terminals' names |
| `src/app/(office)/reports/types.ts` | What chapter 9's reports answer, as far as the pages read them |

## 27.4 The seven reports

**One of them in full** (`src/app/(office)/reports/Reports.tsx`):

```tsx
export function PaymentsReport({ data: d }: { data: Payments }) {
  const { t } = useWords();
  const type = (method: string) => (hasWord(`type_${method}`) ? t(`type_${method}` as Word) : method);
  const table: Table = {
    id: 'payments', title: t('rPayments'),
    head: [t('rMethod'), t('methodType'), t('rCount'), t('rGross'), t('rFee'), t('rNetOfFee'), t('rRefunds'), t('rRefunded'), t('rFeeBack'), t('rExpected')],
    rows: d.rows.map((x) => [x.name, type(x.method), x.payments, M(x.gross), M(x.fee), M(x.net), x.refunds, M(x.refunded), M(x.feeReturned), M(x.expected)]),
    foot: d.rows.length ? ['', '', sum(d.rows, (x) => x.payments), M(d.totals.gross), M(d.totals.fee), M(d.totals.net), sum(d.rows, (x) => x.refunds), M(d.totals.refunded), M(d.totals.feeReturned), M(d.totals.expected)] : undefined,
  };
  const waiting = sum(d.rows, (x) => x.refundsPending);
  return (
    <>
      <div className="bar"><p className="muted grow">{t('rPaymentsIntro')}</p><ExportButton fileName={file('payments', d)} tables={[table]} /></div>
      {waiting ? <Notice id="refunds-pending" bad>{t('rRefundsPending', { n: waiting })}</Notice> : null}
      <ReportTable table={table} empty={t('rNothing')} />
    </>
  );
}
```

What to notice:

- The page makes one `Table` out of the backend's rows and hands it to both `ReportTable` and `ExportButton`. There is no second list of columns for the file.
- The foot row uses the backend's own totals where it sends them (`d.totals`), and adds up a column itself only for counts it sends row by row. No report prices, taxes or costs anything (CLAUDE.md, "Reports and anything that says today").
- "Should arrive" is the backend's `expected`: net of the fee, less refunds. The page explains the word; it does not recompute the figure.

**Written the same way**, in the same file:

| Report | What to notice |
| --- | --- |
| `OverviewReport` | Seven tiles and two tables. Profit is the backend's: net sales before VAT less the cost of the goods, with goods that came back to the shelf taking their cost back |
| `ItemsReport` | By item or by category, the best seller first (the backend's order). Sold and returned stand beside each other; they are not netted into one quantity |
| `VatReport` | By rate; then every invoice and void in the order of its number, so a gap can be seen, a void said in the note. 200 documents on the page, all of them in the files. The CSV for the VAT return is the backend's own file from chapter 9, fetched and handed over as it is |
| `AttentionReport` | Offline sales and flags of the days asked for; stock below zero (each a link to its ledger), refunds waiting for a provider and holes in the number sequences as they stand now. The page says which is which |
| `CloseReport` | Every shift opened on one day with what its drawer should hold and held. "1 shift still open: the day is not closed" |
| `StockReportView` | What moved, by kind, at cost; and what the shelf is worth now. The page warns that quantities of different units are added together in a row |

## 27.5 The lists as files, whole

**The function** (`src/app/(office)/products/ProductList.tsx`):

```tsx
  // The whole list as it is filtered, not the page of it on the screen (WS-021): a row a variant.
  const exported = async (): Promise<Table[]> => {
    const q = new URLSearchParams({ stock: 'true' });
    if (filter.search) q.set('search', filter.search);
    if (filter.categoryId) q.set('categoryId', filter.categoryId);
    if (filter.status) q.set('status', filter.status);
    const products = await allPages<Product>((path) => api('GET', path), `/products?${q}`);
    return [{
      id: 'products', title: t('products'), head: [t('colName'), t('nameBn'), t('colCategory'), t('fVariant'), t('colPrice'), t('cost'), t('colBarcode'), t('colStock'), t('unit'), t('colStatus')],
      rows: products.flatMap((p) => p.variants.map((v) => [p.name, p.nameBn, category.get(p.categoryId)?.name ?? '', v.name, { money: v.price }, v.cost === null ? null : { money: v.cost }, v.barcodes.map((b) => b.code).join(' '), { quantity: v.stock ?? 0 }, unit.get(p.unitId)?.symbol ?? '', t(p.status === 'on_sale' ? 'onSale' : 'offSale')])),
    }];
  };
```

What to notice:

- The file is the list as it is filtered (the search, the category, the status in the address), every page of it, fetched when the button is pressed. A row is a variant, because a price and a barcode are a variant's.
- The columns are close to the ones the import reads (chapter 23), but I did not try bringing an exported file back in through the import: "Left open".

**Written the same way**

| File | What to notice |
| --- | --- |
| `src/app/(office)/stock/StockList.tsx` | The stock list with quantity, average cost and value (WS-048), by the filter in the address |
| `src/app/(office)/stock/[variantId]/Ledger.tsx` | A variant's movements as the page was given them: the movement log |

## 27.6 A day of trading for the checks

**Why.** A report can only be checked against sales, and until now no check in a browser had any: the back office could not make one, and should not. The backend's own test of the reports has a small day of trading whose every figure can be worked out by hand. This file makes that same day for a browser check, through the API, as a terminal would have: priced by the shared engine, numbered by the terminal, one sale sent as made offline the day before.

**The file** (`e2e/trading.ts`):

```ts
import { fiscalYearOf, formatCreditNoteNo, formatInvoiceNo } from '@positive/documents';
import { buildPriceData, type Cart, type CartLine, priceCart, refundLine, refundTotals } from '@positive/pricing';
import { randomUUID } from 'node:crypto';
import { unique, type World } from './world';

// One small day of trading that can be worked out by hand: the very day the backend's own
// test of the reports uses (apps/backend/test/reports.e2e-spec.ts), made here through the API
// as a terminal would have made it. The report pages are then checked against these figures.
//
//   S1  2 soap + 1 book          380.00  cash       soap 40.00 (15% VAT inside, cost 30.00), book 300.00 (exempt, cost 200.00)
//   S2  5 soap                   200.00  card       the bank's fee is 2%: 4.00
//   S3  1 soap                    40.00  cash       made OFFLINE the day before, by an employee the backend does not know
//   R1  1 soap of S1 comes back   40.00  cash
//   V1  a number issued and not used ("Card declined")
//   S4  1 soap, 10% off           36.00  cash
// Before it: 100 soap in at 30.00 and 10 books in at 200.00. The shift (float 100.00) stays open.
export async function tradingDay(world: World) {
  const serialNo = unique('D3');
  const terminal = await world.call<{ code: string }>('POST', '/terminals', { serial: serialNo, name: 'Counter', deviceType: 'counter' });
  const pos = { serial: serialNo };
  const roles = await world.call<any[]>('GET', '/roles');
  const hire = async (name: string, pin: string, key: string) => {
    const e = await world.call<{ id: string }>('POST', '/employees', { name, pin, roleIds: [roles.find((r) => r.key === key).id] });
    return { id: e.id, as: { ...pos, employeeToken: (await world.call<{ employeeToken: string }>('POST', '/pin/check', { pin }, undefined, pos)).employeeToken } };
  };
  const manager = await hire('Manager', '1111', 'shop_manager');
  const cashier = await hire('Cashier', '2222', 'cashier');

  const exempt = (await world.call<any[]>('GET', '/vat-items')).find((v) => v.key === 'exempt').id;
  const toiletries = (await world.call<{ id: string }>('POST', '/categories', { name: 'Toiletries' })).id;
  const books = (await world.call<{ id: string }>('POST', '/categories', { name: 'Books', vatItemId: exempt })).id;
  const pc = (await world.units()).find((u) => u.symbol === 'pc')!.id;
  const make = async (name: string, categoryId: string, price: number) => (await world.call<any>('POST', '/products', { name, categoryId, unitId: pc, variants: [{ price, isDefault: true }] })).variants[0].id as string;
  const soap = await make('Soap', toiletries, 4000);
  const book = await make('Book', books, 30000);
  const card = (await world.call<{ id: string }>('POST', '/payment-methods', { type: 'card_manual', name: 'Card', feeRate: 200 })).id;
  const cash = (await world.call<any[]>('GET', '/payment-methods')).find((m) => m.type === 'cash').id as string;
  await world.call('PUT', `/stock-documents/${randomUUID()}`, { type: 'in', lines: [{ variantId: soap, quantity: 100_000, unitCost: 3000 }, { variantId: book, quantity: 10_000, unitCost: 20000 }] });

  const feed = await world.call<any>('GET', '/catalogue/changes?limit=5000', undefined, undefined, pos);
  const settings = Object.fromEntries((await world.call<any[]>('GET', '/settings')).map((s) => [s.key, s.value]));
  const data = buildPriceData(feed, { regime: settings['tax.regime'], pricesIncludeVat: settings['tax.prices_include_vat'] });
  const shiftId = randomUUID();
  await world.call('PUT', `/shifts/${shiftId}`, { employeeId: cashier.id, openedAt: new Date().toISOString(), openingFloat: 10000 }, undefined, cashier.as);

  let serial = 0;
  const sell = async (lines: Omit<CartLine, 'id'>[], pay: (total: number) => object[], over: Record<string, any> = {}) => {
    const { at, ...rest } = over;
    const cart: Cart = { at: at ?? new Date().toISOString(), lines: lines.map((l, i) => ({ id: `L${i + 1}`, ...l })) };
    const result = priceCart(cart, data);
    const body = { shiftId, employeeId: cashier.id, offline: false, priceRev: 0, cart, result, invoiceNo: formatInvoiceNo(world.shopCode, terminal.code, fiscalYearOf(new Date(cart.at)), ++serial), payments: pay(result.totals.total), ...rest };
    return world.call<any>('PUT', `/sales/${randomUUID()}`, body, undefined, body.offline ? pos : cashier.as);
  };
  const byCash = (t: number) => [{ methodId: cash, amount: t, tendered: t, change: 0 }];

  const S1 = await sell([{ variantId: soap, quantity: 2000 }, { variantId: book, quantity: 1000 }], byCash);
  await sell([{ variantId: soap, quantity: 5000 }], (t) => [{ methodId: card, amount: t, approvalCode: 'OK1234', last4: '4242' }]);
  const S3 = await sell([{ variantId: soap, quantity: 1000 }], byCash, { offline: true, at: new Date(Date.now() - 86_400_000).toISOString(), employeeId: randomUUID() });
  const amounts = refundLine(S1.lines[0], 0, 1000, true), t = refundTotals([amounts]);
  const fy = fiscalYearOf(new Date());
  const R1 = await world.call<any>('PUT', `/refunds/${randomUUID()}`, {
    saleId: S1.id, shiftId, employeeId: manager.id, refundedAt: new Date().toISOString(), reason: 'Wrong scent', creditNoteNo: formatCreditNoteNo(world.shopCode, terminal.code, fy, 1),
    lines: [{ lineId: 'L1', quantity: 1000, amounts }], totals: { amount: t.amount, base: t.base, sd: t.sd, vat: t.vat, total: t.total }, payments: [{ methodId: cash, amount: t.total }],
  }, undefined, manager.as);
  const voided = formatInvoiceNo(world.shopCode, terminal.code, fy, ++serial);
  await world.call('PUT', `/voids/${randomUUID()}`, { employeeId: manager.id, invoiceNo: voided, voidedAt: new Date().toISOString(), reason: 'Card declined' }, undefined, manager.as);
  const S4 = await sell([{ variantId: soap, quantity: 1000, discount: { type: 'percent', value: 10 } }], byCash);
  return { S1, S3, S4, R1, voided, soap, book, terminalCode: terminal.code };
}

// The shop's day (Dhaka) some days from today.
export const dhakaDay = (offset = 0) => new Date(Date.now() + offset * 86_400_000 + 6 * 3_600_000).toISOString().slice(0, 10);
```

What to notice:

- The cart is priced here with `priceCart` from `packages/pricing`, on the catalogue the feed sent: exactly what a terminal does. The backend checks the result and would refuse a wrong one.
- `World.call` learned one thing for this: `as`, the serial number of a terminal and the token of whoever typed a PIN there. Sales, shifts and refunds reach the backend that way and no other.
- The comment at the top is the whole day. Every figure the checks expect follows from those seven lines.

## 27.7 Checked in a browser

```bash
cd apps/web && pnpm typecheck && pnpm test:browser
```

The new checks (`e2e/8-reports.spec.ts`), as they printed on the MacBook Air in Google Chrome, in the full run with the 46 of chapters 23 to 26:

```text
  ✓  47 e2e/8-reports.spec.ts:30:1 › the overview: the figures of the days asked for, day by day; the days are in the address (1.3s)
  ✓  48 e2e/8-reports.spec.ts:83:1 › what sold, and how it was paid (1.0s)
  ✓  49 e2e/8-reports.spec.ts:113:1 › the VAT report: by rate, every invoice, void and credit note in the order of its number; the file for the return (798ms)
  ✓  50 e2e/8-reports.spec.ts:139:1 › what needs a look, the daily close, and stock (1.1s)
  ✓  51 e2e/8-reports.spec.ts:181:1 › Excel: a report as a file says what the screen said; the product list, the stock list and a movement log whole (4.2s)
  ✓  52 e2e/8-reports.spec.ts:227:1 › who may see reports; in Bangla and on a phone (2.0s)
  52 passed (3.3m)
```

**This is the testing I could do myself.** The owner asked for it. The figures in these checks were not read off the page and pasted back: I worked each out from the seven lines of the day (four sales for 656.00; VAT of 46.44 inside them; 5.21 of it going back with the soap; a profit of 134.77; cash of 516.00 expected in the drawer; a shelf worth 2,760.00) and wrote them down before the pages had run once. The five checks of figures passed on that first run. So the pages show what chapter 9 computes, and chapter 9 computes what a person with a pencil does. The files are checked the same way: downloaded by the browser, opened again by the check, and their cells compared with the same figures.

What a session cannot do stays in the table at the end: a real sale on a real terminal, then the report (row 27).

**One check failed on its first run, and the fault was in the check, in four places.** After pressing "Sign out" the check went to the sign-in page at once. Signing out goes there by itself; two navigations at the same moment, and the browser cut one off (`net::ERR_ABORTED`). Three earlier checks did the same and had passed by luck (chapters 24, 25 and 26). All four now wait for the sign-in page to arrive before they go on. Nothing about the pages changed.

**The whole run at the end**

```text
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
 Test Files  15 passed (15)
      Tests  280 passed (280)
== e2e 2
 Test Files  15 passed (15)
      Tests  280 passed (280)
== e2e 3
 Test Files  15 passed (15)
      Tests  280 passed (280)
== backend unit
      Tests  19 passed (19)
== browser
  52 passed (3.3m)
```

**What was looked at by eye.** Screenshots of the production build at 1280 and 390 pixels of all seven reports. One thing changed after looking: the invoices' column for the buyer's BIN was titled "BIN (13 digits)", the label of the field in the shop's details; it is "BIN".

**What was staged or not done.** The day of trading is made through the API by a script, not by a terminal. Chrome is driven by a script. A file was opened by the check's own reader, not by Excel or by a spreadsheet on a phone: hand test 28.

## Routes added

None, and none changed. Pages: `/reports` (overview), `/reports/items`, `/reports/payments`, `/reports/vat`, `/reports/attention`, `/reports/close`, `/reports/stock`. A button "Download as Excel" on each, on `/products`, `/stock` and `/stock/[variantId]`.

## Mistakes found while building

| What | How it showed | What was done |
| --- | --- | --- |
| Mine: four checks navigated at the same moment as "Sign out" does | The new check failed once: `net::ERR_ABORTED` | Step 27.7 |
| Mine: a word used that did not exist (`variant`) | Reading my patch against `words.ts` before running it | The existing one (`fVariant`) |
| Mine: guessed names for the words of the movement kinds | The same reading | The names chapter 24 gave them |
| Mine: a leftover variable and a line that did nothing in the frame | Reading the file once more before copying it | Taken out |

## Versions pinned in this chapter

| Package | Version | Why |
| --- | --- | --- |
| `write-excel-file` | 4.1.1 | Not new: moved from the checks' tools to the app's dependencies, at the version the rehearsal has used since chapter 23 |

## Alternatives rejected

| Instead of | I considered | Why not |
| --- | --- | --- |
| One description of a table for screen and file | Building the file from the page's HTML, or a second list of columns | Two descriptions drift apart; HTML holds amounts as formatted text, in Bangla numerals when the shop wants them |
| Amounts as numbers in the file | As text ("450.00") | A manager takes the file to add things up. Text does not add up |
| The file made in the browser | A route of the backend that answers a file | The backend would need a writer, a route per report and a second way to format; the browser already holds the rows |
| The CSV for the VAT return taken from the backend as it is | Rebuilt from the page's rows | That file is the document for the tax office and was specified and tested in chapter 9 |
| The days in the address | In the component's memory | A report could not be bookmarked or sent, and would forget its days on reload |
| Reports before receipts | Waiting for the owner's choice | He said go on; reports need nothing from him |

## Left open

- **Sales by staff and by device**, and **a dashboard with charts**: named in WS-130 to WS-138. The first needs two groupings in chapter 9's service; the second is a design question (which three figures does the owner open the back office for?).
- **A report of more than 5,000 invoices** shows the first 200 on the page and all the backend sends (5,000) in the Excel file; the CSV for the return has up to 100,000. A month of a busy shop can pass 5,000: the Excel file would then be short without saying so. To settle with chapter 28's invoice list.
- **A product list of 20,000 products** is fetched in 100 requests for its file. Not timed.
- **An exported product list brought back in through the import** was not tried. Its titles are the page's words ("Product", "In stock"), not all of them titles the import recognises.
- **The flags' reasons** ("employee_unknown") are shown as the backend stores them, not in words.
- From earlier chapters and still open: an owner's forgotten password; where pictures live; pack prices in a batch change; the Bangla; a real phone; a real shop's list.

## The prompt that builds this chapter

For a Claude session with a terminal on the Mac, the repository at tag `ch26`, Docker running and Google Chrome installed:

```text
Read HANDOFF.md, CLAUDE.md, docs/chapters/chapter-09 (the seven reports and what a day is),
chapter-23 to chapter-26 (the back office); the Product Requirements WS-130 to WS-143, WS-021,
WS-048. Read report.service.ts, reports.controller.ts, range.ts and test/reports.e2e-spec.ts
(its small day of trading), and apps/web/e2e/world.ts.

Build chapter 27: the reports on the screen and Excel export. One commit "ch27: reports in the
back office, and Excel", tagged, in the owner's name, not pushed. The backend is not changed.

apps/web. src/lib/export.ts: a Table (id, title, head, rows of cells, an optional foot) whose
cells are text, numbers, {money}, {quantity}, {rate}, {when} or {text, href}; fileCell (money
and quantities as numbers with a format, a moment in Dhaka's time); fileSheets; download (the
writer write-excel-file/browser imported when pressed; move it to dependencies); allPages.
src/ui/Report.tsx: ReportTable drawing a Table the shop's way, ExportButton (tables, or `more`
that fetches them), Tiles. Menu "Reports" for REPORTS_VIEW.
src/app/(office)/reports: load.ts (allowed?, the days from the address if shaped like days, the
backend's answer, VALIDATION said and not thrown), ReportFrame (tabs that keep the days, a
plain GET form of two dates, four shortcut links, the days in words), tabs.ts without 'use
client', types.ts, and Reports.tsx with the seven reports, each making its Tables once for
screen and file: overview (tiles, by day with a foot, by hour), items (by item or category in
the address), payments (gross, fee, net, refunds, "should arrive"), VAT (by rate, invoices and
voids in number order, credit notes, 200 on the page and all in the file, the backend's CSV
handed over as it is), attention, daily close (one day, shifts with terminal names, "n shifts
still open"), stock. No report computes anything but a foot row of counts.
Export buttons on the product list (every page of the filtered list, a row a variant), the
stock list and a variant's movements. Words in English and Bangla.

Checks. test/export.test.ts. e2e/trading.ts: the backend test's day of trading made through
the API as a terminal (World.call with `as`: serial and employee token; priceCart on the
feed). e2e/8-reports.spec.ts: work every expected figure out by hand from that day BEFORE
running; each report against them; days by form, shortcut and address; refused days; each
file downloaded and read back with read-excel-file; who may; Bangla at 390 pixels. After
"Sign out", wait for the sign-in page before navigating.

Finish as chapter 26 did; the chapter document with this prompt and the hand tests at its end.
```

## Hand tests waiting for the owner (all chapters so far)

Carried forward from chapter 26 and added to. By the owner's word of 2026-12-01 these are done together, in a chapter of their own, the last before the payment gateways; none is waited for before then. For rows 14 to 28: `docker compose up -d`, `cd apps/backend && pnpm db:migrate && pnpm dev`, and in a second terminal `cd apps/web && pnpm dev`; then http://localhost:3001, `owner@positive.test` / `owner-password`.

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

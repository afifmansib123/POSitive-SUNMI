# Chapter 28: Sales, returns, the A4 invoice and reconciliation in the back office

A till makes two kinds of document that someone looks up afterwards: a sale and a return. The backend has stored and served both since chapters 5 and 7, and has compared a method's payments with a provider's statement since chapter 6. This chapter gives each a page: the list of invoices, one sale with its lines, payments and credit notes, one return, the sale as an invoice on A4 paper, and reconciliation of one method on one day against the provider's file. The stock ledger and the VAT report now lead to the documents they name.

Tag `ch28`. No table, no migration, no new route. Four read routes answer more.

**How to read this chapter.** No device; Docker and Google Chrome.

```bash
git diff --stat ch27 ch28
git show ch28:apps/web/src/app/\(office\)/sales/Documents.tsx
```

Paths are inside `apps/web/` unless they start with another top folder.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| VAT invoice list, order list (WS-150, WS-151) | 28.1, 28.2 |
| A4 invoice, stage 1 (WS-152) | 28.4 |
| Reconciliation: POS collections against provider records, fetched by API or uploaded as the provider's file (WS-142) | 28.5 |
| A page for a sale and for a return, reached from the stock ledger (promised in chapter 24) and from the VAT report | 28.3 |
| Bangla and English, phone layout, menu by permission, for the new pages | 28.6 |

Not in this chapter, and why:

- **Reviewing a flagged sale from the back office** (the backend has `POST /sales/:id/review`). The sale page shows the flags and whether they were reviewed; the button to review belongs with a decision on who does it and what they must write: "Left open".
- **A4 prints of purchase orders and stock documents** (WS-152, stage 2), **retrying a refund stuck at a provider**: with purchasing and with the payment gateways.
- **A PDF file of the invoice.** The browser prints the page, and every browser can print to a PDF. No PDF library was added.

| Step | What it does | The file to understand |
| --- | --- | --- |
| 28.1 | A sale and a return for a person to read: names beside the ids | `apps/backend/src/v1/sales/sale/sale.service.ts`, `forReading` |
| 28.2 | The invoice list and the list of returns | `src/app/(office)/sales/Lists.tsx` |
| 28.3 | One sale, one return | `src/app/(office)/sales/Documents.tsx` |
| 28.4 | The invoice on A4 | `src/app/(office)/sales/Invoice.tsx` |
| 28.5 | Reconciliation | `src/app/(office)/reconcile/Reconcile.tsx` |
| 28.6 | Checked in a browser | `e2e/9-sales.spec.ts` |

---

## 28.1 A sale and a return for a person to read

**Why.** `GET /sales/:id` answered a sale as a terminal needs it back: ids. A page must say which terminal, who sold, and which credit notes were written against the sale; a return must say what came back, and a credit note has no names of its own, it points at lines of the sale.

**The method** (`apps/backend/src/v1/sales/sale/sale.service.ts`):

```ts
  // A sale for a person to read (the back office, chapter 28): with the terminal it was made on,
  // who sold it, and the credit notes written against it. A terminal that hands a sale over is
  // answered with `view` alone; these are names for a page, looked up when a page asks.
  private async forReading(sale: typeof sales.$inferSelect) {
    const [terminal] = await this.db.select({ code: terminals.code, name: terminals.name }).from(terminals).where(eq(terminals.id, sale.terminalId));
    const [employee] = sale.employeeId ? await this.db.select({ name: employees.name, staffNo: employees.staffNo }).from(employees).where(eq(employees.id, sale.employeeId)) : [];
    const creditNotes = await this.db
      .select({ id: refunds.id, creditNoteNo: refunds.creditNoteNo, refundedAt: refunds.refundedAt, total: refunds.total, reason: refunds.reason })
      .from(refunds).where(eq(refunds.saleId, sale.id)).orderBy(refunds.refundedAt);
    // an offline sale may name an employee the backend does not know: then there is no name
    return { ...(await this.view(sale)), terminalCode: terminal?.code ?? null, terminalName: terminal?.name ?? null, employeeName: employee?.name ?? null, staffNo: employee?.staffNo ?? null, creditNotes };
  }

  // What a terminal is answered when it hands a sale over: the sale as stored, and no more.
  // Handing over must stay as cheap as it was; the names above cost three more queries.
  private async stored(shopId: string, id: string) {
    const [sale] = await this.db.select().from(sales).where(and(eq(sales.id, id), eq(sales.shopId, shopId)));
    if (!sale) throw new AppError('NOT_FOUND');
    return this.view(sale);
  }

  async get(shopId: string, id: string) {
    const [sale] = await this.db.select().from(sales).where(and(eq(sales.id, id), eq(sales.shopId, shopId)));
    if (!sale) throw new AppError('NOT_FOUND');
    return this.forReading(sale);
  }
```

What to notice:

- `forReading` adds to `view` and replaces nothing: the stored sale is the same sale.
- An offline sale may name an employee the backend never knew (chapter 12). Then there is no name, and the page says "an employee the backend does not know" instead of leaving a blank.
- **A mistake of mine, caught by my own test.** I first put the names into `get`, and `get` is also what answers a terminal that hands a sale over. Every sale at every till would have cost three more queries for names no terminal reads. The test "what a terminal is answered ... carries none of this" failed; the two paths are separate now (`stored` for the terminal, `get` for a page), in the sale service and in the refund service.

**Written the same way**

| File | What to notice |
| --- | --- |
| the same file, `list` | Each sale of the list with its terminal's code, the cashier's name and the buyer's: two left joins, no query per row |
| `apps/backend/src/v1/sales/refund/refund.service.ts`, `get` and `list` | A return with each line named as the sale named it, its terminal and who took the goods back; the list with the invoice number of each return's sale |

**Check**

```bash
cd apps/backend && pnpm test:e2e test/reports.e2e-spec.ts
```

```text
 ✓ test/reports.e2e-spec.ts (18 tests) 727ms
 Test Files  1 passed (1)
      Tests  18 passed (18)
```

The six new tests stand at the end of the file of chapter 9's reports, because that file has the day of trading they read.

## 28.2 The invoice list and the list of returns

**The file** (`src/app/(office)/sales/Lists.tsx`):

```tsx
'use client';

import Link from 'next/link';
import { api } from '@/lib/api';
import { allPages, type Cell, type Table } from '@/lib/export';
import type { Paged } from '@/lib/types';
import { Notice } from '@/ui/bits';
import { ExportButton, ReportTable } from '@/ui/Report';
import { Tabs } from '@/ui/rows';
import { useWords } from '@/ui/Words';
import { SALES_TABS } from './tabs';
import type { RefundRow, SaleRow } from './types';

interface Filter { from: string; to: string; show: string; number: string; page: number }
const M = (money: number): Cell => ({ money });

// The invoice list. Its filters are a plain form and live in the address; the list itself is
// one page of what the backend holds, and the file is all of it.
export function SalesList({ list, filter, missing }: { list: Paged<SaleRow>; filter: Filter; missing: boolean }) {
  const { t } = useWords();
  const pages = Math.max(1, Math.ceil(list.total / list.pageSize));
  const query = (page: number) => {
    const q = new URLSearchParams();
    if (filter.from) q.set('from', filter.from);
    if (filter.to) q.set('to', filter.to);
    if (filter.show !== 'all') q.set('show', filter.show);
    if (page > 1) q.set('page', String(page));
    return q.toString();
  };
  const table = (rows: SaleRow[]): Table => ({
    id: 'sales', title: t('sInvoices'), head: [t('rNumber'), t('rWhen'), t('deviceCode'), t('sSoldBy'), t('rBuyer'), t('rTotal'), t('rVatCol'), t('sMarks')],
    rows: rows.map((s) => [{ text: s.invoiceNo, href: `/sales/${s.id}` }, { when: s.soldAt }, s.terminalCode, s.employeeName, s.buyerName, M(s.total), M(s.vat),
      [s.offline ? t('sOffline') : '', s.flagged ? `${t(s.reviewedAt ? 'sReviewed' : 'sFlagged')}: ${s.flags.map((f) => f.code).join(', ')}` : ''].filter(Boolean).join('; ')]),
  });
  // every sale the filter matches, in the backend's pages of a hundred
  const exported = async () => {
    const q = new URLSearchParams();
    if (filter.from) q.set('from', `${filter.from}T00:00:00+06:00`);
    if (filter.to) q.set('to', new Date(Date.parse(`${filter.to}T00:00:00+06:00`) + 86_400_000).toISOString());
    if (filter.show === 'flagged') q.set('flagged', 'open');
    if (filter.show === 'offline') q.set('offline', 'true');
    return [table(await allPages<SaleRow>((path) => api('GET', path), `/sales?${q}`, 100))];
  };
  return (
    <>
      <Tabs tabs={SALES_TABS} here="sales" />
      <div className="bar">
        <form action="/sales" method="get" className="filters" data-testid="sales-filter">
          <input type="date" name="from" data-testid="from" defaultValue={filter.from} aria-label={t('rFrom')} />
          <input type="date" name="to" data-testid="to" defaultValue={filter.to} aria-label={t('rTo')} />
          <select name="show" data-testid="show-which" defaultValue={filter.show} aria-label={t('sWhich')}>
            <option value="all">{t('sAll')}</option>
            <option value="flagged">{t('sOnlyFlagged')}</option>
            <option value="offline">{t('sOnlyOffline')}</option>
          </select>
          <button type="submit" data-testid="show">{t('rShow')}</button>
        </form>
        <form action="/sales" method="get" className="filters" data-testid="number-search">
          <input name="number" data-testid="number" defaultValue={filter.number} placeholder={t('sNumber')} aria-label={t('sNumber')} />
          <button type="submit" data-testid="find-number">{t('find')}</button>
        </form>
        {list.total ? <ExportButton fileName="invoices.xlsx" more={exported} /> : null}
      </div>
      {missing ? <Notice id="no-such-number" bad>{t('sNoSuchNumber', { number: filter.number })}</Notice> : null}
      <ReportTable table={table(list.items)} empty={t('sNoSales')} />
      <div className="bar pager">
        <span data-testid="count">{t('sCount', { n: list.total })}</span>
        <span className="grow" />
        {filter.page > 1 ? <Link data-testid="previous" href={`/sales?${query(filter.page - 1)}`}>{t('previous')}</Link> : null}
        <span data-testid="page">{t('pageOf', { page: filter.page, pages })}</span>
        {filter.page < pages ? <Link data-testid="next" href={`/sales?${query(filter.page + 1)}`}>{t('next')}</Link> : null}
      </div>
    </>
  );
}

export function ReturnsList({ list, page }: { list: Paged<RefundRow>; page: number }) {
  const { t } = useWords();
  const pages = Math.max(1, Math.ceil(list.total / list.pageSize));
  const table: Table = {
    id: 'returns', title: t('sReturns'), head: [t('rNumber'), t('rWhen'), t('deviceCode'), t('rAgainst'), t('rTotal'), t('rVatCol'), t('rReason')],
    rows: list.items.map((r) => [{ text: r.creditNoteNo, href: `/sales/returns/${r.id}` }, { when: r.refundedAt }, r.terminalCode, { text: r.invoiceNo ?? '', href: `/sales/${r.saleId}` }, M(r.total), M(r.vat), r.reason]),
  };
  return (
    <>
      <Tabs tabs={SALES_TABS} here="returns" />
      <ReportTable table={table} empty={t('sNoReturns')} />
      <div className="bar pager">
        <span data-testid="count">{t('sReturnCount', { n: list.total })}</span>
        <span className="grow" />
        {page > 1 ? <Link data-testid="previous" href={`/sales/returns?page=${page - 1}`}>{t('previous')}</Link> : null}
        <span data-testid="page">{t('pageOf', { page, pages })}</span>
        {page < pages ? <Link data-testid="next" href={`/sales/returns?page=${page + 1}`}>{t('next')}</Link> : null}
      </div>
    </>
  );
}
```

What to notice:

- The list is a `Table` of chapter 27: drawn by `ReportTable`, written to a file by `ExportButton`, with every sale the filter matches (`allPages`, which learned to ask for pages of the size a list allows: this one allows 100).
- Two plain forms: the days and what to show; and the number. A number that is found never shows a list: the server page sends the person straight to that sale (`sales/page.tsx`).
- The days are calendar days in Dhaka, turned into the two moments the backend's list takes, in one place on the server (`salesQuery`) and once more for the file.

**Settled from chapter 27's "Left open":** the VAT report's Excel file stops at the 5,000 documents the backend's report answers. It now says so on the page when that limit is reached, and names the two files that hold everything: the CSV for the return, and this list's own file.

## 28.3 One sale, one return

**The file** (`src/app/(office)/sales/Documents.tsx`):

```tsx
'use client';

import Link from 'next/link';
import type { Cell, Table } from '@/lib/export';
import { hasWord, type Word } from '@/lib/words';
import { Notice } from '@/ui/bits';
import { ExportButton, ReportTable, Tiles } from '@/ui/Report';
import { useWords } from '@/ui/Words';
import type { Refund, Sale } from './types';

// One sale and one return, read. Every figure is the stored one: a sale is never priced again,
// and what came back is the sum of its credit notes (chapters 5 and 7). Nothing here can change
// either document.

const M = (money: number): Cell => ({ money });
const Q = (quantity: number): Cell => ({ quantity });
const named = (name: string | null, variantName: string | null) => `${name ?? '?'}${variantName ? ` · ${variantName}` : ''}`;

export function SaleView({ sale: s }: { sale: Sale }) {
  const { t, money, when, name, rate } = useWords();
  const type = (method: string) => (hasWord(`type_${method}`) ? t(`type_${method}` as Word) : method);
  const lines: Table = {
    id: 'lines', title: t('sLines'), head: [t('colName'), t('rQuantity'), t('colPrice'), t('rGross'), t('rDiscount'), t('rValue'), t('rRate'), t('rVatCol'), t('rTotal'), t('rCameBack')],
    rows: s.lines.map((l) => [named(name(l.name, l.nameBn), l.variantName), Q(l.quantity), M(l.price), M(l.gross), M(l.promotionDiscount + l.manualDiscount + l.orderDiscount), M(l.base), l.exempt ? t('exempt') : rate(l.vatRate), M(l.vat), M(l.total), Q(l.returned)]),
    foot: ['', null, null, M(s.gross), M(s.promotionDiscount + s.manualDiscount + s.orderPromotionDiscount + s.orderManualDiscount), M(s.base), null, M(s.vat), M(s.total), null],
  };
  const payments: Table = {
    id: 'payments', title: t('rPayments'), head: [t('rMethod'), t('methodType'), t('rAmount'), t('sTendered'), t('sChange'), t('sRounding'), t('sReference')],
    rows: s.payments.map((p) => [p.methodName, type(p.method), M(p.amount), p.tendered === null ? null : M(p.tendered), p.change === null ? null : M(p.change), M(p.rounding), [p.reference, p.approvalCode, p.last4 ? `···· ${p.last4}` : null].filter(Boolean).join(' · ')]),
  };
  const back: Table = {
    id: 'credit-notes', title: t('rCreditNotes'), head: [t('rNumber'), t('rWhen'), t('rTotal'), t('rReason')],
    rows: s.creditNotes.map((c) => [{ text: c.creditNoteNo, href: `/sales/returns/${c.id}` }, { when: c.refundedAt }, M(c.total), c.reason]),
  };
  return (
    <>
      <div className="bar">
        <Link href="/sales" data-testid="back">{t('sBack')}</Link>
        <span className="grow" />
        <Link className="button" data-testid="to-invoice" href={`/sales/${s.id}/invoice`}>{t('sA4')}</Link>
        <ExportButton fileName={`${s.invoiceNo}.xlsx`} tables={[lines, payments, back]} />
      </div>
      <section className="card">
        <h2 data-testid="sale-number">{s.invoiceNo}</h2>
        <div className="grid">
          <div className="field"><span>{t('rWhen')}</span><output data-testid="sale-when">{when(s.soldAt)}</output></div>
          <div className="field"><span>{t('deviceCode')}</span><output data-testid="sale-terminal">{s.terminalCode ?? ''}{s.terminalName ? ` · ${s.terminalName}` : ''}</output></div>
          <div className="field"><span>{t('sSoldBy')}</span><output data-testid="sale-by">{s.employeeName ? `${s.employeeName}${s.staffNo ? ` (${s.staffNo})` : ''}` : t('sUnknownEmployee')}</output></div>
          {s.buyerName || s.buyerBin ? <div className="field"><span>{t('rBuyer')}</span><output data-testid="sale-buyer">{s.buyerName ?? ''}{s.buyerBin ? ` · ${t('rBin')} ${s.buyerBin}` : ''}</output></div> : null}
        </div>
        {s.offline ? <Notice id="sale-offline" bad={false}>{t('sOfflineNote')}</Notice> : null}
        {s.flagged ? <Notice id="sale-flags" bad={!s.reviewedAt}>{t(s.reviewedAt ? 'sReviewed' : 'sFlagged')}: {s.flags.map((f) => f.code).join(', ')}{s.reviewNote ? ` (${s.reviewNote})` : ''}</Notice> : null}
      </section>
      <Tiles tiles={[
        { id: 'total', label: t('rTotal'), value: money(s.total) },
        { id: 'vat', label: t('rVatCol'), value: money(s.vat), note: t('sBeforeVat', { base: money(s.base) }) },
        { id: 'refunded', label: t('rRefunded'), value: money(s.refunded), note: s.creditNotes.length ? t('sCreditNotesN', { n: s.creditNotes.length }) : undefined },
      ]} />
      <ReportTable table={lines} />
      <ReportTable table={payments} empty={t('rNothing')} />
      {s.creditNotes.length ? <ReportTable table={back} /> : null}
    </>
  );
}

const STOCK: Record<string, Word> = { restock: 'sRestock', loss: 'sWrittenOff', none: 'sNoStock' };
const STATUS: Record<string, Word> = { done: 'sPaidBack', pending: 'sPending', failed: 'sFailed' };

export function ReturnView({ refund: r }: { refund: Refund }) {
  const { t, money, when, name } = useWords();
  const type = (method: string) => (hasWord(`type_${method}`) ? t(`type_${method}` as Word) : method);
  const lines: Table = {
    id: 'lines', title: t('sCameBack'), head: [t('colName'), t('rQuantity'), t('sGoods'), t('rVatCol'), t('rTotal')],
    rows: r.lines.map((l) => [named(l.name === null ? null : name(l.name, l.nameBn), l.variantName), Q(l.quantity), STOCK[l.stock] ? t(STOCK[l.stock]!) : l.stock, M(l.vat), M(l.total)]),
    foot: ['', null, null, M(r.vat), M(r.total)],
  };
  const payments: Table = {
    id: 'payments', title: t('sMoneyBack'), head: [t('rMethod'), t('methodType'), t('rAmount'), t('sRounding'), t('sReference'), t('status')],
    rows: r.payments.map((p) => [p.methodName, type(p.method), M(p.amount), M(p.rounding), p.reference, STATUS[p.status] ? t(STATUS[p.status]!) : p.status]),
  };
  return (
    <>
      <div className="bar">
        <Link href="/sales/returns" data-testid="back">{t('sBackReturns')}</Link>
        <span className="grow" />
        <ExportButton fileName={`${r.creditNoteNo}.xlsx`} tables={[lines, payments]} />
      </div>
      <section className="card">
        <h2 data-testid="return-number">{r.creditNoteNo}</h2>
        <div className="grid">
          <div className="field"><span>{t('rWhen')}</span><output>{when(r.refundedAt)}</output></div>
          <div className="field"><span>{t('rAgainst')}</span><output><Link href={`/sales/${r.saleId}`} data-testid="return-sale">{r.invoiceNo}</Link></output></div>
          <div className="field"><span>{t('deviceCode')}</span><output>{r.terminalCode ?? ''}{r.terminalName ? ` · ${r.terminalName}` : ''}</output></div>
          <div className="field"><span>{t('sTakenBackBy')}</span><output data-testid="return-by">{r.employeeName ?? t('sUnknownEmployee')}</output></div>
          <div className="field long"><span>{t('rReason')}</span><output data-testid="return-reason">{r.reason ?? ''}</output></div>
        </div>
        {r.flagged ? <Notice id="return-flags" bad>{t('sFlagged')}: {r.flags.map((f) => f.code).join(', ')}</Notice> : null}
      </section>
      <Tiles tiles={[{ id: 'total', label: t('rRefunded'), value: money(r.total) }, { id: 'vat', label: t('rVatCol'), value: money(r.vat), note: t('sBeforeVat', { base: money(r.base) }) }]} />
      <ReportTable table={lines} />
      <ReportTable table={payments} empty={t('rNothing')} />
    </>
  );
}
```

What to notice:

- Every figure is the stored one. The foot of the lines is the sale's own totals; the one sum is the discount column's foot, which adds the four kinds of discount the sale stores apart.
- "Came back" is a column of the sale's lines and a table of its credit notes, each a link to its return; the return links back. The sale itself is never changed by a return (chapter 7), and the page shows both truths side by side.
- Nothing on either page can change anything. They have no button but the file and the invoice.

**Written around it**

| File | What to notice |
| --- | --- |
| `src/app/(office)/sales/found.ts` | An id that names nothing, or is no id at all, is the 404 page |
| `src/app/(office)/stock/[variantId]/Ledger.tsx` | A movement made by a sale or a return now links to it, as chapter 24 said it would |
| `src/app/(office)/reports/Reports.tsx` | An invoice number in the VAT report is a link to its sale. A voided number is no sale and no link |

## 28.4 The invoice on A4

**The file** (`src/app/(office)/sales/Invoice.tsx`):

```tsx
'use client';

import Link from 'next/link';
import type { Shop } from '@/lib/types';
import { Button } from '@/ui/bits';
import { useWords } from '@/ui/Words';
import type { Sale } from './types';

// A sale as an invoice on A4 paper (WS-152): who sold, to whom, what, with the VAT of each line,
// as the sale stored it. The browser prints it; print styles (globals.css) take the menu and
// the buttons away and set the sheet. Whatever language the page is read in, the invoice
// carries both names of the shop when it has two, as the receipt does.
export function Invoice({ sale: s, shop }: { sale: Sale; shop: Shop }) {
  const { t, money, quantity, rate, when, name } = useWords();
  return (
    <>
      <div className="bar no-print">
        <Link href={`/sales/${s.id}`} data-testid="back">{t('sBackToSale')}</Link>
        <span className="grow" />
        <Button id="print" kind="main" onClick={() => window.print()}>{t('sPrint')}</Button>
      </div>
      <article className="sheet" data-testid="invoice">
        <header>
          <div>
            <h1 data-testid="invoice-shop">{shop.name}</h1>
            {shop.nameBn ? <p>{shop.nameBn}</p> : null}
            {shop.address ? <p>{shop.address}</p> : null}
            {shop.phone ? <p>{t('phone')}: {shop.phone}</p> : null}
            <p data-testid="invoice-bin">{t('rBin')}: {shop.bin ?? t('sNoBin')}</p>
          </div>
          <div className="right">
            <h2>{t('sVatInvoice')}</h2>
            <p data-testid="invoice-number"><strong>{s.invoiceNo}</strong></p>
            <p>{when(s.soldAt)}</p>
          </div>
        </header>
        <section className="buyer" data-testid="invoice-buyer">
          <strong>{t('rBuyer')}</strong>
          <p>{s.buyerName ?? t('sWalkIn')}</p>
          {s.buyerBin ? <p>{t('rBin')}: {s.buyerBin}</p> : null}
        </section>
        <table>
          <thead>
            <tr><th>#</th><th>{t('sDescription')}</th><th className="num">{t('rQuantity')}</th><th className="num">{t('colPrice')}</th><th className="num">{t('rValue')}</th><th className="num">{t('rSd')}</th><th className="num">{t('rRate')}</th><th className="num">{t('rVatCol')}</th><th className="num">{t('rTotal')}</th></tr>
          </thead>
          <tbody>
            {s.lines.map((l) => (
              <tr key={l.id} data-testid="invoice-line">
                <td>{l.lineNo}</td><td>{name(l.name, l.nameBn)}{l.variantName ? ` · ${l.variantName}` : ''}</td><td className="num">{quantity(l.quantity)}</td><td className="num">{money(l.price)}</td>
                <td className="num">{money(l.base)}</td><td className="num">{money(l.sd)}</td><td className="num">{l.exempt ? t('exempt') : rate(l.vatRate)}</td><td className="num">{money(l.vat)}</td><td className="num">{money(l.total)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr data-testid="invoice-totals"><td colSpan={4}>{t('rTotal')}</td><td className="num">{money(s.base)}</td><td className="num">{money(s.sd)}</td><td /><td className="num">{money(s.vat)}</td><td className="num">৳ {money(s.total)}</td></tr>
          </tfoot>
        </table>
        <section className="paid" data-testid="invoice-paid">
          <strong>{t('sPaidBy')}</strong>
          {s.payments.map((p) => <p key={p.id}>{p.methodName}: {money(p.amount)}{p.rounding ? ` (${t('sRounding')} ${money(Math.abs(p.rounding))})` : ''}</p>)}
        </section>
        {s.refunded ? <p className="muted" data-testid="invoice-refunded">{t('sRefundedNote', { amount: money(s.refunded) })}</p> : null}
        <footer>{t('sInvoiceFoot', { terminal: s.terminalCode ?? '' })}</footer>
      </article>
    </>
  );
}
```

What to notice:

- It is a page, printed by the browser. The print styles in `globals.css` (`@media print`) take the menu and the buttons away, set the paper to A4 and let the sheet fill it. The check switches the browser to print and looks: the menu is gone, the invoice is there.
- Value, duty, rate, VAT and total of each line are the sale's stored columns. Nothing is worked out for paper.
- A buyer is named when the sale has one (chapter 21 asks for name and BIN above BDT 25,000); otherwise "Walk-in customer".
- If part of the sale was refunded since, the invoice says so in one line. It does not change the figures: the invoice is the document of the sale, the credit note the document of the return.
- The title is "VAT invoice". It does not claim a form number of the tax office: which form the pilot shop must issue, and whether this layout satisfies it, is a question for the owner's accountant ("Left open").

## 28.5 Reconciliation

**The file** (`src/app/(office)/reconcile/Reconcile.tsx`):

```tsx
'use client';

import { useState } from 'react';
import { api, ApiError, explain } from '@/lib/api';
import type { Cell, Table } from '@/lib/export';
import type { PaymentMethod } from '@/lib/types';
import type { Word } from '@/lib/words';
import { Button, Notice, Pick, useReady } from '@/ui/bits';
import { ExportButton, ReportTable, Tiles } from '@/ui/Report';
import { useWords } from '@/ui/Words';
import type { Reconciliation } from '../sales/types';

// Reconciliation (WS-142, PAY-08): one method, one day. The provider's statement is a CSV file
// with the columns "reference" and "amount" (and "fee"); the page reads it as text and sends
// the text. What an amount in it is, and what matches what, is decided by the backend
// (chapter 6). A method with a provider behind it can be compared without a file: the backend
// fetches the records itself. Running a day again replaces what was stored for it.

const M = (money: number): Cell => ({ money });
const KIND: Record<string, Word> = { not_at_provider: 'dNotAtProvider', not_at_pos: 'dNotAtPos', amount_differs: 'dAmount', fee_differs: 'dFee', duplicate: 'dDuplicate', paid_without_sale: 'dNoSale' };
const PROVIDER = ['qr_dynamic', 'card_integrated'];

export function Reconcile(props: { methods: PaymentMethod[]; past: Reconciliation[]; today: string }) {
  const { t, lang, money } = useWords();
  const ready = useReady();
  const [methodId, setMethodId] = useState(props.methods[0]?.id ?? '');
  const [day, setDay] = useState(props.today);
  const [file, setFile] = useState<File | null>(null);
  const [past, setPast] = useState(props.past);
  const [shown, setShown] = useState<Reconciliation | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const method = props.methods.find((m) => m.id === methodId);
  const byProvider = method ? PROVIDER.includes(method.type) : false;
  const methodName = (id: string) => props.methods.find((m) => m.id === id)?.name ?? '';

  const run = async (withFile: boolean) => {
    setSaid(null);
    setShown(null);
    if (withFile && !file) return setSaid(t('cNeedFile'));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return setSaid(t('needMoment'));
    setBusy(true);
    try {
      const result = await api<Reconciliation>('POST', '/reconciliations', { methodId, day, ...(withFile ? { csv: await file!.text() } : {}) });
      setShown(result);
      setPast(await api<Reconciliation[]>('GET', '/reconciliations'));
    } catch (e) {
      // the backend says which line of the file it could not read
      const where = e instanceof ApiError && e.key === 'STATEMENT_INVALID' && e.details && typeof e.details === 'object' && 'line' in e.details ? ` ${t('cLine', { line: String(e.details.line), message: String((e.details as { message?: string }).message ?? '') })}` : '';
      setSaid(`${explain(e, lang)}${where}`);
    }
    setBusy(false);
  };

  const differences = (r: Reconciliation): Table => ({
    id: 'differences', title: t('cDifferences'), head: [t('cWhat'), t('sReference'), t('rInvoices'), t('cAtPos'), t('cAtProvider')],
    rows: r.differences.map((d) => [KIND[d.type] ? t(KIND[d.type]!) : d.type, d.reference, d.invoiceNo ? { text: d.invoiceNo, href: `/sales?number=${encodeURIComponent(d.invoiceNo)}` } : null, d.pos === undefined ? null : M(d.pos), d.provider === undefined ? null : M(d.provider)]),
  });
  const earlier: Table = {
    id: 'past', title: t('cPast'), head: [t('rDay'), t('rMethod'), t('cSource'), t('cPosPayments'), t('cProviderRecords'), t('cMatched'), t('cDifferences')],
    rows: past.map((r) => [r.day, methodName(r.methodId), t(r.source === 'file' ? 'cFromFile' : 'cFromProvider'), r.posPayments, r.providerRecords, r.matched, r.differences.length]),
  };

  if (props.methods.length === 0) return <Notice id="no-methods" bad={false}>{t('cNoMethods')}</Notice>;
  return (
    <>
      <section className="card">
        <h2>{t('reconcile')}</h2>
        <p className="muted">{t('cIntro')}</p>
        <div className="grid">
          <Pick id="reconcile-method" label={t('rMethod')} value={methodId} onChange={(v) => { setMethodId(v); setShown(null); setSaid(null); }} options={props.methods.map((m) => ({ value: m.id, label: m.name }))} disabled={busy} />
          <label className="field"><span>{t('rDay')}</span><input type="date" data-testid="reconcile-day" value={day} disabled={busy || !ready} data-waking={!ready || undefined} onChange={(e) => setDay(e.target.value)} /></label>
          <label className="field long"><span>{t('cFile')}</span><input type="file" accept=".csv,text/csv" data-testid="reconcile-file" disabled={busy || !ready} onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
          <div className="field actions">
            <Button id="reconcile-run" kind="main" disabled={busy} onClick={() => void run(true)}>{t('cCompare')}</Button>
            {byProvider ? <Button id="reconcile-fetch" disabled={busy} onClick={() => void run(false)}>{t('cAskProvider')}</Button> : null}
          </div>
        </div>
      </section>
      {said ? <Notice id="reconcile-said" bad>{said}</Notice> : null}
      {shown ? (
        <>
          <div className="bar"><strong className="grow" data-testid="result-title">{t('cResult', { method: methodName(shown.methodId), day: shown.day })}</strong><ExportButton fileName={`reconciliation-${shown.day}.xlsx`} tables={[differences(shown)]} /></div>
          {shown.differences.length === 0 ? <Notice id="all-matched" bad={false}>{t('cAllMatched')}</Notice> : <Notice id="some-differ" bad>{t('cSomeDiffer', { n: shown.differences.length })}</Notice>}
          <Tiles tiles={[
            { id: 'matched', label: t('cMatched'), value: String(shown.matched), note: t('cOfBoth', { pos: shown.posPayments, provider: shown.providerRecords }) },
            { id: 'pos', label: t('cAtPos'), value: money(shown.posGross) },
            { id: 'provider', label: t('cAtProvider'), value: money(shown.providerGross) },
            { id: 'fee', label: t('rFee'), value: money(shown.actualFee), note: t('cFeeExpected', { fee: money(shown.expectedFee) }) },
          ]} />
          <ReportTable table={differences(shown)} empty={t('cNoDifferences')} />
        </>
      ) : null}
      <ReportTable table={earlier} empty={t('cNoPast')} />
      {past.length ? (
        <div className="bar" data-testid="open-past">
          {past.slice(0, 20).map((r) => <Button key={r.id} id={`open-${r.day}-${methodName(r.methodId)}`} kind="quiet" disabled={busy} onClick={() => { setSaid(null); setShown(r); }}>{r.day} · {methodName(r.methodId)}</Button>)}
        </div>
      ) : null}
    </>
  );
}
```

What to notice:

- The page reads the chosen file as text and sends the text. It parses nothing: what an amount is ("1,250.00" yes, "200,00" no) is decided by the backend's reader, the one chapter 23 repaired, and when it refuses a file the page shows the line and the reason it gives.
- Cash is not offered: it is counted at shift close (chapter 5). A method keyed by hand has only "Compare with the file"; one with a provider behind it also has "Ask the provider".
- A difference that names an invoice links to its sale.
- Comparing a day again replaces what was stored for that method and day (chapter 6); the list of days shows one line per method and day, and any of them can be opened again.

## 28.6 Checked in a browser

```bash
cd apps/web && pnpm typecheck && pnpm test:browser
```

The new checks (`e2e/9-sales.spec.ts`), as they printed on the MacBook Air in Google Chrome, in the full run with the 52 of chapters 23 to 27:

```text
  ✓  53 e2e/9-sales.spec.ts:21:1 › the invoice list: by day, by mark, by number; and as a file (1.5s)
  ✓  54 e2e/9-sales.spec.ts:66:1 › one sale and its return: the lines as sold, the payments, what came back; reached from the stock ledger and the VAT report (2.0s)
  ✓  55 e2e/9-sales.spec.ts:132:1 › the invoice on A4: the shop, the buyer, each line with its VAT; on paper without the menu (889ms)
  ✓  56 e2e/9-sales.spec.ts:164:1 › reconciliation: a statement that matches, one that does not, one that cannot be read; who may (1.7s)
  ✓  57 e2e/9-sales.spec.ts:232:1 › sales, the invoice and reconciliation in Bangla, and on a phone (1.1s)
  57 passed (3.4m)
```

They use the day of trading of chapter 27 (`e2e/trading.ts`), and again every expected figure was written down from that day before the pages had run: the value of two soaps without their VAT (69.57), the VAT of the returned one (5.21), what the bank's statement must say for the one card payment (200.00, a fee of 4.00). What a statement with a wrong amount and a stranger's payment would give was written down the same way (matched 0 of 1 and 2; two differences) and came out so.

**One check failed on its first run, and the fault was in the check.** It clicked a link in the list and read the tables of the next page in the same breath; it read the page it was leaving and found no row. It now waits to see the sale's number before it reads. The same rule a third time (chapter 24: the language; chapter 27: signing out): after a click that leads somewhere, see that you have arrived.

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
      Tests  286 passed (286)
== e2e 2
 Test Files  15 passed (15)
      Tests  286 passed (286)
== e2e 3
 Test Files  15 passed (15)
      Tests  286 passed (286)
== backend unit
      Tests  19 passed (19)
== browser
  57 passed (3.4m)
```

**What was looked at by eye.** Screenshots of the production build: the list, a sale, the invoice on the screen and as the browser would print it, a reconciliation with differences; the invoice at 390 pixels.

**What was staged or not done.** The sales are made through the API by a script. The statement files are three lines typed for the checks, not a bank's. Nothing was printed on paper: the check sees what the browser would print, not what a printer does with it. Hand tests 29 and 30.

## Routes added

None. Changed:

| Route | What changed |
| --- | --- |
| `GET /v1/sales/:id`, `GET /v1/sales/by-invoice/:invoiceNo` | with `terminalCode`, `terminalName`, `employeeName`, `staffNo`, `creditNotes` |
| `GET /v1/sales` | each sale with `terminalCode`, `employeeName`, `buyerName` |
| `GET /v1/refunds/:id` | each line with `name`, `nameBn`, `variantName`; `terminalCode`, `terminalName`, `employeeName` |
| `GET /v1/refunds` | each return with `invoiceNo` and `terminalCode` |
| `PUT /v1/sales/:id`, `PUT /v1/refunds/:id` | unchanged, and a test now says so |

Pages: `/sales`, `/sales/[id]`, `/sales/[id]/invoice`, `/sales/returns`, `/sales/returns/[id]`, `/reconcile`.

## Mistakes found while building

| What | How it showed | What was done |
| --- | --- | --- |
| Mine: the names for a page were added to what every terminal is answered | My own new test | Step 28.1 |
| Mine: a foot row that worked the discount out as gross less total | Reading the file before copying it: a page does not compute | The sum of the stored discounts |
| Mine: two assertions of the new backend tests wrong (the terminal's answer already carried its terminal's code; the file's later tests sell more) | The first run | Corrected to what is true, with the reason beside it |
| Mine: the checks used a sale the day of trading did not hand back | Reading the check against `trading.ts` before running | `tradingDay` returns it |
| Mine: a check read the next page before arriving | The first run, once | Step 28.6 |

## Versions pinned in this chapter

None.

## Alternatives rejected

| Instead of | I considered | Why not |
| --- | --- | --- |
| Names looked up when a page asks | Storing the terminal's code and the cashier's name on the sale | A stored sale is never updated, and the names can be read; a rename of a terminal should show |
| A page printed by the browser | A PDF made by a library, on the backend or in the page | A dependency, a second layout to keep, and Bangla fonts to embed, for what "Print" and "Save as PDF" already do |
| The statement sent as text | Parsed in the page | The reader of amounts exists once, in the backend, with its tests |
| The sale page read-only | A "review" button now | Who may review, and what they must write, is not decided |
| Links from the VAT report by number | By id | The report answers numbers; `/sales?number=` finds the sale and is also what a person types |

## Left open

- **Which form is the pilot shop's VAT invoice?** The A4 page carries what the requirements name (seller, BIN, buyer, lines with VAT) under the title "VAT invoice". The owner's accountant should look at one printed page before a customer is given it.
- **Reviewing a flagged sale or return** from the back office.
- **A real statement of a real provider.** Its columns will not be called "reference" and "amount"; the backend's reader needs them so. Either the file is edited by hand, or the reconciliation page learns to match columns as the import does. To decide when a provider is known.
- **Sales by staff and by device** (chapter 27): the invoice list now shows both beside each sale and its file can be pivoted in a spreadsheet; a report by either is still not built.
- From earlier chapters and still open: an owner's forgotten password; where pictures live; pack prices in a batch change; a dashboard; the Bangla; a real phone; a real shop's list.

## The prompt that builds this chapter

For a Claude session with a terminal on the Mac, the repository at tag `ch27`, Docker running and Google Chrome installed:

```text
Read HANDOFF.md, CLAUDE.md, docs/chapters/chapter-05 (sales), chapter-06 (reconciliation and
the statement reader), chapter-07 (refunds), chapter-27 (a page made of Tables, the day of
trading in e2e/trading.ts); the Product Requirements WS-142, WS-150 to WS-152. Read
sale.service.ts (view, get, list, and where a handed-over sale is answered), refund.service.ts,
reconciliation.service.ts and statement.ts.

Build chapter 28. One commit "ch28: sales, returns, the A4 invoice and reconciliation in the
back office", tagged, in the owner's name, not pushed.

Backend, with tests added at the end of test/reports.e2e-spec.ts. GET /sales/:id and
/sales/by-invoice/:no: also terminalCode, terminalName, employeeName, staffNo (null for an
employee the backend does not know) and creditNotes. GET /sales: terminalCode, employeeName,
buyerName per row, by joins. GET /refunds/:id: lines named as the sale named them, terminal,
who took the goods back. GET /refunds: invoiceNo, terminalCode. What a terminal is answered
when it hands a sale or a refund over must NOT change or cost more: keep that path apart and
test it.

apps/web, with the Table, ReportTable, ExportButton and Tiles of chapter 27. Menu "Sales" for
everyone, "Reconcile" for RECONCILE. /sales (days, which, a number that leads straight to its
sale or is said not to exist; paged; the file holds every match in pages of 100),
/sales/returns, /sales/[id] (who, where, when; lines, payments, credit notes; flags and
offline said; read-only), /sales/returns/[id], /sales/[id]/invoice (a sheet with the shop, its
BIN, the buyer or "Walk-in customer", lines with value, duty, rate, VAT and total, how it was
paid, a line if part was refunded since; a Print button; @media print hides the menu and sets
A4), /reconcile (method without cash, day, the provider's CSV read as text and sent; "Ask the
provider" only for provider methods; the result as tiles and a table of differences with
links to sales; STATEMENT_INVALID said with its line; the days compared so far, each opened
again). The stock ledger links sale and return movements; the VAT report links invoice
numbers and says when its 5,000 documents are reached. No page computes a figure.

Checks in e2e/9-sales.spec.ts on the day of trading, figures worked out before running: the
list by day, mark and number and as a file; a sale and its return and the ways to them; the
invoice, also with the browser emulating print; reconciliation with a matching statement, a
differing one, unreadable ones, a day replaced and opened again; who may; Bangla at 390
pixels. After a click that leads to another page, wait to see that page before reading it.

Finish as chapter 27 did; the chapter document with this prompt and the hand tests at its end.
```

## Hand tests waiting for the owner (all chapters so far)

Carried forward from chapter 27 and added to. By the owner's word of 2026-12-01 these are done together, in a chapter of their own, the last before the payment gateways; none is waited for before then. For rows 14 to 30: `docker compose up -d`, `cd apps/backend && pnpm db:migrate && pnpm dev`, and in a second terminal `cd apps/web && pnpm dev`; then http://localhost:3001, `owner@positive.test` / `owner-password`.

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

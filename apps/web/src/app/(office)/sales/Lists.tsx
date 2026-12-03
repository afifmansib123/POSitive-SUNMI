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
    rows: list.items.map((r) => [{ text: r.creditNoteNo, href: `/sales/returns/${r.id}` }, { when: r.refundedAt }, r.terminalCode, r.otherShopId ? t('sSoldAtShop', { number: r.invoiceNo ?? '', shop: `${r.otherShopName} (${r.otherShopCode})` }) : { text: r.invoiceNo ?? '', href: `/sales/${r.saleId}` }, M(r.total), M(r.vat), r.reason]),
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

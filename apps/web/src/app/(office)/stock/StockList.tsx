'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, explain } from '@/lib/api';
import { parseQuantity, quantityText } from '@/lib/money';
import type { StockList as List, StockRow } from '@/lib/types';
import { allPages, type Table } from '@/lib/export';
import { Button, Notice, useReady } from '@/ui/bits';
import { ExportButton } from '@/ui/Report';
import { useWords } from '@/ui/Words';

// The parts of every stock page: what is on the shelf, the documents that changed it, and what
// goes between this shop and the owner's other shops (chapter 39).
export function StockTabs({ here }: { here: 'list' | 'documents' | 'transfers' }) {
  const { t } = useWords();
  return (
    <nav className="tabs">
      <Link href="/stock" data-testid="tab-stock" className={here === 'list' ? 'here' : ''}>{t('stockList')}</Link>
      <Link href="/stock/documents" data-testid="tab-documents" className={here === 'documents' ? 'here' : ''}>{t('stockDocuments')}</Link>
      <Link href="/stock/transfers" data-testid="tab-transfers" className={here === 'transfers' ? 'here' : ''}>{t('trTab')}</Link>
    </nav>
  );
}

// The four documents a person can make, as buttons. Only for someone who may (STOCK_DOCUMENTS).
export function NewDocumentButtons() {
  const { t, can } = useWords();
  if (!can('STOCK_DOCUMENTS')) return null;
  return (
    <>
      <Link className="button main" data-testid="new-in" href="/stock/documents/new?type=in">{t('stockIn')}</Link>
      <Link className="button" data-testid="new-out" href="/stock/documents/new?type=out">{t('stockOut')}</Link>
      <Link className="button" data-testid="new-loss" href="/stock/documents/new?type=loss">{t('loss')}</Link>
      <Link className="button" data-testid="new-stocktake" href="/stock/documents/new?type=stocktake">{t('stocktake')}</Link>
    </>
  );
}

interface Filter { search: string; filter: string; page: number }

export function StockList({ list, filter }: { list: List; filter: Filter }) {
  const { t, lang, name, money, quantity, can } = useWords();
  const router = useRouter();
  const edit = can('STOCK_DOCUMENTS');
  const [said, setSaid] = useState<{ at: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const pages = Math.max(1, Math.ceil(list.total / list.pageSize));
  const address = (page: number) => {
    const q = new URLSearchParams();
    if (filter.search) q.set('search', filter.search);
    if (filter.filter !== 'all') q.set('filter', filter.filter);
    if (page > 1) q.set('page', String(page));
    return `/stock${q.size ? `?${q}` : ''}`;
  };
  // Both changes of a level that are not a movement: when it counts as low, and "sold out" by hand.
  const patch = async (row: StockRow, body: object) => {
    setBusy(true);
    setSaid(null);
    try { await api('PATCH', `/stock/${row.variantId}`, body); router.refresh(); }
    catch (e) { setSaid({ at: row.variantId, text: explain(e, lang) }); }
    setBusy(false);
  };

  // The whole list as it is filtered, not the page of it on the screen (WS-048).
  const exported = async (): Promise<Table[]> => {
    const q = new URLSearchParams({ filter: filter.filter });
    if (filter.search) q.set('search', filter.search);
    const rows = await allPages<StockRow>((path) => api('GET', path), `/stock?${q}`);
    return [{
      id: 'stock', title: t('stock'), head: [t('colName'), t('nameBn'), t('fVariant'), t('unit'), t('colQuantity'), t('colAvgCost'), t('colValue')],
      rows: rows.map((r) => [r.name, r.nameBn, r.variantName, r.unit, { quantity: r.quantity }, { money: r.avgCost }, { money: r.value }]),
    }];
  };

  return (
    <>
      <StockTabs here="list" />
      <div className="bar">
        <form action="/stock" method="get" className="filters" role="search">
          <input name="search" data-testid="search" defaultValue={filter.search} placeholder={t('searchStock')} aria-label={t('searchStock')} />
          <select name="filter" data-testid="filter" defaultValue={filter.filter} aria-label={t('colState')}>
            <option value="all">{t('fAll')}</option>
            <option value="low">{t('fLow')}</option>
            <option value="negative">{t('fNegative')}</option>
            <option value="sold_out">{t('fSoldOut')}</option>
          </select>
          <button type="submit" data-testid="find">{t('find')}</button>
        </form>
        <span className="grow" />
        {list.total ? <ExportButton fileName="stock.xlsx" more={exported} /> : null}
        <NewDocumentButtons />
      </div>
      {list.items.length === 0 ? <Notice id="empty" bad={false}>{t('nothingInStockList')}</Notice> : (
        <div className="scroll">
          <table data-testid="stock">
            <thead><tr><th>{t('colName')}</th><th className="num">{t('colQuantity')}</th><th className="num">{t('colAvgCost')}</th><th className="num">{t('colValue')}</th><th>{t('colMinStock')}</th><th>{t('colSoldOut')}</th></tr></thead>
            <tbody>
              {list.items.map((row) => {
                const low = row.minStock !== null && row.quantity <= row.minStock;
                return (
                  <tr key={row.variantId} data-testid="stock-row" data-name={`${row.name}${row.variantName ? ` ${row.variantName}` : ''}`}>
                    <td>
                      <Link href={`/stock/${row.variantId}`} data-testid="stock-link">{name(row.name, row.nameBn)}</Link>
                      {row.variantName ? <span className="muted"> {row.variantName}</span> : null}
                    </td>
                    <td className={`num ${row.quantity < 0 ? 'bad' : ''}`} data-testid="quantity">{quantity(row.quantity)} {row.unit} {low ? <span className="tag off" data-testid="low">{t('lowTag')}</span> : null}</td>
                    <td className="num" data-testid="avg-cost">{money(row.avgCost)}</td>
                    <td className="num" data-testid="value">{money(row.value)}</td>
                    <td>{edit ? <MinStock key={`${row.variantId}:${row.minStock}`} row={row} busy={busy} onSave={(minStock) => patch(row, { minStock })} /> : row.minStock === null ? '' : `${quantity(row.minStock)} ${row.unit}`}</td>
                    <td>
                      {edit ? <Button id="sold-out" kind="quiet" disabled={busy} onClick={() => patch(row, { soldOut: !row.soldOut })}>{t(row.soldOut ? 'backOnSale' : 'markSoldOut')}</Button> : row.soldOut ? <span className="tag off">{t('colSoldOut')}</span> : null}
                      {said?.at === row.variantId ? <div className="bad" data-testid="row-said">{said.text}</div> : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="bar pager">
        <span data-testid="worth">{t('stockWorth', { n: list.total, value: money(list.value) })}</span>
        <span className="grow" />
        {filter.page > 1 ? <Link data-testid="previous" href={address(filter.page - 1)}>{t('previous')}</Link> : null}
        <span data-testid="page">{t('pageOf', { page: filter.page, pages })}</span>
        {filter.page < pages ? <Link data-testid="next" href={address(filter.page + 1)}>{t('next')}</Link> : null}
      </div>
    </>
  );
}

// "Low at or below": a quantity, or empty for "not watched".
function MinStock({ row, busy, onSave }: { row: StockRow; busy: boolean; onSave: (minStock: number | null) => void }) {
  const { t } = useWords();
  const [text, setText] = useState(row.minStock === null ? '' : quantityText(row.minStock));
  const [bad, setBad] = useState(false);
  const ready = useReady();
  const save = () => {
    const value = text.trim() ? parseQuantity(text) : null;
    setBad(text.trim() !== '' && value === null);
    if (text.trim() === '' || value !== null) onSave(value);
  };
  return (
    <span className="inline">
      <input data-testid="min-stock" value={text} inputMode="decimal" aria-label={t('colMinStock')} aria-invalid={bad || undefined} disabled={busy || !ready} onChange={(e) => setText(e.target.value)} />
      <span className="muted">{row.unit}</span>
      <Button id="min-stock-save" kind="quiet" disabled={busy} onClick={save}>{t('save')}</Button>
      {bad ? <em className="bad" data-testid="min-stock-error">{t('badQuantity')}</em> : null}
    </span>
  );
}

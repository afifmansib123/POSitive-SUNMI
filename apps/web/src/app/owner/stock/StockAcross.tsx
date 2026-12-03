'use client';

import Link from 'next/link';
import { Notice } from '@/ui/bits';
import { LanguageButton, SignOutButton } from '@/ui/Frame';
import { useWords } from '@/ui/Words';
import type { StockAcrossData } from '../types';

// A line for each thing, a column for each shop, then what is on the way and all of it together.
// An empty cell is a shop that does not have the product; 0 is a shop that has none of it.
// Every figure is the backend's: the shops' own stock levels and the transfers not yet received.
export function StockAcross({ data: d, filter }: { data: StockAcrossData; filter: { search: string; page: number } }) {
  const { t, name, quantity } = useWords();
  const pages = Math.max(1, Math.ceil(d.total / d.pageSize));
  const address = (page: number) => {
    const q = new URLSearchParams();
    if (filter.search) q.set('search', filter.search);
    if (page > 1) q.set('page', String(page));
    return `/owner/stock${q.size ? `?${q}` : ''}`;
  };
  return (
    <main className="owner">
      <div className="who">
        <h1>{t('oStockAcross')}</h1><span className="grow" />
        <Link className="quiet" data-testid="to-owner" href="/owner">{t('oTitle')}</Link><LanguageButton /><SignOutButton />
      </div>
      <div className="bar">
        <form action="/owner/stock" method="get" className="filters">
          <input name="search" data-testid="search" defaultValue={filter.search} placeholder={t('colName')} aria-label={t('colName')} key={filter.search} />
          <button type="submit" data-testid="find">{t('find')}</button>
        </form>
      </div>
      {d.items.length === 0 ? <Notice id="empty" bad={false}>{t('noSuchProduct')}</Notice> : (
        <div className="scroll">
          <table data-testid="stock-across">
            <thead><tr><th>{t('colName')}</th>{d.shops.map((s) => <th key={s.id} className="num">{name(s.name, s.nameBn)} ({s.code})</th>)}<th className="num">{t('oInTransit')}</th><th className="num">{t('oTogether')}</th></tr></thead>
            <tbody>
              {d.items.map((i) => (
                <tr key={i.key} data-testid="across-row" data-name={i.name}>
                  <td>{i.name}{i.variantName ? <span className="muted"> {i.variantName}</span> : null}</td>
                  {d.shops.map((s) => { const q = i.byShop[s.id]; return <td key={s.id} className={`num ${(q ?? 0) < 0 ? 'bad' : ''}`}>{q == null ? '' : quantity(q)}</td>; })}
                  <td className="num">{i.inTransit ? quantity(i.inTransit) : ''}</td>
                  <td className="num">{quantity(i.total)} {i.unit ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="bar pager">
        <span className="grow" />
        {filter.page > 1 ? <Link data-testid="previous" href={address(filter.page - 1)}>{t('previous')}</Link> : null}
        <span data-testid="page">{t('pageOf', { page: filter.page, pages })}</span>
        {filter.page < pages ? <Link data-testid="next" href={address(filter.page + 1)}>{t('next')}</Link> : null}
      </div>
    </main>
  );
}

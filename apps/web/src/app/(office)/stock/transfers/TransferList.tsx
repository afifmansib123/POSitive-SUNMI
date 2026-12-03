'use client';

import Link from 'next/link';
import type { Word } from '@/lib/words';
import { Notice } from '@/ui/bits';
import { useWords } from '@/ui/Words';
import { StockTabs } from '../StockList';
import type { TransferState, TransferSummary } from './types';

export const STATE: Record<TransferState, Word> = { in_transit: 'trInTransit', received: 'trReceived', cancelled: 'trCancelled' };
const TAG: Record<TransferState, string> = { in_transit: '', received: 'good', cancelled: 'off' };

export function TransferList({ list, filter }: { list: { items: TransferSummary[]; total: number; page: number; pageSize: number }; filter: { direction: string; status: string; page: number } }) {
  const { t, money, when, can } = useWords();
  const pages = Math.max(1, Math.ceil(list.total / list.pageSize));
  const address = (page: number) => {
    const q = new URLSearchParams();
    if (filter.direction) q.set('direction', filter.direction);
    if (filter.status) q.set('status', filter.status);
    if (page > 1) q.set('page', String(page));
    return `/stock/transfers${q.size ? `?${q}` : ''}`;
  };
  return (
    <>
      <StockTabs here="transfers" />
      <div className="bar">
        <form action="/stock/transfers" method="get" className="filters">
          <select name="direction" data-testid="filter-direction" defaultValue={filter.direction} aria-label={t('trDirection')}>
            <option value="">{t('trAny')}</option>
            <option value="in">{t('trIn')}</option>
            <option value="out">{t('trOut')}</option>
          </select>
          <select name="status" data-testid="filter-status" defaultValue={filter.status} aria-label={t('colState')}>
            <option value="">{t('trAnyState')}</option>
            {(Object.keys(STATE) as TransferState[]).map((k) => <option key={k} value={k}>{t(STATE[k])}</option>)}
          </select>
          <button type="submit" data-testid="find">{t('find')}</button>
        </form>
        <span className="grow" />
        {can('STOCK_DOCUMENTS') ? <Link className="button main" data-testid="new-transfer" href="/stock/transfers/new">{t('trNew')}</Link> : null}
      </div>
      {list.items.length === 0 ? <Notice id="empty" bad={false}>{t('trNone')}</Notice> : (
        <div className="scroll">
          <table data-testid="transfers">
            <thead><tr><th>{t('trNumber')}</th><th>{t('trSentAt')}</th><th>{t('trFrom')}</th><th>{t('trTo')}</th><th>{t('colState')}</th><th className="num">{t('colLines')}</th><th className="num">{t('trValue')}</th><th className="num">{t('trDifferenceValue')}</th></tr></thead>
            <tbody>
              {list.items.map((x) => (
                <tr key={x.id} data-testid="transfer-row" data-state={x.status} data-side={x.side}>
                  <td><Link href={`/stock/transfers/${x.id}`} data-testid="transfer-link">{x.number}</Link></td>
                  <td>{when(x.sentAt)}</td>
                  <td>{x.fromName} ({x.fromCode})</td>
                  <td>{x.toName} ({x.toCode})</td>
                  <td><span className={`tag ${TAG[x.status]}`}>{t(STATE[x.status])}</span></td>
                  <td className="num">{x.lines}</td>
                  <td className="num">{money(x.value)}</td>
                  <td className={`num ${x.differenceValue ? 'bad' : ''}`}>{x.status === 'received' ? money(x.differenceValue) : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="bar pager">
        <span data-testid="count">{t('trCount', { n: list.total })}</span>
        <span className="grow" />
        {filter.page > 1 ? <Link data-testid="previous" href={address(filter.page - 1)}>{t('previous')}</Link> : null}
        <span data-testid="page">{t('pageOf', { page: filter.page, pages })}</span>
        {filter.page < pages ? <Link data-testid="next" href={address(filter.page + 1)}>{t('next')}</Link> : null}
      </div>
    </>
  );
}

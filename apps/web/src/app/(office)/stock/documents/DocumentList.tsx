'use client';

import Link from 'next/link';
import type { DocumentType, StockDocumentSummary } from '@/lib/types';
import type { Word } from '@/lib/words';
import { Notice } from '@/ui/bits';
import { useWords } from '@/ui/Words';
import { NewDocumentButtons, StockTabs } from '../StockList';

export const KIND: Record<DocumentType, Word> = { in: 'stockIn', out: 'stockOut', loss: 'loss', stocktake: 'stocktake', opening: 'opening' };
export const STATE: Record<StockDocumentSummary['status'], Word> = { held: 'held', submitted: 'submitted', wiped: 'wiped' };

export function DocumentList({ list, filter }: { list: { items: StockDocumentSummary[]; total: number; page: number; pageSize: number }; filter: { type: string; status: string; page: number } }) {
  const { t, money, when } = useWords();
  const pages = Math.max(1, Math.ceil(list.total / list.pageSize));
  const address = (page: number) => {
    const q = new URLSearchParams();
    if (filter.type) q.set('type', filter.type);
    if (filter.status) q.set('status', filter.status);
    if (page > 1) q.set('page', String(page));
    return `/stock/documents${q.size ? `?${q}` : ''}`;
  };
  return (
    <>
      <StockTabs here="documents" />
      <div className="bar">
        <form action="/stock/documents" method="get" className="filters">
          <select name="type" data-testid="filter-type" defaultValue={filter.type} aria-label={t('colKind')}>
            <option value="">{t('anyType')}</option>
            {(Object.keys(KIND) as DocumentType[]).map((k) => <option key={k} value={k}>{t(KIND[k])}</option>)}
          </select>
          <select name="status" data-testid="filter-status" defaultValue={filter.status} aria-label={t('colState')}>
            <option value="">{t('anyState')}</option>
            {(Object.keys(STATE) as StockDocumentSummary['status'][]).map((k) => <option key={k} value={k}>{t(STATE[k])}</option>)}
          </select>
          <button type="submit" data-testid="find">{t('find')}</button>
        </form>
        <span className="grow" />
        <NewDocumentButtons />
      </div>
      {list.items.length === 0 ? <Notice id="empty" bad={false}>{t('noDocuments')}</Notice> : (
        <div className="scroll">
          <table data-testid="documents">
            <thead><tr><th>{t('madeAt')}</th><th>{t('colKind')}</th><th>{t('colState')}</th><th className="num">{t('colLines')}</th><th className="num">{t('colValue')}</th><th>{t('colReasonWhy')}</th></tr></thead>
            <tbody>
              {list.items.map((d) => (
                <tr key={d.id} data-testid="document-row" data-kind={d.type} data-state={d.status}>
                  <td><Link href={`/stock/documents/${d.id}`} data-testid="document-link">{when(d.submittedAt ?? d.createdAt)}</Link></td>
                  <td>{t(KIND[d.type])}</td>
                  <td><span className={`tag ${d.status === 'submitted' ? 'good' : 'off'}`}>{t(STATE[d.status])}</span></td>
                  <td className="num">{d.lines}</td>
                  <td className={`num ${d.value < 0 ? 'bad' : ''}`}>{money(d.value)}</td>
                  <td>{d.reason ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="bar pager">
        <span data-testid="count">{t('documentCount', { n: list.total })}</span>
        <span className="grow" />
        {filter.page > 1 ? <Link data-testid="previous" href={address(filter.page - 1)}>{t('previous')}</Link> : null}
        <span data-testid="page">{t('pageOf', { page: filter.page, pages })}</span>
        {filter.page < pages ? <Link data-testid="next" href={address(filter.page + 1)}>{t('next')}</Link> : null}
      </div>
    </>
  );
}

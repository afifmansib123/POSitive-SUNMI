'use client';

import Link from 'next/link';
import type { Cell, Table } from '@/lib/export';
import { Notice } from '@/ui/bits';
import { LanguageButton, SignOutButton } from '@/ui/Frame';
import { ExportButton, ReportTable } from '@/ui/Report';
import { useWords } from '@/ui/Words';
import { settleSentences, settleTable, shopTitle } from '../settle';
import type { SettlementData } from '../types';

const M = (money: number): Cell => ({ money });

// The amounts to settle, and what they are made of, listed (HQ-023). A return taken at another
// shop than the one that sold: the shop that sold owes the shop that gave the money back. Store
// credit given in one shop and spent in another: the shop that gave it owes the shop that took
// it. The numbers of the documents are text, not links: this page is no shop's, and a document
// is opened in the shop it belongs to.
export function Settlement({ data: d, refused }: { data: SettlementData; refused: boolean }) {
  const { t, name, money } = useWords();
  const days = `from=${d.from}&to=${d.to}`;
  const head = (
    <>
      <div className="who">
        <h1>{t('stTitle')}</h1><span className="grow" />
        <Link className="quiet" data-testid="to-owner" href={`/owner?${days}`}>{t('oTitle')}</Link><LanguageButton /><SignOutButton />
      </div>
      <div className="bar">
        <form action="/owner/settlement" method="get" className="filters" data-testid="range">
          <input type="date" name="from" data-testid="from" defaultValue={d.from} aria-label={t('rFrom')} key={`f${d.from}`} />
          <input type="date" name="to" data-testid="to" defaultValue={d.to} aria-label={t('rTo')} key={`t${d.to}`} />
          <button type="submit" data-testid="show">{t('rShow')}</button>
        </form>
      </div>
      <p className="muted" data-testid="range-said">{d.from === d.to ? t('rOneDay', { day: d.from }) : t('rDays', { from: d.from, to: d.to })}</p>
    </>
  );
  if (refused) return <main className="owner">{head}<Notice id="range-refused" bad>{t('rBadRange')}</Notice></main>;

  const pairs = settleTable(d.pairs, t, name);
  const returns: Table = {
    id: 'settle-returns', title: t('stReturns'), head: [t('rNumber'), t('rWhen'), t('rAgainst'), t('stSoldIn'), t('stReturnedIn'), t('stHow'), t('rTotal')],
    rows: d.returns.map((r) => [r.creditNoteNo, { when: r.at }, r.invoiceNo, shopTitle(name, r.soldIn), shopTitle(name, r.returnedIn), r.paid.map((p) => p.name).join(', '), M(r.total)]),
  };
  const credit: Table = {
    id: 'settle-credit', title: t('stCredit'), head: [t('rWhen'), t('cuCustomer'), t('stSpentOn'), t('stIssuedIn'), t('stSpentIn'), t('rAmount')],
    rows: d.credit.map((c) => [{ when: c.at }, c.customer ? `${c.customer.name} (${c.customer.code})` : '', c.invoiceNo, shopTitle(name, c.issuedIn), shopTitle(name, c.spentIn), M(c.amount)]),
  };
  return (
    <main className="owner">
      {head}
      {d.pairs.length === 0 ? <Notice id="one-shop" bad={false}>{t('stOneShop')}</Notice> : (
        <>
          <div className="bar"><span className="grow" /><ExportButton fileName={`to-settle-${d.from === d.to ? d.from : `${d.from}-to-${d.to}`}.xlsx`} tables={[pairs, returns, credit]} /></div>
          <ReportTable table={pairs} />
          {settleSentences(d.pairs, t, name, money).map((s, i) => <p key={i} data-testid="settle-net"><strong>{s}</strong></p>)}
          <p className="muted" data-testid="settle-note">{t('oSettleNote')}</p>
          <ReportTable table={returns} empty={t('stNoReturns')} />
          <ReportTable table={credit} empty={t('stNoCredit')} />
        </>
      )}
    </main>
  );
}

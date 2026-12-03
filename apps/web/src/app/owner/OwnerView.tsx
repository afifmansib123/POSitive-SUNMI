'use client';

import Link from 'next/link';
import { useState } from 'react';
import { ERRORS, type ErrorKey } from '@positive/error-codes';
import type { Cell, Table } from '@/lib/export';
import { hasWord, type Word } from '@/lib/words';
import { Button, Notice } from '@/ui/bits';
import { LanguageButton, SignOutButton } from '@/ui/Frame';
import { ExportButton, ReportTable, Tiles } from '@/ui/Report';
import { useWords } from '@/ui/Words';
import { settleSentences, settleTable } from './settle';
import type { OwnerFigures, OwnerViewData } from './types';

const M = (money: number): Cell => ({ money });

// The owner's shops side by side and together. A column for each shop, then "Together": every
// figure in a shop's column is that shop's own report for the same days, and the last column
// is the backend's sum of them. Nothing is added up here.
// It is drawn for a phone first (AC-20): tiles for the day, and tables that scroll sideways.
export function OwnerView({ data: d, today, refused }: { data: OwnerViewData; today: string; refused: boolean }) {
  const { t, name, money, rate, lang, when } = useWords();
  const [problem, setProblem] = useState<string | null>(null);
  // Into one of the shops: the same thing the shop picker does (WS-002).
  const enter = async (shopId: string) => {
    const answer = await fetch('/api/session', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ shopId }) })
      .then((r) => r.json() as Promise<{ ok: boolean; error?: string }>).catch(() => null);
    if (answer?.ok) return window.location.assign('/products');
    setProblem(answer?.error && answer.error in ERRORS ? ERRORS[answer.error as ErrorKey][lang] : t('unreachable'));
  };
  const day = (offset: number) => new Date(Date.parse(`${today}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
  const month = (offset: number) => { const x = new Date(Date.parse(`${today.slice(0, 7)}-01T00:00:00Z`)); x.setUTCMonth(x.getUTCMonth() + offset); return x.toISOString().slice(0, 7); };
  const quick = [['today', `from=${today}&to=${today}`], ['yesterday', `from=${day(-1)}&to=${day(-1)}`], ['thisMonth', `from=${month(0)}&to=${month(0)}`], ['lastMonth', `from=${month(-1)}&to=${month(-1)}`]] as const;
  const head = (
    <>
      <div className="who">
        <h1>{t('oTitle')}</h1><span className="grow" />
        <Link className="quiet" data-testid="to-catalogue" href="/owner/catalogue">{t('scTitle')}</Link><Link className="quiet" data-testid="to-stock" href="/owner/stock">{t('oStockAcross')}</Link><Link className="quiet" data-testid="to-shops" href="/shops">{t('oPick')}</Link><LanguageButton /><SignOutButton />
      </div>
      <div className="bar">
        <form action="/owner" method="get" className="filters" data-testid="range">
          <input type="date" name="from" data-testid="from" defaultValue={d.from} aria-label={t('rFrom')} key={`f${d.from}`} />
          <input type="date" name="to" data-testid="to" defaultValue={d.to} aria-label={t('rTo')} key={`t${d.to}`} />
          <button type="submit" data-testid="show">{t('rShow')}</button>
        </form>
        <span className="inline">{quick.map(([word, q]) => <Link key={word} className="quiet" data-testid={`quick-${word}`} href={`/owner?${q}`}>{t(`r_${word}`)}</Link>)}</span>
      </div>
      <p className="muted" data-testid="range-said">{d.from === d.to ? t('rOneDay', { day: d.from }) : t('rDays', { from: d.from, to: d.to })}</p>
    </>
  );
  if (refused) return <main className="owner">{head}<Notice id="range-refused" bad>{t('rBadRange')}</Notice></main>;

  const all: { title: string; f: OwnerFigures }[] = [...d.shops.map((s) => ({ title: `${name(s.shop.name, s.shop.nameBn)} (${s.shop.code})`, f: s as OwnerFigures })), ...(d.shops.length > 1 ? [{ title: t('oTogether'), f: d.together }] : [])];
  const across = (pick: (f: OwnerFigures) => Cell) => all.map((x) => pick(x.f));
  const titles = all.map((x) => x.title);
  const figures: Table = {
    id: 'owner-figures', title: t('oFigures'), head: [t('rFigure'), ...titles],
    rows: [
      [t('rSales'), ...across((f) => f.overview.sales)],
      [t('rTotal'), ...across((f) => M(f.overview.total))],
      [t('rRefunds'), ...across((f) => f.overview.refunds)],
      [t('rRefunded'), ...across((f) => M(f.overview.refundTotal))],
      [t('rNet'), ...across((f) => M(f.overview.net))],
      [t('rNetVat'), ...across((f) => M(f.overview.netVat))],
      [t('rCost'), ...across((f) => M(f.overview.cost))],
      [t('rProfit'), ...across((f) => M(f.overview.profit))],
      [t('rOffline'), ...across((f) => f.overview.offline)],
      [t('rFlagged'), ...across((f) => f.overview.flagged)],
      [t('oStockValue'), ...across((f) => M(f.stock.value))],
      [t('oStockItems'), ...across((f) => f.stock.variants)],
      [t('oBelowZero'), ...across((f) => f.stock.negative)],
    ],
  };
  // A method is a row; where a shop has no such method the cell is empty, not zero.
  const type = (method: string) => (hasWord(`type_${method}`) ? t(`type_${method}` as Word) : method);
  const paid = (f: OwnerFigures, m: { method: string; name: string }) => f.payments.find((p) => p.method === m.method && p.name === m.name);
  const payments: Table = {
    id: 'owner-payments', title: t('oPayments'), head: [t('rMethod'), t('methodType'), ...titles, t('oExpected')],
    rows: d.together.payments.map((m) => [m.name, type(m.method), ...all.map((x) => { const p = paid(x.f, m); return p ? M(p.gross) : null; }), M(m.expected)]),
  };
  const vat: Table = {
    id: 'owner-vat', title: t('oVat'), head: [t('rVatCol'), ...titles],
    rows: d.together.vat.byRate.map((r) => [r.exempt ? t('oExempt') : rate(r.vatRate), ...all.map((x) => { const mine = x.f.vat.byRate.find((v) => v.vatRate === r.vatRate && v.sdRate === r.sdRate && v.exempt === r.exempt); return mine ? M(r.exempt ? mine.base : mine.vat) : null; })]),
    foot: d.together.vat.byRate.length ? [t('rNetVat'), ...across((f) => M(f.vat.netVat))] : undefined,
  };
  const signed = (poisha: number) => `${poisha < 0 ? '-' : ''}${money(Math.abs(poisha))}`;
  return (
    <main className="owner">
      {head}
      {problem ? <Notice id="owner-problem" bad>{problem}</Notice> : null}
      <div className="bar">
        {d.shops.map((s) => <Button key={s.shop.id} id={`enter-${s.shop.code}`} onClick={() => void enter(s.shop.id)}>{t('oEnter', { shop: name(s.shop.name, s.shop.nameBn) })}</Button>)}
        <span className="grow" />
        <ExportButton fileName={`owner-${d.from === d.to ? d.from : `${d.from}-to-${d.to}`}.xlsx`} tables={[figures, payments, vat]} />
      </div>
      {all.map((x, i) => (
        <section key={x.title} data-testid={i < d.shops.length ? `shop-${d.shops[i]!.shop.code}` : 'together'}>
          <h2>{x.title}</h2>
          <Tiles tiles={[
            { id: `net-${i}`, label: t('rNet'), value: signed(x.f.overview.net), note: t('rSalesLess', { sales: money(x.f.overview.total), refunds: money(x.f.overview.refundTotal) }) },
            { id: `sales-${i}`, label: t('rSales'), value: String(x.f.overview.sales) },
            { id: `stock-${i}`, label: t('oStockValue'), value: money(x.f.stock.value), note: x.f.stock.negative ? t('oBelowZeroNote', { n: x.f.stock.negative }) : undefined },
          ]} />
        </section>
      ))}
      {/* What is on the way between the shops NOW, whatever days were asked for (HQ-019). It is
          in no shop's stock value above until it is received. */}
      {d.shops.length > 1 ? (
        <section data-testid="transit">
          <h2>{t('oTransit')}</h2>
          {d.transit.count === 0 ? <p className="muted" data-testid="transit-none">{t('oTransitNone')}</p> : (
            <>
              <p data-testid="transit-said">{t('oTransitSaid', { n: d.transit.count, value: money(d.transit.value) })}</p>
              <div className="scroll">
                <table data-testid="transit-table">
                  <thead><tr><th>{t('trNumber')}</th><th>{t('trSentAt')}</th><th>{t('trFrom')}</th><th>{t('trTo')}</th><th className="num">{t('colLines')}</th><th className="num">{t('trValue')}</th></tr></thead>
                  <tbody>{d.transit.items.map((x) => <tr key={x.id} data-testid="transit-row"><td>{x.number}</td><td>{when(x.sentAt)}</td><td>{x.fromName} ({x.fromCode})</td><td>{x.toName} ({x.toCode})</td><td className="num">{x.lines}</td><td className="num">{money(x.value)}</td></tr>)}</tbody>
                </table>
              </div>
            </>
          )}
        </section>
      ) : null}
      {/* What the shops owe each other for these days (HQ-023, AC-18, AC-36): the backend's
          figures, and its own word on what is left when the two directions are set off. */}
      {d.settle.length ? (
        <section data-testid="settle">
          <ReportTable table={settleTable(d.settle, t, name)} />
          {settleSentences(d.settle, t, name, money).map((s, i) => <p key={i} data-testid="settle-net"><strong>{s}</strong></p>)}
          <p className="muted">{t('oSettleNote')} <Link data-testid="to-settlement" href={`/owner/settlement?from=${d.from}&to=${d.to}`}>{t('oSettleList')}</Link></p>
        </section>
      ) : null}
      <ReportTable table={figures} />
      <ReportTable table={payments} empty={t('rNothing')} />
      <ReportTable table={vat} empty={t('rNothing')} />
    </main>
  );
}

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

'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { api, ApiError, explain } from '@/lib/api';
import type { Table } from '@/lib/export';
import { BARCODE, parseQuantity } from '@/lib/money';
import type { Shop, StockList, StockRow } from '@/lib/types';
import type { Word } from '@/lib/words';
import { Button, Field, Notice, Pick, useReady } from '@/ui/bits';
import { ExportButton, ReportTable } from '@/ui/Report';
import { Tabs } from '@/ui/rows';
import { useWords } from '@/ui/Words';
import { PURCHASING_TABS } from './tabs';
import type { ReturnRows, Supplier, SupplierReturn } from './types';

// Goods sent back to suppliers (WS-058): the list, a return being written, one that was
// stored, and the same on A4. A return is a stock-out document that also says to whom the
// goods went; what they were worth when they left is what the supplier owes for them, and that
// figure is the backend's.

export function ReturnList({ list }: { list: ReturnRows }) {
  const { t, can, money } = useWords();
  const table: Table = {
    id: 'returns', title: t('pReturns'), head: [t('rNumber'), t('pSupplier'), t('rWhen'), t('pLines'), t('colNote'), t('xOwed')],
    rows: list.items.map((r) => [{ text: r.number, href: `/purchasing/returns/${r.id}` }, r.supplierName, { when: r.createdAt }, r.lines, r.note ?? '', { money: r.amount }]),
    ...(list.total ? { foot: [t('rTotal'), null, null, null, null, { money: list.amount }] } : {}),
  };
  return (
    <>
      <Tabs tabs={PURCHASING_TABS} here="returns" />
      <div className="bar">
        <p className="muted grow" data-testid="owed-total">{list.total ? t('xOwedTotal', { n: list.total, amount: money(list.amount) }) : ''}</p>
        {list.total ? <ExportButton fileName="supplier-returns.xlsx" tables={[table]} /> : null}
        {can('STOCK_DOCUMENTS') ? <Link className="button main" data-testid="new-return" href="/purchasing/returns/new">{t('xNew')}</Link> : null}
      </div>
      <ReportTable table={table} empty={t('xNone')} />
    </>
  );
}

interface Line { variantId: string; label: string; unit: string; quantity: string }
interface From { receiptId: string; supplierId: string; supplierName: string; orderNumber: string; lines: Omit<Line, 'quantity'>[] }
const label = (r: { name: string; variantName: string }) => `${r.name}${r.variantName ? ` · ${r.variantName}` : ''}`;

// A return being written. It goes once, under an id this page made, and asks before the stock
// changes. From a delivery, its lines are offered with nothing typed: a line left empty stays.
export function ReturnEditor({ suppliers, from }: { suppliers: Supplier[]; from?: From }) {
  const { t, lang } = useWords();
  const router = useRouter();
  const [id] = useState(() => crypto.randomUUID());
  const [supplierId, setSupplierId] = useState(from?.supplierId ?? '');
  const [note, setNote] = useState('');
  const [lines, setLines] = useState<Line[]>(() => (from?.lines ?? []).map((l) => ({ ...l, quantity: '' })));
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<StockRow[]>([]);
  const [said, setSaid] = useState<string | null>(null);
  const [problems, setProblems] = useState<Record<string, Word>>({});
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState(false);
  const ready = useReady();
  const options = [{ value: '', label: t('pPickSupplier') }, ...suppliers.map((s) => ({ value: s.id, label: s.name }))];

  const add = (row: StockRow) => {
    setResults([]);
    setQuery('');
    setAsked(false);
    if (lines.some((l) => l.variantId === row.variantId)) return setSaid(t('alreadyOnDocument'));
    setSaid(null);
    setLines([...lines, { variantId: row.variantId, label: label(row), unit: row.unit, quantity: '' }]);
  };
  const find = async (e: FormEvent) => {
    e.preventDefault();
    const q = query.trim();
    if (!q) return;
    setBusy(true);
    setSaid(null);
    setResults([]);
    try {
      if (BARCODE.test(q)) {
        const hit = await api<{ variant: { id: string } }>('GET', `/catalogue/lookup/${q}`).catch((err) => { if (err instanceof ApiError && err.key === 'NOT_FOUND') return null; throw err; });
        if (hit) { add(await api<StockRow>('GET', `/stock/${hit.variant.id}`)); setBusy(false); return; }
      }
      const { items } = await api<StockList>('GET', `/stock?pageSize=8&search=${encodeURIComponent(q)}`);
      if (items.length === 1) add(items[0]!);
      else if (items.length) setResults(items);
      else setSaid(t('noSuchProduct'));
    } catch (err) {
      setSaid(explain(err, lang));
    }
    setBusy(false);
  };
  const send = async () => {
    const wrong: Record<string, Word> = {};
    if (!supplierId) wrong.supplier = 'xNeedSupplier';
    // from a delivery, a line with nothing typed does not go back; a line someone added must say how much
    const going = lines.map((l, i) => ({ l, i })).filter(({ l }) => !from || l.quantity.trim());
    going.forEach(({ l, i }) => { if (!parseQuantity(l.quantity)) wrong[`line-${i}-quantity`] = 'needQuantity'; });
    if (!going.length) wrong.lines = 'needLines';
    setProblems(wrong);
    setSaid(null);
    if (Object.keys(wrong).length) return setAsked(false);
    if (!asked) return setAsked(true);
    setBusy(true);
    try {
      await api('PUT', `/supplier-returns/${id}`, {
        supplierId, ...(from && supplierId === from.supplierId ? { receiptId: from.receiptId } : {}), ...(note.trim() ? { note: note.trim() } : {}),
        lines: going.map(({ l }) => ({ variantId: l.variantId, quantity: parseQuantity(l.quantity)! })),
      });
      router.push(`/purchasing/returns/${id}`);
      router.refresh();
    } catch (err) {
      setSaid(explain(err, lang));
      setAsked(false);
      setBusy(false);
    }
  };
  const wrongAt = (key: string) => (problems[key] ? t(problems[key]) : null);
  return (
    <>
      <p><Link href="/purchasing/returns" data-testid="back">{t('xBack')}</Link></p>
      <section className="card" data-testid="return-editor">
        <h2 data-testid="return-title">{t('xNew')}</h2>
        {from ? <Notice id="from-delivery" bad={false}>{t('xFromDelivery', { order: from.orderNumber, supplier: from.supplierName })}</Notice> : null}
        <div className="grid">
          <Pick id="return-supplier" label={t('pSupplier')} value={supplierId} onChange={(v) => { setAsked(false); setSupplierId(v); }} options={options} error={wrongAt('supplier')} disabled={busy || !!from} />
          <Field id="return-note" label={t('xWhy')} value={note} onChange={(v) => { setAsked(false); setNote(v); }} disabled={busy} width="long" />
        </div>
        <form className="bar" onSubmit={find}>
          <input data-testid="doc-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('addLine')} aria-label={t('addLine')} disabled={busy || !ready} autoComplete="off" />
          <Button id="doc-find" submit disabled={busy}>{t('findIt')}</Button>
        </form>
        {results.length ? (
          <div className="card list" data-testid="results">
            {results.map((r) => <button key={r.variantId} type="button" className="row-button" data-testid="result" onClick={() => add(r)}>{label(r)}</button>)}
          </div>
        ) : null}
        {lines.length === 0 ? <p className="muted" data-testid="no-lines">{t('noLines')}</p> : null}
        {lines.map((l, i) => (
          <div className="variant" key={l.variantId} data-testid="doc-line" data-name={l.label}>
            <strong>{l.label}</strong>
            <div className="grid">
              <Field id={`line-${i}-quantity`} label={`${t('xGoingBack')}${l.unit ? ` (${l.unit})` : ''}`} value={l.quantity} onChange={(v) => { setAsked(false); setLines(lines.map((x, n) => (n === i ? { ...x, quantity: v } : x))); }} error={wrongAt(`line-${i}-quantity`)} disabled={busy} numeric width="short" />
              <div className="field actions"><Button id={`line-${i}-remove`} kind="quiet" disabled={busy} onClick={() => { setAsked(false); setLines(lines.filter((_, n) => n !== i)); setProblems({}); }}>{t('remove')}</Button></div>
            </div>
          </div>
        ))}
        {problems.lines ? <Notice id="doc-lines-problem" bad>{t(problems.lines)}</Notice> : null}
        {said ? <Notice id="doc-said" bad>{said}</Notice> : null}
        <div className="bar">
          {asked ? (
            <>
              <Button id="return-yes" kind="danger" disabled={busy} onClick={() => void send()}>{t('xReally')}</Button>
              <Button id="return-no" kind="quiet" disabled={busy} onClick={() => setAsked(false)}>{t('cancel')}</Button>
            </>
          ) : <Button id="return-submit" kind="main" disabled={busy} onClick={() => void send()}>{t('xSend')}</Button>}
        </div>
      </section>
    </>
  );
}

const lineName = (l: SupplierReturn['lines'][number], name: (en: string, bn: string | null) => string) => `${name(l.name, l.nameBn)}${l.variantName ? ` · ${l.variantName}` : ''}`;

// A return as it was stored. Nothing here is worked out.
export function ReturnView({ ret: r }: { ret: SupplierReturn }) {
  const { t, money, quantity, when, name } = useWords();
  return (
    <>
      <div className="bar">
        <Link href="/purchasing/returns" data-testid="back">{t('xBack')}</Link>
        <span className="grow" />
        <Link className="button" data-testid="return-print" href={`/purchasing/returns/${r.id}/print`}>{t('pOnPaper')}</Link>
      </div>
      <section className="card" data-testid="return">
        <h2 data-testid="return-title">{r.number}</h2>
        <div className="grid">
          <div className="field"><span>{t('pSupplier')}</span><output data-testid="return-supplier">{r.supplierName}</output></div>
          <div className="field"><span>{t('madeAt')}</span><output>{when(r.createdAt)}</output></div>
          <div className="field"><span>{t('xOwed')}</span><output data-testid="return-owed">৳ {money(r.amount)}</output></div>
          {r.orderId ? <div className="field"><span>{t('xCameWith')}</span><output><Link href={`/purchasing/${r.orderId}`} data-testid="return-order">{r.orderNumber}</Link></output></div> : null}
          {r.note ? <div className="field long"><span>{t('xWhy')}</span><output data-testid="return-note">{r.note}</output></div> : null}
        </div>
        <div className="scroll">
          <table data-testid="lines">
            <thead><tr><th>{t('colName')}</th><th className="num">{t('colQuantity')}</th><th className="num">{t('colUnitCost')}</th><th className="num">{t('rValue')}</th></tr></thead>
            <tbody>
              {r.lines.map((l) => <tr key={l.variantId} data-testid="line"><td>{lineName(l, name)}</td><td className="num">{quantity(l.quantity)} {l.unit ?? ''}</td><td className="num">{money(l.unitCost)}</td><td className="num">{money(l.value)}</td></tr>)}
            </tbody>
          </table>
        </div>
        <p><Link href={`/stock/documents/${r.id}`} data-testid="return-document">{t('xStockDocument')}</Link></p>
      </section>
    </>
  );
}

// The return on A4 (the sheet of chapter 28): it travels with the goods, and says what the
// supplier owes for them.
export function ReturnSheet({ ret: r, shop }: { ret: SupplierReturn; shop: Shop }) {
  const { t, money, quantity, when, name } = useWords();
  return (
    <>
      <div className="bar no-print">
        <Link href={`/purchasing/returns/${r.id}`} data-testid="back">{t('xBackToReturn')}</Link>
        <span className="grow" />
        <Button id="print" kind="main" onClick={() => window.print()}>{t('sPrint')}</Button>
      </div>
      <article className="sheet" data-testid="return-sheet">
        <header>
          <div>
            <h1 data-testid="sheet-shop">{shop.name}</h1>
            {shop.nameBn ? <p>{shop.nameBn}</p> : null}
            {shop.address ? <p>{shop.address}</p> : null}
            {shop.phone ? <p>{t('phone')}: {shop.phone}</p> : null}
          </div>
          <div className="right">
            <h2>{t('xTitle')}</h2>
            <p data-testid="sheet-number"><strong>{r.number}</strong></p>
            <p>{when(r.createdAt)}</p>
            {r.orderNumber ? <p data-testid="sheet-order">{t('xCameWith')}: {r.orderNumber}</p> : null}
          </div>
        </header>
        <section data-testid="sheet-supplier">
          <strong>{t('pTo')}</strong>
          <p>{r.supplierName}</p>
          {r.supplierAddress ? <p>{r.supplierAddress}</p> : null}
          {r.supplierPhone ? <p>{t('phone')}: {r.supplierPhone}</p> : null}
        </section>
        <table>
          <thead><tr><th>#</th><th>{t('sDescription')}</th><th className="num">{t('colQuantity')}</th><th className="num">{t('colUnitCost')}</th><th className="num">{t('rValue')}</th></tr></thead>
          <tbody>
            {r.lines.map((l, i) => <tr key={l.variantId} data-testid="sheet-line"><td>{i + 1}</td><td>{lineName(l, name)}</td><td className="num">{quantity(l.quantity)} {l.unit ?? ''}</td><td className="num">{money(l.unitCost)}</td><td className="num">{money(l.value)}</td></tr>)}
          </tbody>
          <tfoot><tr data-testid="sheet-total"><td colSpan={4}>{t('xOwed')}</td><td className="num">৳ {money(r.amount)}</td></tr></tfoot>
        </table>
        {r.note ? <section data-testid="sheet-note"><strong>{t('xWhy')}</strong><p>{r.note}</p></section> : null}
        <footer>{t('xSheetFoot')}</footer>
      </article>
    </>
  );
}

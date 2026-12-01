'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { api, ApiError, explain } from '@/lib/api';
import { BARCODE, moneyText, parseMoney, parseQuantity, quantityText } from '@/lib/money';
import type { StockDocument, StockList, StockRow } from '@/lib/types';
import type { Word } from '@/lib/words';
import { Button, Field, Notice, useReady } from '@/ui/bits';
import { useWords } from '@/ui/Words';
import { KIND } from './DocumentList';

// A stock document being written (WS-043 to WS-045): goods coming in at a cost, goods leaving
// without a sale, or a count. The page collects lines and sends the document once, under an id
// it made itself (PUT /stock-documents/:id), so a second press or a lost answer cannot move the
// stock twice. What the document then does to the stock is the backend's (chapter 8).
//
// A line is found by a product's name, or by its barcode: a scanner gun types into the same box.

type Kind = 'in' | 'out' | 'loss' | 'stocktake';
interface Line { variantId: string; label: string; unit: string; quantity: string; unitCost: string; batchNo: string; expiry: string }
const label = (r: { name: string; variantName: string }) => `${r.name}${r.variantName ? ` · ${r.variantName}` : ''}`;

export function DocumentEditor({ type, held }: { type: Kind; held?: StockDocument }) {
  const { t, lang } = useWords();
  const router = useRouter();
  const [id] = useState(() => held?.id ?? crypto.randomUUID());
  const [lines, setLines] = useState<Line[]>(() => (held?.items ?? []).map((l) => ({ variantId: l.variantId, label: label({ name: l.name ?? '?', variantName: l.variantName ?? '' }), unit: l.unit ?? '', quantity: quantityText(l.quantity), unitCost: '', batchNo: '', expiry: '' })));
  const [reason, setReason] = useState(held?.reason ?? '');
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<StockRow[]>([]);
  const [said, setSaid] = useState<{ bad: boolean; text: string } | null>(null);
  const [problems, setProblems] = useState<Record<string, Word>>({});
  const [asked, setAsked] = useState(false); // "Submit" was pressed once: it asks before the stock changes
  const [busy, setBusy] = useState(false);
  const ready = useReady();

  const add = (row: StockRow) => {
    setFound([]);
    setQuery('');
    if (lines.some((l) => l.variantId === row.variantId)) return setSaid({ bad: true, text: t('alreadyOnDocument') });
    setSaid(null);
    // Stock coming in is offered at what the last cost: the manager corrects it from the supplier's bill.
    setLines([...lines, { variantId: row.variantId, label: label(row), unit: row.unit, quantity: '', unitCost: type === 'in' && row.avgCost ? moneyText(row.avgCost) : '', batchNo: '', expiry: '' }]);
  };
  const find = async (e: FormEvent) => {
    e.preventDefault();
    const q = query.trim();
    if (!q) return;
    setBusy(true);
    setSaid(null);
    setFound([]);
    try {
      if (BARCODE.test(q)) {
        // A barcode names one variant, whatever pack it is the code of.
        const hit = await api<{ variant: { id: string } }>('GET', `/catalogue/lookup/${q}`).catch((err) => { if (err instanceof ApiError && err.key === 'NOT_FOUND') return null; throw err; });
        if (hit) { add(await api<StockRow>('GET', `/stock/${hit.variant.id}`)); setBusy(false); return; }
      }
      const { items } = await api<StockList>('GET', `/stock?pageSize=8&search=${encodeURIComponent(q)}`);
      if (items.length === 1) add(items[0]!);
      else if (items.length) setFound(items);
      else setSaid({ bad: true, text: t('noSuchProduct') });
    } catch (err) {
      setSaid({ bad: true, text: explain(err, lang) });
    }
    setBusy(false);
  };
  const change = (i: number, patch: Partial<Line>) => { setAsked(false); setLines(lines.map((l, n) => (n === i ? { ...l, ...patch } : l))); };

  // What the backend will also check (stock.dto.ts), said here beside the field it concerns.
  const send = async (hold: boolean) => {
    const wrong: Record<string, Word> = {};
    if (!lines.length) wrong.lines = 'needLines';
    if ((type === 'out' || type === 'loss') && !reason.trim()) wrong.reason = 'needReason';
    lines.forEach((l, i) => {
      const q = parseQuantity(l.quantity);
      if (q === null || (type !== 'stocktake' && q === 0)) wrong[`line-${i}-quantity`] = type === 'stocktake' ? 'needCount' : 'needQuantity';
      if (type === 'in' && parseMoney(l.unitCost) === null) wrong[`line-${i}-cost`] = 'needCost';
      if (l.expiry.trim() && (!/^\d{4}-\d{2}-\d{2}$/.test(l.expiry.trim()) || Number.isNaN(Date.parse(l.expiry.trim())))) wrong[`line-${i}-expiry`] = 'badDate';
    });
    setProblems(wrong);
    setSaid(null);
    if (Object.keys(wrong).length) return setAsked(false);
    if (!hold && !asked) return setAsked(true);
    setBusy(true);
    try {
      await api('PUT', `/stock-documents/${id}`, {
        type, hold, ...(reason.trim() ? { reason: reason.trim() } : {}),
        lines: lines.map((l) => ({
          variantId: l.variantId, quantity: parseQuantity(l.quantity)!,
          ...(type === 'in' ? { unitCost: parseMoney(l.unitCost)!, ...(l.batchNo.trim() ? { batchNo: l.batchNo.trim() } : {}), ...(l.expiry.trim() ? { expiry: l.expiry.trim() } : {}) } : {}),
        })),
      });
      router.push(`/stock/documents/${id}`);
      router.refresh();
    } catch (err) {
      setSaid({ bad: true, text: explain(err, lang) });
      setAsked(false);
      setBusy(false);
    }
  };
  const wrongAt = (key: string) => (problems[key] ? t(problems[key]) : null);

  return (
    <>
      <p><Link href="/stock/documents" data-testid="back">{t('backToDocuments')}</Link></p>
      {held ? <Notice id="held" bad={false}>{t('heldNote')}</Notice> : null}
      <section className="card" data-testid="editor" data-kind={type}>
        <h2 data-testid="document-title">{t(KIND[type])}</h2>
        <form className="bar" onSubmit={find}>
          <input data-testid="doc-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('addLine')} aria-label={t('addLine')} disabled={busy || !ready} autoComplete="off" />
          <Button id="doc-find" submit disabled={busy}>{t('findIt')}</Button>
        </form>
        {found.length ? (
          <div className="card list" data-testid="results">
            {found.map((r) => <button key={r.variantId} type="button" className="row-button" data-testid="result" onClick={() => add(r)}>{label(r)}</button>)}
          </div>
        ) : null}
        {lines.length === 0 ? <p className="muted" data-testid="no-lines">{t('noLines')}</p> : null}
        {lines.map((l, i) => (
          <div className="variant" key={l.variantId} data-testid="doc-line" data-name={l.label}>
            <strong>{l.label}</strong>
            <div className="grid">
              <Field id={`line-${i}-quantity`} label={`${t(type === 'stocktake' ? 'counted' : 'quantityIn')}${l.unit ? ` (${l.unit})` : ''}`} value={l.quantity} onChange={(v) => change(i, { quantity: v })} error={wrongAt(`line-${i}-quantity`)} disabled={busy} numeric width="short" />
              {type === 'in' ? (
                <>
                  <Field id={`line-${i}-cost`} label={t('colUnitCost')} value={l.unitCost} onChange={(v) => change(i, { unitCost: v })} error={wrongAt(`line-${i}-cost`)} disabled={busy} numeric width="short" />
                  <Field id={`line-${i}-batch`} label={t('batchNo')} value={l.batchNo} onChange={(v) => change(i, { batchNo: v })} disabled={busy} />
                  <Field id={`line-${i}-expiry`} label={t('expiryDate')} value={l.expiry} onChange={(v) => change(i, { expiry: v })} error={wrongAt(`line-${i}-expiry`)} hint="2027-06-30" disabled={busy} />
                </>
              ) : null}
              <div className="field actions"><Button id={`line-${i}-remove`} kind="quiet" disabled={busy} onClick={() => { setAsked(false); setLines(lines.filter((_, n) => n !== i)); setProblems({}); }}>{t('remove')}</Button></div>
            </div>
          </div>
        ))}
        {problems.lines ? <Notice id="doc-lines-problem" bad>{t(problems.lines)}</Notice> : null}
        <div className="grid">
          <Field id="doc-reason" label={t(type === 'out' || type === 'loss' ? 'reasonNeeded' : 'reasonOptional')} value={reason} onChange={(v) => { setAsked(false); setReason(v); }} error={wrongAt('reason')} disabled={busy} width="long" />
        </div>
        {said ? <Notice id="doc-said" bad={said.bad}>{said.text}</Notice> : null}
        <div className="bar">
          {asked ? (
            <>
              <Button id="doc-submit-yes" kind="danger" disabled={busy} onClick={() => void send(false)}>{t('reallySubmit')}</Button>
              <Button id="doc-submit-no" kind="quiet" disabled={busy} onClick={() => setAsked(false)}>{t('cancel')}</Button>
            </>
          ) : <Button id="doc-submit" kind="main" disabled={busy} onClick={() => void send(false)}>{t('submit')}</Button>}
          {type === 'stocktake' ? <Button id="doc-hold" disabled={busy} onClick={() => void send(true)}>{t('hold')}</Button> : null}
        </div>
      </section>
    </>
  );
}

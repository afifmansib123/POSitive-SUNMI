'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { api, ApiError, explain } from '@/lib/api';
import { BARCODE, parseQuantity } from '@/lib/money';
import type { StockList, StockRow } from '@/lib/types';
import type { Word } from '@/lib/words';
import { Button, Field, Notice, Pick, useReady } from '@/ui/bits';
import { useWords } from '@/ui/Words';
import type { TransferShop } from './types';

// A transfer being written. Like a stock document (chapter 24) the page collects lines and
// sends them once, under an id it made itself (PUT /stock-transfers/:id): a second press or a
// lost answer cannot send the goods twice. It asks before it sends, because sending takes the
// stock out of this shop at once.
interface Line { variantId: string; label: string; unit: string; onHand: number; quantity: string }
const label = (r: { name: string; variantName: string }) => `${r.name}${r.variantName ? ` · ${r.variantName}` : ''}`;

export function TransferEditor({ shops }: { shops: TransferShop[] }) {
  const { t, lang, name, quantity } = useWords();
  const router = useRouter();
  const [id] = useState(() => crypto.randomUUID());
  const [to, setTo] = useState(shops.length === 1 ? shops[0]!.id : '');
  const [lines, setLines] = useState<Line[]>([]);
  const [note, setNote] = useState('');
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<StockRow[]>([]);
  const [said, setSaid] = useState<{ bad: boolean; text: string } | null>(null);
  const [problems, setProblems] = useState<Record<string, Word>>({});
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState(false);
  const ready = useReady();

  const add = (row: StockRow) => {
    setFound([]);
    setQuery('');
    setAsked(false);
    if (lines.some((l) => l.variantId === row.variantId)) return setSaid({ bad: true, text: t('alreadyOnDocument') });
    setSaid(null);
    setLines([...lines, { variantId: row.variantId, label: label(row), unit: row.unit, onHand: row.quantity, quantity: '' }]);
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
  const send = async () => {
    const wrong: Record<string, Word> = {};
    if (!to) wrong.to = 'trNeedShop';
    if (!lines.length) wrong.lines = 'needLines';
    lines.forEach((l, i) => { if (!parseQuantity(l.quantity)) wrong[`line-${i}-quantity`] = 'needQuantity'; });
    setProblems(wrong);
    setSaid(null);
    if (Object.keys(wrong).length) return setAsked(false);
    if (!asked) return setAsked(true);
    setBusy(true);
    try {
      await api('PUT', `/stock-transfers/${id}`, { toShopId: to, ...(note.trim() ? { note: note.trim() } : {}), lines: lines.map((l) => ({ variantId: l.variantId, quantity: parseQuantity(l.quantity)! })) });
      router.push(`/stock/transfers/${id}`);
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
      <p><Link href="/stock/transfers" data-testid="back">{t('trBack')}</Link></p>
      <section className="card" data-testid="transfer-editor">
        <h2>{t('trNew')}</h2>
        {shops.length === 0 ? <Notice id="no-shops" bad={false}>{t('trNoShops')}</Notice> : (
          <>
            <div className="grid">
              <Pick id="transfer-to" label={t('trTo')} value={to} onChange={(v) => { setAsked(false); setTo(v); }} options={[...(shops.length > 1 ? [{ value: '', label: '' }] : []), ...shops.map((s) => ({ value: s.id, label: `${name(s.name, s.nameBn ?? null)} (${s.code})` }))]} disabled={busy} error={wrongAt('to')} />
            </div>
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
                <strong>{l.label}</strong> <span className="muted" data-testid={`line-${i}-on-hand`}>{t('trOnHand', { n: `${quantity(l.onHand)} ${l.unit}`.trim() })}</span>
                <div className="grid">
                  <Field id={`line-${i}-quantity`} label={`${t('quantityIn')}${l.unit ? ` (${l.unit})` : ''}`} value={l.quantity} onChange={(v) => { setAsked(false); setLines(lines.map((x, n) => (n === i ? { ...x, quantity: v } : x))); }} error={wrongAt(`line-${i}-quantity`)} disabled={busy} numeric width="short" />
                  <div className="field actions"><Button id={`line-${i}-remove`} kind="quiet" disabled={busy} onClick={() => { setAsked(false); setLines(lines.filter((_, n) => n !== i)); setProblems({}); }}>{t('remove')}</Button></div>
                </div>
              </div>
            ))}
            {problems.lines ? <Notice id="doc-lines-problem" bad>{t(problems.lines)}</Notice> : null}
            <div className="grid">
              <Field id="transfer-note" label={t('trNote')} value={note} onChange={(v) => { setAsked(false); setNote(v); }} disabled={busy} width="long" />
            </div>
            {said ? <Notice id="doc-said" bad={said.bad}>{said.text}</Notice> : null}
            <div className="bar">
              {asked ? (
                <>
                  <Button id="transfer-send-yes" kind="danger" disabled={busy} onClick={() => void send()}>{t('trReallySend')}</Button>
                  <Button id="transfer-send-no" kind="quiet" disabled={busy} onClick={() => setAsked(false)}>{t('cancel')}</Button>
                </>
              ) : <Button id="transfer-send" kind="main" disabled={busy} onClick={() => void send()}>{t('trSend')}</Button>}
            </div>
          </>
        )}
      </section>
    </>
  );
}

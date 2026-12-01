'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { api, ApiError, explain } from '@/lib/api';
import { BARCODE, moneyText, parseMoney, parseQuantity, quantityText } from '@/lib/money';
import type { StockList, StockRow } from '@/lib/types';
import type { Word } from '@/lib/words';
import { Button, Field, Notice, Pick, Remove, useReady } from '@/ui/bits';
import { useWords } from '@/ui/Words';
import type { Order, Supplier } from './types';

// A purchase order being written (WS-056): a supplier, and lines of what is wanted at what it
// is expected to cost. Nothing here touches the stock: a draft is a list. It is saved whole
// (the backend replaces the lines) with the version it was read at. Lines are found as on a
// stock document (chapter 24): by name, or by a barcode a scanner types into the same box.

interface Line { variantId: string; label: string; unit: string; quantity: string; unitCost: string }
const label = (r: { name: string; variantName: string }) => `${r.name}${r.variantName ? ` · ${r.variantName}` : ''}`;

export function OrderEditor({ order, suppliers }: { order?: Order; suppliers: Supplier[] }) {
  const { t, lang, money } = useWords();
  const router = useRouter();
  const [supplierId, setSupplierId] = useState(order?.supplierId ?? '');
  const [note, setNote] = useState(order?.note ?? '');
  const [lines, setLines] = useState<Line[]>(() => (order?.lines ?? []).map((l) => ({ variantId: l.variantId, label: label(l), unit: l.unit ?? '', quantity: quantityText(l.quantity), unitCost: moneyText(l.unitCost) })));
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<StockRow[]>([]);
  const [said, setSaid] = useState<{ bad: boolean; text: string } | null>(null);
  const [problems, setProblems] = useState<Record<string, Word>>({});
  const [busy, setBusy] = useState(false);
  const ready = useReady();
  // the supplier of an order may have been deleted since: the order keeps the name
  const options = [{ value: '', label: t('pPickSupplier') }, ...suppliers.map((s) => ({ value: s.id, label: s.name }))];
  if (order && !suppliers.some((s) => s.id === order.supplierId)) options.push({ value: order.supplierId, label: order.supplierName });

  const add = (row: StockRow) => {
    setFound([]);
    setQuery('');
    if (lines.some((l) => l.variantId === row.variantId)) return setSaid({ bad: true, text: t('alreadyOnDocument') });
    setSaid(null);
    // offered at what the stock cost last: corrected from the supplier's price list
    setLines([...lines, { variantId: row.variantId, label: label(row), unit: row.unit, quantity: '', unitCost: row.avgCost ? moneyText(row.avgCost) : '' }]);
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
  const change = (i: number, patch: Partial<Line>) => setLines(lines.map((l, n) => (n === i ? { ...l, ...patch } : l)));

  // What the backend will also check (purchasing.dto.ts), said beside the field it concerns.
  const body = () => {
    const wrong: Record<string, Word> = {};
    if (!supplierId) wrong.supplier = 'pNeedSupplier';
    if (!lines.length) wrong.lines = 'needLines';
    lines.forEach((l, i) => {
      if (!parseQuantity(l.quantity)) wrong[`line-${i}-quantity`] = 'needQuantity';
      if (parseMoney(l.unitCost) === null) wrong[`line-${i}-cost`] = 'needCost';
    });
    setProblems(wrong);
    setSaid(null);
    if (Object.keys(wrong).length) return null;
    return { supplierId, note: note.trim() ? note.trim() : order ? null : undefined, lines: lines.map((l) => ({ variantId: l.variantId, quantity: parseQuantity(l.quantity)!, unitCost: parseMoney(l.unitCost)! })) };
  };
  // Save; and "Send" is save, then send what was saved: the supplier gets what is on the screen.
  const save = async (send: boolean) => {
    const dto = body();
    if (!dto) return;
    setBusy(true);
    try {
      let saved = order ? await api<Order>('PATCH', `/purchase-orders/${order.id}`, { ...dto, version: order.version }) : await api<Order>('POST', '/purchase-orders', dto);
      if (send) saved = await api<Order>('POST', `/purchase-orders/${saved.id}/send`, { version: saved.version });
      router.push(`/purchasing/${saved.id}`);
      router.refresh();
    } catch (err) {
      setSaid({ bad: true, text: explain(err, lang) });
      setBusy(false);
      // a save that went through before the send failed has moved the version on: read it again
      if (order) router.refresh();
    }
  };
  const remove = async () => {
    setBusy(true);
    try {
      await api('DELETE', `/purchase-orders/${order!.id}`);
      router.push('/purchasing');
      router.refresh();
    } catch (err) {
      setSaid({ bad: true, text: explain(err, lang) });
      setBusy(false);
    }
  };
  const wrongAt = (key: string) => (problems[key] ? t(problems[key]) : null);

  return (
    <>
      <p><Link href="/purchasing" data-testid="back">{t('pBackToOrders')}</Link></p>
      <section className="card" data-testid="order-editor">
        <h2 data-testid="order-title">{order ? `${order.number} · ${t('pDraft')}` : t('pNewOrder')}</h2>
        {suppliers.length === 0 ? <Notice id="no-suppliers" bad={false}>{t('pFirstASupplier')} <Link href="/purchasing/suppliers">{t('pSuppliers')}</Link></Notice> : null}
        <div className="grid">
          <Pick id="order-supplier" label={t('pSupplier')} value={supplierId} onChange={setSupplierId} options={options} error={wrongAt('supplier')} disabled={busy} />
          <Field id="order-note" label={t('colNote')} value={note} onChange={setNote} disabled={busy} width="long" />
          {order ? <div className="field"><span>{t('pOrderValue')}</span><output data-testid="order-value">৳ {money(order.value)}</output></div> : null}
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
            <strong>{l.label}</strong>
            <div className="grid">
              <Field id={`line-${i}-quantity`} label={`${t('colQuantity')}${l.unit ? ` (${l.unit})` : ''}`} value={l.quantity} onChange={(v) => change(i, { quantity: v })} error={wrongAt(`line-${i}-quantity`)} disabled={busy} numeric width="short" />
              <Field id={`line-${i}-cost`} label={t('colUnitCost')} value={l.unitCost} onChange={(v) => change(i, { unitCost: v })} error={wrongAt(`line-${i}-cost`)} disabled={busy} numeric width="short" />
              <div className="field actions"><Button id={`line-${i}-remove`} kind="quiet" disabled={busy} onClick={() => { setLines(lines.filter((_, n) => n !== i)); setProblems({}); }}>{t('remove')}</Button></div>
            </div>
          </div>
        ))}
        {problems.lines ? <Notice id="doc-lines-problem" bad>{t(problems.lines)}</Notice> : null}
        {said ? <Notice id="doc-said" bad={said.bad}>{said.text}</Notice> : null}
        <div className="bar">
          <Button id="order-save" kind="main" disabled={busy} onClick={() => void save(false)}>{t('pSaveDraft')}</Button>
          <Button id="order-send" disabled={busy} onClick={() => void save(true)}>{t('pSaveAndSend')}</Button>
          <span className="grow" />
          {order ? <Remove id="order-delete" disabled={busy} onConfirm={() => void remove()} /> : null}
        </div>
      </section>
    </>
  );
}

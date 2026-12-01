'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, explain } from '@/lib/api';
import { moneyText, parseMoney, parseQuantity, quantityText } from '@/lib/money';
import type { Shop } from '@/lib/types';
import type { Word } from '@/lib/words';
import { Button, Field, Notice, Remove } from '@/ui/bits';
import { useWords } from '@/ui/Words';
import { ORDER_STATE } from './OrderList';
import type { Order, OrderLine } from './types';

const lineName = (l: OrderLine, name: (en: string, bn: string | null) => string) => `${name(l.name, l.nameBn)}${l.variantName ? ` · ${l.variantName}` : ''}`;

// An order that is no longer a draft (or a draft, for someone who may not write on it): what
// was ordered, what has come of it, and the stock-ins that brought it. Nothing is worked out
// here but "still to come", which is ordered less arrived and never below nothing.
export function OrderView({ order: o }: { order: Order }) {
  const { t, money, quantity, when, name, lang, can } = useWords();
  const router = useRouter();
  const edit = can('STOCK_DOCUMENTS');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const act = async (path: string) => {
    setBusy(true);
    setSaid(null);
    try {
      await api('POST', `/purchase-orders/${o.id}/${path}`, { version: o.version });
      router.refresh();
    } catch (err) {
      setSaid(explain(err, lang));
    }
    setBusy(false);
  };
  return (
    <>
      <div className="bar">
        <Link href="/purchasing" data-testid="back">{t('pBackToOrders')}</Link>
        <span className="grow" />
        <Link className="button" data-testid="order-print" href={`/purchasing/${o.id}/print`}>{t('pOnPaper')}</Link>
      </div>
      <section className="card" data-testid="order" data-state={o.status}>
        <h2 data-testid="order-title">{o.number}</h2>
        <div className="grid">
          <div className="field"><span>{t('pSupplier')}</span><output data-testid="order-supplier">{o.supplierName}</output></div>
          <div className="field"><span>{t('colState')}</span><output data-testid="order-state">{t(ORDER_STATE[o.status])}</output></div>
          <div className="field"><span>{t('madeAt')}</span><output>{when(o.createdAt)}</output></div>
          <div className="field"><span>{t('pOrderValue')}</span><output data-testid="order-value">৳ {money(o.value)}</output></div>
          {o.note ? <div className="field long"><span>{t('colNote')}</span><output data-testid="order-note">{o.note}</output></div> : null}
        </div>
        <div className="scroll">
          <table data-testid="lines">
            <thead><tr><th>{t('colName')}</th><th className="num">{t('pOrdered')}</th><th className="num">{t('pArrived')}</th><th className="num">{t('pToCome')}</th><th className="num">{t('colUnitCost')}</th></tr></thead>
            <tbody>
              {o.lines.map((l) => (
                <tr key={l.id} data-testid="line">
                  <td>{lineName(l, name)}</td><td className="num">{quantity(l.quantity)} {l.unit ?? ''}</td><td className="num">{quantity(l.received)}</td>
                  <td className="num">{quantity(Math.max(0, l.quantity - l.received))}</td><td className="num">{money(l.unitCost)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {said ? <Notice id="order-said" bad>{said}</Notice> : null}
        {edit && o.status === 'sent' && o.receipts.length === 0 ? (
          <div className="bar"><span className="grow" /><Remove id="order-cancel" label={t('pCancelOrder')} sure={t('pReallyCancel')} disabled={busy} onConfirm={() => void act('cancel')} /></div>
        ) : null}
      </section>
      {o.receipts.length ? (
        <section className="card" data-testid="receipts">
          <h2>{t('pReceipts')}</h2>
          <div className="scroll">
            <table>
              <thead><tr><th>{t('rWhen')}</th><th className="num">{t('pLines')}</th><th className="num">{t('rValue')}</th></tr></thead>
              <tbody>
                {o.receipts.map((r) => <tr key={r.id} data-testid="receipt"><td><Link href={`/stock/documents/${r.id}`}>{when(r.createdAt)}</Link></td><td className="num">{r.lines}</td><td className="num">{money(r.value)}</td></tr>)}
              </tbody>
            </table>
          </div>
          {edit ? <p className="muted" data-testid="send-back">{t('pSendBack')}: {o.receipts.map((r, i) => <span key={r.id}>{i ? ', ' : ''}<Link href={`/purchasing/returns/new?order=${o.id}&receipt=${r.id}`} data-testid="send-back-link">{when(r.createdAt)}</Link></span>)}</p> : null}
        </section>
      ) : null}
      {edit && o.status === 'sent' ? <Receive order={o} /> : null}
    </>
  );
}

// What arrived (WS-057): of each line still open, how much and at what it really cost. It goes
// once, under an id this page made (PUT .../receipts/:id): a second press or a lost answer
// cannot bring the goods in twice. A line left empty did not come. More than was ordered may
// come; the backend takes what the page says arrived.
function Receive({ order: o }: { order: Order }) {
  const { t, name, lang } = useWords();
  const router = useRouter();
  const [id] = useState(() => crypto.randomUUID());
  const open = o.lines.filter((l) => l.received < l.quantity);
  const [rows, setRows] = useState(() => open.map((l) => ({ quantity: quantityText(l.quantity - l.received), unitCost: moneyText(l.unitCost), batchNo: '', expiry: '' })));
  const [problems, setProblems] = useState<Record<string, Word>>({});
  const [said, setSaid] = useState<string | null>(null);
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState(false);
  const change = (i: number, patch: Partial<(typeof rows)[number]>) => { setAsked(false); setRows(rows.map((r, n) => (n === i ? { ...r, ...patch } : r))); };
  const send = async () => {
    const wrong: Record<string, Word> = {};
    const lines = rows.flatMap((r, i) => {
      if (!r.quantity.trim()) return [];
      const quantity = parseQuantity(r.quantity);
      const unitCost = parseMoney(r.unitCost);
      if (!quantity) wrong[`receive-${i}-quantity`] = 'needQuantity';
      if (unitCost === null) wrong[`receive-${i}-cost`] = 'needCost';
      if (r.expiry.trim() && (!/^\d{4}-\d{2}-\d{2}$/.test(r.expiry.trim()) || Number.isNaN(Date.parse(r.expiry.trim())))) wrong[`receive-${i}-expiry`] = 'badDate';
      return [{ lineId: open[i]!.id, quantity: quantity!, unitCost: unitCost!, ...(r.batchNo.trim() ? { batchNo: r.batchNo.trim() } : {}), ...(r.expiry.trim() ? { expiry: r.expiry.trim() } : {}) }];
    });
    if (!lines.length && !Object.keys(wrong).length) wrong.lines = 'pNothingArrived';
    setProblems(wrong);
    setSaid(null);
    if (Object.keys(wrong).length) return setAsked(false);
    if (!asked) return setAsked(true);
    setBusy(true);
    try {
      await api('PUT', `/purchase-orders/${o.id}/receipts/${id}`, { lines });
      router.refresh();
    } catch (err) {
      setSaid(explain(err, lang));
      setAsked(false);
      setBusy(false);
    }
  };
  const wrongAt = (key: string) => (problems[key] ? t(problems[key]) : null);
  return (
    <section className="card" data-testid="receive">
      <h2>{t('pReceive')}</h2>
      <p className="muted">{t('pReceiveHint')}</p>
      {open.map((l, i) => (
        <div className="variant" key={l.id} data-testid="receive-line" data-name={lineName(l, name)}>
          <strong>{lineName(l, name)}</strong>
          <div className="grid">
            <Field id={`receive-${i}-quantity`} label={`${t('pArrivedNow')}${l.unit ? ` (${l.unit})` : ''}`} value={rows[i]!.quantity} onChange={(v) => change(i, { quantity: v })} error={wrongAt(`receive-${i}-quantity`)} disabled={busy} numeric width="short" />
            <Field id={`receive-${i}-cost`} label={t('colUnitCost')} value={rows[i]!.unitCost} onChange={(v) => change(i, { unitCost: v })} error={wrongAt(`receive-${i}-cost`)} disabled={busy} numeric width="short" />
            <Field id={`receive-${i}-batch`} label={t('batchNo')} value={rows[i]!.batchNo} onChange={(v) => change(i, { batchNo: v })} disabled={busy} />
            <Field id={`receive-${i}-expiry`} label={t('expiryDate')} value={rows[i]!.expiry} onChange={(v) => change(i, { expiry: v })} error={wrongAt(`receive-${i}-expiry`)} hint="2027-06-30" disabled={busy} />
          </div>
        </div>
      ))}
      {problems.lines ? <Notice id="receive-problem" bad>{t(problems.lines)}</Notice> : null}
      {said ? <Notice id="receive-said" bad>{said}</Notice> : null}
      <div className="bar">
        {asked ? (
          <>
            <Button id="receive-yes" kind="danger" disabled={busy} onClick={() => void send()}>{t('pReallyReceive')}</Button>
            <Button id="receive-no" kind="quiet" disabled={busy} onClick={() => setAsked(false)}>{t('cancel')}</Button>
          </>
        ) : <Button id="receive-submit" kind="main" disabled={busy} onClick={() => void send()}>{t('pReceiveGoods')}</Button>}
      </div>
    </section>
  );
}

// The order on A4 paper (the sheet and print styles of chapter 28). Costs are the order's own;
// the one sum on it is the order's value, as the backend gave it.
export function OrderSheet({ order: o, shop }: { order: Order; shop: Shop }) {
  const { t, money, quantity, when, name } = useWords();
  return (
    <>
      <div className="bar no-print">
        <Link href={`/purchasing/${o.id}`} data-testid="back">{t('pBackToOrder')}</Link>
        <span className="grow" />
        <Button id="print" kind="main" onClick={() => window.print()}>{t('sPrint')}</Button>
      </div>
      <article className="sheet" data-testid="order-sheet">
        <header>
          <div>
            <h1 data-testid="sheet-shop">{shop.name}</h1>
            {shop.nameBn ? <p>{shop.nameBn}</p> : null}
            {shop.address ? <p>{shop.address}</p> : null}
            {shop.phone ? <p>{t('phone')}: {shop.phone}</p> : null}
          </div>
          <div className="right">
            <h2>{t('pPurchaseOrder')}</h2>
            <p data-testid="sheet-number"><strong>{o.number}</strong></p>
            <p>{when(o.sentAt ?? o.createdAt)}</p>
            {o.status === 'draft' || o.status === 'cancelled' ? <p data-testid="sheet-state"><strong>{t(ORDER_STATE[o.status])}</strong></p> : null}
          </div>
        </header>
        <section data-testid="sheet-supplier">
          <strong>{t('pTo')}</strong>
          <p>{o.supplierName}</p>
          {o.supplierAddress ? <p>{o.supplierAddress}</p> : null}
          {o.supplierPhone ? <p>{t('phone')}: {o.supplierPhone}</p> : null}
        </section>
        <table>
          <thead><tr><th>#</th><th>{t('sDescription')}</th><th className="num">{t('colQuantity')}</th><th className="num">{t('colUnitCost')}</th></tr></thead>
          <tbody>
            {o.lines.map((l) => <tr key={l.id} data-testid="sheet-line"><td>{l.lineNo}</td><td>{lineName(l, name)}</td><td className="num">{quantity(l.quantity)} {l.unit ?? ''}</td><td className="num">{money(l.unitCost)}</td></tr>)}
          </tbody>
          <tfoot><tr data-testid="sheet-total"><td colSpan={3}>{t('rTotal')}</td><td className="num">৳ {money(o.value)}</td></tr></tfoot>
        </table>
        {o.note ? <section data-testid="sheet-note"><strong>{t('colNote')}</strong><p>{o.note}</p></section> : null}
      </article>
    </>
  );
}

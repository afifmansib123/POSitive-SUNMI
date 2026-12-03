'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, explain } from '@/lib/api';
import { parseQuantity, quantityText } from '@/lib/money';
import { Button, Field, Notice } from '@/ui/bits';
import { useWords } from '@/ui/Words';
import { STATE } from './TransferList';
import type { Transfer, TransferLine } from './types';

const dated = (l: TransferLine) => l.batches.map((b) => [b.batchNo, b.expiry].filter(Boolean).join(' ')).filter(Boolean).join(', ');

// A transfer as it is stored. While it is on the way, the shop it was sent to says here how
// much of every line arrived, and the shop that sent it can take it back. Nothing is worked out
// on this page except "sent less arrived" while the form is being filled in; what is stored is
// the backend's.
export function TransferView({ transfer: x }: { transfer: Transfer }) {
  const { t, name, money, quantity, when, can, lang } = useWords();
  const router = useRouter();
  const [arrived, setArrived] = useState<string[]>(() => x.items.map(() => ''));
  const [wrong, setWrong] = useState<boolean[]>([]);
  const [asked, setAsked] = useState<'receive' | 'cancel' | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const onTheWay = x.status === 'in_transit';
  const receiving = onTheWay && x.side === 'to' && can('STOCK_DOCUMENTS');
  const read = (i: number) => { const q = parseQuantity(arrived[i] ?? ''); return q === null || q > x.items[i]!.quantity ? null : q; };
  const short = x.items.filter((l, i) => { const q = read(i); return q !== null && q < l.quantity; }).length;

  const act = async (what: 'receive' | 'cancel') => {
    setSaid(null);
    if (what === 'receive') {
      const bad = x.items.map((_, i) => read(i) === null);
      setWrong(bad);
      if (bad.some(Boolean)) return setAsked(null);
    }
    if (asked !== what) return setAsked(what);
    setBusy(true);
    try {
      await api('PUT', `/stock-transfers/${x.id}/${what}`, what === 'receive' ? { lines: x.items.map((l, i) => ({ lineNo: l.lineNo, received: read(i)! })) } : {});
      setAsked(null);
      router.refresh();
    } catch (err) {
      setSaid(explain(err, lang));
      setAsked(null);
      router.refresh(); // somebody else may have received it or taken it back
    }
    setBusy(false);
  };
  const shop = (s: { name: string; code: string }) => `${s.name} (${s.code})`;

  return (
    <>
      <p><Link href="/stock/transfers" data-testid="back">{t('trBack')}</Link></p>
      {onTheWay ? <Notice id="on-the-way" bad={false}>{x.side === 'from' ? t('trWaiting', { shop: shop(x.to) }) : t('trIncoming', { shop: shop(x.from) })}</Notice> : null}
      <section className="card" data-testid="transfer" data-state={x.status} data-side={x.side}>
        <div className="bar">
          <h2 className="grow" data-testid="transfer-title">{t('trTitle')} {x.number}</h2>
          <Link className="button" data-testid="transfer-print" href={`/stock/transfers/${x.id}/print`}>{t('pOnPaper')}</Link>
        </div>
        <div className="grid">
          <div className="field"><span>{t('colState')}</span><output data-testid="transfer-state">{t(STATE[x.status])}</output></div>
          <div className="field"><span>{t('trFrom')}</span><output data-testid="transfer-from">{shop(x.from)}</output></div>
          <div className="field"><span>{t('trTo')}</span><output data-testid="transfer-to">{shop(x.to)}</output></div>
          <div className="field"><span>{t('trSentAt')}</span><output>{when(x.sentAt)}{x.sentByName ? ` · ${x.sentByName}` : ''}</output></div>
          {x.receivedAt ? <div className="field"><span>{t('trReceivedAt')}</span><output data-testid="transfer-received-at">{when(x.receivedAt)}{x.receivedByName ? ` · ${x.receivedByName}` : ''}</output></div> : null}
          <div className="field"><span>{t('trValue')}</span><output data-testid="transfer-value">৳ {money(x.value)}</output></div>
          {x.status === 'received' ? <div className="field"><span>{t('trDifferenceValue')}</span><output data-testid="transfer-difference" className={x.differenceValue ? 'bad' : ''}>৳ {money(x.differenceValue)}</output></div> : null}
          {x.note ? <div className="field"><span>{t('colNote')}</span><output data-testid="transfer-note">{x.note}</output></div> : null}
        </div>
        <div className="scroll">
          <table data-testid="lines">
            <thead>
              <tr>
                <th>{t('colName')}</th><th className="num">{t('trSentQty')}</th><th className="num">{t('colUnitCost')}</th><th>{t('colBatch')}</th>
                {x.status === 'received' ? <><th className="num">{t('trArrived')}</th><th className="num">{t('trShort')}</th></> : null}
                {receiving ? <th>{t('trArrived')}</th> : null}
              </tr>
            </thead>
            <tbody>
              {x.items.map((l, i) => (
                <tr key={l.lineNo} data-testid="line">
                  <td>{name(l.name ?? '?', l.nameBn)}{l.variantName ? <span className="muted"> {l.variantName}</span> : null}</td>
                  <td className="num">{quantity(l.quantity)} {l.unit ?? ''}</td>
                  <td className="num">{money(l.unitCost)}</td>
                  <td>{dated(l)}</td>
                  {x.status === 'received' ? <><td className="num">{quantity(l.received ?? 0)}</td><td className={`num ${l.difference ? 'bad' : ''}`}>{quantity(l.difference ?? 0)}</td></> : null}
                  {receiving ? <td><Field id={`arrived-${i}`} label={t('trArrived')} value={arrived[i] ?? ''} onChange={(v) => { setAsked(null); setArrived(arrived.map((a, n) => (n === i ? v : a))); }} error={wrong[i] ? t('trNeedArrived') : null} disabled={busy} numeric width="short" /></td> : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {said ? <Notice id="transfer-said" bad>{said}</Notice> : null}
        {receiving ? (
          <>
            {asked === 'receive' && short ? <Notice id="short-note" bad>{t('trShortNote', { n: short })}</Notice> : null}
            <div className="bar">
              {asked === 'receive' ? (
                <>
                  <Button id="receive-yes" kind="danger" disabled={busy} onClick={() => void act('receive')}>{t('trReallyReceive')}</Button>
                  <Button id="receive-no" kind="quiet" disabled={busy} onClick={() => setAsked(null)}>{t('cancel')}</Button>
                </>
              ) : (
                <>
                  <Button id="receive" kind="main" disabled={busy} onClick={() => void act('receive')}>{t('trReceive')}</Button>
                  <Button id="all-arrived" disabled={busy} onClick={() => { setWrong([]); setArrived(x.items.map((l) => quantityText(l.quantity))); }}>{t('trAllArrived')}</Button>
                </>
              )}
            </div>
          </>
        ) : null}
        {onTheWay && x.side === 'from' && can('STOCK_DOCUMENTS') ? (
          <div className="bar">
            {asked === 'cancel' ? (
              <>
                <Button id="take-back-yes" kind="danger" disabled={busy} onClick={() => void act('cancel')}>{t('trReallyCancel')}</Button>
                <Button id="take-back-no" kind="quiet" disabled={busy} onClick={() => setAsked(null)}>{t('cancel')}</Button>
              </>
            ) : <Button id="take-back" disabled={busy} onClick={() => void act('cancel')}>{t('trCancel')}</Button>}
          </div>
        ) : null}
      </section>
    </>
  );
}

// The same transfer on A4 (WS-061): what travels with the goods, with a place for both shops to sign.
export function TransferSheet({ transfer: x }: { transfer: Transfer }) {
  const { t, money, quantity, when, name } = useWords();
  const done = x.status === 'received';
  return (
    <>
      <div className="bar no-print">
        <Link href={`/stock/transfers/${x.id}`} data-testid="back">{t('trBackToOne')}</Link>
        <span className="grow" />
        <Button id="print" kind="main" onClick={() => window.print()}>{t('sPrint')}</Button>
      </div>
      <article className="sheet" data-testid="transfer-sheet">
        <header>
          <div>
            <h1 data-testid="sheet-shop">{x.from.name}</h1>
            <p>{t('trFrom')}: {x.from.name} ({x.from.code})</p>
            <p data-testid="sheet-to">{t('trTo')}: {x.to.name} ({x.to.code})</p>
          </div>
          <div className="right">
            <h2>{t('trTitle')}</h2>
            <p data-testid="sheet-number"><strong>{x.number}</strong></p>
            <p>{when(x.sentAt)}</p>
            <p data-testid="sheet-state">{t(STATE[x.status])}</p>
          </div>
        </header>
        <table>
          <thead><tr><th>#</th><th>{t('sDescription')}</th><th>{t('colBatch')}</th><th className="num">{t('trSentQty')}</th><th className="num">{t('colUnitCost')}</th><th className="num">{t('trArrived')}</th></tr></thead>
          <tbody>
            {x.items.map((l) => (
              <tr key={l.lineNo} data-testid="sheet-line">
                <td>{l.lineNo}</td><td>{name(l.name ?? '?', l.nameBn)}{l.variantName ? ` ${l.variantName}` : ''}</td><td>{dated(l)}</td>
                <td className="num">{quantity(l.quantity)} {l.unit ?? ''}</td><td className="num">{money(l.unitCost)}</td>
                <td className="num">{done ? quantity(l.received ?? 0) : ''}</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr data-testid="sheet-total"><td colSpan={4}>{t('trValue')}</td><td className="num">৳ {money(x.value)}</td><td /></tr></tfoot>
        </table>
        {x.note ? <section data-testid="sheet-note"><p>{x.note}</p></section> : null}
        <section className="signatures">
          <p>{t('trSentBy')}: {x.sentByName ?? ''} ____________________</p>
          <p>{t('trReceivedBy')}: {x.receivedByName ?? ''} ____________________</p>
        </section>
        <footer>{t('trSheetFoot')}</footer>
      </article>
    </>
  );
}

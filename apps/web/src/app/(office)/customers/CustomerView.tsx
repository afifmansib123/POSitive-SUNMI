'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, ApiError, explain } from '@/lib/api';
import { adjustment, checkCustomer } from '@/lib/customers';
import { allPages, type Cell, type Table } from '@/lib/export';
import type { Paged } from '@/lib/types';
import type { Word } from '@/lib/words';
import { Button, Field, Notice, Pick, Remove } from '@/ui/bits';
import { ExportButton, ReportTable, Tiles } from '@/ui/Report';
import { useWords } from '@/ui/Words';
import type { SaleRow } from '../sales/types';
import type { CreditEntry, CustomerDetail, Ledger } from './types';

const M = (money: number): Cell => ({ money });
const TYPE: Record<CreditEntry['type'], Word> = { refund: 'cuType_refund', sale: 'cuType_sale', adjustment: 'cuType_adjustment' };

// One customer. Three things can be done here, each by itself: change who they are, take them
// off the list, and put their store credit right by hand. The page is drawn from what the
// backend holds and fetched again after each; nothing is added up here.
export function CustomerView({ customer: c, ledger, sales }: { customer: CustomerDetail; ledger: Ledger; sales: Paged<SaleRow> }) {
  const { t, can, money, when, lang } = useWords();
  const router = useRouter();
  const edit = can('CUSTOMERS_EDIT');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ at: 'customer' | 'credit'; bad: boolean; text: string; conflict?: boolean } | null>(null);
  const act = async (at: 'customer' | 'credit', change: () => Promise<unknown>, then: () => void = () => router.refresh()) => {
    setBusy(true);
    setSaid(null);
    try {
      await change();
      setSaid({ at, bad: false, text: t('saved') });
      then();
    } catch (e) {
      setSaid({ at, bad: true, text: explain(e, lang), conflict: e instanceof ApiError && e.key === 'VERSION_CONFLICT' });
    }
    setBusy(false);
  };
  const saidAt = (at: 'customer' | 'credit') => (said?.at === at ? (
    <Notice id={`${at}-said`} bad={said.bad}>{said.text} {said.conflict ? <Button id={`${at}-reload`} kind="quiet" onClick={() => { setSaid(null); router.refresh(); }}>{t('reload')}</Button> : null}</Notice>
  ) : null);

  const entries = (rows: CreditEntry[]): Table => ({
    id: 'ledger', title: t('cuLedger'), head: [t('rWhen'), t('cuWhat'), t('cuDocument'), t('cuShop'), t('cuBy'), t('rReason'), t('rAmount'), t('cuBalance')],
    rows: rows.map((e) => [
      { when: e.at }, t(TYPE[e.type]),
      // A document of this shop is a link; one of the owner's other shop is its number (chapter 37).
      !e.here ? e.invoiceNo ?? e.creditNoteNo : e.saleId && e.invoiceNo ? { text: e.invoiceNo, href: `/sales/${e.saleId}` } : e.refundId && e.creditNoteNo ? { text: e.creditNoteNo, href: `/sales/returns/${e.refundId}` } : null,
      e.shopCode, e.by, e.reason, M(e.amount), M(e.balanceAfter),
    ]),
  });
  const bought = (rows: SaleRow[]): Table => ({
    id: 'purchases', title: t('cuBought'), head: [t('rNumber'), t('rWhen'), t('deviceCode'), t('rTotal'), t('rVatCol')],
    rows: rows.map((s) => [{ text: s.invoiceNo, href: `/sales/${s.id}` }, { when: s.soldAt }, s.terminalCode, M(s.total), M(s.vat)]),
  });
  // every entry and every purchase, not only the fifty newest that the page shows
  const exported = async () => [
    entries((await allPages<CreditEntry>((path) => api<Ledger>('GET', path), `/customers/${c.id}/credit`, 100))),
    bought(await allPages<SaleRow>((path) => api('GET', path), `/sales?customerId=${c.id}`, 100)),
  ];
  return (
    <>
      <div className="bar">
        <Link href="/customers" data-testid="back">{t('cuBack')}</Link>
        <span className="grow" />
        <ExportButton fileName={`${c.code}.xlsx`} more={exported} />
      </div>
      <section className="card">
        <h2 data-testid="customer-name">{c.name}</h2>
        <CustomerForm key={c.version} c={c} edit={edit} busy={busy}
          onSave={(patch) => void act('customer', () => api('PATCH', `/customers/${c.id}`, { ...patch, version: c.version }))}
          onRemove={() => void act('customer', () => api('DELETE', `/customers/${c.id}`), () => router.push('/customers'))} />
        {saidAt('customer')}
      </section>
      <Tiles tiles={[
        { id: 'credit', label: t('cuCredit'), value: `${c.creditBalance < 0 ? '-' : ''}${money(Math.abs(c.creditBalance))}` },
        { id: 'purchases', label: t('cuPurchases'), value: String(c.purchases), note: c.lastSoldAt ? t('cuLast', { when: when(c.lastSoldAt) }) : undefined },
        { id: 'spent', label: t('cuSpent'), value: money(c.spent) },
        { id: 'returned', label: t('rRefunded'), value: money(c.refunded) },
      ]} />
      {can('STORE_CREDIT_ADJUST') ? (
        <section className="card">
          <h2>{t('cuAdjust')}</h2>
          <p className="muted">{t('cuAdjustIntro')}</p>
          <AdjustForm key={ledger.total} busy={busy} onAdjust={(body) => void act('credit', () => api('POST', `/customers/${c.id}/credit`, body))} />
          {saidAt('credit')}
        </section>
      ) : null}
      <ReportTable table={entries(ledger.items)} empty={t('cuNoEntries')} />
      {ledger.total > ledger.items.length ? <p className="muted" data-testid="ledger-more">{t('cuShowing', { n: ledger.items.length, total: ledger.total })}</p> : null}
      <ReportTable table={bought(sales.items)} empty={t('cuNoPurchases')} />
      {sales.total > sales.items.length ? <p className="muted" data-testid="purchases-more">{t('cuShowing', { n: sales.items.length, total: sales.total })}</p> : null}
    </>
  );
}

function CustomerForm({ c, edit, busy, onSave, onRemove }: { c: CustomerDetail; edit: boolean; busy: boolean; onSave: (patch: object) => void; onRemove: () => void }) {
  const { t } = useWords();
  const [f, setF] = useState({ name: c.name, phone: c.phone, note: c.note ?? '' });
  const [problems, setProblems] = useState<ReturnType<typeof checkCustomer>>({});
  const save = () => {
    const found = checkCustomer(f);
    setProblems(found);
    // an emptied note is taken away (null)
    if (!found.name && !found.phone) onSave({ name: f.name.trim(), phone: f.phone, note: f.note.trim() || null });
  };
  return (
    <div className="grid">
      <div className="field short"><span>{t('cuCode')}</span><output data-testid="customer-code">{c.code}</output></div>
      <Field id="customer-name-field" label={t('cuName')} value={f.name} onChange={(v) => setF({ ...f, name: v })} error={problems.name ? t(problems.name) : null} disabled={!edit || busy} />
      <Field id="customer-phone" label={t('phone')} value={f.phone} onChange={(v) => setF({ ...f, phone: v })} hint={t('cuPhoneHint')} error={problems.phone ? t(problems.phone) : null} disabled={!edit || busy} />
      <Field id="customer-note" label={t('colNote')} value={f.note} onChange={(v) => setF({ ...f, note: v })} disabled={!edit || busy} width="long" />
      {edit ? (
        <div className="field actions">
          <Button id="customer-save" disabled={busy} onClick={save}>{t('save')}</Button>
          <Remove id="customer-remove" disabled={busy} onConfirm={onRemove} />
        </div>
      ) : null}
    </div>
  );
}

function AdjustForm({ busy, onAdjust }: { busy: boolean; onAdjust: (body: { amount: number; reason: string }) => void }) {
  const { t } = useWords();
  const [f, setF] = useState({ direction: 'give' as 'give' | 'take', amount: '', reason: '' });
  const [problems, setProblems] = useState<{ amount?: Word; reason?: Word }>({});
  const go = () => {
    const amount = adjustment(f.direction, f.amount);
    const found = { ...(amount === null ? { amount: 'cuBadAmount' as const } : {}), ...(f.reason.trim() ? {} : { reason: 'cuNeedReason' as const }) };
    setProblems(found);
    if (amount !== null && f.reason.trim()) onAdjust({ amount, reason: f.reason.trim() });
  };
  return (
    <div className="grid">
      <Pick id="credit-direction" label={t('cuDirection')} value={f.direction} onChange={(v) => setF({ ...f, direction: v as 'give' | 'take' })} options={[{ value: 'give', label: t('cuGive') }, { value: 'take', label: t('cuTake') }]} disabled={busy} />
      <Field id="credit-amount" label={t('rAmount')} value={f.amount} onChange={(v) => setF({ ...f, amount: v })} error={problems.amount ? t(problems.amount) : null} disabled={busy} numeric width="short" />
      <Field id="credit-reason" label={t('rReason')} value={f.reason} onChange={(v) => setF({ ...f, reason: v })} error={problems.reason ? t(problems.reason) : null} disabled={busy} width="long" />
      <div className="field actions"><Button id="credit-adjust" kind="main" disabled={busy} onClick={go}>{t('cuAdjustDo')}</Button></div>
    </div>
  );
}

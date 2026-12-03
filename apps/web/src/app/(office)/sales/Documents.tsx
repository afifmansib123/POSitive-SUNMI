'use client';

import Link from 'next/link';
import type { Cell, Table } from '@/lib/export';
import { hasWord, type Word } from '@/lib/words';
import { Notice } from '@/ui/bits';
import { ExportButton, ReportTable, Tiles } from '@/ui/Report';
import { useWords } from '@/ui/Words';
import type { Refund, Sale } from './types';

// One sale and one return, read. Every figure is the stored one: a sale is never priced again,
// and what came back is the sum of its credit notes (chapters 5 and 7). Nothing here can change
// either document.

const M = (money: number): Cell => ({ money });
const Q = (quantity: number): Cell => ({ quantity });
const named = (name: string | null, variantName: string | null) => `${name ?? '?'}${variantName ? ` · ${variantName}` : ''}`;

export function SaleView({ sale: s }: { sale: Sale }) {
  const { t, money, when, name, rate } = useWords();
  const signed = (poisha: number) => `${poisha < 0 ? '-' : ''}${money(Math.abs(poisha))}`; // a balance may be below zero (an offline sale)
  const type = (method: string) => (hasWord(`type_${method}`) ? t(`type_${method}` as Word) : method);
  const lines: Table = {
    id: 'lines', title: t('sLines'), head: [t('colName'), t('rQuantity'), t('colPrice'), t('rGross'), t('rDiscount'), t('rValue'), t('rRate'), t('rVatCol'), t('rTotal'), t('rCameBack')],
    rows: s.lines.map((l) => [named(name(l.name, l.nameBn), l.variantName), Q(l.quantity), M(l.price), M(l.gross), M(l.promotionDiscount + l.manualDiscount + l.orderDiscount), M(l.base), l.exempt ? t('exempt') : rate(l.vatRate), M(l.vat), M(l.total), Q(l.returned)]),
    foot: ['', null, null, M(s.gross), M(s.promotionDiscount + s.manualDiscount + s.orderPromotionDiscount + s.orderManualDiscount), M(s.base), null, M(s.vat), M(s.total), null],
  };
  const payments: Table = {
    id: 'payments', title: t('rPayments'), head: [t('rMethod'), t('methodType'), t('rAmount'), t('sTendered'), t('sChange'), t('sRounding'), t('sReference')],
    rows: s.payments.map((p) => [p.methodName, type(p.method), M(p.amount), p.tendered === null ? null : M(p.tendered), p.change === null ? null : M(p.change), M(p.rounding), [p.reference, p.approvalCode, p.last4 ? `···· ${p.last4}` : null].filter(Boolean).join(' · ')]),
  };
  // A credit note written in another shop of the owner (POS-134) is that shop's document: it is
  // named with its shop and not linked, because it is not opened from here. The column is there
  // only when there is such a note.
  const elsewhere = s.creditNotes.some((c) => c.takenBackAt);
  const back: Table = {
    id: 'credit-notes', title: t('rCreditNotes'), head: [t('rNumber'), t('rWhen'), t('rTotal'), t('rReason'), ...(elsewhere ? [t('sTakenBackAt')] : [])],
    rows: s.creditNotes.map((c) => [c.takenBackAt ? c.creditNoteNo : { text: c.creditNoteNo, href: `/sales/returns/${c.id}` }, { when: c.refundedAt }, M(c.total), c.reason, ...(elsewhere ? [c.takenBackAt ? `${c.takenBackAt.name} (${c.takenBackAt.code})` : t('sHere')] : [])]),
  };
  return (
    <>
      <div className="bar">
        <Link href="/sales" data-testid="back">{t('sBack')}</Link>
        <span className="grow" />
        <Link className="button" data-testid="to-invoice" href={`/sales/${s.id}/invoice`}>{t('sA4')}</Link>
        <ExportButton fileName={`${s.invoiceNo}.xlsx`} tables={[lines, payments, back]} />
      </div>
      <section className="card">
        <h2 data-testid="sale-number">{s.invoiceNo}</h2>
        <div className="grid">
          <div className="field"><span>{t('rWhen')}</span><output data-testid="sale-when">{when(s.soldAt)}</output></div>
          <div className="field"><span>{t('deviceCode')}</span><output data-testid="sale-terminal">{s.terminalCode ?? ''}{s.terminalName ? ` · ${s.terminalName}` : ''}</output></div>
          <div className="field"><span>{t('sSoldBy')}</span><output data-testid="sale-by">{s.employeeName ? `${s.employeeName}${s.staffNo ? ` (${s.staffNo})` : ''}` : t('sUnknownEmployee')}</output></div>
          {s.customer ? <div className="field"><span>{t('cuCustomer')}</span><output><Link href={`/customers/${s.customer.id}`} data-testid="sale-customer">{s.customer.name}</Link> · {s.customer.phone}</output></div> : null}
          {s.storeCredit ? <div className="field"><span>{t('cuCreditUsed')}</span><output data-testid="sale-credit">{t('cuCreditLeft', { amount: money(s.storeCredit.used), balance: signed(s.storeCredit.balanceAfter) })}</output></div> : null}
          {s.buyerName || s.buyerBin ? <div className="field"><span>{t('rBuyer')}</span><output data-testid="sale-buyer">{s.buyerName ?? ''}{s.buyerBin ? ` · ${t('rBin')} ${s.buyerBin}` : ''}</output></div> : null}
        </div>
        {s.offline ? <Notice id="sale-offline" bad={false}>{t('sOfflineNote')}</Notice> : null}
        {s.flagged ? <Notice id="sale-flags" bad={!s.reviewedAt}>{t(s.reviewedAt ? 'sReviewed' : 'sFlagged')}: {s.flags.map((f) => f.code).join(', ')}{s.reviewNote ? ` (${s.reviewNote})` : ''}</Notice> : null}
      </section>
      <Tiles tiles={[
        { id: 'total', label: t('rTotal'), value: money(s.total) },
        { id: 'vat', label: t('rVatCol'), value: money(s.vat), note: t('sBeforeVat', { base: money(s.base) }) },
        { id: 'refunded', label: t('rRefunded'), value: money(s.refunded), note: s.creditNotes.length ? t('sCreditNotesN', { n: s.creditNotes.length }) : undefined },
      ]} />
      <ReportTable table={lines} />
      <ReportTable table={payments} empty={t('rNothing')} />
      {s.creditNotes.length ? <ReportTable table={back} /> : null}
    </>
  );
}

const STOCK: Record<string, Word> = { restock: 'sRestock', loss: 'sWrittenOff', none: 'sNoStock' };
const STATUS: Record<string, Word> = { done: 'sPaidBack', pending: 'sPending', failed: 'sFailed' };

export function ReturnView({ refund: r }: { refund: Refund }) {
  const { t, money, when, name } = useWords();
  const signed = (poisha: number) => `${poisha < 0 ? '-' : ''}${money(Math.abs(poisha))}`; // a balance may be below zero (an offline sale)
  const type = (method: string) => (hasWord(`type_${method}`) ? t(`type_${method}` as Word) : method);
  const lines: Table = {
    id: 'lines', title: t('sCameBack'), head: [t('colName'), t('rQuantity'), t('sGoods'), t('rVatCol'), t('rTotal')],
    rows: r.lines.map((l) => [named(l.name === null ? null : name(l.name, l.nameBn), l.variantName), Q(l.quantity), STOCK[l.stock] ? t(STOCK[l.stock]!) : l.stock, M(l.vat), M(l.total)]),
    foot: ['', null, null, M(r.vat), M(r.total)],
  };
  const payments: Table = {
    id: 'payments', title: t('sMoneyBack'), head: [t('rMethod'), t('methodType'), t('rAmount'), t('sRounding'), t('sReference'), t('status')],
    rows: r.payments.map((p) => [p.methodName, type(p.method), M(p.amount), M(p.rounding), p.reference, STATUS[p.status] ? t(STATUS[p.status]!) : p.status]),
  };
  return (
    <>
      <div className="bar">
        <Link href="/sales/returns" data-testid="back">{t('sBackReturns')}</Link>
        <span className="grow" />
        <ExportButton fileName={`${r.creditNoteNo}.xlsx`} tables={[lines, payments]} />
      </div>
      <section className="card">
        <h2 data-testid="return-number">{r.creditNoteNo}</h2>
        <div className="grid">
          <div className="field"><span>{t('rWhen')}</span><output>{when(r.refundedAt)}</output></div>
          {/* a sale of another shop is not opened from here: its number, and who sold it */}
          <div className="field"><span>{t('rAgainst')}</span><output>{r.otherShop ? <span data-testid="return-sale">{r.invoiceNo}</span> : <Link href={`/sales/${r.saleId}`} data-testid="return-sale">{r.invoiceNo}</Link>}</output></div>
          {r.otherShop ? <div className="field"><span>{t('sSoldAt')}</span><output data-testid="return-sold-at">{name(r.otherShop.name, r.otherShop.nameBn)} ({r.otherShop.code})</output></div> : null}
          <div className="field"><span>{t('deviceCode')}</span><output>{r.terminalCode ?? ''}{r.terminalName ? ` · ${r.terminalName}` : ''}</output></div>
          <div className="field"><span>{t('sTakenBackBy')}</span><output data-testid="return-by">{r.employeeName ?? t('sUnknownEmployee')}</output></div>
          {r.customer ? <div className="field"><span>{t('cuCustomer')}</span><output><Link href={`/customers/${r.customer.id}`} data-testid="return-customer">{r.customer.name}</Link> · {r.customer.phone}</output></div> : null}
          {r.storeCredit ? <div className="field"><span>{t('cuCreditGiven')}</span><output data-testid="return-credit">{t('cuCreditNow', { amount: money(r.storeCredit.issued), balance: signed(r.storeCredit.balanceAfter) })}</output></div> : null}
          <div className="field long"><span>{t('rReason')}</span><output data-testid="return-reason">{r.reason ?? ''}</output></div>
        </div>
        {r.otherShop ? <Notice id="return-other-shop" bad={false}>{t('sSoldAtNote', { shop: name(r.otherShop.name, r.otherShop.nameBn) })}</Notice> : null}
        {r.flagged ? <Notice id="return-flags" bad>{t('sFlagged')}: {r.flags.map((f) => f.code).join(', ')}</Notice> : null}
      </section>
      <Tiles tiles={[{ id: 'total', label: t('rRefunded'), value: money(r.total) }, { id: 'vat', label: t('rVatCol'), value: money(r.vat), note: t('sBeforeVat', { base: money(r.base) }) }]} />
      <ReportTable table={lines} />
      <ReportTable table={payments} empty={t('rNothing')} />
    </>
  );
}

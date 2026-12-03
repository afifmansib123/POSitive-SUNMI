'use client';

import Link from 'next/link';
import { api } from '@/lib/api';
import type { Cell, Table } from '@/lib/export';
import { hasWord, type Word } from '@/lib/words';
import { Button, Notice } from '@/ui/bits';
import { ExportButton, ReportTable, Tiles } from '@/ui/Report';
import { useWords } from '@/ui/Words';
import type { Attention, DailyClose, Items, Overview, Payments, StockReport, StoreCredit, Vat } from './types';

// The seven reports of chapter 9, on the screen. Each takes what the backend answered and
// arranges it into tiles and tables; none adds, prices or taxes anything. The one sum made here
// is a foot row adding up a column the backend sent row by row, so that the eye need not.
// Every table shown is in the Excel file, as it is shown.

const M = (money: number): Cell => ({ money });
const Q = (quantity: number): Cell => ({ quantity });
const sum = <T,>(rows: T[], pick: (row: T) => number) => rows.reduce((total, row) => total + pick(row), 0);
const file = (name: string, r: { from?: string; to?: string; day?: string }) => `${name}-${r.day ?? (r.from === r.to ? r.from : `${r.from}-to-${r.to}`)}.xlsx`;

export function OverviewReport({ data: d }: { data: Overview }) {
  const { t, money } = useWords();
  const byDay: Table = {
    id: 'by-day', title: t('rByDay'), head: [t('rDay'), t('rSales'), t('rTotal'), t('rRefunds'), t('rRefunded'), t('rNet'), t('rVatCol')],
    rows: d.byDay.map((x) => [x.day, x.sales, M(x.total), x.refunds, M(x.refundTotal), M(x.net), M(x.vat)]),
    foot: ['', d.sales, M(d.total), d.refunds, M(d.refundTotal), M(d.net), M(d.vat)],
  };
  const byHour: Table = { id: 'by-hour', title: t('rByHour'), head: [t('rHour'), t('rSales'), t('rTotal')], rows: d.byHour.filter((h) => h.sales).map((h) => [`${String(h.hour).padStart(2, '0')}:00`, h.sales, M(h.total)]) };
  const figures: Table = {
    id: 'figures', title: t('rOverview'), head: [t('rFigure'), t('rAmount')],
    rows: [[t('rSales'), d.sales], [t('rTotal'), M(d.total)], [t('rRefunds'), d.refunds], [t('rRefunded'), M(d.refundTotal)], [t('rNet'), M(d.net)], [t('rNetVat'), M(d.netVat)], [t('rAverage'), M(d.averageSale)],
      [t('rPromotions'), M(d.promotions)], [t('rDiscounts'), M(d.discounts)], [t('rBeforeVat'), M(d.netBase)], [t('rCost'), M(d.cost)], [t('rProfit'), M(d.profit)], [t('rOffline'), d.offline], [t('rFlagged'), d.flagged]],
  };
  return (
    <>
      <div className="bar"><span className="grow" /><ExportButton fileName={file('overview', d)} tables={[figures, byDay, byHour]} /></div>
      <Tiles tiles={[
        { id: 'net', label: t('rNet'), value: money(d.net), note: t('rSalesLess', { sales: money(d.total), refunds: money(d.refundTotal) }) },
        { id: 'sales', label: t('rSales'), value: String(d.sales), note: t('rAverageNote', { average: money(d.averageSale) }) },
        { id: 'refunds', label: t('rRefunds'), value: String(d.refunds), note: money(d.refundTotal) },
        { id: 'vat', label: t('rNetVat'), value: money(d.netVat) },
        { id: 'profit', label: t('rProfit'), value: `${d.profit < 0 ? '-' : ''}${money(Math.abs(d.profit))}`, note: t('rProfitNote', { base: money(d.netBase), cost: money(d.cost) }) },
        { id: 'discounts', label: t('rGivenAway'), value: money(d.discounts + d.promotions), note: t('rGivenNote', { discounts: money(d.discounts), promotions: money(d.promotions) }) },
        { id: 'offline', label: t('rOffline'), value: String(d.offline), note: d.flagged ? t('rFlaggedNote', { n: d.flagged }) : undefined },
      ]} />
      <ReportTable table={byDay} />
      <ReportTable table={byHour} empty={t('rNothing')} />
    </>
  );
}

export function ItemsReport({ data: d, query }: { data: Items; query: string }) {
  const { t } = useWords();
  const rows = d.rows;
  const table: Table = {
    id: 'items', title: t(d.by === 'item' ? 'rByItem' : 'rByCategory'),
    head: [t(d.by === 'item' ? 'colName' : 'category'), t('rSold'), t('rGross'), t('rDiscount'), t('rTotal'), t('rCameBack'), t('rRefunded'), t('rNet'), t('rCost'), t('rProfit')],
    rows: rows.map((x) => [`${x.name}${x.variantName ? ` · ${x.variantName}` : ''}`, Q(x.quantity), M(x.gross), M(x.discount), M(x.total), Q(x.returnedQuantity), M(x.returnedTotal), M(x.netTotal), M(x.cost), M(x.profit)]),
    foot: rows.length ? ['', null, M(sum(rows, (x) => x.gross)), M(sum(rows, (x) => x.discount)), M(sum(rows, (x) => x.total)), null, M(sum(rows, (x) => x.returnedTotal)), M(sum(rows, (x) => x.netTotal)), M(sum(rows, (x) => x.cost)), M(sum(rows, (x) => x.profit))] : undefined,
  };
  return (
    <>
      <div className="bar">
        <nav className="tabs grow">
          <Link href={`/reports/items?${query}&by=item`} data-testid="by-item" className={d.by === 'item' ? 'here' : ''}>{t('rByItem')}</Link>
          <Link href={`/reports/items?${query}&by=category`} data-testid="by-category" className={d.by === 'category' ? 'here' : ''}>{t('rByCategory')}</Link>
        </nav>
        <ExportButton fileName={file(`sales-by-${d.by}`, d)} tables={[table]} />
      </div>
      <ReportTable table={table} empty={t('rNothing')} />
    </>
  );
}

export function PaymentsReport({ data: d }: { data: Payments }) {
  const { t } = useWords();
  const type = (method: string) => (hasWord(`type_${method}`) ? t(`type_${method}` as Word) : method);
  const table: Table = {
    id: 'payments', title: t('rPayments'),
    head: [t('rMethod'), t('methodType'), t('rCount'), t('rGross'), t('rFee'), t('rNetOfFee'), t('rRefunds'), t('rRefunded'), t('rFeeBack'), t('rExpected')],
    rows: d.rows.map((x) => [x.name, type(x.method), x.payments, M(x.gross), M(x.fee), M(x.net), x.refunds, M(x.refunded), M(x.feeReturned), M(x.expected)]),
    foot: d.rows.length ? ['', '', sum(d.rows, (x) => x.payments), M(d.totals.gross), M(d.totals.fee), M(d.totals.net), sum(d.rows, (x) => x.refunds), M(d.totals.refunded), M(d.totals.feeReturned), M(d.totals.expected)] : undefined,
  };
  const waiting = sum(d.rows, (x) => x.refundsPending);
  return (
    <>
      <div className="bar"><p className="muted grow">{t('rPaymentsIntro')}</p><ExportButton fileName={file('payments', d)} tables={[table]} /></div>
      {waiting ? <Notice id="refunds-pending" bad>{t('rRefundsPending', { n: waiting })}</Notice> : null}
      <ReportTable table={table} empty={t('rNothing')} />
    </>
  );
}

// Store credit (WS-081). Two different things on one page, and the words say which: what the
// shop owes its customers NOW (whatever days are asked for), and what moved within those days.
export function StoreCreditReport({ data: d }: { data: StoreCredit }) {
  const { t, money } = useWords();
  const signed = (poisha: number) => `${poisha < 0 ? '-' : ''}${money(Math.abs(poisha))}`;
  const moved: Table = {
    id: 'credit-moved', title: t('rcMoved'), head: [t('cuWhat'), t('rCount'), t('rAmount')],
    rows: [[t('rcIssued'), d.issued.entries, M(d.issued.amount)], [t('rcUsed'), d.used.entries, M(d.used.amount)], [t('rcAdjusted'), d.adjusted.entries, M(d.adjusted.amount)]],
  };
  const holders: Table = {
    id: 'credit-holders', title: t('rcHolders'), head: [t('cuCode'), t('cuName'), t('phone'), t('cuCredit')],
    rows: d.holders.map((h) => [h.code, { text: h.name, href: `/customers/${h.id}` }, h.phone, M(h.balance)]),
  };
  return (
    <>
      <div className="bar"><p className="muted grow">{t('rcIntro')}</p><ExportButton fileName={file('store-credit', d)} tables={[moved, holders]} /></div>
      <Tiles tiles={[
        { id: 'outstanding', label: t('rcOutstanding'), value: signed(d.outstanding), note: t('rcCustomers', { n: d.customers }) },
        { id: 'issued', label: t('rcIssued'), value: money(d.issued.amount) },
        { id: 'used', label: t('rcUsed'), value: money(d.used.amount) },
        { id: 'adjusted', label: t('rcAdjusted'), value: signed(d.adjusted.amount) },
      ]} />
      <ReportTable table={moved} />
      <ReportTable table={holders} empty={t('rcNoHolders')} />
    </>
  );
}

const SHOWN = 200; // documents listed on the page; all of them are in the files
const LIMIT = 5000; // what the VAT report of chapter 9 answers at most (report.service.ts, vat)

export function VatReport({ data: d }: { data: Vat }) {
  const { t, rate } = useWords();
  const byRate: Table = {
    id: 'by-rate', title: t('rByRate'),
    head: [t('rRate'), t('rSalesValue'), t('rSalesVat'), t('rCreditValue'), t('rCreditVat'), t('rNetValue'), t('rNetSd'), t('rNetVat')],
    rows: d.byRate.map((x) => [x.exempt ? t('exempt') : `${rate(x.vatRate)}${x.sdRate ? ` + ${rate(x.sdRate)}` : ''}`, M(x.sales.base), M(x.sales.vat), M(x.creditNotes.base), M(x.creditNotes.vat), M(x.net.base), M(x.net.sd), M(x.net.vat)]),
    foot: d.byRate.length ? ['', null, M(d.totals.salesVat), null, M(d.totals.creditNoteVat), M(d.totals.netBase), M(d.totals.netSd), M(d.totals.netVat)] : undefined,
  };
  const documents = (shown: number): Table => ({
    id: 'invoices', title: t('rInvoices'), head: [t('rNumber'), t('rWhen'), t('rBuyer'), t('rBin'), t('rValue'), t('rSd'), t('rVatCol'), t('rTotal'), t('rNote')],
    rows: d.invoices.slice(0, shown).map((x) => [x.type === 'void' ? x.number : { text: x.number, href: `/sales?number=${encodeURIComponent(x.number)}` }, { when: x.at }, x.buyer_name, x.buyer_bin, M(x.base), M(x.sd), M(x.vat), M(x.total), x.type === 'void' ? `${t('rVoid')}: ${x.note ?? ''}` : null]),
  });
  const credits = (shown: number): Table => ({
    id: 'credit-notes', title: t('rCreditNotes'), head: [t('rNumber'), t('rWhen'), t('rAgainst'), t('rValue'), t('rSd'), t('rVatCol'), t('rTotal'), t('rNote')],
    rows: d.creditNotes.slice(0, shown).map((x) => [x.number, { when: x.at }, x.invoice_no, M(x.base), M(x.sd), M(x.vat), M(x.total), x.note]),
  });
  // The file for the VAT return is the backend's own (one line per document, chapter 9).
  const csv = async () => {
    const { filename, csv: text } = await api<{ filename: string; csv: string }>('GET', `/reports/vat?from=${d.from}&to=${d.to}&format=csv`);
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
    link.download = filename;
    link.click();
    URL.revokeObjectURL(link.href);
  };
  return (
    <>
      <div className="bar">
        <span className="grow" />
        <Button id="vat-csv" kind="quiet" onClick={() => void csv()}>{t('rVatFile')}</Button>
        <ExportButton fileName={file('vat', d)} tables={[byRate, documents(Infinity), credits(Infinity)]} />
      </div>
      <ReportTable table={byRate} empty={t('rNothing')} />
      {/* the backend's report stops at 5,000 documents: say so instead of handing out a short file in silence */}
      {d.invoices.length >= LIMIT || d.creditNotes.length >= LIMIT ? <Notice id="invoices-cut" bad>{t('sInvoicesCut', { n: LIMIT })}</Notice> : null}
      <ReportTable table={documents(SHOWN)} empty={t('rNothing')} />
      {d.invoices.length > SHOWN ? <p className="muted" data-testid="invoices-more">{t('rMoreInFile', { n: d.invoices.length - SHOWN })}</p> : null}
      <ReportTable table={credits(SHOWN)} empty={t('rNothing')} />
    </>
  );
}

export function AttentionReport({ data: d }: { data: Attention }) {
  const { t, money } = useWords();
  const flags: Table = {
    id: 'flags', title: t('rFlags'), head: [t('rDocument'), t('rReason'), t('rCount'), t('rStillOpen')],
    rows: d.flags.map((f) => [t(f.document === 'sale' ? 'rSale' : 'rRefund'), f.code, f.documents, f.open]),
  };
  const negative: Table = { id: 'negative', title: t('rNegative'), head: [t('colName'), t('rOnShelf')], rows: d.negativeStock.map((n) => [{ text: n.name, href: `/stock/${n.variantId}` }, Q(n.quantity)]) };
  const broken = [...d.sequences.invoices.map((s) => ({ ...s, what: t('rInvoices') })), ...d.sequences.creditNotes.map((s) => ({ ...s, what: t('rCreditNotes') }))];
  const sequences: Table = {
    id: 'sequences', title: t('rSequences'), head: [t('rDocument'), t('deviceCode'), t('rFiscalYear'), t('rGaps'), t('rRepeats')],
    rows: broken.map((s) => [s.what, s.terminalCode, s.fiscalYear, s.gaps.join(', '), s.repeats.join(', ')]),
  };
  return (
    <>
      <div className="bar"><p className="muted grow">{t('rAttentionIntro')}</p><ExportButton fileName={file('attention', d)} tables={[flags, negative, sequences]} /></div>
      <Tiles tiles={[
        { id: 'offline', label: t('rOffline'), value: String(d.offline.sales), note: money(d.offline.total) },
        { id: 'flagged', label: t('rOfflineFlagged'), value: String(d.offline.flagged) },
        { id: 'waiting', label: t('rWaiting'), value: String(d.refundsWaitingForProvider.refunds), note: money(d.refundsWaitingForProvider.amount) },
        { id: 'negative', label: t('rNegative'), value: String(d.negativeStock.length) },
      ]} />
      <ReportTable table={flags} empty={t('rNoFlags')} />
      <ReportTable table={negative} empty={t('rNoNegative')} />
      <ReportTable table={sequences} empty={t('rNoGaps')} />
    </>
  );
}

export function CloseReport({ data: d, terminals }: { data: DailyClose; terminals: Record<string, string> }) {
  const { t, money } = useWords();
  const type = (method: string) => (hasWord(`type_${method}`) ? t(`type_${method}` as Word) : method);
  const shifts: Table = {
    id: 'shifts', title: t('rShifts'), head: [t('deviceCode'), t('rOpened'), t('rClosed'), t('rSales'), t('rTotal'), t('rRefunds'), t('rRefunded'), t('rExpectedCash'), t('rCounted'), t('rDifference')],
    rows: d.shifts.map((s) => [terminals[s.terminalId] ?? '', { when: s.openedAt }, s.closedAt ? { when: s.closedAt } : t('rStillOpenShift'), s.sales, M(s.total), s.refunds, M(s.refundTotal), M(s.expectedCash), s.countedCash === null ? null : M(s.countedCash), s.difference === null ? null : M(s.difference)]),
    foot: d.shifts.length ? ['', null, null, d.sales, M(d.total), d.refunds, M(d.refundTotal), M(d.expectedCash), M(d.countedCash), M(d.difference)] : undefined,
  };
  const methods: Table = {
    id: 'methods', title: t('rPayments'), head: [t('rMethod'), t('methodType'), t('rCount'), t('rGross'), t('rFee'), t('rNetOfFee')],
    rows: d.byMethod.map((m) => [m.name, type(m.method), m.payments, M(m.gross), M(m.fee), M(m.net)]),
  };
  return (
    <>
      <div className="bar"><span className="grow" /><ExportButton fileName={file('daily-close', d)} tables={[shifts, methods]} /></div>
      {d.open ? <Notice id="shifts-open" bad>{t('rShiftsOpen', { n: d.open })}</Notice> : d.shifts.length ? <Notice id="day-closed" bad={false}>{t('rDayClosed')}</Notice> : null}
      <Tiles tiles={[
        { id: 'total', label: t('rTotal'), value: money(d.total), note: t('rSalesN', { n: d.sales }) },
        { id: 'expected', label: t('rExpectedCash'), value: money(d.expectedCash) },
        { id: 'counted', label: t('rCounted'), value: money(d.countedCash) },
        { id: 'difference', label: t('rDifference'), value: `${d.difference < 0 ? '-' : ''}${money(Math.abs(d.difference))}` },
      ]} />
      <ReportTable table={shifts} empty={t('rNoShifts')} />
      <ReportTable table={methods} empty={t('rNothing')} />
    </>
  );
}

const MOVEMENT: Record<string, Word> = { sale: 'mSale', refund: 'mRefund', stock_in: 'mStockIn', stock_out: 'mStockOut', loss: 'mLoss', stocktake: 'mStocktake', transfer_out: 'mTransferOut', transfer_in: 'mTransferIn' };

export function StockReportView({ data: d }: { data: StockReport }) {
  const { t, money } = useWords();
  const table: Table = {
    id: 'movements', title: t('rMovements'), head: [t('rMovementKind'), t('rCount'), t('rQuantity'), t('rAtCost')],
    rows: d.movements.map((m) => [MOVEMENT[m.type] ? t(MOVEMENT[m.type]!) : m.type, m.movements, Q(m.quantity), M(m.value)]),
  };
  const now: Table = { id: 'now', title: t('rShelfNow'), head: [t('rFigure'), t('rAmount')], rows: [[t('rVariantsInStock'), d.now.variants], [t('rStockValue'), M(d.now.value)], [t('rNegative'), d.now.negative]] };
  return (
    <>
      <div className="bar"><p className="muted grow">{t('rStockIntro')}</p><ExportButton fileName={file('stock', d)} tables={[table, now]} /></div>
      <Tiles tiles={[
        { id: 'value', label: t('rStockValue'), value: money(d.now.value), note: t('rShelfNowNote') },
        { id: 'variants', label: t('rVariantsInStock'), value: String(d.now.variants) },
        { id: 'negative', label: t('rNegative'), value: String(d.now.negative) },
      ]} />
      <ReportTable table={table} empty={t('rNothing')} />
    </>
  );
}

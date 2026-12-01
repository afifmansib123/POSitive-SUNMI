'use client';

import Link from 'next/link';
import type { Shop } from '@/lib/types';
import { Button } from '@/ui/bits';
import { useWords } from '@/ui/Words';
import type { Sale } from './types';

// A sale as an invoice on A4 paper (WS-152): who sold, to whom, what, with the VAT of each line,
// as the sale stored it. The browser prints it; print styles (globals.css) take the menu and
// the buttons away and set the sheet. Whatever language the page is read in, the invoice
// carries both names of the shop when it has two, as the receipt does.
export function Invoice({ sale: s, shop }: { sale: Sale; shop: Shop }) {
  const { t, money, quantity, rate, when, name } = useWords();
  return (
    <>
      <div className="bar no-print">
        <Link href={`/sales/${s.id}`} data-testid="back">{t('sBackToSale')}</Link>
        <span className="grow" />
        <Button id="print" kind="main" onClick={() => window.print()}>{t('sPrint')}</Button>
      </div>
      <article className="sheet" data-testid="invoice">
        <header>
          <div>
            <h1 data-testid="invoice-shop">{shop.name}</h1>
            {shop.nameBn ? <p>{shop.nameBn}</p> : null}
            {shop.address ? <p>{shop.address}</p> : null}
            {shop.phone ? <p>{t('phone')}: {shop.phone}</p> : null}
            <p data-testid="invoice-bin">{t('rBin')}: {shop.bin ?? t('sNoBin')}</p>
          </div>
          <div className="right">
            <h2>{t('sVatInvoice')}</h2>
            <p data-testid="invoice-number"><strong>{s.invoiceNo}</strong></p>
            <p>{when(s.soldAt)}</p>
          </div>
        </header>
        <section className="buyer" data-testid="invoice-buyer">
          <strong>{t('rBuyer')}</strong>
          <p>{s.buyerName ?? t('sWalkIn')}</p>
          {s.buyerBin ? <p>{t('rBin')}: {s.buyerBin}</p> : null}
        </section>
        <table>
          <thead>
            <tr><th>#</th><th>{t('sDescription')}</th><th className="num">{t('rQuantity')}</th><th className="num">{t('colPrice')}</th><th className="num">{t('rValue')}</th><th className="num">{t('rSd')}</th><th className="num">{t('rRate')}</th><th className="num">{t('rVatCol')}</th><th className="num">{t('rTotal')}</th></tr>
          </thead>
          <tbody>
            {s.lines.map((l) => (
              <tr key={l.id} data-testid="invoice-line">
                <td>{l.lineNo}</td><td>{name(l.name, l.nameBn)}{l.variantName ? ` · ${l.variantName}` : ''}</td><td className="num">{quantity(l.quantity)}</td><td className="num">{money(l.price)}</td>
                <td className="num">{money(l.base)}</td><td className="num">{money(l.sd)}</td><td className="num">{l.exempt ? t('exempt') : rate(l.vatRate)}</td><td className="num">{money(l.vat)}</td><td className="num">{money(l.total)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr data-testid="invoice-totals"><td colSpan={4}>{t('rTotal')}</td><td className="num">{money(s.base)}</td><td className="num">{money(s.sd)}</td><td /><td className="num">{money(s.vat)}</td><td className="num">৳ {money(s.total)}</td></tr>
          </tfoot>
        </table>
        <section className="paid" data-testid="invoice-paid">
          <strong>{t('sPaidBy')}</strong>
          {s.payments.map((p) => <p key={p.id}>{p.methodName}: {money(p.amount)}{p.rounding ? ` (${t('sRounding')} ${money(Math.abs(p.rounding))})` : ''}</p>)}
        </section>
        {s.refunded ? <p className="muted" data-testid="invoice-refunded">{t('sRefundedNote', { amount: money(s.refunded) })}</p> : null}
        <footer>{t('sInvoiceFoot', { terminal: s.terminalCode ?? '' })}</footer>
      </article>
    </>
  );
}

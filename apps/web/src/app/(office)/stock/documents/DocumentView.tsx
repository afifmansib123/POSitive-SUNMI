'use client';

import Link from 'next/link';
import type { StockDocument } from '@/lib/types';
import { Notice } from '@/ui/bits';
import { useWords } from '@/ui/Words';
import { KIND, STATE } from './DocumentList';

// A document as it was stored: nothing on this page is worked out.
export function DocumentView({ doc }: { doc: StockDocument }) {
  const { t, name, money, quantity, when } = useWords();
  const counted = doc.type === 'stocktake';
  const incoming = doc.type === 'in' || doc.type === 'opening';
  return (
    <>
      <p><Link href="/stock/documents" data-testid="back">{t('backToDocuments')}</Link></p>
      {doc.status === 'held' ? <Notice id="held" bad={false}>{t('heldNote')}</Notice> : null}
      <section className="card" data-testid="document" data-kind={doc.type} data-state={doc.status}>
        <h2 data-testid="document-title">{t(KIND[doc.type])}</h2>
        <div className="grid">
          <div className="field"><span>{t('colState')}</span><output data-testid="document-state">{t(STATE[doc.status])}</output></div>
          <div className="field"><span>{t('madeAt')}</span><output>{when(doc.submittedAt ?? doc.createdAt)}</output></div>
          <div className="field"><span>{t('documentValue')}</span><output data-testid="document-value" className={doc.value < 0 ? 'bad' : ''}>৳ {money(doc.value)}</output></div>
          <div className="field"><span>{t('colReasonWhy')}</span><output data-testid="document-reason">{doc.reason ?? ''}</output></div>
        </div>
        <div className="scroll">
          <table data-testid="lines">
            <thead>
              <tr>
                <th>{t('colName')}</th><th className="num">{t(counted ? 'counted' : 'colQuantity')}</th>
                {counted ? <><th className="num">{t('booksSaid')}</th><th className="num">{t('difference')}</th></> : null}
                {incoming ? <><th className="num">{t('colUnitCost')}</th><th>{t('colBatch')}</th><th>{t('colExpiry')}</th></> : null}
              </tr>
            </thead>
            <tbody>
              {doc.items.map((l) => (
                <tr key={l.lineNo} data-testid="line">
                  <td>{name(l.name ?? '?', l.nameBn)}{l.variantName ? <span className="muted"> {l.variantName}</span> : null}</td>
                  <td className="num">{quantity(l.quantity)} {l.unit ?? ''}</td>
                  {counted ? <><td className="num">{l.systemQuantity === null ? '' : quantity(l.systemQuantity)}</td><td className={`num ${(l.difference ?? 0) < 0 ? 'bad' : ''}`}>{l.difference === null ? '' : `${l.difference > 0 ? '+' : ''}${quantity(l.difference)}`}</td></> : null}
                  {incoming ? <><td className="num">{l.unitCost === null ? '' : money(l.unitCost)}</td><td>{l.batchNo ?? ''}</td><td>{l.expiry ?? ''}</td></> : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

'use client';

import Link from 'next/link';
import type { Batch, Movement, MovementType, StockRow } from '@/lib/types';
import type { Word } from '@/lib/words';
import { ExportButton } from '@/ui/Report';
import { useWords } from '@/ui/Words';

const KIND: Record<MovementType, Word> = { sale: 'mSale', refund: 'mRefund', stock_in: 'mStockIn', stock_out: 'mStockOut', loss: 'mLoss', stocktake: 'mStocktake', transfer_out: 'mTransferOut', transfer_in: 'mTransferIn' };
// Where the document behind a movement can be read: a stock document, a sale, a return (chapter 28).
const PAGE: Record<MovementType, string> = { stock_in: '/stock/documents/', stock_out: '/stock/documents/', loss: '/stock/documents/', stocktake: '/stock/documents/', sale: '/sales/', refund: '/sales/returns/', transfer_out: '/stock/transfers/', transfer_in: '/stock/transfers/' };

// Only reads: every figure here was stored by StockService.move (chapter 8). The newest first.
export function Ledger({ row, movements, batches }: { row: StockRow; movements: Movement[]; batches: Batch[] }) {
  const { t, name, money, quantity, when } = useWords();
  return (
    <>
      <section className="card">
        <div className="bar">
          <h2 className="grow" data-testid="stock-title">{name(row.name, row.nameBn)}{row.variantName ? ` · ${row.variantName}` : ''}</h2>
          {/* the movement log as a file (WS-048): every movement this page was given */}
          {movements.length ? <ExportButton fileName="movements.xlsx" tables={[{
            id: 'movements', title: `${row.name}${row.variantName ? ` ${row.variantName}` : ''}`, head: [t('colWhen'), t('colWhat'), t('colChange'), t('colAfter'), t('colUnitCost'), t('colNote')],
            rows: movements.map((m) => [{ when: m.at }, t(KIND[m.type]), { quantity: m.quantity }, { quantity: m.balanceAfter }, { money: m.unitCost }, m.note]),
          }]} /> : null}
        </div>
        <div className="grid">
          <div className="field"><span>{t('colQuantity')}</span><output data-testid="level" className={row.quantity < 0 ? 'bad' : ''}>{quantity(row.quantity)} {row.unit}</output></div>
          <div className="field"><span>{t('colAvgCost')}</span><output data-testid="avg-cost">৳ {money(row.avgCost)}</output></div>
          <div className="field"><span>{t('colValue')}</span><output data-testid="value">৳ {money(row.value)}</output></div>
          <div className="field"><span>{t('colMinStock')}</span><output>{row.minStock === null ? t('none') : `${quantity(row.minStock)} ${row.unit}`}</output></div>
        </div>
        <p><Link href={`/products/${row.productId}`} data-testid="to-product">{t('products')}: {name(row.name, row.nameBn)}</Link></p>
      </section>
      <section className="card">
        <h2>{t('movements')}</h2>
        {movements.length === 0 ? <p className="muted" data-testid="no-movements">{t('noMovements')}</p> : (
          <div className="scroll">
            <table data-testid="movements">
              <thead><tr><th>{t('colWhen')}</th><th>{t('colWhat')}</th><th className="num">{t('colChange')}</th><th className="num">{t('colAfter')}</th><th className="num">{t('colUnitCost')}</th><th>{t('colNote')}</th></tr></thead>
              <tbody>
                {movements.map((m) => (
                  <tr key={m.id} data-testid="movement">
                    <td>{when(m.at)}</td>
                    <td>{t(KIND[m.type])}{PAGE[m.type] ? <> · <Link href={`${PAGE[m.type]}${m.documentId}`} data-testid="movement-document">{t('seeDocument')}</Link></> : null}</td>
                    <td className={`num ${m.quantity < 0 ? 'bad' : ''}`}>{m.quantity > 0 ? '+' : ''}{quantity(m.quantity)}</td>
                    <td className="num">{quantity(m.balanceAfter)}</td>
                    <td className="num">{money(m.unitCost)}</td>
                    <td>{m.note ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {batches.length ? (
        <section className="card">
          <h2>{t('batchesOnShelf')}</h2>
          <div className="scroll">
            <table data-testid="batches">
              <thead><tr><th>{t('colBatch')}</th><th>{t('colExpiry')}</th><th className="num">{t('colRemaining')}</th><th className="num">{t('colUnitCost')}</th></tr></thead>
              <tbody>{batches.map((b) => <tr key={b.id} data-testid="batch"><td>{b.batchNo ?? ''}</td><td>{b.expiry ?? ''}</td><td className="num">{quantity(b.remaining)} {row.unit}</td><td className="num">{money(b.unitCost)}</td></tr>)}</tbody>
            </table>
          </div>
        </section>
      ) : null}
    </>
  );
}

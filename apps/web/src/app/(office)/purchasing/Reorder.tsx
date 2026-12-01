'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, explain } from '@/lib/api';
import type { Table } from '@/lib/export';
import { parseQuantity, quantityText } from '@/lib/money';
import { Button, Notice, useReady } from '@/ui/bits';
import { ExportButton } from '@/ui/Report';
import { Tabs } from '@/ui/rows';
import { useWords } from '@/ui/Words';
import { PURCHASING_TABS } from './tabs';
import type { ReorderList, Suggestion } from './types';

// What to order (WS-060). The backend decides what is low, what sold and what to suggest; this
// page shows it, lets a manager say how much of a thing is ordered at a time, and turns one
// supplier's list into a draft order with one press. A draft: it is read and corrected before
// it is sent.
export function Reorder(props: { list: ReorderList }) {
  const { t, lang, can, name, quantity, money } = useWords();
  const router = useRouter();
  const edit = can('STOCK_DOCUMENTS');
  const [list, setList] = useState(props.list);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ at: string; text: string } | null>(null);
  const act = async (at: string, change: () => Promise<void>) => {
    setBusy(true);
    setSaid(null);
    try { await change(); } catch (e) { setSaid({ at, text: explain(e, lang) }); }
    setBusy(false);
  };
  const setQuantity = (i: Suggestion, reorderQuantity: number | null) => act(i.variantId, async () => {
    await api('PATCH', `/stock/${i.variantId}`, { reorderQuantity });
    setList(await api<ReorderList>('GET', '/purchasing/reorder'));
  });
  const order = (supplierId: string) => act(supplierId, async () => {
    const made = await api<{ id: string }>('POST', `/purchasing/reorder/${supplierId}/order`);
    router.push(`/purchasing/${made.id}`);
    router.refresh();
  });
  const label = (i: Suggestion) => `${name(i.name, i.nameBn)}${i.variantName ? ` · ${i.variantName}` : ''}`;
  const tables: Table[] = list.groups.map((g, n) => ({
    id: `reorder-${n}`, title: g.supplierName ?? t('oNoSupplier'),
    head: [t('colName'), t('supplierCode'), t('oInStock'), t('oMinimum'), t('oSellsADay'), t('oOnOrder'), t('oEachTime'), t('oSuggested'), t('colUnitCost')],
    rows: g.items.map((i) => [label(i), i.itemCode ?? '', { quantity: i.quantity }, { quantity: i.minStock }, { quantity: i.dailySales }, { quantity: i.onOrder }, i.reorderQuantity === null ? null : { quantity: i.reorderQuantity }, i.suggested === null ? null : { quantity: i.suggested }, { money: i.avgCost }]),
  }));
  return (
    <>
      <Tabs tabs={PURCHASING_TABS} here="reorder" />
      <div className="bar">
        <p className="muted grow" data-testid="reorder-hint">{t('oHint', { from: list.from, to: list.to })}</p>
        {list.groups.length ? <ExportButton fileName="to-order.xlsx" tables={tables} /> : null}
      </div>
      {list.groups.length === 0 ? <section className="card"><p className="muted" data-testid="nothing-low">{t('oNothingLow')}</p></section> : null}
      {list.groups.map((g) => {
        const id = g.supplierId ?? 'none';
        return (
          <section className="card" key={id} data-testid="reorder-group" data-supplier={g.supplierName ?? ''}>
            <div className="bar">
              <h2 className="grow">{g.supplierName ?? t('oNoSupplier')}</h2>
              {g.supplierId && edit ? <Button id={`order-${g.supplierName}`} kind="main" disabled={busy || !g.items.some((i) => i.suggested !== null)} onClick={() => void order(g.supplierId!)}>{t('oMakeDraft')}</Button> : null}
            </div>
            {g.supplierId ? null : <p className="muted">{t('oNoSupplierHint')}</p>}
            {said?.at === id ? <Notice id="reorder-said" bad>{said.text}</Notice> : null}
            <div className="scroll">
              <table>
                <thead><tr><th>{t('colName')}</th><th className="num">{t('oInStock')}</th><th className="num">{t('oMinimum')}</th><th className="num">{t('oSellsADay')}</th><th className="num">{t('oOnOrder')}</th><th>{t('oEachTime')}</th><th className="num">{t('oSuggested')}</th></tr></thead>
                <tbody>
                  {g.items.map((i) => (
                    <tr key={i.variantId} data-testid="reorder-row" data-name={`${i.name}${i.variantName ? ` ${i.variantName}` : ''}`}>
                      <td><Link href={`/products/${i.productId}`} data-testid="reorder-product">{label(i)}</Link>{i.itemCode ? <span className="muted"> {i.itemCode}</span> : null}</td>
                      <td className={`num ${i.quantity < 0 ? 'bad' : ''}`} data-testid="in-stock">{quantity(i.quantity)} {i.unit}</td>
                      <td className="num" data-testid="minimum">{quantity(i.minStock)}</td>
                      <td className="num" data-testid="sells">{quantity(i.dailySales)}</td>
                      <td className="num" data-testid="on-order">{i.onOrder ? quantity(i.onOrder) : ''}</td>
                      <td>
                        {edit ? <EachTime key={`${i.variantId}:${i.reorderQuantity}`} item={i} busy={busy} onSave={(q) => void setQuantity(i, q)} /> : i.reorderQuantity === null ? '' : quantity(i.reorderQuantity)}
                        {said?.at === i.variantId ? <div className="bad" data-testid="row-said">{said.text}</div> : null}
                      </td>
                      <td className="num" data-testid="suggested">{i.suggested === null ? '' : `${quantity(i.suggested)} ${i.unit}`}{i.suggested === null ? null : <span className="muted"> · ৳ {money(i.avgCost)}</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}
    </>
  );
}

// "Order each time": a quantity, or empty for "not said".
function EachTime({ item, busy, onSave }: { item: Suggestion; busy: boolean; onSave: (q: number | null) => void }) {
  const { t } = useWords();
  const [text, setText] = useState(item.reorderQuantity === null ? '' : quantityText(item.reorderQuantity));
  const [bad, setBad] = useState(false);
  const ready = useReady();
  const save = () => {
    const value = text.trim() ? parseQuantity(text) : null;
    const wrong = text.trim() !== '' && !value; // nothing typed is "not said"; zero is not a quantity to order
    setBad(wrong);
    if (!wrong) onSave(value);
  };
  return (
    <span className="inline">
      <input data-testid="each-time" value={text} inputMode="decimal" aria-label={t('oEachTime')} aria-invalid={bad || undefined} disabled={busy || !ready} onChange={(e) => setText(e.target.value)} />
      <span className="muted">{item.unit}</span>
      <Button id="each-time-save" kind="quiet" disabled={busy} onClick={save}>{t('save')}</Button>
      {bad ? <em className="bad" data-testid="each-time-error">{t('needQuantity')}</em> : null}
    </span>
  );
}

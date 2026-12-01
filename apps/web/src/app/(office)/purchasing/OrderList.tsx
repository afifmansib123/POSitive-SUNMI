'use client';

import Link from 'next/link';
import type { Paged } from '@/lib/types';
import type { Table } from '@/lib/export';
import { ExportButton, ReportTable } from '@/ui/Report';
import { Tabs } from '@/ui/rows';
import { useWords } from '@/ui/Words';
import { PURCHASING_TABS } from './tabs';
import type { OrderRow, OrderState } from './types';

export const ORDER_STATE = { draft: 'pDraft', sent: 'pSent', received: 'pReceived', cancelled: 'pCancelled' } as const;

// The purchase orders of the shop. A Table of chapter 27: on the screen and in the file.
export function OrderList({ list, status }: { list: Paged<OrderRow>; status: OrderState | null }) {
  const { t, can } = useWords();
  const states: (OrderState | null)[] = [null, 'draft', 'sent', 'received', 'cancelled'];
  const table: Table = {
    id: 'orders', title: t('pOrders'), head: [t('rNumber'), t('pSupplier'), t('rWhen'), t('status'), t('pLinesArrived'), t('pOrderValue')],
    rows: list.items.map((o) => [{ text: o.number, href: `/purchasing/${o.id}` }, o.supplierName, { when: o.createdAt }, t(ORDER_STATE[o.status]), `${o.arrived} / ${o.lines}`, { money: o.value }]),
  };
  return (
    <>
      <Tabs tabs={PURCHASING_TABS} here="orders" />
      <div className="bar">
        <nav className="tabs grow">
          {states.map((s) => <Link key={s ?? 'all'} href={s ? `/purchasing?status=${s}` : '/purchasing'} data-testid={`state-${s ?? 'all'}`} className={status === s ? 'here' : ''}>{t(s ? ORDER_STATE[s] : 'stateAll')}</Link>)}
        </nav>
        {list.total ? <ExportButton fileName="purchase-orders.xlsx" tables={[table]} /> : null}
        {can('STOCK_DOCUMENTS') ? <Link className="button main" data-testid="new-order" href="/purchasing/new">{t('pNewOrder')}</Link> : null}
      </div>
      <ReportTable table={table} empty={t('pNoOrders')} />
    </>
  );
}

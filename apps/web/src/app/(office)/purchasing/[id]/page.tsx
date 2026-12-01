import { load } from '@/lib/backend';
import type { Access } from '@/lib/types';
import { found } from '../../sales/found';
import { OrderEditor } from '../OrderEditor';
import { OrderView } from '../OrderView';
import type { Order, Supplier } from '../types';

// One purchase order. A draft opens to be written on, for someone who may; anything else is
// read, with what its state allows: sending, receiving, cancelling.
export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const order = await found<Order>(`/purchase-orders/${encodeURIComponent((await params).id)}`);
  const access = await load<Access>('/auth/access');
  if (order.status === 'draft' && access.permissions.includes('WEB_STOCK_DOCUMENTS')) return <OrderEditor key={`${order.id}:${order.version}`} order={order} suppliers={await load<Supplier[]>('/suppliers')} />;
  return <OrderView key={`${order.id}:${order.version}`} order={order} />;
}

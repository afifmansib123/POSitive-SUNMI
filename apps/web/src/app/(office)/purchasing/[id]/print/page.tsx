import { load } from '@/lib/backend';
import type { Shop } from '@/lib/types';
import { found } from '../../../sales/found';
import { OrderSheet } from '../../OrderView';
import type { Order } from '../../types';

// A purchase order on A4 paper, to hand or send to the supplier (WS-056).
export default async function OrderPrintPage({ params }: { params: Promise<{ id: string }> }) {
  const order = await found<Order>(`/purchase-orders/${encodeURIComponent((await params).id)}`);
  return <OrderSheet order={order} shop={await load<Shop>('/shops/current')} />;
}

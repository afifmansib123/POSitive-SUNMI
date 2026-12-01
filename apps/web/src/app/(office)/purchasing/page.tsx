import { load } from '@/lib/backend';
import type { Paged } from '@/lib/types';
import { OrderList } from './OrderList';
import type { OrderRow } from './types';

const STATES = ['draft', 'sent', 'received', 'cancelled'] as const;

// Purchase orders (WS-056), the newest first; which state is shown is in the address.
export default async function PurchasingPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const asked = (await searchParams).status;
  const status = STATES.find((s) => s === asked) ?? null;
  return <OrderList list={await load<Paged<OrderRow>>(`/purchase-orders?pageSize=200${status ? `&status=${status}` : ''}`)} status={status} />;
}

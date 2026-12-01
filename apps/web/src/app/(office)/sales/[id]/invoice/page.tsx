import { load } from '@/lib/backend';
import type { Shop } from '@/lib/types';
import { found } from '../../found';
import { Invoice } from '../../Invoice';
import type { Sale } from '../../types';

// A sale as an invoice on A4 paper (WS-152).
export default async function InvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const sale = await found<Sale>(`/sales/${encodeURIComponent((await params).id)}`);
  return <Invoice sale={sale} shop={await load<Shop>('/shops/current')} />;
}

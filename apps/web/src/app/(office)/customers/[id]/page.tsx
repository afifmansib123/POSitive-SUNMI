import { load } from '@/lib/backend';
import type { Paged } from '@/lib/types';
import { found } from '../../sales/found';
import type { SaleRow } from '../../sales/types';
import { CustomerView } from '../CustomerView';
import type { CustomerDetail, Ledger } from '../types';

// One customer (WS-070, WS-081): who they are, what they bought, and the store credit ledger.
export default async function CustomerPage({ params }: { params: Promise<{ id: string }> }) {
  const id = encodeURIComponent((await params).id);
  const customer = await found<CustomerDetail>(`/customers/${id}`);
  const ledger = await load<Ledger>(`/customers/${id}/credit?pageSize=50`);
  const sales = await load<Paged<SaleRow>>(`/sales?customerId=${id}&pageSize=50`);
  return <CustomerView customer={customer} ledger={ledger} sales={sales} />;
}

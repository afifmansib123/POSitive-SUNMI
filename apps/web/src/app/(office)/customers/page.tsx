import { load } from '@/lib/backend';
import type { Paged } from '@/lib/types';
import { CustomerList } from './Customers';
import type { CustomerRow } from './types';

// The customers of the shop (WS-070): searched by name, phone or the code on a card; the
// search lives in the address, the list is one page of what the backend holds.
export default async function CustomersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const asked = await searchParams;
  const one = (key: string) => (typeof asked[key] === 'string' ? (asked[key] as string).trim() : '');
  const filter = { q: one('q').slice(0, 60), credit: one('credit') === 'true', page: Math.max(1, Number.parseInt(one('page') || '1', 10) || 1) };
  const query = new URLSearchParams({ pageSize: '50', page: String(filter.page) });
  if (filter.q) query.set('q', filter.q);
  if (filter.credit) query.set('credit', 'true');
  return <CustomerList list={await load<Paged<CustomerRow>>(`/customers?${query}`)} filter={filter} />;
}

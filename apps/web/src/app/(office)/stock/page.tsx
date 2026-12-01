import { load } from '@/lib/backend';
import type { StockList as List } from '@/lib/types';
import { StockList } from './StockList';

const FILTERS = ['all', 'low', 'negative', 'sold_out'] as const;

// The stock list (WS-040): every variant with what is on the shelf, what it cost on average and
// what that is worth. Like the product list, its filters live in the address.
export default async function StockPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const q = await searchParams;
  const one = (key: string) => (typeof q[key] === 'string' ? (q[key] as string).trim() : '');
  const filter = {
    search: one('search').slice(0, 60),
    filter: (FILTERS as readonly string[]).includes(one('filter')) ? one('filter') : 'all',
    page: Math.min(100_000, Math.max(1, Number.parseInt(one('page') || '1', 10) || 1)),
  };
  const query = new URLSearchParams({ pageSize: '50', page: String(filter.page), filter: filter.filter });
  if (filter.search) query.set('search', filter.search);
  return <StockList list={await load<List>(`/stock?${query}`)} filter={filter} />;
}

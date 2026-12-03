import { redirect } from 'next/navigation';
import { backend } from '@/lib/backend';
import type { StockAcrossData } from '../types';
import { StockAcross } from './StockAcross';

// Each thing in every shop of the owner, and what is on the way between them (HQ-019). Asked
// for without a shop, like the owner's view.
export default async function OwnerStockPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const q = await searchParams;
  const one = (key: string) => (typeof q[key] === 'string' ? (q[key] as string).trim() : '');
  const filter = { search: one('search').slice(0, 60), page: Math.min(100_000, Math.max(1, Number.parseInt(one('page') || '1', 10) || 1)) };
  const query = new URLSearchParams({ pageSize: '50', page: String(filter.page) });
  if (filter.search) query.set('search', filter.search);
  const answer = await backend<StockAcrossData>(`/owner/stock?${query}`, { shopId: null });
  if (!answer.ok) {
    if (answer.error === 'UNAUTHENTICATED') redirect('/sign-in?again=1');
    if (answer.error === 'NO_SHOP_ACCESS') redirect('/shops');
    throw new Error(answer.error);
  }
  return <StockAcross data={answer.data} filter={filter} />;
}

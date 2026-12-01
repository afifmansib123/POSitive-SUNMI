import { redirect } from 'next/navigation';
import { backend, load } from '@/lib/backend';
import type { Paged } from '@/lib/types';
import { SalesList } from './Lists';
import type { Sale, SaleRow } from './types';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const SHOW = ['all', 'flagged', 'offline'] as const;

// The invoice list (WS-150, WS-151): every sale, the newest first, by the days it was sold on
// (calendar days in Dhaka, as in the reports), or looked up by its number. A number that is
// found leads straight to its sale.
export default async function SalesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const q = await searchParams;
  const one = (key: string) => (typeof q[key] === 'string' ? (q[key] as string).trim() : '');
  const filter = { from: DAY.test(one('from')) ? one('from') : '', to: DAY.test(one('to')) ? one('to') : '', show: SHOW.find((s) => s === one('show')) ?? 'all', number: one('number').slice(0, 40), page: Math.max(1, Number.parseInt(one('page') || '1', 10) || 1) };
  let missing = false;
  if (filter.number) {
    const found = await backend<Sale>(`/sales/by-invoice/${encodeURIComponent(filter.number)}`);
    if (found.ok) redirect(`/sales/${found.data.id}`);
    missing = true;
  }
  return <SalesList list={await load<Paged<SaleRow>>(`/sales?${salesQuery(filter)}&pageSize=50&page=${filter.page}`)} filter={filter} missing={missing} />;
}

// The days of the filter as the moments the backend's list takes: from the first moment of the
// first day to the first moment after the last, in Dhaka.
function salesQuery(f: { from: string; to: string; show: string }) {
  const q = new URLSearchParams();
  if (f.from) q.set('from', `${f.from}T00:00:00+06:00`);
  if (f.to) q.set('to', new Date(Date.parse(`${f.to}T00:00:00+06:00`) + 86_400_000).toISOString());
  if (f.show === 'flagged') q.set('flagged', 'open');
  if (f.show === 'offline') q.set('offline', 'true');
  return q.toString();
}

import { load } from '@/lib/backend';
import { TransferList } from './TransferList';
import type { TransferSummary } from './types';

const DIRECTIONS = ['in', 'out'];
const STATES = ['in_transit', 'received', 'cancelled'];

// Goods between this shop and the owner's other shops (WS-061): what was sent from here and
// what was sent here, newest first. The filters live in the address, like every list's.
export default async function TransfersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const q = await searchParams;
  const one = (key: string) => (typeof q[key] === 'string' ? (q[key] as string) : '');
  const filter = { direction: DIRECTIONS.includes(one('direction')) ? one('direction') : '', status: STATES.includes(one('status')) ? one('status') : '', page: Math.min(100_000, Math.max(1, Number.parseInt(one('page') || '1', 10) || 1)) };
  const query = new URLSearchParams({ pageSize: '20', page: String(filter.page) });
  if (filter.direction) query.set('direction', filter.direction);
  if (filter.status) query.set('status', filter.status);
  const list = await load<{ items: TransferSummary[]; total: number; page: number; pageSize: number }>(`/stock-transfers?${query}`);
  return <TransferList list={list} filter={filter} />;
}

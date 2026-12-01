import { load } from '@/lib/backend';
import type { StockDocumentSummary } from '@/lib/types';
import { DocumentList } from './DocumentList';

const TYPES = ['in', 'out', 'loss', 'stocktake', 'opening'];
const STATES = ['held', 'submitted', 'wiped'];

// The stock documents of the shop, newest first (WS-046).
export default async function StockDocumentsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const q = await searchParams;
  const one = (key: string) => (typeof q[key] === 'string' ? (q[key] as string) : '');
  const filter = { type: TYPES.includes(one('type')) ? one('type') : '', status: STATES.includes(one('status')) ? one('status') : '', page: Math.min(100_000, Math.max(1, Number.parseInt(one('page') || '1', 10) || 1)) };
  const query = new URLSearchParams({ pageSize: '20', page: String(filter.page) });
  if (filter.type) query.set('type', filter.type);
  if (filter.status) query.set('status', filter.status);
  const list = await load<{ items: StockDocumentSummary[]; total: number; page: number; pageSize: number }>(`/stock-documents?${query}`);
  return <DocumentList list={list} filter={filter} />;
}

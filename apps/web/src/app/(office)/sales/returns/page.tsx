import { load } from '@/lib/backend';
import type { Paged } from '@/lib/types';
import { ReturnsList } from '../Lists';
import type { RefundRow } from '../types';

// Every credit note, the newest first.
export default async function ReturnsPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const page = Math.max(1, Number.parseInt((await searchParams).page ?? '1', 10) || 1);
  return <ReturnsList list={await load<Paged<RefundRow>>(`/refunds?pageSize=50&page=${page}`)} page={page} />;
}

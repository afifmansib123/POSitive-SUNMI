import { NotAllowed } from '../../NotAllowed';
import { loadReport } from '../load';
import { ReportFrame } from '../ReportFrame';
import { AttentionReport } from '../Reports';
import type { Attention } from '../types';

// What waits for a manager (WS-143): offline sales, flags, stock below zero, holes in the numbers.
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const r = await loadReport<Attention>('attention', searchParams);
  if (!r.allowed) return <NotAllowed />;
  return <ReportFrame here="attention" from={r.from} to={r.to} today={r.today} refused={r.refused}>{r.data ? <AttentionReport data={r.data} /> : null}</ReportFrame>;
}

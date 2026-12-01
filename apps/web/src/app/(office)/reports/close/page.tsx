import { NotAllowed } from '../../NotAllowed';
import { loadReport } from '../load';
import { ReportFrame } from '../ReportFrame';
import { load } from '@/lib/backend';
import type { Terminal } from '@/lib/types';
import { CloseReport } from '../Reports';
import type { DailyClose } from '../types';

// The daily close (WS-138): every shift opened on one day, what its drawer should hold and held.
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const r = await loadReport<DailyClose>('daily-close', searchParams);
  if (!r.allowed) return <NotAllowed />;
  const terminals = Object.fromEntries((await load<Terminal[]>('/terminals')).map((t) => [t.id, `${t.code} · ${t.name}`]));
  return <ReportFrame here="close" from={r.from} to={r.to} today={r.today} refused={r.refused} single>{r.data ? <CloseReport data={r.data} terminals={terminals} /> : null}</ReportFrame>;
}

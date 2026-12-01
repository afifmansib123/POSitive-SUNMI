import { NotAllowed } from '../NotAllowed';
import { loadReport } from './load';
import { ReportFrame } from './ReportFrame';
import { OverviewReport } from './Reports';
import type { Overview } from './types';

// The business overview (WS-130 to WS-134): sales, refunds beside them, VAT, cost and profit; by day and by hour.
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const r = await loadReport<Overview>('overview', searchParams);
  if (!r.allowed) return <NotAllowed />;
  return <ReportFrame here="overview" from={r.from} to={r.to} today={r.today} refused={r.refused}>{r.data ? <OverviewReport data={r.data} /> : null}</ReportFrame>;
}

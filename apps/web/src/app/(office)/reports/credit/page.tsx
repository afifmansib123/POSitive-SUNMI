import { NotAllowed } from '../../NotAllowed';
import { loadReport } from '../load';
import { ReportFrame } from '../ReportFrame';
import { StoreCreditReport } from '../Reports';
import type { StoreCredit } from '../types';

// Store credit (WS-081): what the shop owes its customers now, and what was given, spent and
// adjusted in the days asked for.
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const r = await loadReport<StoreCredit>('store-credit', searchParams);
  if (!r.allowed) return <NotAllowed />;
  return <ReportFrame here="credit" from={r.from} to={r.to} today={r.today} refused={r.refused}>{r.data ? <StoreCreditReport data={r.data} /> : null}</ReportFrame>;
}

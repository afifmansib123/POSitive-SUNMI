import { NotAllowed } from '../../NotAllowed';
import { loadReport } from '../load';
import { ReportFrame } from '../ReportFrame';
import { StockReportView } from '../Reports';
import type { StockReport } from '../types';

// Stock (WS-141): what moved in the period, and what the shelf is worth now.
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const r = await loadReport<StockReport>('stock', searchParams);
  if (!r.allowed) return <NotAllowed />;
  return <ReportFrame here="stock" from={r.from} to={r.to} today={r.today} refused={r.refused}>{r.data ? <StockReportView data={r.data} /> : null}</ReportFrame>;
}

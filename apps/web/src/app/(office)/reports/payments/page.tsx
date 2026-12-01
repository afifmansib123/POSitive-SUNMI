import { NotAllowed } from '../../NotAllowed';
import { loadReport } from '../load';
import { ReportFrame } from '../ReportFrame';
import { PaymentsReport } from '../Reports';
import type { Payments } from '../types';

// Payments by method (WS-136): gross, the provider's fee and net; refunds on their own.
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const r = await loadReport<Payments>('payments', searchParams);
  if (!r.allowed) return <NotAllowed />;
  return <ReportFrame here="payments" from={r.from} to={r.to} today={r.today} refused={r.refused}>{r.data ? <PaymentsReport data={r.data} /> : null}</ReportFrame>;
}

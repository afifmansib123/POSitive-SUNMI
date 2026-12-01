import { NotAllowed } from '../../NotAllowed';
import { loadReport } from '../load';
import { ReportFrame } from '../ReportFrame';
import { VatReport } from '../Reports';
import type { Vat } from '../types';

// The VAT report (WS-137): by rate, and every invoice, void and credit note in the order of its number.
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const r = await loadReport<Vat>('vat', searchParams);
  if (!r.allowed) return <NotAllowed />;
  return <ReportFrame here="vat" from={r.from} to={r.to} today={r.today} refused={r.refused}>{r.data ? <VatReport data={r.data} /> : null}</ReportFrame>;
}

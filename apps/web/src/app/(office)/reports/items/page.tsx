import { NotAllowed } from '../../NotAllowed';
import { loadReport } from '../load';
import { ReportFrame } from '../ReportFrame';
import { ItemsReport } from '../Reports';
import type { Items } from '../types';

// Sales by item or by category (WS-135).
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const by = (await searchParams).by === 'category' ? 'category' : 'item';
  const r = await loadReport<Items>('items', searchParams, () => ({ by }));
  if (!r.allowed) return <NotAllowed />;
  return <ReportFrame here="items" from={r.from} to={r.to} today={r.today} refused={r.refused} keep={{ by }}>{r.data ? <ItemsReport data={r.data} query={`from=${r.from}&to=${r.to}`} /> : null}</ReportFrame>;
}

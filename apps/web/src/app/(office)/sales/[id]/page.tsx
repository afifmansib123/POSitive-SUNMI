import { found } from '../found';
import type { Sale } from '../types';
import { SaleView } from '../Documents';

// One sale (WS-151): what was sold, how it was paid, what came back.
export default async function SalePage({ params }: { params: Promise<{ id: string }> }) {
  return <SaleView sale={await found<Sale>(`/sales/${encodeURIComponent((await params).id)}`)} />;
}

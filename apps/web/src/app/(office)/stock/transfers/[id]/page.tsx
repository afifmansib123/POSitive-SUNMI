import { found } from '../../../sales/found';
import { TransferView } from '../TransferView';
import type { Transfer } from '../types';

// One transfer, read by either of its two shops. The shop it was sent to receives it here.
export default async function TransferPage({ params }: { params: Promise<{ id: string }> }) {
  return <TransferView transfer={await found<Transfer>(`/stock-transfers/${encodeURIComponent((await params).id)}`)} />;
}

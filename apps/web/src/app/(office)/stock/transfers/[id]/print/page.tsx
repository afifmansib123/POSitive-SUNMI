import { found } from '../../../../sales/found';
import { TransferSheet } from '../../TransferView';
import type { Transfer } from '../../types';

// A transfer on A4 paper, to travel with the goods (WS-061).
export default async function TransferPrintPage({ params }: { params: Promise<{ id: string }> }) {
  return <TransferSheet transfer={await found<Transfer>(`/stock-transfers/${encodeURIComponent((await params).id)}`)} />;
}

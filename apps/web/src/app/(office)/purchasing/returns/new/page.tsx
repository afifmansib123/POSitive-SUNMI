import { load } from '@/lib/backend';
import type { Access, StockDocument } from '@/lib/types';
import { NotAllowed } from '../../../NotAllowed';
import { found } from '../../../sales/found';
import { ReturnEditor } from '../../Returns';
import type { Order, Supplier } from '../../types';

// A new return to a supplier. Reached from a delivery (?order=..&receipt=..) it starts with
// that delivery's supplier and lines; how much of each goes back is still typed.
export default async function NewSupplierReturnPage({ searchParams }: { searchParams: Promise<{ order?: string; receipt?: string }> }) {
  const access = await load<Access>('/auth/access');
  if (!access.permissions.includes('WEB_STOCK_DOCUMENTS')) return <NotAllowed />;
  const suppliers = await load<Supplier[]>('/suppliers');
  const { order: orderId, receipt } = await searchParams;
  if (!orderId || !receipt) return <ReturnEditor suppliers={suppliers} />;
  const order = await found<Order>(`/purchase-orders/${encodeURIComponent(orderId)}`);
  if (!order.receipts.some((r) => r.id === receipt)) return <ReturnEditor suppliers={suppliers} />;
  const doc = await found<StockDocument>(`/stock-documents/${encodeURIComponent(receipt)}`);
  return <ReturnEditor suppliers={suppliers} from={{ receiptId: receipt, supplierId: order.supplierId, supplierName: order.supplierName, orderNumber: order.number, lines: doc.items.map((l) => ({ variantId: l.variantId, label: `${l.name ?? '?'}${l.variantName ? ` · ${l.variantName}` : ''}`, unit: l.unit ?? '' })) }} />;
}

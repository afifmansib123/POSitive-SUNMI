import { load } from '@/lib/backend';
import { ReturnList } from '../Returns';
import type { ReturnRows } from '../types';

// Goods sent back to suppliers (WS-058), the newest first.
export default async function SupplierReturnsPage() {
  return <ReturnList list={await load<ReturnRows>('/supplier-returns?pageSize=200')} />;
}

import { load } from '@/lib/backend';
import { Suppliers } from '../Suppliers';
import type { Supplier } from '../types';

// Who the shop buys from (WS-055).
export default async function SuppliersPage() {
  return <Suppliers suppliers={await load<Supplier[]>('/suppliers')} />;
}

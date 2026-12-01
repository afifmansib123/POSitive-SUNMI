import { load } from '@/lib/backend';
import { Reorder } from '../Reorder';
import type { ReorderList } from '../types';

// What to order (WS-060): everything at or below its minimum, by supplier.
export default async function ReorderPage() {
  return <Reorder list={await load<ReorderList>('/purchasing/reorder')} />;
}

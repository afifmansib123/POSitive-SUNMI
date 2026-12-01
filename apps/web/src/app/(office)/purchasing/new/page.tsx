import { load } from '@/lib/backend';
import type { Access } from '@/lib/types';
import { NotAllowed } from '../../NotAllowed';
import { OrderEditor } from '../OrderEditor';
import type { Supplier } from '../types';

// A new purchase order: only for someone who may write stock documents.
export default async function NewOrderPage() {
  const access = await load<Access>('/auth/access');
  if (!access.permissions.includes('WEB_STOCK_DOCUMENTS')) return <NotAllowed />;
  return <OrderEditor suppliers={await load<Supplier[]>('/suppliers')} />;
}

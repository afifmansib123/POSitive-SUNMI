import { redirect } from 'next/navigation';
import { backend } from '@/lib/backend';
import { SharedList } from './SharedList';
import type { PushTask, SharedListData } from './types';

// The shared product list (HQ-004 to HQ-007, HQ-010, HQ-012): where the owner's list is kept,
// and the pushes that write it into the other shops. Asked for without a shop, like the owner's
// view; someone who owns no shop is sent to the shop picker.
export default async function SharedListPage() {
  const list = await backend<SharedListData>('/owner/catalogue', { shopId: null });
  if (!list.ok) {
    if (list.error === 'UNAUTHENTICATED') redirect('/sign-in?again=1');
    if (list.error === 'NO_SHOP_ACCESS') redirect('/shops');
    throw new Error(list.error);
  }
  const pushes = await backend<PushTask[]>('/owner/catalogue/pushes', { shopId: null });
  return <SharedList data={list.data} pushes={pushes.ok ? pushes.data : []} />;
}

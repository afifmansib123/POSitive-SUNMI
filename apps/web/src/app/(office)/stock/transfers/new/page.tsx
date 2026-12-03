import { load } from '@/lib/backend';
import type { Access } from '@/lib/types';
import { NotAllowed } from '../../../NotAllowed';
import { TransferEditor } from '../TransferEditor';
import type { TransferShop } from '../types';

// A new transfer to another shop of the same owner (WS-061).
export default async function NewTransferPage() {
  const access = await load<Access>('/auth/access');
  if (!access.permissions.includes('WEB_STOCK_DOCUMENTS')) return <NotAllowed />;
  return <TransferEditor shops={await load<TransferShop[]>('/stock-transfers/shops')} />;
}

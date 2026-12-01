import { load } from '@/lib/backend';
import type { Access, Category } from '@/lib/types';
import { NotAllowed } from '../../NotAllowed';
import { PriceChange } from './PriceChange';

// Many prices changed at once (WS-022): only for someone who may edit products.
export default async function PricesPage() {
  const access = await load<Access>('/auth/access');
  if (!access.permissions.includes('WEB_PRODUCTS_EDIT')) return <NotAllowed />;
  return <PriceChange categories={await load<Category[]>('/categories')} />;
}

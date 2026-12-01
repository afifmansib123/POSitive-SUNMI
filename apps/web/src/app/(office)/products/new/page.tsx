import { load } from '@/lib/backend';
import type { Access, Category, Unit, VatItem } from '@/lib/types';
import { NewProduct } from '../ProductEditor';
import { NotAllowed } from '../../NotAllowed';

export default async function NewProductPage() {
  const access = await load<Access>('/auth/access');
  if (!access.permissions.includes('WEB_PRODUCTS_EDIT')) return <NotAllowed />;
  const lists = { categories: await load<Category[]>('/categories'), units: await load<Unit[]>('/units'), vatItems: await load<VatItem[]>('/vat-items') };
  return <NewProduct lists={lists} />;
}

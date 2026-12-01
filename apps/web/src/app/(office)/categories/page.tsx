import { load } from '@/lib/backend';
import type { Category, Unit, VatItem } from '@/lib/types';
import { CategoriesAndUnits } from './CategoriesAndUnits';

// Categories and units (WS-017, WS-018): what every product must have before it can be made.
export default async function CategoriesPage() {
  return <CategoriesAndUnits categories={await load<Category[]>('/categories')} units={await load<Unit[]>('/units')} vatItems={await load<VatItem[]>('/vat-items')} />;
}

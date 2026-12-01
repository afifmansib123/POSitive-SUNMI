import { load } from '@/lib/backend';
import type { VatItemRow } from '@/lib/types';
import { VatItems } from './VatItems';

// VAT items (WS-095): the rates a category can be given.
export default async function VatPage() {
  return <VatItems items={await load<VatItemRow[]>('/vat-items')} />;
}

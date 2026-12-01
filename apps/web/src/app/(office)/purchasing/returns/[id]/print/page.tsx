import { load } from '@/lib/backend';
import type { Shop } from '@/lib/types';
import { found } from '../../../../sales/found';
import { ReturnSheet } from '../../../Returns';
import type { SupplierReturn } from '../../../types';

// A supplier return on A4 paper, to go with the goods (WS-058).
export default async function SupplierReturnPrintPage({ params }: { params: Promise<{ id: string }> }) {
  const ret = await found<SupplierReturn>(`/supplier-returns/${encodeURIComponent((await params).id)}`);
  return <ReturnSheet ret={ret} shop={await load<Shop>('/shops/current')} />;
}

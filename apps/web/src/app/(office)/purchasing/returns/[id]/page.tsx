import { found } from '../../../sales/found';
import { ReturnView } from '../../Returns';
import type { SupplierReturn } from '../../types';

export default async function SupplierReturnPage({ params }: { params: Promise<{ id: string }> }) {
  return <ReturnView ret={await found<SupplierReturn>(`/supplier-returns/${encodeURIComponent((await params).id)}`)} />;
}

import { found } from '../../found';
import { ReturnView } from '../../Documents';
import type { Refund } from '../../types';

// One return: the credit note, what came back and how the money went back.
export default async function ReturnPage({ params }: { params: Promise<{ id: string }> }) {
  return <ReturnView refund={await found<Refund>(`/refunds/${encodeURIComponent((await params).id)}`)} />;
}

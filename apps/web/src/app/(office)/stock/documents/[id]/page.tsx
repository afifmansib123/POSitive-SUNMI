import { notFound, redirect } from 'next/navigation';
import { backend, load } from '@/lib/backend';
import type { Access, StockDocument } from '@/lib/types';
import { DocumentEditor } from '../DocumentEditor';
import { DocumentView } from '../DocumentView';

// A stock document that exists. A stocktake that is still held opens to be counted on, for
// someone who may; everything else is read.
export default async function StockDocumentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const answer = await backend<StockDocument>(`/stock-documents/${encodeURIComponent(id)}`);
  if (!answer.ok) {
    if (answer.error === 'UNAUTHENTICATED') redirect('/sign-in?again=1');
    if (answer.error === 'NO_SHOP_ACCESS') redirect('/shops');
    if (answer.error === 'NOT_FOUND' || answer.error === 'VALIDATION') notFound();
    throw new Error(answer.error);
  }
  const access = await load<Access>('/auth/access');
  const doc = answer.data;
  if (doc.status === 'held' && doc.type === 'stocktake' && access.permissions.includes('WEB_STOCK_DOCUMENTS')) return <DocumentEditor type="stocktake" held={doc} />;
  return <DocumentView doc={doc} />;
}

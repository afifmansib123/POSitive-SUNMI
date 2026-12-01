import { load } from '@/lib/backend';
import type { Access } from '@/lib/types';
import { NotAllowed } from '../../../NotAllowed';
import { DocumentEditor } from '../DocumentEditor';

const TYPES = ['in', 'out', 'loss', 'stocktake'] as const;

// A new stock document (WS-043 to WS-045). Which kind is in the address: ?type=in
export default async function NewStockDocumentPage({ searchParams }: { searchParams: Promise<{ type?: string }> }) {
  const access = await load<Access>('/auth/access');
  if (!access.permissions.includes('WEB_STOCK_DOCUMENTS')) return <NotAllowed />;
  const asked = (await searchParams).type;
  const type = TYPES.find((t) => t === asked) ?? 'in';
  return <DocumentEditor type={type} />;
}

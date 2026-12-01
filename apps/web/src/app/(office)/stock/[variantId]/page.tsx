import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { backend, load } from '@/lib/backend';
import { session } from '@/lib/session';
import type { Batch, Movement, StockRow } from '@/lib/types';
import { say } from '@/lib/words';
import { Ledger } from './Ledger';

// One variant's stock, explained: the figure, and every movement that made it (WS-047).
export default async function StockVariantPage({ params }: { params: Promise<{ variantId: string }> }) {
  const { variantId } = await params;
  const answer = await backend<StockRow>(`/stock/${encodeURIComponent(variantId)}`);
  if (!answer.ok) {
    if (answer.error === 'UNAUTHENTICATED') redirect('/sign-in?again=1');
    if (answer.error === 'NO_SHOP_ACCESS') redirect('/shops');
    if (answer.error === 'NOT_FOUND' || answer.error === 'VALIDATION') notFound();
    throw new Error(answer.error);
  }
  const movements = await load<Movement[]>(`/stock/${variantId}/movements`);
  const batches = await load<Batch[]>(`/stock/${variantId}/batches`);
  const t = say((await session()).lang);
  return (
    <>
      <p><Link href="/stock" data-testid="back">{t('backToStock')}</Link></p>
      <Ledger row={answer.data} movements={movements} batches={batches} />
    </>
  );
}

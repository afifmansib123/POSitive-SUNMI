import { notFound, redirect } from 'next/navigation';
import { backend, load } from '@/lib/backend';
import type { Category, Promotion } from '@/lib/types';
import { PromotionEditor } from '../PromotionEditor';

// A promotion that exists. One that has not started can be changed by someone who may; one
// that runs or is over is read (the editor decides: it knows the state and the person).
export default async function PromotionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const answer = await backend<Promotion>(`/promotions/${encodeURIComponent(id)}`);
  if (!answer.ok) {
    if (answer.error === 'UNAUTHENTICATED') redirect('/sign-in?again=1');
    if (answer.error === 'NO_SHOP_ACCESS') redirect('/shops');
    if (answer.error === 'NOT_FOUND' || answer.error === 'VALIDATION') notFound();
    throw new Error(answer.error);
  }
  return <PromotionEditor promotion={answer.data} categories={await load<Category[]>('/categories')} now={new Date().toISOString()} />;
}

import { notFound, redirect } from 'next/navigation';
import { backend, load } from '@/lib/backend';
import type { Category, Product, Unit, VatItem } from '@/lib/types';
import { EditProduct } from '../ProductEditor';

export default async function ProductPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const answer = await backend<Product>(`/products/${encodeURIComponent(id)}`);
  if (!answer.ok) {
    if (answer.error === 'UNAUTHENTICATED') redirect('/sign-in?again=1');
    if (answer.error === 'NO_SHOP_ACCESS') redirect('/shops');
    // Deleted, another shop's, or not an id at all: the same to whoever asks.
    if (answer.error === 'NOT_FOUND' || answer.error === 'VALIDATION') notFound();
    throw new Error(answer.error);
  }
  const lists = { categories: await load<Category[]>('/categories'), units: await load<Unit[]>('/units'), vatItems: await load<VatItem[]>('/vat-items') };
  return <EditProduct product={answer.data} lists={lists} />;
}

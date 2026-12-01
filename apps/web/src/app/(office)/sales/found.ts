import { notFound, redirect } from 'next/navigation';
import { backend } from '@/lib/backend';

// One document by its id, or the page that says there is none. An id that is no id at all is
// the same to a person as one that names nothing.
export async function found<T>(path: string): Promise<T> {
  const answer = await backend<T>(path);
  if (answer.ok) return answer.data;
  if (answer.error === 'UNAUTHENTICATED') redirect('/sign-in?again=1');
  if (answer.error === 'NO_SHOP_ACCESS') redirect('/shops');
  if (answer.error === 'NOT_FOUND' || answer.error === 'VALIDATION') notFound();
  throw new Error(answer.error);
}

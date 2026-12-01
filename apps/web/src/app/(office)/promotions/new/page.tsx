import { load } from '@/lib/backend';
import type { Access, Category } from '@/lib/types';
import { NotAllowed } from '../../NotAllowed';
import { PromotionEditor } from '../PromotionEditor';

// A new promotion. The moment it is offered to start at is this server's "now": a page drawn
// on the server and again in the browser must hold the same value both times.
export default async function NewPromotionPage() {
  const access = await load<Access>('/auth/access');
  if (!access.permissions.includes('WEB_PROMOTIONS_EDIT')) return <NotAllowed />;
  return <PromotionEditor categories={await load<Category[]>('/categories')} now={new Date().toISOString()} />;
}

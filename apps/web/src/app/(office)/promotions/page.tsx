import { load } from '@/lib/backend';
import type { Promotion } from '@/lib/types';
import { PromotionList } from './PromotionList';

const STATES = ['running', 'pending', 'finished'] as const;

// Promotions (WS-075, WS-077): running, still to start, and over. Which of the three is shown
// is in the address, like the filters of every list.
export default async function PromotionsPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const asked = (await searchParams).status;
  const status = STATES.find((s) => s === asked) ?? null;
  return <PromotionList promotions={await load<Promotion[]>(`/promotions${status ? `?status=${status}` : ''}`)} status={status} />;
}

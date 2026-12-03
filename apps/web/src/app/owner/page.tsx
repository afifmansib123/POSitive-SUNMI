import { redirect } from 'next/navigation';
import { backend } from '@/lib/backend';
import { OwnerView } from './OwnerView';
import type { OwnerViewData } from './types';

const DAY = /^\d{4}-\d{2}(-\d{2})?$/;
const dhakaToday = () => new Date(Date.now() + 6 * 3_600_000).toISOString().slice(0, 10);

// The owner's view (HQ-001 to HQ-003, HQ-017, AC-20): the shops this account owns, side by
// side and together, for the days in the address. It is asked for without a shop: it is about
// all of them. Someone who owns none is sent to the shop picker.
export default async function OwnerPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const asked = await searchParams;
  const one = (key: string) => (typeof asked[key] === 'string' && DAY.test(asked[key] as string) ? (asked[key] as string) : '');
  const today = dhakaToday();
  const from = one('from') || today;
  const to = one('to') || from;
  const answer = await backend<OwnerViewData>(`/owner/view?from=${from}&to=${to}`, { shopId: null });
  if (answer.ok) return <OwnerView data={answer.data} today={today} refused={false} />;
  if (answer.error === 'UNAUTHENTICATED') redirect('/sign-in?again=1');
  if (answer.error === 'NO_SHOP_ACCESS') redirect('/shops');
  if (answer.error === 'VALIDATION') return <OwnerView data={{ from, to, shops: [], together: null as never, transit: { count: 0, value: 0, items: [] }, settle: [] }} today={today} refused />;
  throw new Error(answer.error);
}

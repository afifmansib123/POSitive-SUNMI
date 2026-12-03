import { redirect } from 'next/navigation';
import { backend } from '@/lib/backend';
import type { SettlementData } from '../types';
import { Settlement } from './Settlement';

const DAY = /^\d{4}-\d{2}(-\d{2})?$/;
const dhakaToday = () => new Date(Date.now() + 6 * 3_600_000).toISOString().slice(0, 10);

// What the owner's shops owe each other for the days in the address (HQ-023, AC-18, AC-36),
// and the returns and the store credit those figures are made of. Asked for without a shop,
// like the owner's view; the days are passed on as they are and judged by the backend.
export default async function SettlementPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const asked = await searchParams;
  const one = (key: string) => (typeof asked[key] === 'string' && DAY.test(asked[key] as string) ? (asked[key] as string) : '');
  const today = dhakaToday();
  const from = one('from') || today;
  const to = one('to') || from;
  const answer = await backend<SettlementData>(`/owner/settlement?from=${from}&to=${to}`, { shopId: null });
  if (answer.ok) return <Settlement data={answer.data} refused={false} />;
  if (answer.error === 'UNAUTHENTICATED') redirect('/sign-in?again=1');
  if (answer.error === 'NO_SHOP_ACCESS') redirect('/shops');
  if (answer.error === 'VALIDATION') return <Settlement data={{ from, to, shops: [], pairs: [], returns: [], credit: [] }} refused />;
  throw new Error(answer.error);
}

import { redirect } from 'next/navigation';
import { backend, load } from '@/lib/backend';
import type { Access } from '@/lib/types';

// What every report page does before it draws: is this person allowed, which days are asked
// for, what does the backend answer. A range the backend refuses (the end before the start,
// more than a year) is not an error of the page: it is said above an empty report.
const DAY = /^\d{4}-\d{2}(-\d{2})?$/;
export const dhakaToday = () => new Date(Date.now() + 6 * 3_600_000).toISOString().slice(0, 10);

export type Loaded<T> = { allowed: false } | { allowed: true; data: T | null; refused: boolean; from: string; to: string; today: string };

export async function loadReport<T extends { from?: string; to?: string; day?: string }>(
  name: string, searchParams: Promise<Record<string, string | string[] | undefined>>, more: (q: Record<string, string>) => Record<string, string> = () => ({}),
): Promise<Loaded<T>> {
  const access = await load<Access>('/auth/access');
  if (!access.permissions.includes('WEB_REPORTS_VIEW')) return { allowed: false };
  const asked = await searchParams;
  const one = (key: string) => (typeof asked[key] === 'string' && DAY.test(asked[key] as string) ? (asked[key] as string) : '');
  const today = dhakaToday();
  const from = one('from') || one('day') || today;
  const to = one('to') || from;
  const text = Object.fromEntries(Object.entries(asked).filter(([, v]) => typeof v === 'string')) as Record<string, string>;
  const query = new URLSearchParams({ ...(name === 'daily-close' ? { day: from } : { from, to }), ...more(text) });
  const answer = await backend<T>(`/reports/${name}?${query}`);
  if (answer.ok) return { allowed: true, data: answer.data, refused: false, from: answer.data.from ?? answer.data.day ?? from, to: answer.data.to ?? answer.data.day ?? to, today };
  if (answer.error === 'UNAUTHENTICATED') redirect('/sign-in?again=1');
  if (answer.error === 'NO_SHOP_ACCESS') redirect('/shops');
  if (answer.error === 'VALIDATION') return { allowed: true, data: null, refused: true, from, to, today };
  throw new Error(answer.error);
}

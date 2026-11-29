import { AppError } from '../../common/app-error.js';

// POS-188: any range by day or month. A day is a calendar day in Dhaka (UTC+6, no summer time),
// whatever time zone the server or the browser is in.
//   from=2026-11-01&to=2026-11-30     the days 1 to 30 November, both included
//   from=2026-11&to=2026-11           the same, as a month
//   from=2026-11-29                   one day
export interface Range {
  from: string; // first day, YYYY-MM-DD
  to: string; // last day, YYYY-MM-DD
  start: Date; // the first moment of the first day
  end: Date; // the first moment AFTER the last day
  days: number;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-\d{2}$/;
const MAX_DAYS = 366;

const bad = (path: string, message: string): never => { throw new AppError('VALIDATION', [{ path, message }]); };

function firstDay(text: string, path: string): string {
  const day = MONTH.test(text) ? `${text}-01` : text;
  if (!DAY.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00+06:00`)) || new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day) bad(path, 'a day (2026-11-29) or a month (2026-11)');
  return day;
}

export function dhakaDay(at: Date): string {
  return new Date(at.getTime() + 6 * 3_600_000).toISOString().slice(0, 10);
}

export function rangeOf(from?: string, to?: string, now = new Date()): Range {
  const today = dhakaDay(now);
  const first = firstDay(from ?? today, 'from');
  let last = firstDay(to ?? from ?? today, 'to');
  if (MONTH.test(to ?? from ?? '')) {
    // the last day of that month: day 0 of the month after
    const [y, m] = last.split('-').map(Number) as [number, number];
    last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  }
  const start = new Date(`${first}T00:00:00+06:00`);
  const end = new Date(new Date(`${last}T00:00:00+06:00`).getTime() + 86_400_000);
  const days = Math.round((end.getTime() - start.getTime()) / 86_400_000);
  if (days < 1) bad('to', 'must not be before from');
  if (days > MAX_DAYS) bad('to', `a report covers at most ${MAX_DAYS} days`);
  return { from: first, to: last, start, end, days };
}

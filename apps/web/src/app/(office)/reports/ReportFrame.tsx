'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import { Notice } from '@/ui/bits';
import { useWords } from '@/ui/Words';
import { REPORT_TABS } from './tabs';

// Around every report: which report, and which days. The days are in the address, so a report
// can be bookmarked and sent; the form is a plain one and works before the page is awake.
// A day is a calendar day in Dhaka (the backend's `rangeOf`); nothing here works with a clock
// except the four shortcuts, and "today" for those comes from the server.
export function ReportFrame({ here, from, to, today, refused, single, keep, children }: {
  here: string; from: string; to: string; today: string; refused: boolean; single?: boolean; keep?: Record<string, string>; children: ReactNode;
}) {
  const { t } = useWords();
  const path = REPORT_TABS.find((tab) => tab.id === here)!.href;
  const kept = Object.entries(keep ?? {}).map(([k, v]) => `&${k}=${encodeURIComponent(v)}`).join('');
  const day = (offset: number) => new Date(Date.parse(`${today}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
  const month = (offset: number) => { const d = new Date(Date.parse(`${today.slice(0, 7)}-01T00:00:00Z`)); d.setUTCMonth(d.getUTCMonth() + offset); return d.toISOString().slice(0, 7); };
  const quick = single
    ? [['today', `day=${today}`], ['yesterday', `day=${day(-1)}`]] as const
    : [['today', `from=${today}&to=${today}`], ['yesterday', `from=${day(-1)}&to=${day(-1)}`], ['thisMonth', `from=${month(0)}&to=${month(0)}`], ['lastMonth', `from=${month(-1)}&to=${month(-1)}`]] as const;
  return (
    <>
      <nav className="tabs">
        {REPORT_TABS.map((tab) => <Link key={tab.id} href={`${tab.href}?${tab.id === 'close' ? `day=${to}` : `from=${from}&to=${to}`}`} data-testid={`tab-${tab.id}`} className={here === tab.id ? 'here' : ''}>{t(tab.word)}</Link>)}
      </nav>
      <div className="bar">
        <form action={path} method="get" className="filters" data-testid="range">
          {single ? <input type="date" name="day" data-testid="day" defaultValue={from} aria-label={t('rDay')} key={from} /> : (
            <>
              <input type="date" name="from" data-testid="from" defaultValue={from} aria-label={t('rFrom')} key={`f${from}`} />
              <input type="date" name="to" data-testid="to" defaultValue={to} aria-label={t('rTo')} key={`t${to}`} />
            </>
          )}
          {Object.entries(keep ?? {}).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
          <button type="submit" data-testid="show">{t('rShow')}</button>
        </form>
        <span className="inline">
          {quick.map(([word, q]) => <Link key={word} className="quiet" data-testid={`quick-${word}`} href={`${path}?${q}${kept}`}>{t(`r_${word}`)}</Link>)}
        </span>
      </div>
      <p className="muted" data-testid="range-said">{single || from === to ? t('rOneDay', { day: from }) : t('rDays', { from, to })}</p>
      {refused ? <Notice id="range-refused" bad>{t('rBadRange')}</Notice> : children}
    </>
  );
}

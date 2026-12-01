'use client';

import { type ReactNode, useState } from 'react';
import Link from 'next/link';
import { ApiError, explain } from '@/lib/api';
import type { Word } from '@/lib/words';
import { Button, Notice, useReady } from './bits';
import { useWords } from './Words';

// A page of rows, each saved by itself (staff, roles, VAT items, payment methods, devices). One
// change at a time: while it runs every row is busy; when it is done the list is fetched again,
// because the order and the versions the next change must carry are the backend's. What
// happened is said at the row it happened to: `at` is that row's own id.
export function useActs(fetchAgain: () => Promise<void>) {
  const { t, lang } = useWords();
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ at: string; bad: boolean; text: string; conflict?: boolean } | null>(null);
  const act = async (at: string, change: () => Promise<unknown>) => {
    setBusy(true);
    setSaid(null);
    try {
      await change();
      await fetchAgain();
      setSaid({ at, bad: false, text: t('saved') });
    } catch (e) {
      setSaid({ at, bad: true, text: explain(e, lang), conflict: e instanceof ApiError && e.key === 'VERSION_CONFLICT' });
    }
    setBusy(false);
  };
  const saidAt = (at: string): ReactNode => (said?.at === at ? (
    <Notice id={`${at}-said`} bad={said.bad}>{said.text} {said.conflict ? <Button id={`${at}-reload`} kind="quiet" onClick={() => { setSaid(null); void fetchAgain(); }}>{t('reload')}</Button> : null}</Notice>
  ) : null);
  return { busy, act, saidAt };
}

// The parts of one area of the back office, as tabs under the menu.
export function Tabs({ tabs, here }: { tabs: { href: string; word: Word; id: string }[]; here: string }) {
  const { t } = useWords();
  return (
    <nav className="tabs">
      {tabs.map((tab) => <Link key={tab.id} href={tab.href} data-testid={`tab-${tab.id}`} className={here === tab.id ? 'here' : ''}>{t(tab.word)}</Link>)}
    </nav>
  );
}

// A tick with its words. Like every control it is not offered before the page is awake.
// `aria`: what it is, for a tick in a table whose words are the row's and the column's.
export function Tick({ id, label, checked, onChange, disabled, aria }: { id: string; label: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; aria?: string }) {
  const ready = useReady();
  return (
    <label className="check">
      <input type="checkbox" id={id} data-testid={id} aria-label={aria} checked={checked} disabled={disabled || !ready} onChange={(e) => onChange(e.target.checked)} /> {label}
    </label>
  );
}

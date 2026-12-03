'use client';

import { useState } from 'react';
import { ERRORS, type ErrorKey } from '@positive/error-codes';
import type { Me } from '@/lib/types';
import { Notice, useReady } from '@/ui/bits';
import { LanguageButton, SignOutButton } from '@/ui/Frame';
import { useWords } from '@/ui/Words';

export function Shops({ shops }: { shops: Me['shops'] }) {
  const { t, lang } = useWords();
  const [problem, setProblem] = useState<string | null>(null);
  const ready = useReady();
  const pick = async (shopId: string) => {
    const answer = await fetch('/api/session', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ shopId }) })
      .then((r) => r.json() as Promise<{ ok: boolean; error?: string }>)
      .catch(() => null);
    if (answer?.ok) return window.location.assign('/products');
    setProblem(answer?.error && answer.error in ERRORS ? ERRORS[answer.error as ErrorKey][lang] : t('unreachable'));
  };
  return (
    <main className="narrow">
      <div className="who"><h1>{t('pickShop')}</h1><span className="grow" /><LanguageButton /><SignOutButton /></div>
      {problem ? <Notice id="shop-problem" bad>{problem}</Notice> : null}
      {shops.length === 0 ? <Notice id="no-shops" bad>{t('noShops')}</Notice> : null}
      {/* An owner of more than one shop can look at them all at once (chapter 37). */}
      {shops.filter((s) => s.isOwner).length > 1 ? <p><a className="button" data-testid="to-owner" href="/owner">{t('oLink')}</a></p> : null}
      <div className="card list">
        {shops.map((s) => (
          <button key={s.id} type="button" className="row-button" data-testid={`shop-${s.code}`} disabled={!ready} onClick={() => pick(s.id)}>
            <strong>{s.name}</strong> <span className="muted">{s.code}</span>
          </button>
        ))}
      </div>
    </main>
  );
}

'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { ERRORS, type ErrorKey } from '@positive/error-codes';
import { api, explain } from '@/lib/api';
import type { Word } from '@/lib/words';
import { Button, Notice } from '@/ui/bits';
import { LanguageButton, SignOutButton } from '@/ui/Frame';
import { Tick } from '@/ui/rows';
import { useWords } from '@/ui/Words';
import type { PushCheck, PushCounts, PushFault, PushTask, SharedListData } from './types';

const FAULT: Record<PushFault['problem'], Word> = { barcode_elsewhere: 'scBarcodeElsewhere', short_code_taken: 'scShortCodeTaken', two_products: 'scTwoProducts', name_taken: 'scNameTaken' };

// One product list for the owner's shops. The page says where the list is kept, and for each
// other shop offers two things: "Check", which asks what a push would do and writes nothing,
// and "Push", which starts the task and then follows it until it is over. Every figure is the
// backend's; nothing is compared here.
export function SharedList({ data: d, pushes }: { data: SharedListData; pushes: PushTask[] }) {
  const { t, name, when, lang } = useWords();
  const router = useRouter();
  const [prices, setPrices] = useState<Record<string, boolean>>({});
  const [checked, setChecked] = useState<Record<string, PushCheck>>({});
  const [running, setRunning] = useState<Record<string, PushTask>>({}); // by shop: the task being followed, or just finished
  const [problem, setProblem] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const withPrices = (shopId: string) => prices[shopId] ?? true;
  const said = (shopId: string, text: string | null) => setProblem((p) => { const { [shopId]: _old, ...rest } = p; return text ? { ...rest, [shopId]: text } : rest; });
  const counts = (c: PushCounts) => t('scCounts', { created: c.created, linked: c.linked, updated: c.updated, unchanged: c.unchanged, retired: c.retired, failed: c.failed });

  // Into the shop that keeps the list: the same thing the shop picker does.
  const open = async (shopId: string) => {
    const answer = await fetch('/api/session', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ shopId }) })
      .then((r) => r.json() as Promise<{ ok: boolean; error?: string }>).catch(() => null);
    if (answer?.ok) return window.location.assign('/products');
    said(shopId, answer?.error && answer.error in ERRORS ? ERRORS[answer.error as ErrorKey][lang] : t('unreachable'));
  };

  const check = async (shopId: string) => {
    setBusy(shopId); said(shopId, null);
    try {
      const c = await api<PushCheck>('GET', `/owner/catalogue/check?target=${shopId}&prices=${withPrices(shopId)}`);
      setChecked((all) => ({ ...all, [shopId]: c }));
    } catch (e) { said(shopId, explain(e, lang)); }
    setBusy(null);
  };

  // Follow a task until it is over; then load the page's own figures again.
  const follow = async (shopId: string, id: string) => {
    for (;;) {
      await new Promise((ok) => setTimeout(ok, 600));
      if (!alive.current) return;
      try {
        const now = await api<PushTask>('GET', `/owner/catalogue/pushes/${id}`);
        setRunning((all) => ({ ...all, [shopId]: now }));
        if (now.status !== 'running') { router.refresh(); return; }
      } catch (e) { return said(shopId, explain(e, lang)); }
    }
  };
  const push = async (shopId: string) => {
    setBusy(shopId); said(shopId, null);
    setChecked((all) => { const { [shopId]: _old, ...rest } = all; return rest; });
    try {
      // The id is made here, so a request sent twice starts one push.
      const task = await api<PushTask>('PUT', `/owner/catalogue/pushes/${crypto.randomUUID()}`, { targetShopId: shopId, prices: withPrices(shopId) });
      setRunning((all) => ({ ...all, [shopId]: task }));
      if (task.status === 'running') await follow(shopId, task.id); else router.refresh();
    } catch (e) { said(shopId, explain(e, lang)); }
    setBusy(null);
  };
  // A push that was already running when the page was opened is followed too.
  useEffect(() => {
    for (const s of d.shops) if (s.last?.status === 'running' && !running[s.id]) { setRunning((all) => ({ ...all, [s.id]: s.last! })); void follow(s.id, s.last.id); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const faults = (id: string, list: PushFault[], total: number) => list.length ? (
    <div className="scroll">
      <table data-testid={id}>
        <thead><tr><th>{t('scProduct')}</th><th>{t('scWhy')}</th></tr></thead>
        <tbody>{list.map((f, i) => <tr key={i} data-testid={`${id}-row`}><td>{f.name}</td><td>{t(FAULT[f.problem], { detail: f.detail ?? '' })}</td></tr>)}</tbody>
      </table>
      {total > list.length ? <p className="muted">{t('scMoreFaults', { n: total - list.length })}</p> : null}
    </div>
  ) : null;
  const shopName = (id: string) => { const s = d.shops.find((x) => x.id === id); return s ? `${name(s.name, s.nameBn)} (${s.code})` : ''; };

  return (
    <main className="owner">
      <div className="who">
        <h1>{t('scTitle')}</h1><span className="grow" />
        <Link className="quiet" data-testid="to-owner" href="/owner">{t('oTitle')}</Link><LanguageButton /><SignOutButton />
      </div>

      <section data-testid="list-source">
        <h2>{t('scKeptIn', { shop: name(d.source.name, d.source.nameBn), code: d.source.code })}</h2>
        <p data-testid="list-size">{t('scSize', { n: d.source.products })}</p>
        <p className="muted">{t('scHow')}</p>
        <div className="bar"><Button id="open-list" onClick={() => void open(d.source.id)}>{t('scOpen')}</Button></div>
        {problem[d.source.id] ? <Notice id="list-problem" bad>{problem[d.source.id]}</Notice> : null}
      </section>

      {d.shops.length === 0 ? <Notice id="no-other-shop">{t('scOneShop')}</Notice> : null}
      {d.shops.map((s) => {
        const task = running[s.id] ?? s.last;
        const going = task?.status === 'running';
        const c = checked[s.id];
        return (
          <section key={s.id} data-testid={`shop-${s.code}`}>
            <h2>{name(s.name, s.nameBn)} ({s.code})</h2>
            <p data-testid={`tied-${s.code}`}>{t('scTied', { tied: s.tied, n: s.products })}</p>
            {task ? (
              <p data-testid={`last-${s.code}`} className={task.status === 'failed' ? 'bad' : undefined}>
                {going ? t('scRunning', { handled: task.handled, n: task.products })
                  : task.status === 'failed' ? t('scFailed', { when: when(task.createdAt), why: task.error ?? '' })
                  : `${t(task.prices ? 'scLastWithPrices' : 'scLastNoPrices', { when: when(task.createdAt) })} ${counts(task)}`}
              </p>
            ) : <p className="muted" data-testid={`last-${s.code}`}>{t('scNever')}</p>}
            {task && !going ? faults(`faults-${s.code}`, task.faults, task.faultCount) : null}
            <div className="bar">
              <Tick id={`prices-${s.code}`} label={t('scWithPrices')} checked={withPrices(s.id)} disabled={going || busy === s.id} onChange={(v) => { setPrices((p) => ({ ...p, [s.id]: v })); setChecked((all) => { const { [s.id]: _old, ...rest } = all; return rest; }); }} />
              <Button id={`check-${s.code}`} kind="quiet" disabled={going || busy !== null} onClick={() => void check(s.id)}>{t('scCheck')}</Button>
              <Button id={`push-${s.code}`} kind="main" disabled={going || busy !== null} onClick={() => void push(s.id)}>{t('scPush')}</Button>
            </div>
            <p className="muted">{t(withPrices(s.id) ? 'scPricesYes' : 'scPricesNo')}</p>
            {problem[s.id] ? <Notice id={`problem-${s.code}`} bad>{problem[s.id]}</Notice> : null}
            {c ? <Notice id={`checked-${s.code}`}>{t('scWould', { n: c.products })} {counts(c)}</Notice> : null}
            {c ? faults(`check-faults-${s.code}`, c.faults, c.faultCount) : null}
          </section>
        );
      })}

      <section>
        <h2>{t('scHistory')}</h2>
        {pushes.length === 0 ? <p className="muted" data-testid="no-pushes">{t('scNoPushes')}</p> : (
          <div className="scroll">
            <table data-testid="pushes">
              <thead><tr><th>{t('scWhen')}</th><th>{t('scShop')}</th><th>{t('scPrices')}</th><th>{t('scState')}</th><th>{t('scMade')}</th><th>{t('scLinked')}</th><th>{t('scChanged')}</th><th>{t('scSame')}</th><th>{t('scOffSale')}</th><th>{t('scNotDone')}</th></tr></thead>
              <tbody>
                {pushes.map((p) => (
                  <tr key={p.id} data-testid="pushes-row">
                    <td>{when(p.createdAt)}</td><td>{shopName(p.targetShopId)}</td><td>{t(p.prices ? 'yes' : 'no')}</td><td>{t(`scState_${p.status}`)}</td>
                    <td>{p.created}</td><td>{p.linked}</td><td>{p.updated}</td><td>{p.unchanged}</td><td>{p.retired}</td><td>{p.failed + p.faultCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}

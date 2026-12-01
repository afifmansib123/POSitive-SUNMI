'use client';

import Link from 'next/link';
import { useState } from 'react';
import { api, ApiError, explain } from '@/lib/api';
import { parseMoney } from '@/lib/money';
import { newPrice, type PriceChange as Change, ROUND_TO } from '@/lib/prices';
import { parseRate } from '@/lib/setup';
import type { Category, Paged, Product } from '@/lib/types';
import type { Word } from '@/lib/words';
import { Button, Field, Notice, Pick, useReady } from '@/ui/bits';
import { useWords } from '@/ui/Words';

// Many prices changed at once (WS-022), in three steps a person can follow:
//   1. which products (a category, a word of the name, or all) and what is done to their prices;
//   2. "Show the new prices": every variant with the price it has and the price it would get.
//      Nothing has changed yet. A line can be left out;
//   3. "Change n prices": the list as it was shown is sent, each price with the price it
//      replaces. If any of those was changed by someone meanwhile, the backend changes nothing.
// The new prices are worked out here, once, and sent as amounts: what was shown is what is
// stored. The backend does no arithmetic on them.

const MOST = 5000; // what one request takes (batchPriceDto)
interface Line { variantId: string; label: string; was: number; now: number | null; out: boolean }
const ROUND_WORD: Record<number, Word> = { 1: 'roundNot', 100: 'round1', 500: 'round5', 1000: 'round10' };

export function PriceChange({ categories }: { categories: Category[] }) {
  const { t, lang, name, money } = useWords();
  const ready = useReady();
  const [f, setF] = useState({ categoryId: '', search: '', direction: 'up', how: 'percent', by: '', roundTo: '1' });
  const [problem, setProblem] = useState<Word | null>(null);
  const [lines, setLines] = useState<Line[] | null>(null);
  const [said, setSaid] = useState<{ bad: boolean; text: string } | null>(null);
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState(false);
  // Whatever is typed above, what is shown below no longer belongs to it.
  const set = (patch: Partial<typeof f>) => { setF({ ...f, ...patch }); setLines(null); setAsked(false); setSaid(null); };

  const show = async () => {
    const by = f.how === 'percent' ? parseRate(f.by) : parseMoney(f.by);
    setProblem(by === null || by === 0 ? (f.how === 'percent' ? 'badChangePercent' : 'badChangeAmount') : null);
    setSaid(null);
    setLines(null);
    setAsked(false);
    if (by === null || by === 0) return;
    const change: Change = { up: f.direction === 'up', how: f.how === 'percent' ? 'percent' : 'amount', by, roundTo: Number(f.roundTo) };
    setBusy(true);
    try {
      const all: Line[] = [];
      for (let page = 1; ; page++) {
        const q = new URLSearchParams({ pageSize: '200', page: String(page) });
        if (f.categoryId) q.set('categoryId', f.categoryId);
        if (f.search.trim()) q.set('search', f.search.trim());
        const got = await api<Paged<Product>>('GET', `/products?${q}`);
        for (const p of got.items) for (const v of p.variants) all.push({ variantId: v.id, label: `${name(p.name, p.nameBn)}${v.name ? ` · ${v.name}` : ''}`, was: v.price, now: newPrice(v.price, change), out: false });
        if (page * got.pageSize >= got.total) break;
      }
      if (all.filter((l) => l.now !== null && l.now !== l.was).length > MOST) setSaid({ bad: true, text: t('tooManyPrices', { n: MOST }) });
      else setLines(all);
    } catch (e) {
      setSaid({ bad: true, text: explain(e, lang) });
    }
    setBusy(false);
  };

  const changing = (lines ?? []).filter((l) => l.now !== null && l.now !== l.was);
  const going = changing.filter((l) => !l.out);
  const same = (lines ?? []).filter((l) => l.now === l.was).length;
  const none = (lines ?? []).filter((l) => l.now === null);

  const apply = async () => {
    if (!asked) return setAsked(true);
    setBusy(true);
    setSaid(null);
    try {
      const { changed } = await api<{ changed: number }>('POST', '/products/batch/price', { items: going.map((l) => ({ variantId: l.variantId, price: l.now, was: l.was })) });
      setLines(null);
      setSaid({ bad: false, text: t('pricesChanged', { n: changed }) });
    } catch (e) {
      // someone changed one of these prices since they were shown: the list is no longer true
      if (e instanceof ApiError && e.key === 'VERSION_CONFLICT') { setLines(null); setSaid({ bad: true, text: t('pricesMoved') }); }
      else setSaid({ bad: true, text: explain(e, lang) });
    }
    setAsked(false);
    setBusy(false);
  };

  return (
    <>
      <p><Link href="/products" data-testid="back">{t('back')}</Link></p>
      <section className="card">
        <h2>{t('changePrices')}</h2>
        <p className="muted">{t('changePricesIntro')}</p>
        <div className="grid">
          <Pick id="prices-category" label={t('whichProducts')} value={f.categoryId} onChange={(v) => set({ categoryId: v })} options={[{ value: '', label: t('allCategories') }, ...categories.map((c) => ({ value: c.id, label: name(c.name, c.nameBn) }))]} disabled={busy} />
          <Field id="prices-search" label={t('nameHas')} value={f.search} onChange={(v) => set({ search: v })} disabled={busy} />
          <Pick id="prices-direction" label={t('whatToDo')} value={f.direction} onChange={(v) => set({ direction: v })} options={[{ value: 'up', label: t('raise') }, { value: 'down', label: t('lower') }]} disabled={busy} />
          <Pick id="prices-how" label={t('byWhat')} value={f.how} onChange={(v) => set({ how: v, by: '' })} options={[{ value: 'percent', label: t('byPercent') }, { value: 'amount', label: t('byAmount') }]} disabled={busy} />
          <Field id="prices-by" label={t(f.how === 'percent' ? 'howManyPercent' : 'howMuch')} value={f.by} onChange={(v) => set({ by: v })} error={problem ? t(problem) : null} disabled={busy} numeric width="short" />
          <Pick id="prices-round" label={t('roundPrices')} value={f.roundTo} onChange={(v) => set({ roundTo: v })} options={ROUND_TO.map((r) => ({ value: String(r), label: t(ROUND_WORD[r]!) }))} disabled={busy} />
          <div className="field actions"><Button id="prices-show" kind="main" disabled={busy} onClick={() => void show()}>{t('showNewPrices')}</Button></div>
        </div>
      </section>

      {said ? <Notice id="prices-said" bad={said.bad}>{said.text}</Notice> : null}

      {lines ? (
        <section className="card" data-testid="preview">
          <ul className="counts">
            <li data-testid="will-change">{t('willChangePrices', { n: going.length })}</li>
            {changing.length - going.length ? <li data-testid="left-out">{t('leftOutPrices', { n: changing.length - going.length })}</li> : null}
            {same ? <li data-testid="stay">{t('stayPrices', { n: same })}</li> : null}
            {none.length ? <li className="bad" data-testid="no-price">{t('noPrice', { n: none.length })}: {none.slice(0, 5).map((l) => l.label).join(', ')}{none.length > 5 ? ' …' : ''}</li> : null}
          </ul>
          {changing.length ? (
            <div className="scroll">
              <table data-testid="new-prices">
                <thead><tr><th className="tick" /><th>{t('colName')}</th><th className="num">{t('priceNow')}</th><th className="num">{t('priceThen')}</th></tr></thead>
                <tbody>
                  {changing.map((l) => (
                    <tr key={l.variantId} data-testid="price-line" className={l.out ? 'muted' : ''}>
                      <td className="tick"><input type="checkbox" data-testid="price-tick" aria-label={l.label} checked={!l.out} disabled={busy || !ready} onChange={() => { setAsked(false); setLines(lines.map((x) => (x.variantId === l.variantId ? { ...x, out: !x.out } : x))); }} /></td>
                      <td>{l.label}</td>
                      <td className="num" data-testid="was">{money(l.was)}</td>
                      <td className="num" data-testid="now">{l.out ? money(l.was) : money(l.now!)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          {going.length ? (
            <div className="bar">
              <Button id="prices-apply" kind={asked ? 'danger' : 'main'} disabled={busy} onClick={() => void apply()}>{t(asked ? 'reallyChangePrices' : 'changeNPrices', { n: going.length })}</Button>
              {asked ? <Button id="prices-apply-no" kind="quiet" disabled={busy} onClick={() => setAsked(false)}>{t('cancel')}</Button> : null}
            </div>
          ) : null}
        </section>
      ) : null}
    </>
  );
}

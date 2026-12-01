'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { api, explain } from '@/lib/api';
import { moneyText, parseMoney } from '@/lib/money';
import { fromDhaka, toDhaka } from '@/lib/prices';
import type { Category, Paged, Product, Promotion, PromotionType } from '@/lib/types';
import type { Word } from '@/lib/words';
import { Button, Field, Notice, Pick, Remove, useReady } from '@/ui/bits';
import { Tick } from '@/ui/rows';
import { useWords } from '@/ui/Words';
import { KIND } from './PromotionList';

// One promotion (WS-075): a price cut that applies by itself between two moments. Four kinds:
// named variants at a special price, named products or named categories at a percentage off,
// or the whole sale at a percentage off. What a promotion then does to a sale is the pricing
// package's (chapter 4); this page only says which, what and when.
//
// The backend lets a promotion be changed until it starts. Once it runs, sales were priced with
// it: it can only be ended, and this page shows it without a field that could be typed in.

interface Covered { id: string; label: string; price: string; normal: number | null }
const TYPES: PromotionType[] = ['special_price', 'product_percent', 'category_percent', 'order_percent'];
const label = (name: string, variantName?: string | null) => `${name}${variantName ? ` · ${variantName}` : ''}`;

export function PromotionEditor({ promotion: p, categories, now }: { promotion?: Promotion; categories: Category[]; now: string }) {
  const { t, lang, can, name, money } = useWords();
  const router = useRouter();
  const ready = useReady();
  const open = (!p || p.status === 'pending') && can('PROMOTIONS_EDIT'); // may it be typed in?
  const [f, setF] = useState({
    name: p?.name ?? '', type: p?.type ?? ('product_percent' as PromotionType), percent: p?.percent ? String(p.percent) : '', priority: String(p?.priority ?? 100),
    startsAt: toDhaka(p?.startsAt ?? now), endsAt: p?.endsAt ? toDhaka(p.endsAt) : '',
  });
  // what it covers: variants with a price, products, or categories, by the kind
  const [covered, setCovered] = useState<Covered[]>(() => (p?.items ?? []).filter((i) => i.categoryId === null).map((i) => ({
    id: (i.variantId ?? i.productId)!, label: label(name(i.name ?? '?', i.nameBn), i.variantName), price: i.price === null ? '' : moneyText(i.price), normal: i.normalPrice,
  })));
  const [categoryIds, setCategoryIds] = useState<string[]>(() => (p?.items ?? []).flatMap((i) => (i.categoryId ? [i.categoryId] : [])));
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Product[] | null>(null);
  const [problems, setProblems] = useState<Record<string, Word>>({});
  const [said, setSaid] = useState<{ bad: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const wrongAt = (key: string) => (problems[key] ? t(problems[key]) : null);
  const percentKind = f.type !== 'special_price';
  const picksProducts = f.type === 'special_price' || f.type === 'product_percent';

  const find = async (e: FormEvent) => {
    e.preventDefault();
    if (!query.trim()) return;
    setBusy(true);
    setSaid(null);
    try {
      setFound((await api<Paged<Product>>('GET', `/products?pageSize=8&search=${encodeURIComponent(query.trim())}`)).items);
    } catch (err) {
      setSaid({ bad: true, text: explain(err, lang) });
    }
    setBusy(false);
  };
  const add = (id: string, text: string, normal: number | null) => {
    setFound(null);
    setQuery('');
    if (covered.some((c) => c.id === id)) return setSaid({ bad: true, text: t('alreadyCovered') });
    setSaid(null);
    setCovered([...covered, { id, label: text, price: '', normal }]);
  };

  // What the backend will also check (promotion.dto.ts), said here beside the field it concerns.
  const save = async () => {
    const wrong: Record<string, Word> = {};
    const startsAt = fromDhaka(f.startsAt);
    const endsAt = f.endsAt.trim() ? fromDhaka(f.endsAt) : null;
    const percent = /^\d{1,2}$/.test(f.percent.trim()) ? Number(f.percent.trim()) : 0;
    const priority = /^\d{1,3}$/.test(f.priority.trim()) ? Number(f.priority.trim()) : 0;
    if (!f.name.trim()) wrong.name = 'needAName';
    if (percentKind && percent < 1) wrong.percent = 'badPromotionPercent';
    if (priority < 1) wrong.priority = 'badPosition';
    if (!startsAt) wrong.startsAt = 'needMoment';
    if (f.endsAt.trim() && !endsAt) wrong.endsAt = 'needMoment';
    else if (startsAt && endsAt && Date.parse(endsAt) <= Date.parse(startsAt)) wrong.endsAt = 'endsBeforeStart';
    if (picksProducts && covered.length === 0) wrong.covered = 'needCovered';
    if (f.type === 'category_percent' && categoryIds.length === 0) wrong.covered = 'needCategories';
    if (f.type === 'special_price') covered.forEach((c, i) => { if (parseMoney(c.price) === null) wrong[`price-${i}`] = 'needSpecialPrice'; });
    setProblems(wrong);
    setSaid(null);
    if (Object.keys(wrong).length) return;
    const body = {
      type: f.type, name: f.name.trim(), priority, startsAt, endsAt,
      ...(percentKind ? { percent } : {}),
      ...(f.type === 'special_price' ? { prices: covered.map((c) => ({ variantId: c.id, price: parseMoney(c.price)! })) } : {}),
      ...(f.type === 'product_percent' ? { productIds: covered.map((c) => c.id) } : {}),
      ...(f.type === 'category_percent' ? { categoryIds } : {}),
    };
    setBusy(true);
    try {
      if (p) await api('PATCH', `/promotions/${p.id}`, { ...body, version: p.version });
      else await api('POST', '/promotions', body);
      router.push('/promotions');
      router.refresh();
    } catch (err) {
      setSaid({ bad: true, text: explain(err, lang) });
      setBusy(false);
    }
  };
  const act = async (change: () => Promise<unknown>) => {
    setBusy(true);
    setSaid(null);
    try {
      await change();
      router.push('/promotions');
      router.refresh();
    } catch (err) {
      setSaid({ bad: true, text: explain(err, lang) });
      setBusy(false);
    }
  };
  const moment = (key: 'startsAt' | 'endsAt', word: Word, hint?: Word) => (
    <label className="field moment">
      <span>{t(word)}</span>
      <input type="datetime-local" data-testid={key} value={f[key]} disabled={!open || busy || !ready} data-waking={(!ready && open) || undefined} onChange={(e) => setF({ ...f, [key]: e.target.value })} aria-invalid={problems[key] ? true : undefined} />
      {problems[key] ? <em className="bad" data-testid={`${key}-error`}>{t(problems[key])}</em> : hint ? <em>{t(hint)}</em> : null}
    </label>
  );

  return (
    <>
      <p><Link href="/promotions" data-testid="back">{t('backToPromotions')}</Link></p>
      {p && p.status !== 'pending' ? <Notice id="locked" bad={false}>{t(p.status === 'running' ? 'runningNote' : 'finishedNote')}</Notice> : !open ? <Notice id="read-only" bad={false}>{t('notAllowedHere')}</Notice> : null}
      <section className="card" data-testid="promotion-editor" data-state={p?.status ?? 'new'}>
        <div className="grid">
          <Field id="promotion-name" label={t('promotionName')} value={f.name} onChange={(v) => setF({ ...f, name: v })} error={wrongAt('name')} disabled={!open || busy} width="long" />
          {p
            ? <div className="field"><span>{t('promotionKind')}</span><output data-testid="promotion-kind">{t(KIND[p.type])}</output></div>
            : <Pick id="promotion-kind" label={t('promotionKind')} value={f.type} onChange={(v) => { setF({ ...f, type: v as PromotionType }); setCovered([]); setFound(null); setProblems({}); }} options={TYPES.map((k) => ({ value: k, label: t(KIND[k]) }))} disabled={busy} />}
          {percentKind ? <Field id="promotion-percent" label={t('percentOff')} value={f.percent} onChange={(v) => setF({ ...f, percent: v })} error={wrongAt('percent')} disabled={!open || busy} numeric width="short" /> : null}
          {moment('startsAt', 'startsAt', 'dhakaTime')}
          {moment('endsAt', 'endsAt', 'endsHint')}
          <Field id="promotion-priority" label={t('priority')} value={f.priority} onChange={(v) => setF({ ...f, priority: v })} hint={t('priorityHint')} error={wrongAt('priority')} disabled={!open || busy} numeric width="short" />
        </div>

        {f.type === 'order_percent' ? <p className="muted" data-testid="covers-all">{t('coversWholeSale')}</p> : null}

        {f.type === 'category_percent' ? (
          <div className="field">
            <span>{t('coveredCategories')}</span>
            <div className="ticks" data-testid="covered-categories">
              {categories.map((c) => <Tick key={c.id} id={`covers-${c.name}`} label={name(c.name, c.nameBn)} checked={categoryIds.includes(c.id)} onChange={(on) => setCategoryIds(on ? [...categoryIds, c.id] : categoryIds.filter((id) => id !== c.id))} disabled={!open || busy} />)}
            </div>
            {wrongAt('covered') ? <em className="bad" data-testid="covered-error">{wrongAt('covered')}</em> : null}
          </div>
        ) : null}

        {picksProducts ? (
          <>
            <h3>{t(f.type === 'special_price' ? 'coveredPrices' : 'coveredProducts')}</h3>
            {covered.length === 0 ? <p className="muted" data-testid="nothing-covered">{t('nothingCovered')}</p> : (
              <div className="scroll">
                <table className="covered" data-testid="covered">
                  <tbody>
                    {covered.map((c, i) => (
                      <tr key={c.id} data-testid="covered-row">
                        <td>{c.label}</td>
                        {f.type === 'special_price' ? (
                          <>
                            <td className="num muted" data-testid="normal-price">{c.normal === null ? '' : t('normally', { price: money(c.normal) })}</td>
                            <td><Field id={`special-${i}`} label={t('specialPrice')} value={c.price} onChange={(v) => setCovered(covered.map((x, n) => (n === i ? { ...x, price: v } : x)))} error={wrongAt(`price-${i}`)} disabled={!open || busy} numeric /></td>
                          </>
                        ) : null}
                        {open ? <td><Button id={`uncover-${i}`} kind="quiet" disabled={busy} onClick={() => setCovered(covered.filter((_, n) => n !== i))}>{t('takeOut')}</Button></td> : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {wrongAt('covered') ? <em className="bad" data-testid="covered-error">{wrongAt('covered')}</em> : null}
            {open ? (
              <form className="bar" onSubmit={find}>
                <input data-testid="find-product" value={query} disabled={busy || !ready} data-waking={!ready || undefined} placeholder={t('findProduct')} aria-label={t('findProduct')} onChange={(e) => setQuery(e.target.value)} />
                <Button id="find-go" submit disabled={busy}>{t('find')}</Button>
              </form>
            ) : null}
            {found && found.length === 0 ? <Notice id="none-found" bad>{t('noSuchProduct')}</Notice> : null}
            {found?.length ? (
              <div className="card list" data-testid="found">
                {found.flatMap((product) => (f.type === 'product_percent'
                  ? [<button key={product.id} type="button" className="row-button" data-testid="found-row" onClick={() => add(product.id, name(product.name, product.nameBn), null)}>{name(product.name, product.nameBn)}</button>]
                  : product.variants.map((v) => (
                    <button key={v.id} type="button" className="row-button" data-testid="found-row" onClick={() => add(v.id, label(name(product.name, product.nameBn), v.name), v.price)}>
                      {label(name(product.name, product.nameBn), v.name)} <span className="muted">{money(v.price)}</span>
                    </button>
                  ))))}
              </div>
            ) : null}
          </>
        ) : null}

        {said ? <Notice id="promotion-said" bad={said.bad}>{said.text}</Notice> : null}
        {can('PROMOTIONS_EDIT') ? (
          <div className="bar">
            {open ? <Button id="promotion-save" kind="main" disabled={busy} onClick={() => void save()}>{t(p ? 'save' : 'makePromotion')}</Button> : null}
            {p?.status === 'pending' ? <Remove id="promotion-remove" disabled={busy} onConfirm={() => void act(() => api('DELETE', `/promotions/${p.id}`))} /> : null}
            {p?.status === 'running' ? <Remove id="promotion-end" label={t('endNow')} sure={t('reallyEnd')} disabled={busy} onConfirm={() => void act(() => api('POST', `/promotions/${p.id}/end`))} /> : null}
          </div>
        ) : null}
      </section>
    </>
  );
}

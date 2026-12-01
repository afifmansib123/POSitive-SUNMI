'use client';

import { type ReactNode, useState } from 'react';
import { api, ApiError, explain } from '@/lib/api';
import type { Category, Unit, VatItem } from '@/lib/types';
import type { Word } from '@/lib/words';
import { Button, Field, Notice, Pick, Remove, useReady } from '@/ui/bits';
import { useWords } from '@/ui/Words';

// Two short lists, each row saved by itself. After every change the list is fetched again: the
// order, and the versions the next change must carry, are the backend's.
export function CategoriesAndUnits(props: { categories: Category[]; units: Unit[]; vatItems: VatItem[] }) {
  const { t, lang, can, name, rate } = useWords();
  const edit = can('PRODUCTS_EDIT');
  const [categories, setCategories] = useState(props.categories);
  const [units, setUnits] = useState(props.units);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ at: string; bad: boolean; text: string; conflict?: boolean } | null>(null);

  const fetchAgain = async () => { setCategories(await api<Category[]>('GET', '/categories')); setUnits(await api<Unit[]>('GET', '/units')); };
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
  const saidAt = (at: string) => (said?.at === at ? (
    <Notice id={`${at}-said`} bad={said.bad}>{said.text} {said.conflict ? <Button id={`${at}-reload`} kind="quiet" onClick={() => { setSaid(null); void fetchAgain(); }}>{t('reload')}</Button> : null}</Notice>
  ) : null);
  const vatOptions = [{ value: '', label: t('vatByRegime') }, ...props.vatItems.map((v) => ({ value: v.id, label: `${name(v.name, v.nameBn)}${v.exempt ? '' : ` (${rate(v.rate)})`}` }))];
  // Moving a category one place: the whole order is sent, as the backend's route takes it.
  const move = (i: number, by: -1 | 1) => {
    const ids = categories.map((c) => c.id);
    [ids[i], ids[i + by]] = [ids[i + by]!, ids[i]!];
    return act('categories', () => api('PUT', '/categories/order', { ids }));
  };

  return (
    <>
      {edit ? null : <Notice id="read-only" bad={false}>{t('notAllowedHere')}</Notice>}
      <section className="card">
        <h2>{t('categories')}</h2>
        {categories.length === 0 ? <p className="muted" data-testid="no-categories">{t('noCategories')}</p> : null}
        {categories.map((c, i) => (
          <CategoryRow key={`${c.id}:${c.version}`} c={c} vatOptions={vatOptions} edit={edit} busy={busy} said={saidAt(c.id)}
            onSave={(patch) => act(c.id, () => api('PATCH', `/categories/${c.id}`, { ...patch, version: c.version }))}
            onRemove={() => act(c.id, () => api('DELETE', `/categories/${c.id}`))}
            onUp={i > 0 ? () => move(i, -1) : undefined} onDown={i < categories.length - 1 ? () => move(i, 1) : undefined} />
        ))}
        {saidAt('categories')}
        {edit ? <CategoryRow key={`new:${categories.length}`} vatOptions={vatOptions} edit busy={busy} said={saidAt('new-category')} onSave={(c) => act('new-category', () => api('POST', '/categories', c))} /> : null}
      </section>
      <section className="card">
        <h2>{t('units')}</h2>
        {units.map((u) => (
          <UnitRow key={`${u.id}:${u.version}`} u={u} edit={edit} busy={busy} said={saidAt(u.id)}
            onSave={(patch) => act(u.id, () => api('PATCH', `/units/${u.id}`, { ...patch, version: u.version }))}
            onRemove={() => act(u.id, () => api('DELETE', `/units/${u.id}`))} />
        ))}
        {edit ? <UnitRow key={`new:${units.length}`} edit busy={busy} said={saidAt('new-unit')} onSave={(u) => act('new-unit', () => api('POST', '/units', u))} /> : null}
      </section>
    </>
  );
}

// One category, or (without `c`) the row that makes a new one.
function CategoryRow({ c, vatOptions, edit, busy, said, onSave, onRemove, onUp, onDown }: {
  c?: Category; vatOptions: { value: string; label: string }[]; edit: boolean; busy: boolean; said: ReactNode; onSave: (c: object) => void; onRemove?: () => void; onUp?: () => void; onDown?: () => void;
}) {
  const { t } = useWords();
  const [f, setF] = useState({ name: c?.name ?? '', nameBn: c?.nameBn ?? '', vatItemId: c?.vatItemId ?? '' });
  const [problem, setProblem] = useState<Word | null>(null);
  const id = c ? `category-${c.name}` : 'new-category';
  const save = () => {
    setProblem(f.name.trim() ? null : 'needAName');
    if (f.name.trim()) onSave({ name: f.name.trim(), nameBn: f.nameBn.trim() || null, vatItemId: f.vatItemId || null });
  };
  return (
    <div className={`variant ${c ? '' : 'add'}`} data-testid={c ? 'category' : 'category-new'} data-name={c?.name}>
      {c ? null : <h3>{t('newCategory')}</h3>}
      <div className="grid">
        <Field id={`${id}-name`} label={t('nameEn')} value={f.name} onChange={(v) => setF({ ...f, name: v })} error={problem ? t(problem) : null} disabled={!edit || busy} />
        <Field id={`${id}-name-bn`} label={t('nameBn')} value={f.nameBn} onChange={(v) => setF({ ...f, nameBn: v })} disabled={!edit || busy} />
        <Pick id={`${id}-vat`} label={t('vat')} value={f.vatItemId} onChange={(v) => setF({ ...f, vatItemId: v })} options={vatOptions} disabled={!edit || busy} />
        {edit ? (
          <div className="field actions">
            <Button id={`${id}-save`} kind={c ? undefined : 'main'} disabled={busy} onClick={save}>{t(c ? 'save' : 'add')}</Button>
            {onUp ? <Button id={`${id}-up`} kind="quiet" disabled={busy} onClick={onUp}>{t('moveUp')}</Button> : null}
            {onDown ? <Button id={`${id}-down`} kind="quiet" disabled={busy} onClick={onDown}>{t('moveDown')}</Button> : null}
            {onRemove ? <Remove id={`${id}-remove`} disabled={busy} onConfirm={onRemove} /> : null}
          </div>
        ) : null}
      </div>
      {said}
    </div>
  );
}

function UnitRow({ u, edit, busy, said, onSave, onRemove }: { u?: Unit; edit: boolean; busy: boolean; said: ReactNode; onSave: (u: object) => void; onRemove?: () => void }) {
  const { t } = useWords();
  const [f, setF] = useState({ name: u?.name ?? '', nameBn: u?.nameBn ?? '', symbol: u?.symbol ?? '', allowsDecimal: u?.allowsDecimal ?? false, grams: u?.gramsPerUnit ? String(u.gramsPerUnit) : '' });
  const [problems, setProblems] = useState<Partial<Record<'name' | 'symbol' | 'grams', Word>>>({});
  const id = u ? `unit-${u.symbol}` : 'new-unit';
  const ready = useReady();
  const save = () => {
    const found: typeof problems = {};
    if (!f.name.trim()) found.name = 'needAName';
    if (!f.symbol.trim()) found.symbol = 'needSymbol';
    if (f.grams.trim() && !/^[1-9]\d{0,6}$/.test(f.grams.trim())) found.grams = 'badGrams';
    setProblems(found);
    if (!Object.keys(found).length) onSave({ name: f.name.trim(), nameBn: f.nameBn.trim() || null, symbol: f.symbol.trim(), allowsDecimal: f.allowsDecimal, gramsPerUnit: f.grams.trim() ? Number(f.grams.trim()) : null });
  };
  return (
    <div className={`variant ${u ? '' : 'add'}`} data-testid={u ? 'unit' : 'unit-new'} data-symbol={u?.symbol}>
      {u ? null : <h3>{t('newUnit')}</h3>}
      <div className="grid">
        <Field id={`${id}-name`} label={t('nameEn')} value={f.name} onChange={(v) => setF({ ...f, name: v })} error={problems.name ? t(problems.name) : null} disabled={!edit || busy} />
        <Field id={`${id}-name-bn`} label={t('nameBn')} value={f.nameBn} onChange={(v) => setF({ ...f, nameBn: v })} disabled={!edit || busy} />
        <Field id={`${id}-symbol`} label={t('symbol')} value={f.symbol} onChange={(v) => setF({ ...f, symbol: v })} error={problems.symbol ? t(problems.symbol) : null} disabled={!edit || busy} width="short" />
        <Field id={`${id}-grams`} label={t('grams')} value={f.grams} onChange={(v) => setF({ ...f, grams: v })} error={problems.grams ? t(problems.grams) : null} disabled={!edit || busy} numeric width="short" />
        <div className="field actions">
          <label className="check"><input type="checkbox" data-testid={`${id}-fractions`} checked={f.allowsDecimal} disabled={!edit || busy || !ready} onChange={(e) => setF({ ...f, allowsDecimal: e.target.checked })} /> {t('fractions')}</label>
          {edit ? <Button id={`${id}-save`} kind={u ? undefined : 'main'} disabled={busy} onClick={save}>{t(u ? 'save' : 'add')}</Button> : null}
          {edit && onRemove ? <Remove id={`${id}-remove`} disabled={busy} onConfirm={onRemove} /> : null}
        </div>
      </div>
      {said}
    </div>
  );
}

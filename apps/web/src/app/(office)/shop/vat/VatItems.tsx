'use client';

import { type ReactNode, useState } from 'react';
import { api } from '@/lib/api';
import { parseRate, rateText } from '@/lib/setup';
import type { VatItemRow } from '@/lib/types';
import type { Word } from '@/lib/words';
import { Button, Field, Notice, Remove } from '@/ui/bits';
import { Tabs, Tick, useActs } from '@/ui/rows';
import { useWords } from '@/ui/Words';
import { SHOP_TABS } from '../tabs';

// VAT items (WS-095): a name and a rate that a category is given. The three every shop starts
// with can have their rate changed (the government does that) and cannot be deleted; whether an
// item is exempt is decided when it is made and never after.
export function VatItems(props: { items: VatItemRow[] }) {
  const { t, can } = useWords();
  const edit = can('TAX_EDIT');
  const [items, setItems] = useState(props.items);
  const { busy, act, saidAt } = useActs(async () => setItems(await api<VatItemRow[]>('GET', '/vat-items')));
  return (
    <>
      <Tabs tabs={SHOP_TABS} here="vat" />
      {edit ? null : <Notice id="read-only" bad={false}>{t('notAllowedHere')}</Notice>}
      <section className="card">
        <p className="muted">{t('vatIntro')}</p>
        {items.map((v) => (
          <VatRow key={`${v.id}:${v.version}`} v={v} edit={edit} busy={busy} said={saidAt(v.id)}
            onSave={(patch) => act(v.id, () => api('PATCH', `/vat-items/${v.id}`, { ...patch, version: v.version }))}
            onRemove={() => act(v.id, () => api('DELETE', `/vat-items/${v.id}`))} />
        ))}
        {edit ? <VatRow key={`new:${items.length}`} edit busy={busy} said={saidAt('new-vat')} onSave={(v) => act('new-vat', () => api('POST', '/vat-items', v))} /> : null}
      </section>
    </>
  );
}

function VatRow({ v, edit, busy, said, onSave, onRemove }: { v?: VatItemRow; edit: boolean; busy: boolean; said: ReactNode; onSave: (v: object) => void; onRemove?: () => void }) {
  const { t } = useWords();
  const [f, setF] = useState({ name: v?.name ?? '', nameBn: v?.nameBn ?? '', rate: v ? rateText(v.rate) : '', sdRate: v ? rateText(v.sdRate) : '0', exempt: v?.exempt ?? false });
  const [problems, setProblems] = useState<Partial<Record<'name' | 'rate' | 'sdRate', Word>>>({});
  const id = v ? `vat-${v.name}` : 'new-vat';
  const save = () => {
    const found: typeof problems = {};
    // an exempt item charges nothing: its rates are not asked
    const rate = f.exempt ? 0 : parseRate(f.rate);
    const sdRate = f.exempt ? 0 : parseRate(f.sdRate);
    if (!f.name.trim()) found.name = 'needAName';
    if (rate === null) found.rate = 'badRate';
    if (sdRate === null) found.sdRate = 'badRate';
    setProblems(found);
    if (Object.keys(found).length) return;
    onSave({ name: f.name.trim(), nameBn: f.nameBn.trim() || null, rate, sdRate, ...(v ? {} : { exempt: f.exempt }) });
  };
  return (
    <div className={`variant ${v ? '' : 'add'}`} data-testid={v ? 'vat-item' : 'vat-item-new'} data-name={v?.name}>
      {v ? null : <h3>{t('newVatItem')}</h3>}
      <div className="grid">
        <Field id={`${id}-name`} label={t('nameEn')} value={f.name} onChange={(x) => setF({ ...f, name: x })} error={problems.name ? t(problems.name) : null} disabled={!edit || busy} />
        <Field id={`${id}-name-bn`} label={t('nameBn')} value={f.nameBn} onChange={(x) => setF({ ...f, nameBn: x })} disabled={!edit || busy} />
        {f.exempt ? null : <Field id={`${id}-rate`} label={t('vatRate')} value={f.rate} onChange={(x) => setF({ ...f, rate: x })} error={problems.rate ? t(problems.rate) : null} disabled={!edit || busy} numeric width="short" />}
        {f.exempt ? null : <Field id={`${id}-sd`} label={t('sdRate')} value={f.sdRate} onChange={(x) => setF({ ...f, sdRate: x })} error={problems.sdRate ? t(problems.sdRate) : null} disabled={!edit || busy} numeric width="short" />}
        <div className="field actions">
          {v ? (
            <>
              {v.exempt ? <span className="tag" data-testid={`${id}-exempt`}>{t('exempt')}</span> : null}
              {v.isSystem ? <span className="tag">{t('builtIn')}</span> : null}
            </>
          ) : <Tick id={`${id}-exempt`} label={t('exempt')} checked={f.exempt} onChange={(on) => setF({ ...f, exempt: on })} disabled={busy} />}
          {edit ? <Button id={`${id}-save`} kind={v ? undefined : 'main'} disabled={busy} onClick={save}>{t(v ? 'save' : 'add')}</Button> : null}
          {edit && onRemove && !v?.isSystem ? <Remove id={`${id}-remove`} disabled={busy} onConfirm={onRemove} /> : null}
        </div>
      </div>
      {v ? null : <p className="muted">{t('exemptHint')}</p>}
      {said}
    </div>
  );
}

'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import type { Shop } from '@/lib/types';
import type { Word } from '@/lib/words';
import { Button, Field, Notice } from '@/ui/bits';
import { Tabs, useActs } from '@/ui/rows';
import { useWords } from '@/ui/Words';
import { SHOP_TABS } from './tabs';

// What the shop is called and where it is; its BIN is printed on every invoice (WS-097). A
// detail that is emptied is taken away (sent as null), not stored as an empty text.
export function ShopDetails(props: { shop: Shop }) {
  const { t, can } = useWords();
  const edit = can('SHOP_EDIT');
  const [shop, setShop] = useState(props.shop);
  const router = useRouter();
  // the frame above shows the shop's name: have it drawn again with the new one
  const { busy, act, saidAt } = useActs(async () => { setShop(await api<Shop>('GET', '/shops/current')); router.refresh(); });
  return (
    <>
      <Tabs tabs={SHOP_TABS} here="details" />
      {edit ? null : <Notice id="read-only" bad={false}>{t('notAllowedHere')}</Notice>}
      <Form key={shop.version} shop={shop} edit={edit} busy={busy} onSave={(patch) => act('shop', () => api('PATCH', '/shops/current', { ...patch, version: shop.version }))} />
      {saidAt('shop')}
    </>
  );
}

function Form({ shop, edit, busy, onSave }: { shop: Shop; edit: boolean; busy: boolean; onSave: (patch: object) => void }) {
  const { t } = useWords();
  const [f, setF] = useState({ name: shop.name, nameBn: shop.nameBn ?? '', address: shop.address ?? '', phone: shop.phone ?? '', bin: shop.bin ?? '' });
  const [problems, setProblems] = useState<Partial<Record<keyof typeof f, Word>>>({});
  const save = () => {
    const found: typeof problems = {};
    if (!f.name.trim()) found.name = 'needAName';
    if (f.bin.trim() && !/^\d{13}$/.test(f.bin.trim())) found.bin = 'badBin';
    if (f.phone.trim().length > 20) found.phone = 'tooLong';
    if (f.address.trim().length > 300) found.address = 'tooLong';
    setProblems(found);
    if (!Object.keys(found).length) onSave({ name: f.name.trim(), nameBn: f.nameBn.trim() || null, address: f.address.trim() || null, phone: f.phone.trim() || null, bin: f.bin.trim() || null });
  };
  const field = (key: keyof typeof f, label: Word, more: { hint?: Word; width?: 'long'; numeric?: boolean } = {}) => (
    <Field id={`details-${key}`} label={t(label)} value={f[key]} onChange={(v) => setF({ ...f, [key]: v })} hint={more.hint ? t(more.hint) : undefined} error={problems[key] ? t(problems[key]!) : null} disabled={!edit || busy} width={more.width} numeric={more.numeric} />
  );
  return (
    <section className="card">
      <div className="grid">
        <div className="field long"><span>{t('shopCode')}</span><output data-testid="details-code">{shop.code}</output></div>
        {field('name', 'shopName')}
        {field('nameBn', 'nameBn')}
        {field('address', 'address', { width: 'long' })}
        {field('phone', 'phone')}
        {field('bin', 'bin', { hint: 'binHint', numeric: true })}
        {edit ? <div className="field actions"><Button id="details-save" kind="main" disabled={busy} onClick={save}>{t('save')}</Button></div> : null}
      </div>
    </section>
  );
}

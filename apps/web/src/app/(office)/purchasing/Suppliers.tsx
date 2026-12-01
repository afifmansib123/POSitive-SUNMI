'use client';

import { type ReactNode, useState } from 'react';
import { api } from '@/lib/api';
import { Button, Field, Notice, Remove } from '@/ui/bits';
import { Tabs, useActs } from '@/ui/rows';
import { useWords } from '@/ui/Words';
import { PURCHASING_TABS } from './tabs';
import type { Supplier } from './types';

// The suppliers of the shop (WS-055): a page of rows each saved by itself (chapter 25).
export function Suppliers(props: { suppliers: Supplier[] }) {
  const { t, can } = useWords();
  const edit = can('STOCK_DOCUMENTS');
  const [suppliers, setSuppliers] = useState(props.suppliers);
  const { busy, act, saidAt } = useActs(async () => setSuppliers(await api<Supplier[]>('GET', '/suppliers')));
  return (
    <>
      <Tabs tabs={PURCHASING_TABS} here="suppliers" />
      {edit ? null : <Notice id="read-only" bad={false}>{t('notAllowedHere')}</Notice>}
      <section className="card">
        {suppliers.length === 0 ? <p className="muted" data-testid="no-suppliers">{t('pNoSuppliers')}</p> : null}
        {suppliers.map((s) => (
          <SupplierRow key={`${s.id}:${s.version}`} s={s} edit={edit} busy={busy} said={saidAt(s.id)}
            onSave={(patch) => act(s.id, () => api('PATCH', `/suppliers/${s.id}`, { ...patch, version: s.version }))}
            onRemove={() => act(s.id, () => api('DELETE', `/suppliers/${s.id}`))} />
        ))}
        {edit ? <SupplierRow key={`new:${suppliers.length}`} edit busy={busy} said={saidAt('new-supplier')} onSave={(s) => act('new-supplier', () => api('POST', '/suppliers', s))} /> : null}
      </section>
    </>
  );
}

function SupplierRow({ s, edit, busy, said, onSave, onRemove }: { s?: Supplier; edit: boolean; busy: boolean; said: ReactNode; onSave: (s: object) => void; onRemove?: () => void }) {
  const { t } = useWords();
  const [f, setF] = useState({ name: s?.name ?? '', phone: s?.phone ?? '', address: s?.address ?? '', note: s?.note ?? '' });
  const [problem, setProblem] = useState(false);
  const id = s ? `supplier-${s.name}` : 'new-supplier';
  const save = () => {
    setProblem(!f.name.trim());
    // an emptied detail is taken away (null); for a new supplier it is simply not sent
    const detail = (v: string) => (v.trim() ? v.trim() : s ? null : undefined);
    if (f.name.trim()) onSave({ name: f.name.trim(), phone: detail(f.phone), address: detail(f.address), note: detail(f.note) });
  };
  return (
    <div className={`variant ${s ? '' : 'add'}`} data-testid={s ? 'supplier' : 'supplier-new'} data-name={s?.name}>
      {s ? null : <h3>{t('pNewSupplier')}</h3>}
      <div className="grid">
        <Field id={`${id}-name`} label={t('nameEn')} value={f.name} onChange={(v) => setF({ ...f, name: v })} error={problem ? t('needAName') : null} disabled={!edit || busy} />
        <Field id={`${id}-phone`} label={t('phone')} value={f.phone} onChange={(v) => setF({ ...f, phone: v })} disabled={!edit || busy} />
        <Field id={`${id}-address`} label={t('address')} value={f.address} onChange={(v) => setF({ ...f, address: v })} disabled={!edit || busy} width="long" />
        <Field id={`${id}-note`} label={t('colNote')} value={f.note} onChange={(v) => setF({ ...f, note: v })} disabled={!edit || busy} width="long" />
        {edit ? (
          <div className="field actions">
            <Button id={`${id}-save`} kind={s ? undefined : 'main'} disabled={busy} onClick={save}>{t(s ? 'save' : 'add')}</Button>
            {onRemove ? <Remove id={`${id}-remove`} disabled={busy} onConfirm={onRemove} /> : null}
          </div>
        ) : null}
      </div>
      {said}
    </div>
  );
}

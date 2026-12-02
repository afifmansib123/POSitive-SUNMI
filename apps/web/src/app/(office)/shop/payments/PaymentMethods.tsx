'use client';

import { type ReactNode, useState } from 'react';
import { api } from '@/lib/api';
import { parseRate, rateText } from '@/lib/setup';
import type { MethodType, PaymentMethod } from '@/lib/types';
import type { Word } from '@/lib/words';
import { Button, Field, Notice, Pick, Remove } from '@/ui/bits';
import { Tabs, Tick, useActs } from '@/ui/rows';
import { useWords } from '@/ui/Words';
import { SHOP_TABS } from '../tabs';

// The kinds a shop can add. Cash is not among them: a shop has one cash method, made with it.
// Store credit (chapter 35) is one of them, once: it has no fee and nothing to type, so those
// fields are not shown for it.
const KINDS: MethodType[] = ['record', 'card_manual', 'qr_dynamic', 'card_integrated', 'store_credit'];

// Payment methods (WS-090 to WS-092). The kind of a method decides what a payment by it must
// carry (chapter 6) and is fixed when the method is made. The fee has no default anywhere: it
// is typed from the provider's contract, and 0 is a normal value (PAY-10).
export function PaymentMethods(props: { methods: PaymentMethod[] }) {
  const { t, can } = useWords();
  const edit = can('PAYMENTS_EDIT');
  const [methods, setMethods] = useState(props.methods);
  const { busy, act, saidAt } = useActs(async () => setMethods(await api<PaymentMethod[]>('GET', '/payment-methods')));
  return (
    <>
      <Tabs tabs={SHOP_TABS} here="payments" />
      {edit ? null : <Notice id="read-only" bad={false}>{t('notAllowedHere')}</Notice>}
      <section className="card">
        {methods.map((m) => (
          <MethodRow key={`${m.id}:${m.version}`} m={m} edit={edit} busy={busy} said={saidAt(m.id)}
            onSave={(patch) => act(m.id, () => api('PATCH', `/payment-methods/${m.id}`, { ...patch, version: m.version }))}
            onRemove={() => act(m.id, () => api('DELETE', `/payment-methods/${m.id}`))} />
        ))}
        {edit ? <MethodRow key={`new:${methods.length}`} edit busy={busy} said={saidAt('new-method')} onSave={(m) => act('new-method', () => api('POST', '/payment-methods', m))} /> : null}
      </section>
    </>
  );
}

function MethodRow({ m, edit, busy, said, onSave, onRemove }: { m?: PaymentMethod; edit: boolean; busy: boolean; said: ReactNode; onSave: (m: object) => void; onRemove?: () => void }) {
  const { t } = useWords();
  const [f, setF] = useState({
    name: m?.name ?? '', nameBn: m?.nameBn ?? '', type: m?.type ?? 'record', fee: m ? rateText(m.feeRate) : '', position: m ? String(m.sortOrder) : '',
    enabled: m?.enabled ?? true, requiresReference: m?.requiresReference ?? false, feeReturnedOnRefund: m?.feeReturnedOnRefund ?? false,
  });
  const [problems, setProblems] = useState<Partial<Record<'name' | 'fee' | 'position', Word>>>({});
  const id = m ? `method-${m.name}` : 'new-method';
  const cash = m?.isSystem ?? false; // cash is renamed and moved; nothing else about it changes
  const credit = (m?.type ?? f.type) === 'store_credit'; // the shop's own: no fee, no reference
  const save = () => {
    const found: typeof problems = {};
    const feeRate = parseRate(f.fee);
    const position = f.position.trim();
    if (!f.name.trim()) found.name = 'needAName';
    if (!cash && !credit && feeRate === null) found.fee = f.fee.trim() ? 'badRate' : 'needFee';
    // a new method without a place goes to the end: the backend puts it there
    if (!(position === '' && !m) && !(/^\d{1,3}$/.test(position) && Number(position) >= 1)) found.position = 'badPosition';
    setProblems(found);
    if (Object.keys(found).length) return;
    const shared = { name: f.name.trim(), nameBn: f.nameBn.trim() || null, ...(position ? { sortOrder: Number(position) } : {}) };
    if (cash) return onSave(shared);
    if (credit) return onSave({ ...shared, ...(m ? {} : { type: f.type, feeRate: 0 }), enabled: f.enabled });
    onSave({ ...shared, ...(m ? {} : { type: f.type }), feeRate, enabled: f.enabled, requiresReference: f.requiresReference, feeReturnedOnRefund: f.feeReturnedOnRefund });
  };
  return (
    <div className={`variant ${m ? '' : 'add'}`} data-testid={m ? 'method' : 'method-new'} data-name={m?.name}>
      {m ? null : <h3>{t('newMethod')}</h3>}
      <div className="grid">
        <Field id={`${id}-name`} label={t('nameEn')} value={f.name} onChange={(v) => setF({ ...f, name: v })} error={problems.name ? t(problems.name) : null} disabled={!edit || busy} />
        <Field id={`${id}-name-bn`} label={t('nameBn')} value={f.nameBn} onChange={(v) => setF({ ...f, nameBn: v })} disabled={!edit || busy} />
        {m
          ? <div className="field"><span>{t('methodType')}</span><output data-testid={`${id}-type`}>{t(`type_${m.type}`)}</output></div>
          : <Pick id={`${id}-type`} label={t('methodType')} value={f.type} onChange={(v) => setF({ ...f, type: v as MethodType })} options={KINDS.map((k) => ({ value: k, label: t(`type_${k}`) }))} disabled={busy} />}
        {cash || credit ? null : <Field id={`${id}-fee`} label={t('feeRate')} value={f.fee} onChange={(v) => setF({ ...f, fee: v })} hint={t('feeHint')} error={problems.fee ? t(problems.fee) : null} disabled={!edit || busy} numeric width="short" />}
        <Field id={`${id}-position`} label={t('position')} value={f.position} onChange={(v) => setF({ ...f, position: v })} error={problems.position ? t(problems.position) : null} disabled={!edit || busy} numeric width="short" />
      </div>
      <div className="field actions">
        {cash ? null : (
          <>
            <Tick id={`${id}-enabled`} label={t('offered')} checked={f.enabled} onChange={(on) => setF({ ...f, enabled: on })} disabled={!edit || busy} />
            {credit ? null : <Tick id={`${id}-reference`} label={t('needsReference')} checked={f.requiresReference} onChange={(on) => setF({ ...f, requiresReference: on })} disabled={!edit || busy} />}
            {credit ? null : <Tick id={`${id}-fee-back`} label={t('feeBack')} checked={f.feeReturnedOnRefund} onChange={(on) => setF({ ...f, feeReturnedOnRefund: on })} disabled={!edit || busy} />}
          </>
        )}
        {cash ? <span className="tag">{t('builtIn')}</span> : null}
        {edit ? <Button id={`${id}-save`} kind={m ? undefined : 'main'} disabled={busy} onClick={save}>{t(m ? 'save' : 'add')}</Button> : null}
        {edit && onRemove && !cash ? <Remove id={`${id}-remove`} disabled={busy} onConfirm={onRemove} /> : null}
      </div>
      {said}
    </div>
  );
}

'use client';

import { type ReactNode, useState } from 'react';
import { api } from '@/lib/api';
import { moneyText, parseMoney } from '@/lib/money';
import { CLIENTS, PERMISSION_ORDER } from '@/lib/setup';
import type { PermissionCatalogue, Role } from '@/lib/types';
import { hasWord, type Word } from '@/lib/words';
import { Button, Field, Notice, Remove } from '@/ui/bits';
import { Tabs, Tick, useActs } from '@/ui/rows';
import { useWords } from '@/ui/Words';
import { STAFF_TABS } from '../tabs';

const LIMITS = ['itemDiscountPercent', 'itemDiscountAmount', 'orderDiscountPercent', 'orderDiscountAmount'] as const;
type Limit = (typeof LIMITS)[number];
const LIMIT_WORD: Record<Limit, Word> = { itemDiscountPercent: 'itemPercent', itemDiscountAmount: 'itemAmount', orderDiscountPercent: 'orderPercent', orderDiscountAmount: 'orderAmount' };
const isPercent = (limit: Limit) => limit.endsWith('Percent');

// Roles (WS-121): what the people who hold one may do, on which of the three clients, and how
// much discount they may give by themselves. The list of what there is to allow is the
// backend's (GET /permissions); this page only gives each a name and an order.
export function Roles(props: { roles: Role[]; catalogue: PermissionCatalogue }) {
  const { t, can } = useWords();
  const edit = can('ROLES_EDIT');
  const [roles, setRoles] = useState(props.roles);
  const { busy, act, saidAt } = useActs(async () => setRoles(await api<Role[]>('GET', '/roles')));
  const keys = [...PERMISSION_ORDER.filter((k) => k in props.catalogue), ...Object.keys(props.catalogue).filter((k) => !PERMISSION_ORDER.includes(k))];
  return (
    <>
      <Tabs tabs={STAFF_TABS} here="roles" />
      {edit ? null : <Notice id="read-only" bad={false}>{t('notAllowedHere')}</Notice>}
      {roles.map((r) => (
        <RoleCard key={`${r.id}:${r.version}`} r={r} keys={keys} catalogue={props.catalogue} edit={edit} busy={busy} said={saidAt(r.id)}
          onSave={(patch) => act(r.id, () => api('PATCH', `/roles/${r.id}`, { ...patch, version: r.version }))}
          onRemove={() => act(r.id, () => api('DELETE', `/roles/${r.id}`))} />
      ))}
      {edit ? <RoleCard key={`new:${roles.length}`} keys={keys} catalogue={props.catalogue} edit busy={busy} said={saidAt('new-role')} onSave={(r) => act('new-role', () => api('POST', '/roles', r))} /> : null}
    </>
  );
}

// One role, or (without `r`) the card that makes a new one. A role is folded until it is opened:
// twenty permissions on three clients, for every role at once, is more than a screen holds.
function RoleCard({ r, keys, catalogue, edit, busy, said, onSave, onRemove }: {
  r?: Role; keys: string[]; catalogue: PermissionCatalogue; edit: boolean; busy: boolean; said: ReactNode; onSave: (r: object) => void; onRemove?: () => void;
}) {
  const { t } = useWords();
  const all = keys.flatMap((k) => catalogue[k]!.map((c) => `${c}_${k}`));
  const [name, setName] = useState(r?.name ?? '');
  const [granted, setGranted] = useState(() => new Set((r?.permissions ?? []).filter((p) => all.includes(p))));
  const [limits, setLimits] = useState<Record<Limit, string>>(() => Object.fromEntries(LIMITS.map((l) => {
    const v = r ? r[l] : 0; // a new role gives no discount until someone says it may
    return [l, v === null ? '' : isPercent(l) ? String(v) : moneyText(v)];
  })) as Record<Limit, string>);
  const [problems, setProblems] = useState<Partial<Record<'name' | Limit, Word>>>({});
  const id = r ? `role-${r.key}` : 'new-role';

  const save = () => {
    const found: typeof problems = {};
    const values: Partial<Record<Limit, number | null>> = {};
    if (!name.trim()) found.name = 'needAName';
    for (const l of LIMITS) {
      const text = limits[l].trim();
      if (text === '') values[l] = null;
      else if (isPercent(l)) { if (/^\d{1,3}$/.test(text) && Number(text) <= 100) values[l] = Number(text); else found[l] = 'badPercent'; }
      else { const poisha = parseMoney(text); if (poisha === null) found[l] = 'badLimitAmount'; else values[l] = poisha; }
    }
    setProblems(found);
    if (!Object.keys(found).length) onSave({ name: name.trim(), permissions: all.filter((p) => granted.has(p)), ...values });
  };
  const tick = (code: string, on: boolean) => setGranted((was) => { const now = new Set(was); if (on) now.add(code); else now.delete(code); return now; });

  return (
    <details className={`card fold ${r ? '' : 'add'}`} data-testid={r ? 'role' : 'role-new'} data-key={r?.key} open={said ? true : undefined}>
      <summary data-testid={`${id}-open`}>
        <strong>{r ? r.name : t('newRole')}</strong>
        {r?.isSystem ? <span className="tag">{t('builtIn')}</span> : null}
        {r ? <span className="muted" data-testid={`${id}-count`}>{t('mayDo', { n: granted.size, all: all.length })}</span> : null}
      </summary>
      <div className="grid">
        <Field id={`${id}-name`} label={t('roleName')} value={name} onChange={setName} error={problems.name ? t(problems.name) : null} disabled={!edit || busy} />
      </div>
      <div className="scroll">
        <table>
          <thead><tr><th>{t('permission')}</th>{CLIENTS.map((c) => <th key={c}>{t(`on${c}`)}</th>)}</tr></thead>
          <tbody>
            {keys.map((k) => (
              <tr key={k}>
                <td>{hasWord(`perm_${k}`) ? t(`perm_${k}` as Word) : k}</td>
                {CLIENTS.map((c) => (
                  <td key={c} className="tick">
                    {catalogue[k]!.includes(c) ? <Tick id={`${id}-${c}_${k}`} label="" aria={`${hasWord(`perm_${k}`) ? t(`perm_${k}` as Word) : k}: ${t(`on${c}`)}`} checked={granted.has(`${c}_${k}`)} onChange={(on) => tick(`${c}_${k}`, on)} disabled={!edit || busy} /> : null}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3>{t('limits')}</h3>
      <p className="muted">{t('limitsHint')}</p>
      <div className="grid">
        {LIMITS.map((l) => (
          <Field key={l} id={`${id}-${l}`} label={t(LIMIT_WORD[l])} value={limits[l]} onChange={(v) => setLimits({ ...limits, [l]: v })} error={problems[l] ? t(problems[l]!) : null} disabled={!edit || busy} numeric />
        ))}
        {edit ? (
          <div className="field actions">
            <Button id={`${id}-save`} kind={r ? undefined : 'main'} disabled={busy} onClick={save}>{t(r ? 'save' : 'add')}</Button>
            {onRemove && !r?.isSystem ? <Remove id={`${id}-remove`} disabled={busy} onConfirm={onRemove} /> : null}
          </div>
        ) : null}
      </div>
      {said}
    </details>
  );
}

'use client';

import { type ReactNode, useState } from 'react';
import { api } from '@/lib/api';
import { loginOf } from '@/lib/setup';
import type { Employee, Role } from '@/lib/types';
import type { Word } from '@/lib/words';
import { Button, Field, Pick, Remove } from '@/ui/bits';
import { Tabs, Tick, useActs } from '@/ui/rows';
import { useWords } from '@/ui/Words';
import { STAFF_TABS } from './tabs';

const MANAGER_NO = '00001';

// The people of the shop (WS-120): who they are at the till (a PIN), what they may do (roles),
// and whether they also work here, in the back office (a login). A PIN or a password is typed
// and sent; nothing the backend answers ever holds one, so a field for one always starts empty.
export function Staff(props: { employees: Employee[]; roles: Role[] }) {
  const [employees, setEmployees] = useState(props.employees);
  const { busy, act, saidAt } = useActs(async () => setEmployees(await api<Employee[]>('GET', '/employees')));
  return (
    <>
      <Tabs tabs={STAFF_TABS} here="staff" />
      <section className="card">
        {employees.map((e) => (
          <EmployeeRow key={`${e.id}:${e.version}`} e={e} roles={props.roles} busy={busy} said={saidAt(e.id)}
            onSave={(patch) => act(e.id, () => api('PATCH', `/employees/${e.id}`, { ...patch, version: e.version }))}
            onRemove={() => act(e.id, () => api('DELETE', `/employees/${e.id}`))} />
        ))}
        <EmployeeRow key={`new:${employees.length}`} roles={props.roles} busy={busy} said={saidAt('new-employee')} onSave={(e) => act('new-employee', () => api('POST', '/employees', e))} />
      </section>
    </>
  );
}

// One employee, or (without `e`) the row that makes a new one.
function EmployeeRow({ e, roles, busy, said, onSave, onRemove }: { e?: Employee; roles: Role[]; busy: boolean; said: ReactNode; onSave: (e: object) => void; onRemove?: () => void }) {
  const { t } = useWords();
  const [f, setF] = useState({ name: e?.name ?? '', pin: '', roleIds: e?.roleIds ?? [], status: e?.status === 'disabled' ? 'disabled' : 'enabled', loginId: '', password: '' });
  const [problems, setProblems] = useState<Partial<Record<'name' | 'pin' | 'roles' | 'loginId' | 'password', Word>>>({});
  const id = e ? `employee-${e.staffNo}` : 'new-employee';
  const manager = e?.staffNo === MANAGER_NO;

  const save = () => {
    const found: typeof problems = {};
    if (!f.name.trim()) found.name = 'needAName';
    if (e ? f.pin !== '' && !/^\d{4}$/.test(f.pin) : !/^\d{4}$/.test(f.pin)) found.pin = 'badPin';
    if (f.roleIds.length === 0) found.roles = 'needRole';
    // A login is both or neither; a password alone is a new password for the login there is.
    const login = loginOf(f.loginId);
    const giving = !e?.login && (f.loginId.trim() !== '' || f.password !== '');
    if (giving && !f.loginId.trim()) found.loginId = 'loginNeedsBoth';
    else if (giving && !login) found.loginId = 'badLoginId';
    if (giving && f.password === '') found.password = 'loginNeedsBoth';
    else if (f.password !== '' && f.password.length < 8) found.password = 'badPassword';
    setProblems(found);
    if (Object.keys(found).length) return;
    onSave({
      name: f.name.trim(),
      roleIds: f.roleIds,
      ...(f.pin ? { pin: f.pin } : {}),
      // the manager's status is not sent: it cannot change, and a field that is not sent stays
      ...(e && !manager ? { status: f.status } : {}),
      ...(giving ? { login: { ...login!, password: f.password } } : {}),
      ...(e?.login && f.password ? { password: f.password } : {}),
    });
  };
  const tick = (roleId: string, on: boolean) => setF({ ...f, roleIds: on ? [...f.roleIds, roleId] : f.roleIds.filter((r) => r !== roleId) });

  return (
    <div className={`variant ${e ? '' : 'add'}`} data-testid={e ? 'employee' : 'employee-new'} data-staff-no={e?.staffNo}>
      {e ? null : <h3>{t('newEmployee')}</h3>}
      <div className="grid">
        {e ? <div className="field"><span>{t('staffNo')}</span><output data-testid={`${id}-no`}>{e.staffNo}{manager ? ` · ${t('theManager')}` : ''}</output></div> : null}
        <Field id={`${id}-name`} label={t('nameEn')} value={f.name} onChange={(v) => setF({ ...f, name: v })} error={problems.name ? t(problems.name) : null} disabled={busy} />
        <Field id={`${id}-pin`} label={t(e ? 'newPin' : 'pin')} type="password" numeric value={f.pin} onChange={(v) => setF({ ...f, pin: v })} hint={e ? t('pinHint') : undefined} error={problems.pin ? t(problems.pin) : null} disabled={busy} width="short" />
        {e && !manager ? <Pick id={`${id}-status`} label={t('status')} value={f.status} onChange={(v) => setF({ ...f, status: v })} options={[{ value: 'enabled', label: t('enabled') }, { value: 'disabled', label: t('disabled') }]} disabled={busy} /> : null}
      </div>
      <div className="field">
        <span>{t('rolesOf')}</span>
        <div className="ticks" data-testid={`${id}-roles`}>
          {roles.map((r) => <Tick key={r.id} id={`${id}-role-${r.key}`} label={r.name} checked={f.roleIds.includes(r.id)} onChange={(on) => tick(r.id, on)} disabled={busy} />)}
        </div>
        {problems.roles ? <em className="bad" data-testid={`${id}-roles-error`}>{t(problems.roles)}</em> : null}
      </div>
      <div className="grid">
        {e?.login ? (
          <div className="field"><span>{t('loginOf')}</span><output data-testid={`${id}-login`}>{e.login.phone ?? e.login.email}</output></div>
        ) : (
          <Field id={`${id}-login-id`} label={t('loginId')} value={f.loginId} onChange={(v) => setF({ ...f, loginId: v })} hint={t('loginIdHint')} error={problems.loginId ? t(problems.loginId) : null} disabled={busy} width="long" />
        )}
        <Field id={`${id}-password`} label={t(e?.login ? 'newPassword' : 'loginPassword')} type="password" value={f.password} onChange={(v) => setF({ ...f, password: v })} hint={e?.login ? t('passwordHint') : undefined} error={problems.password ? t(problems.password) : null} disabled={busy} />
        <div className="field actions">
          <Button id={`${id}-save`} kind={e ? undefined : 'main'} disabled={busy} onClick={save}>{t(e ? 'save' : 'add')}</Button>
          {onRemove && !manager ? <Remove id={`${id}-remove`} disabled={busy} onConfirm={onRemove} /> : null}
        </div>
      </div>
      {said}
    </div>
  );
}

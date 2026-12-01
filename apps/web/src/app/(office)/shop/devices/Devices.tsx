'use client';

import { type ReactNode, useState } from 'react';
import { api } from '@/lib/api';
import type { Terminal } from '@/lib/types';
import { Button, Field, Notice } from '@/ui/bits';
import { Tabs, useActs } from '@/ui/rows';
import { useWords } from '@/ui/Words';
import { SHOP_TABS } from '../tabs';

// The terminals of the shop (WS-100). A terminal binds itself, at its first sign-in; here it is
// given a name people know it by. Its code is in its invoice numbers and is never edited.
export function Devices(props: { terminals: Terminal[] }) {
  const { t, can } = useWords();
  const edit = can('DEVICES_EDIT');
  const [terminals, setTerminals] = useState(props.terminals);
  const { busy, act, saidAt } = useActs(async () => setTerminals(await api<Terminal[]>('GET', '/terminals')));
  return (
    <>
      <Tabs tabs={SHOP_TABS} here="devices" />
      {edit ? null : <Notice id="read-only" bad={false}>{t('notAllowedHere')}</Notice>}
      <section className="card">
        <p className="muted">{t('devicesIntro')}</p>
        {terminals.length === 0 ? <p data-testid="no-devices">{t('noDevices')}</p> : null}
        {terminals.map((d) => (
          <DeviceRow key={`${d.id}:${d.version}`} d={d} edit={edit} busy={busy} said={saidAt(d.id)} onSave={(name) => act(d.id, () => api('PATCH', `/terminals/${d.id}`, { name, version: d.version }))} />
        ))}
      </section>
    </>
  );
}

function DeviceRow({ d, edit, busy, said, onSave }: { d: Terminal; edit: boolean; busy: boolean; said: ReactNode; onSave: (name: string) => void }) {
  const { t } = useWords();
  const [name, setName] = useState(d.name);
  const [problem, setProblem] = useState(false);
  const id = `device-${d.code}`;
  const save = () => {
    setProblem(!name.trim());
    if (name.trim()) onSave(name.trim());
  };
  return (
    <div className="variant" data-testid="device" data-code={d.code}>
      <div className="grid">
        <div className="field"><span>{t('deviceCode')}</span><output data-testid={`${id}-code`}>{d.code}</output></div>
        <Field id={`${id}-name`} label={t('deviceName')} value={name} onChange={setName} error={problem ? t('needAName') : null} disabled={!edit || busy} />
        <div className="field"><span>{t('deviceType')}</span><output data-testid={`${id}-type`}>{t(d.deviceType === 'handheld' ? 'device_handheld' : 'device_counter')}</output></div>
        <div className="field"><span>{t('serial')}</span><output data-testid={`${id}-serial`}>{d.serial}</output></div>
        <div className="field"><span>{t('appVersion')}</span><output>{d.appVersion ?? '-'}</output></div>
        {edit ? <div className="field actions"><Button id={`${id}-save`} disabled={busy} onClick={save}>{t('save')}</Button></div> : null}
      </div>
      {said}
    </div>
  );
}

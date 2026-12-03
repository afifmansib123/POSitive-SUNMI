'use client';

import { type ReactNode, useState } from 'react';
import { api } from '@/lib/api';
import type { DevicesHealth, Station, TerminalHealth } from '@/lib/types';
import { Button, Field, Notice, Pick, Remove } from '@/ui/bits';
import { Tabs, useActs } from '@/ui/rows';
import { useWords } from '@/ui/Words';
import { SHOP_TABS } from '../tabs';

// The terminals of the shop (WS-100). A terminal binds itself, at its first sign-in; here it is
// given a name people know it by. Its code is in its invoice numbers and is never edited.
//
// Chapter 41: each terminal with what it last said about itself (its app, when, what it still
// holds, the errors it caught) and what the backend says needs a look. The page decides none
// of that: `alerts` is the backend's list and each is shown with its words.
export function Devices(props: { health: DevicesHealth; stations: Station[]; web: string; backend: string }) {
  const { t, can } = useWords();
  const edit = can('DEVICES_EDIT');
  const [health, setHealth] = useState(props.health);
  const { busy, act, saidAt } = useActs(async () => setHealth(await api<DevicesHealth>('GET', '/terminals/health')));
  const min = health.minAppVersion;
  return (
    <>
      <Tabs tabs={SHOP_TABS} here="devices" />
      {edit ? null : <Notice id="read-only" bad={false}>{t('notAllowedHere')}</Notice>}
      <section className="card">
        <p className="muted">{t('devicesIntro')}</p>
        {health.terminals.length === 0 ? <p data-testid="no-devices">{t('noDevices')}</p> : null}
        {health.terminals.map((d) => (
          <DeviceRow
            key={`${d.id}:${d.version}`} d={d} min={min} edit={edit} busy={busy} said={saidAt(d.id)} stations={props.stations}
            onSave={(name, stationId) => act(d.id, () => api('PATCH', `/terminals/${d.id}`, { name, stationId, version: d.version }))}
            onSignOut={() => act(d.id, () => api('DELETE', `/terminals/${d.id}/activation`))}
          />
        ))}
        <p className="muted" data-testid="versions">{t('versionsLine', { web: props.web, backend: props.backend, min: min === '0.0.0' ? t('versionsAny') : min })}</p>
      </section>
    </>
  );
}

function DeviceRow({ d, min, edit, busy, said, stations, onSave, onSignOut }: { d: TerminalHealth; min: string; edit: boolean; busy: boolean; said: ReactNode; stations: Station[]; onSave: (name: string, stationId: string | null) => void; onSignOut: () => void }) {
  const { t, when } = useWords();
  const [name, setName] = useState(d.name);
  const [station, setStation] = useState(d.stationId ?? '');
  const [problem, setProblem] = useState(false);
  const id = `device-${d.code}`;
  const save = () => {
    setProblem(!name.trim());
    if (name.trim()) onSave(name.trim(), station || null);
  };
  return (
    <div className="variant" data-testid="device" data-code={d.code}>
      {d.alerts.map((a) => <Notice key={a} id={`${id}-alert-${a}`} bad>{t(`alert_${a}`, { v: min })}</Notice>)}
      <div className="grid">
        <div className="field"><span>{t('deviceCode')}</span><output data-testid={`${id}-code`}>{d.code}</output></div>
        <Field id={`${id}-name`} label={t('deviceName')} value={name} onChange={setName} error={problem ? t('needAName') : null} disabled={!edit || busy} />
        {/* The receipt station this terminal prints by (chapter 29). None: the system's rules. */}
        <Pick id={`${id}-station`} label={t('deviceStation')} value={station} onChange={setStation} disabled={!edit || busy} options={[{ value: '', label: t('deviceStationNone') }, ...stations.map((x) => ({ value: x.id, label: x.name }))]} />
        <div className="field"><span>{t('deviceType')}</span><output data-testid={`${id}-type`}>{t(d.deviceType === 'handheld' ? 'device_handheld' : 'device_counter')}</output></div>
        <div className="field"><span>{t('serial')}</span><output data-testid={`${id}-serial`}>{d.serial}</output></div>
        <div className="field"><span>{t('appVersion')}</span><output data-testid={`${id}-version`}>{d.appVersion ?? '-'}</output></div>
        <div className="field"><span>{t('deviceSeen')}</span><output data-testid={`${id}-seen`}>{d.lastSeenAt ? when(d.lastSeenAt) : t('deviceNever')}</output></div>
        <div className="field"><span>{t('deviceWaiting')}</span><output data-testid={`${id}-waiting`}>{d.waiting && d.waitingSince ? t('deviceWaitingSince', { n: d.waiting, when: when(d.waitingSince) }) : String(d.waiting)}</output></div>
        <div className="field"><span>{t('deviceSignedIn')}</span><output data-testid={`${id}-activated`}>{t(d.activated ? 'yes' : 'no')}</output></div>
        {edit ? (
          <div className="field actions">
            <Button id={`${id}-save`} disabled={busy} onClick={save}>{t('save')}</Button>
            {d.activated ? <Remove id={`${id}-sign-out`} label={t('deviceSignOut')} sure={t('deviceSignOutSure')} disabled={busy} onConfirm={onSignOut} /> : null}
          </div>
        ) : null}
      </div>
      {d.errors.length ? (
        <details data-testid={`${id}-errors`}>
          <summary>{t('deviceErrors', { n: d.errors.length })}</summary>
          {d.errors.map((e) => (
            <div key={e.id} className="field" data-testid={`${id}-error`}>
              <span>{when(e.at)} · {e.appVersion ?? '-'}{e.fatal ? ` · ${t('deviceErrorFatal')}` : ''}</span>
              <output>{e.message}</output>
              {e.stack ? <pre className="muted">{e.stack}</pre> : null}
            </div>
          ))}
        </details>
      ) : null}
      {said}
    </div>
  );
}

'use client';

import { STATION_COPIES_MAX } from '@positive/documents';
import { type ReactNode, useState } from 'react';
import { api } from '@/lib/api';
import type { Station, StationRules } from '@/lib/types';
import { Button, Field, Pick, Remove } from '@/ui/bits';
import { Tick, useActs } from '@/ui/rows';
import { useWords } from '@/ui/Words';

// Receipt stations (WS-101): which of the till's documents print by themselves on the
// terminals that belong to a station, and in how many copies. Which terminal belongs to which
// is chosen on the Devices page; here a station only says where it is used.
export function Stations(props: { stations: Station[]; autoPrint: boolean }) {
  const { t, can } = useWords();
  const edit = can('SETTINGS_EDIT');
  const [stations, setStations] = useState(props.stations);
  // A new station is sent under an id made here, once for each station made: said twice, it is made once.
  const [newId, setNewId] = useState(() => crypto.randomUUID());
  const { busy, act, saidAt } = useActs(async () => setStations(await api<Station[]>('GET', '/receipt-stations')));
  return (
    <section className="card" data-testid="stations">
      <h2>{t('stationsTitle')}</h2>
      <p className="muted" data-testid="stations-intro">{t('stationsIntro')} {t(props.autoPrint ? 'stationsSystemAuto' : 'stationsSystemAsk')}</p>
      {stations.map((s) => (
        <StationRow key={`${s.id}:${s.version}`} s={s} edit={edit} busy={busy} said={saidAt(s.id)}
          onSave={(name, rules) => act(s.id, () => api('PUT', `/receipt-stations/${s.id}`, { name, rules, version: s.version }))}
          onRemove={() => act('stations', () => api('DELETE', `/receipt-stations/${s.id}`))} />
      ))}
      {saidAt('stations')}
      {edit ? <StationRow key={newId} edit busy={busy} said={saidAt('new-station')} onSave={(name, rules) => act('new-station', async () => { await api('PUT', `/receipt-stations/${newId}`, { name, rules, version: 0 }); setNewId(crypto.randomUUID()); })} /> : null}
    </section>
  );
}

const START: StationRules = { sale: { auto: true, copies: 1 }, credit_note: { copies: 1 }, shift: { copies: 1 } };
function StationRow({ s, edit, busy, said, onSave, onRemove }: { s?: Station; edit: boolean; busy: boolean; said: ReactNode; onSave: (name: string, rules: StationRules) => void; onRemove?: () => void }) {
  const { t } = useWords();
  const [name, setName] = useState(s?.name ?? '');
  const [rules, setRules] = useState<StationRules>(s?.rules ?? START);
  const [problem, setProblem] = useState(false);
  const id = s ? `station-${s.name}` : 'new-station';
  const copies = (from: number) => Array.from({ length: STATION_COPIES_MAX - from + 1 }, (_, i) => ({ value: String(from + i), label: from + i === 0 ? t('stationNoPaper') : String(from + i) }));
  const save = () => { setProblem(!name.trim()); if (name.trim()) onSave(name.trim(), rules); };
  return (
    <div className={`variant ${s ? '' : 'add'}`} data-testid={s ? 'station' : 'station-new'} data-name={s?.name}>
      {s ? null : <h3>{t('newStation')}</h3>}
      <div className="grid">
        <Field id={`${id}-name`} label={t('stationName')} value={name} onChange={setName} error={problem ? t('needAName') : null} disabled={!edit || busy} />
        <Pick id={`${id}-sale-copies`} label={t('stationSaleCopies')} value={String(rules.sale.copies)} onChange={(v) => setRules({ ...rules, sale: { ...rules.sale, copies: Number(v) } })} options={copies(1)} disabled={!edit || busy} />
        <Pick id={`${id}-credit-copies`} label={t('stationCreditCopies')} value={String(rules.credit_note.copies)} onChange={(v) => setRules({ ...rules, credit_note: { copies: Number(v) } })} options={copies(1)} disabled={!edit || busy} />
        <Pick id={`${id}-shift-copies`} label={t('stationShiftCopies')} value={String(rules.shift.copies)} onChange={(v) => setRules({ ...rules, shift: { copies: Number(v) } })} options={copies(0)} disabled={!edit || busy} />
        {s ? <div className="field"><span>{t('stationUsedBy')}</span><output data-testid={`${id}-terminals`}>{s.terminals.length ? s.terminals.join(', ') : t('stationUsedByNone')}</output></div> : null}
      </div>
      <div className="field actions">
        <Tick id={`${id}-auto`} label={t('stationAuto')} checked={rules.sale.auto} onChange={(on) => setRules({ ...rules, sale: { ...rules.sale, auto: on } })} disabled={!edit || busy} />
        {edit ? <Button id={`${id}-save`} kind={s ? undefined : 'main'} disabled={busy} onClick={save}>{t(s ? 'save' : 'add')}</Button> : null}
        {edit && onRemove ? <Remove id={`${id}-remove`} disabled={busy} onConfirm={onRemove} /> : null}
      </div>
      {said}
    </div>
  );
}

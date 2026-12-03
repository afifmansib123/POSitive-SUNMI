'use client';

import { PICTURE_LIMITS, PICTURE_USES, type PictureUse } from '@positive/documents';
import { useRef, useState } from 'react';
import { api } from '@/lib/api';
import { pictureSrc, upload } from '@/lib/picture';
import type { Picture } from '@/lib/types';
import { Button, Field, Notice, Remove, useReady } from '@/ui/bits';
import { Tabs, useActs } from '@/ui/rows';
import { useWords } from '@/ui/Words';
import { SHOP_TABS } from '../tabs';

// The shop's pictures, by what each is for. A picture is never changed: a new logo takes the
// old one's place, any other is added until there are as many as can be kept, and one that is
// not wanted is deleted. How many and how large is the backend's to say (the shared limits are
// only quoted here, as a hint); what it refuses is said beside the group it was for.
export function Pictures(props: { pictures: Picture[] }) {
  const { t, can } = useWords();
  const edit = can('SETTINGS_EDIT');
  const [pictures, setPictures] = useState(props.pictures);
  const { busy, act, saidAt } = useActs(async () => setPictures(await api<Picture[]>('GET', '/pictures')));
  return (
    <>
      <Tabs tabs={SHOP_TABS} here="pictures" />
      {edit ? null : <Notice id="read-only" bad={false}>{t('notAllowedHere')}</Notice>}
      {PICTURE_USES.map((use) => {
        const mine = pictures.filter((p) => p.use === use);
        return (
          <section className="card" key={use} data-testid={`pictures-${use}`}>
            <h2>{t(`pictures_${use}`)}</h2>
            <p className="muted">{t(`picturesHint_${use}`)} {t('picturesLimit', { n: PICTURE_LIMITS[use].count, kb: Math.round(PICTURE_LIMITS[use].bytes / 1024) })}</p>
            {mine.length === 0 ? <p data-testid={`pictures-${use}-none`}>{t('picturesNone')}</p> : null}
            <div className="pictures">
              {mine.map((p) => (
                <PictureCard key={`${p.id}:${p.version}`} p={p} edit={edit} busy={busy} ordered={use === 'display_idle'} said={saidAt(p.id)}
                  onMove={(sortOrder) => act(p.id, () => api('PATCH', `/pictures/${p.id}`, { sortOrder, version: p.version }))}
                  onRemove={() => act(use, () => api('DELETE', `/pictures/${p.id}`))} />
              ))}
            </div>
            {edit ? <Upload use={use} busy={busy} replaces={PICTURE_LIMITS[use].count === 1 && mine.length === 1} onPick={(file, id) => act(use, () => upload(file, use, id))} /> : null}
            {saidAt(use)}
          </section>
        );
      })}
    </>
  );
}

function PictureCard({ p, edit, busy, ordered, said, onMove, onRemove }: { p: Picture; edit: boolean; busy: boolean; ordered: boolean; said: React.ReactNode; onMove: (sortOrder: number) => void; onRemove: () => void }) {
  const { t } = useWords();
  const [position, setPosition] = useState(String(p.sortOrder));
  const [problem, setProblem] = useState(false);
  const move = () => {
    const ok = /^\d{1,3}$/.test(position.trim());
    setProblem(!ok);
    if (ok) onMove(Number(position.trim()));
  };
  return (
    <figure className="picture" data-testid="picture" data-name={p.name}>
      {/* eslint-disable-next-line @next/next/no-img-element -- the shop's own picture, through this app's /api, with the session */}
      <img src={pictureSrc(p.id)} alt={p.name} width={p.width} height={p.height} data-testid={`picture-${p.name}-img`} />
      <figcaption>
        <strong data-testid={`picture-${p.name}-name`}>{p.name}</strong>
        <span className="muted" data-testid={`picture-${p.name}-size`}>{p.width} × {p.height} · {Math.max(1, Math.round(p.bytes / 1024))} KB</span>
        {ordered ? <Field id={`picture-${p.name}-position`} label={t('picturePosition')} value={position} onChange={setPosition} error={problem ? t('badPicturePosition') : null} disabled={!edit || busy} numeric width="short" /> : null}
        {edit ? (
          <span className="field actions">
            {ordered ? <Button id={`picture-${p.name}-move`} disabled={busy} onClick={move}>{t('save')}</Button> : null}
            <Remove id={`picture-${p.name}-remove`} disabled={busy} onConfirm={onRemove} />
          </span>
        ) : null}
        {said}
      </figcaption>
    </figure>
  );
}

// One file at a time. The id under which it is sent is made when the file is chosen, so a
// second try of the same choice cannot make a second picture.
function Upload({ use, busy, replaces, onPick }: { use: PictureUse; busy: boolean; replaces: boolean; onPick: (file: File, id: string) => void }) {
  const { t } = useWords();
  const ready = useReady();
  const input = useRef<HTMLInputElement>(null);
  return (
    <label className="field upload">
      <span>{t(replaces ? 'pictureReplace' : 'pictureAdd')}</span>
      <input ref={input} type="file" accept="image/png,image/jpeg" id={`upload-${use}`} data-testid={`upload-${use}`} disabled={busy || !ready}
        onChange={(e) => { const file = e.target.files?.[0]; if (file) onPick(file, crypto.randomUUID()); if (input.current) input.current.value = ''; }} />
    </label>
  );
}

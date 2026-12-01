'use client';

import { type ReactNode, useState } from 'react';
import { useWords } from './Words';

// A labelled input. `id` is also its test id: checks in a browser find a control by it.
export function Field({ id, label, value, onChange, hint, error, type = 'text', disabled, width, numeric }: {
  id: string; label: string; value: string; onChange: (v: string) => void; hint?: string; error?: string | null; type?: 'text' | 'password'; disabled?: boolean; width?: 'short' | 'long'; numeric?: boolean;
}) {
  return (
    <label className={`field ${width ?? ''}`}>
      <span>{label}</span>
      <input id={id} data-testid={id} type={type} value={value} disabled={disabled} inputMode={numeric ? 'decimal' : undefined} autoComplete="off" onChange={(e) => onChange(e.target.value)} aria-invalid={error ? true : undefined} />
      {error ? <em className="bad" data-testid={`${id}-error`}>{error}</em> : hint ? <em>{hint}</em> : null}
    </label>
  );
}

export function Pick({ id, label, value, onChange, options, disabled, error }: {
  id: string; label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[]; disabled?: boolean; error?: string | null;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <select id={id} data-testid={id} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      {error ? <em className="bad" data-testid={`${id}-error`}>{error}</em> : null}
    </label>
  );
}

export function Button({ id, children, onClick, kind, disabled, submit }: { id: string; children: ReactNode; onClick?: () => void; kind?: 'main' | 'quiet' | 'danger'; disabled?: boolean; submit?: boolean }) {
  return <button id={id} data-testid={id} type={submit ? 'submit' : 'button'} className={kind ?? ''} disabled={disabled} onClick={onClick}>{children}</button>;
}

// Deleting asks once more on the button itself; no dialog of the browser is opened.
export function Remove({ id, onConfirm, label, disabled }: { id: string; onConfirm: () => void; label?: string; disabled?: boolean }) {
  const { t } = useWords();
  const [asked, setAsked] = useState(false);
  return asked ? (
    <span className="confirm">
      <Button id={`${id}-yes`} kind="danger" disabled={disabled} onClick={() => { setAsked(false); onConfirm(); }}>{t('reallyRemove')}</Button>
      <Button id={`${id}-no`} kind="quiet" onClick={() => setAsked(false)}>{t('cancel')}</Button>
    </span>
  ) : <Button id={id} kind="quiet" disabled={disabled} onClick={() => setAsked(true)}>{label ?? t('remove')}</Button>;
}

export function Notice({ id, bad, children }: { id: string; bad?: boolean; children: ReactNode }) {
  return <p className={`notice ${bad ? 'bad' : 'good'}`} data-testid={id} role={bad ? 'alert' : 'status'}>{children}</p>;
}

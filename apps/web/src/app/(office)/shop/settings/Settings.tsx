'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, explain } from '@/lib/api';
import { SETTING_FORMS, type SettingForm, settingText, settingValue } from '@/lib/setup';
import type { Setting } from '@/lib/types';
import { hasWord, type Word } from '@/lib/words';
import { Button, Field, Notice, Pick } from '@/ui/bits';
import { Tabs } from '@/ui/rows';
import { useWords } from '@/ui/Words';
import { SHOP_TABS } from '../tabs';

// Every setting the backend has (WS-110 to WS-116), in the order of its registry, grouped by
// the first part of its key. What is typed stays text; one button saves the settings that were
// changed, each by itself with the version it was loaded at, because that is how the backend
// keeps them. Whatever is refused is said beside its own control and the rest is saved.
export function Settings(props: { settings: Setting[] }) {
  const { t, lang, can } = useWords();
  const router = useRouter();
  const edit = can('SETTINGS_EDIT');
  const [settings, setSettings] = useState(props.settings);
  const start = (list: Setting[]) => Object.fromEntries(list.map((s) => [s.key, SETTING_FORMS[s.key] ? settingText(SETTING_FORMS[s.key]!, s.value) : '']));
  const [text, setText] = useState<Record<string, string>>(() => start(props.settings));
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ bad: boolean; text: string } | null>(null);

  const refusal = (form: SettingForm): string => (form.kind === 'whole' ? t('wholeBetween', { min: form.min, max: form.max }) : t('needAmount'));
  const save = async () => {
    const found: Record<string, string> = {};
    const changes: { s: Setting; value: unknown }[] = [];
    for (const s of settings) {
      const form = SETTING_FORMS[s.key];
      if (!form || text[s.key] === settingText(form, s.value)) continue;
      const read = settingValue(form, text[s.key] ?? '');
      if (read) changes.push({ s, value: read.value }); else found[s.key] = refusal(form);
    }
    setProblems(found);
    setSaid(null);
    if (Object.keys(found).length) return;
    if (!changes.length) return setSaid({ bad: false, text: t('nothingChanged') });
    setBusy(true);
    let saved = 0;
    for (const { s, value } of changes) {
      try {
        await api('PUT', `/settings/${s.key}`, { value, version: s.version });
        saved += 1;
      } catch (e) {
        found[s.key] = explain(e, lang);
      }
    }
    // What is stored now, with the versions the next change must carry. What was refused keeps
    // the text that was typed, beside the reason.
    try {
      const now = await api<Setting[]>('GET', '/settings');
      setSettings(now);
      setText((was) => ({ ...start(now), ...Object.fromEntries(Object.keys(found).map((k) => [k, was[k] ?? ''])) }));
    } catch (e) {
      found[''] = explain(e, lang);
    }
    const failed = Object.keys(found).length;
    setProblems(found);
    setSaid(failed ? { bad: true, text: found[''] ?? t('someNotSaved', { n: failed }) } : { bad: false, text: t('savedN', { n: saved }) });
    setBusy(false);
    // the frame writes numbers the way two of these settings say: have it drawn again
    if (saved) router.refresh();
  };

  const groups = [...new Set(settings.map((s) => s.key.split('.')[0]!))];
  const word = (key: string, fallback: string) => (hasWord(key) ? t(key as Word) : fallback);
  return (
    <>
      <Tabs tabs={SHOP_TABS} here="settings" />
      {edit ? null : <Notice id="read-only" bad={false}>{t('notAllowedHere')}</Notice>}
      {groups.map((g) => (
        <section className="card" key={g} data-testid={`group-${g}`}>
          <h2>{word(`group_${g}`, g)}</h2>
          <div className="settings">
            {settings.filter((s) => s.key.startsWith(`${g}.`)).map((s) => {
              const form = SETTING_FORMS[s.key];
              const label = word(`set_${s.key}`, s.key);
              const error = problems[s.key] ?? null;
              const change = (v: string) => setText({ ...text, [s.key]: v });
              if (!form) return <div className="field" key={s.key} data-testid="setting-unknown"><span>{s.key}</span><output>{JSON.stringify(s.value)}</output><em>{t('unknownSetting')}</em></div>;
              if (form.kind === 'whole' || form.kind === 'money') return <Field key={s.key} id={s.key} label={label} value={text[s.key] ?? ''} onChange={change} error={error} disabled={!edit || busy} numeric />;
              const options = form.kind === 'yesNo'
                ? [{ value: 'yes', label: t('yes') }, { value: 'no', label: t('no') }]
                : form.options.map((o) => ({ value: String(o), label: word(`opt_${s.key}_${o}`, String(o)) }));
              return <Pick key={s.key} id={s.key} label={label} value={text[s.key] ?? ''} onChange={change} options={options} disabled={!edit || busy} error={error} />;
            })}
          </div>
        </section>
      ))}
      {said ? <Notice id="settings-said" bad={said.bad}>{said.text}</Notice> : null}
      {edit ? <div className="bar"><Button id="settings-save" kind="main" disabled={busy} onClick={() => void save()}>{t('saveChanges')}</Button></div> : null}
    </>
  );
}

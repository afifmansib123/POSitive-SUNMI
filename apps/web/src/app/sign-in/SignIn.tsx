'use client';

import { ERRORS } from '@positive/error-codes';
import { type FormEvent, useState } from 'react';
import { Button, Field, Notice } from '@/ui/bits';
import { LanguageButton } from '@/ui/Frame';
import { useWords } from '@/ui/Words';

// Sign-in with the account of chapter 2 (WS-001). The form talks to this app's own
// /api/session, which asks the backend and keeps the token in a cookie no script can read.
export function SignIn({ again }: { again: boolean }) {
  const { t, lang } = useWords();
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!login.trim() || !password) return setProblem(t('fillBoth'));
    setBusy(true);
    setProblem(null);
    const answer = await fetch('/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: login.trim(), password }) })
      .then((r) => r.json() as Promise<{ ok: true; data: { shops: unknown[] } } | { ok: false; error: string }>)
      .catch(() => null);
    if (answer?.ok) return window.location.assign(answer.data.shops.length === 1 ? '/products' : '/shops');
    setBusy(false);
    // The same words for an unknown account and a wrong password (chapter 2); too short a login is the same to the person.
    setProblem(!answer || answer.error === 'UNREACHABLE' ? t('unreachable') : ERRORS.BAD_CREDENTIALS[lang]);
  };

  return (
    <main className="narrow">
      <div className="who"><h1>{t('product')}</h1><span className="grow" /><LanguageButton /></div>
      <form className="card" onSubmit={submit} noValidate>
        <h2>{t('signIn')}</h2>
        {again && !problem ? <Notice id="sign-in-again" bad>{t('signInAgain')}</Notice> : null}
        <Field id="login" label={t('login')} value={login} onChange={setLogin} />
        <Field id="password" label={t('password')} value={password} onChange={setPassword} type="password" />
        {problem ? <Notice id="sign-in-problem" bad>{problem}</Notice> : null}
        <Button id="sign-in" kind="main" submit disabled={busy}>{t('signIn')}</Button>
      </form>
    </main>
  );
}

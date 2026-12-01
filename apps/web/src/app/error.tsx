'use client';

import { useWords } from '@/ui/Words';

// A page whose data could not be fetched (the backend down, or an answer nobody expected).
export default function PageError({ error, reset }: { error: Error; reset: () => void }) {
  const { t } = useWords();
  return (
    <main className="narrow">
      <p className="notice bad" data-testid="page-error" role="alert">{error.message === 'UNREACHABLE' ? t('unreachable') : t('somethingWrong')}</p>
      <button type="button" data-testid="page-retry" onClick={reset}>{t('tryAgain')}</button>
    </main>
  );
}

'use client';

import { Notice } from '@/ui/bits';
import { useWords } from '@/ui/Words';

// A page someone reached by its address without the right to use it. The menu did not offer it;
// the backend would refuse what it does; this says so instead of showing a form that cannot work.
export function NotAllowed() {
  const { t } = useWords();
  return <Notice id="not-allowed" bad>{t('notAllowedPage')}</Notice>;
}

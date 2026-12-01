'use client';

import { formatDhaka, formatMoney, formatQuantity, formatRate } from '@positive/documents';
import { createContext, type ReactNode, useContext, useMemo } from 'react';
import type { Lang } from '@/lib/session';
import { say } from '@/lib/words';

// What every component of a page may ask: the words in the person's language, numbers written
// the way the shop set them (format.numerals, format.grouping: LOC-04, LOC-05), and whether the
// person may do something. Asking `can` only decides what is SHOWN; the backend decides again
// at every request.
interface Setup { lang: Lang; numerals: 'western' | 'bangla'; grouping: 'lakh' | 'thousands'; permissions: string[] }
const Context = createContext<Setup>({ lang: 'en', numerals: 'western', grouping: 'lakh', permissions: [] });

export function Words({ children, ...setup }: Partial<Setup> & { lang: Lang; children: ReactNode }) {
  const value = useMemo<Setup>(() => ({ numerals: 'western', grouping: 'lakh', permissions: [], ...setup }), [setup.lang, setup.numerals, setup.grouping, setup.permissions?.join()]); // eslint-disable-line react-hooks/exhaustive-deps
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useWords() {
  const setup = useContext(Context);
  return useMemo(() => ({
    lang: setup.lang,
    t: say(setup.lang),
    // A thing with two names: the Bangla one when the person reads Bangla and it has one.
    name: (en: string, bn?: string | null) => (setup.lang === 'bn' && bn ? bn : en),
    money: (poisha: number) => formatMoney(poisha, setup),
    // A level may be below zero (chapter 8); the shared formatter writes amounts that are there.
    quantity: (thousandths: number) => `${thousandths < 0 ? '-' : ''}${formatQuantity(Math.abs(thousandths), setup)}`,
    // A moment, as the shop's day has it (Dhaka), in the shop's numerals.
    when: (iso: string) => formatDhaka(iso, setup),
    rate: (basisPoints: number) => formatRate(basisPoints, setup),
    can: (permission: string) => setup.permissions.includes(`WEB_${permission}`),
  }), [setup]);
}

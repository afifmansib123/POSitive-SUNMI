import type { Cell, Table } from '@/lib/export';
import type { Say } from '@/lib/words';
import type { SettlePair } from './types';

type Named = (name: string, nameBn: string | null) => string;
const shop = (name: Named, s: { code: string; name: string; nameBn: string | null }) => `${name(s.name, s.nameBn)} (${s.code})`;
const M = (money: number): Cell => ({ money });

// What the shops owe each other (HQ-023), as the owner's view and the settlement page both show
// it: for each two shops a line each way. Every figure is the backend's; nothing is added here.
export function settleTable(pairs: SettlePair[], t: Say, name: Named): Table {
  return {
    id: 'owner-settle', title: t('oSettle'), head: [t('oSettleWho'), t('oSettleReturns'), t('oSettleCredit'), t('rTotal')],
    rows: pairs.flatMap((p) => [
      [t('oSettleOwes', { from: shop(name, p.a), to: shop(name, p.b) }), M(p.aOwesB.returns), M(p.aOwesB.credit), M(p.aOwesB.total)],
      [t('oSettleOwes', { from: shop(name, p.b), to: shop(name, p.a) }), M(p.bOwesA.returns), M(p.bOwesA.credit), M(p.bOwesA.total)],
    ]),
  };
}

// The same pairs, each as a sentence: what is left when the two directions are set against
// each other. The backend worked it out (`net`); this only says it.
export const settleSentences = (pairs: SettlePair[], t: Say, name: Named, money: (poisha: number) => string) =>
  pairs.map((p) => (p.net ? t('oSettleNet', { from: shop(name, p.net.from), to: shop(name, p.net.to), amount: money(p.net.amount) }) : t('oSettleEven', { a: shop(name, p.a), b: shop(name, p.b) })));
export const shopTitle = shop;

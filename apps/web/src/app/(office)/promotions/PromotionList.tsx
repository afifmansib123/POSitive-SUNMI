'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/api';
import type { Promotion } from '@/lib/types';
import { Notice, Remove } from '@/ui/bits';
import { useActs } from '@/ui/rows';
import { useWords } from '@/ui/Words';

type State = 'running' | 'pending' | 'finished';
export const KIND = { special_price: 'kindSpecial', product_percent: 'kindProducts', category_percent: 'kindCategories', order_percent: 'kindOrder' } as const;
const STATE = { running: 'stateRunning', pending: 'statePending', finished: 'stateFinished' } as const;
const COVERS = { special_price: 'coversPrices', product_percent: 'coversProducts', category_percent: 'coversCategories' } as const;

// The promotions of the shop (WS-077). Whether one runs is read off its two dates by the
// backend at the moment of asking; nothing here works it out. A running one can be ended, one
// that has not started deleted; both ask once more on the button.
export function PromotionList({ promotions, status }: { promotions: Promotion[]; status: State | null }) {
  const { t, can, rate, when } = useWords();
  const router = useRouter();
  const edit = can('PROMOTIONS_EDIT');
  // the list is the server's: after a change the page is fetched again
  const { busy, act, saidAt } = useActs(async () => router.refresh());
  const tabs: (State | null)[] = [null, 'running', 'pending', 'finished'];
  return (
    <>
      <div className="bar">
        <nav className="tabs grow">
          {tabs.map((s) => <Link key={s ?? 'all'} href={s ? `/promotions?status=${s}` : '/promotions'} data-testid={`tab-${s ?? 'all'}`} className={status === s ? 'here' : ''}>{t(s ? STATE[s] : 'stateAll')}</Link>)}
        </nav>
        {edit ? <Link className="button main" data-testid="new-promotion" href="/promotions/new">{t('newPromotion')}</Link> : null}
      </div>
      {saidAt('list')}
      {promotions.length === 0 ? <Notice id="empty" bad={false}>{t('noPromotions')}</Notice> : (
        <div className="scroll">
          <table data-testid="promotions">
            <thead><tr><th>{t('promotionName')}</th><th>{t('promotionKind')}</th><th>{t('promotionGives')}</th><th>{t('startsAt')}</th><th>{t('endsAt')}</th><th>{t('status')}</th>{edit ? <th /> : null}</tr></thead>
            <tbody>
              {promotions.map((p) => (
                <tr key={p.id} data-testid="promotion" data-name={p.name}>
                  <td><Link href={`/promotions/${p.id}`} data-testid="promotion-link">{p.name}</Link></td>
                  <td>{t(KIND[p.type])}</td>
                  <td data-testid="gives">
                    {p.percent === null ? null : <>{rate(p.percent * 100)} </>}
                    {p.type === 'order_percent' ? null : <span className="muted">{t(COVERS[p.type], { n: p.covers ?? 0 })}</span>}
                  </td>
                  <td>{when(p.startsAt)}</td>
                  <td data-testid="ends">{p.endsAt ? when(p.endsAt) : t('untilEnded')}</td>
                  <td><span className={`tag ${p.status === 'running' ? 'good' : p.status === 'finished' ? 'off' : ''}`} data-testid="state">{t(STATE[p.status])}</span></td>
                  {edit ? (
                    <td>
                      {p.status === 'running' ? <Remove id={`end-${p.name}`} label={t('endNow')} sure={t('reallyEnd')} disabled={busy} onConfirm={() => act('list', () => api('POST', `/promotions/${p.id}/end`))} /> : null}
                      {p.status === 'pending' ? <Remove id={`remove-${p.name}`} disabled={busy} onConfirm={() => act('list', () => api('DELETE', `/promotions/${p.id}`))} /> : null}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

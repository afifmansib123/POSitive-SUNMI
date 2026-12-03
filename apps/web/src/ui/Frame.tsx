'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import type { Access } from '@/lib/types';
import { useReady } from './bits';
import { useWords } from './Words';

// Switches the language for this browser and draws the page again in it.
export function LanguageButton() {
  const { t, lang } = useWords();
  const router = useRouter();
  const ready = useReady();
  const flip = async () => {
    await fetch('/api/session', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lang: lang === 'bn' ? 'en' : 'bn' }) });
    router.refresh();
  };
  return <button type="button" className="quiet" data-testid="language" disabled={!ready} onClick={flip}>{t('language')}</button>;
}

export function SignOutButton() {
  const { t } = useWords();
  const ready = useReady();
  const out = async () => {
    await fetch('/api/session', { method: 'DELETE' });
    window.location.assign('/sign-in');
  };
  return <button type="button" className="quiet" data-testid="sign-out" disabled={!ready} onClick={out}>{t('signOut')}</button>;
}

// The top of every page of the back office: the shop, the menu, the person. The menu shows only
// what the person may use (WS-003).
export function Frame({ access, shops }: { access: Access; shops: number }) {
  const { t, name, can } = useWords();
  const path = usePathname();
  const menu = [
    { href: '/products', word: 'products' as const, show: true },
    { href: '/categories', word: 'categoriesAndUnits' as const, show: true },
    { href: '/stock', word: 'stock' as const, show: true },
    { href: '/purchasing', word: 'purchasing' as const, show: true },
    { href: '/import', word: 'importList' as const, show: can('PRODUCTS_EDIT') },
    { href: '/promotions', word: 'promotions' as const, show: true },
    { href: '/sales', word: 'sales' as const, show: true },
    { href: '/customers', word: 'customers' as const, show: true },
    { href: '/reports', word: 'reports' as const, show: can('REPORTS_VIEW') },
    { href: '/reconcile', word: 'reconcile' as const, show: can('RECONCILE') },
    { href: '/staff', word: 'staff' as const, show: can('STAFF_EDIT') || can('ROLES_EDIT') },
    { href: '/shop', word: 'shop' as const, show: true },
  ].filter((m) => m.show);
  return (
    <header className="frame">
      <div className="who">
        <strong data-testid="shop-name">{name(access.shop.name, access.shop.nameBn)}</strong>
        <span className="muted">{access.shop.code}</span>
        <span className="grow" />
        <span data-testid="person">{access.employee?.name ?? t('owner')}</span>
        <LanguageButton />
        {shops > 1 && access.isOwner ? <Link className="quiet" data-testid="owner-view" href="/owner">{t('oTitle')}</Link> : null}
        {shops > 1 ? <Link className="quiet" data-testid="switch-shop" href="/shops">{t('switchShop')}</Link> : null}
        <SignOutButton />
      </div>
      <nav>
        {menu.map((m) => <Link key={m.href} href={m.href} data-testid={`menu-${m.href.slice(1)}`} className={path.startsWith(m.href) ? 'here' : ''}>{t(m.word)}</Link>)}
      </nav>
    </header>
  );
}

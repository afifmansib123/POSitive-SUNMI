import type { ReactNode } from 'react';
import { load } from '@/lib/backend';
import { session } from '@/lib/session';
import type { Access, Me, Setting } from '@/lib/types';
import { Frame } from '@/ui/Frame';
import { Words } from '@/ui/Words';

// Around every page of the back office. It asks the backend three things before anything is
// drawn: what this person may do in the shop that was picked (the menu is built from it), how
// the shop writes its numbers, and how many shops there are to switch between. An answer of
// "sign in again" or "not your shop" sends the person to the right page (lib/backend.ts).
export default async function OfficeLayout({ children }: { children: ReactNode }) {
  const access = await load<Access>('/auth/access');
  const settings = await load<Setting[]>('/settings');
  const me = await load<Me>('/auth/me');
  const { lang } = await session();
  const setting = (key: string) => settings.find((s) => s.key === key)?.value;
  return (
    <Words lang={lang} permissions={access.permissions} numerals={setting('format.numerals') === 'bangla' ? 'bangla' : 'western'} grouping={setting('format.grouping') === 'thousands' ? 'thousands' : 'lakh'}>
      <Frame access={access} shops={me.shops.length} />
      <main>{children}</main>
    </Words>
  );
}

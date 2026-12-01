import { load } from '@/lib/backend';
import type { Me } from '@/lib/types';
import { Shops } from './Shops';

// The shop switcher (WS-002): the shops this account belongs to. Picking one is remembered in
// a cookie; every request after that is made for that shop.
export default async function ShopsPage() {
  const me = await load<Me>('/auth/me', true);
  return <Shops shops={me.shops} />;
}

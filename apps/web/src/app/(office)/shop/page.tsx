import { load } from '@/lib/backend';
import type { Shop } from '@/lib/types';
import { ShopDetails } from './ShopDetails';

// The shop's own details (WS-122, WS-097): its names, where it is, its BIN.
export default async function ShopPage() {
  return <ShopDetails shop={await load<Shop>('/shops/current')} />;
}

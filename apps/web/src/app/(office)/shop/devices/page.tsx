import { load } from '@/lib/backend';
import type { Terminal } from '@/lib/types';
import { Devices } from './Devices';

// The terminals bound to this shop (WS-100).
export default async function DevicesPage() {
  return <Devices terminals={await load<Terminal[]>('/terminals')} />;
}

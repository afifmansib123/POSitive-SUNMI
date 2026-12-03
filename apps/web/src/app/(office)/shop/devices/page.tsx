import { load } from '@/lib/backend';
import type { DevicesHealth } from '@/lib/types';
import { WEB_VERSION } from '@/lib/version';
import { Devices } from './Devices';

// The terminals bound to this shop (WS-100), each with what it last said about itself, and
// which version of everything is running (REL-03).
export default async function DevicesPage() {
  const health = await load<DevicesHealth>('/terminals/health');
  const backend = await load<{ version: string }>('/health');
  return <Devices health={health} web={WEB_VERSION} backend={backend.version} />;
}

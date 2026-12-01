import { load } from '@/lib/backend';
import type { Setting } from '@/lib/types';
import { Settings } from './Settings';

// Every setting of the shop (WS-110 to WS-116, WS-094, WS-052): the backend's registry, as a form.
export default async function SettingsPage() {
  return <Settings settings={await load<Setting[]>('/settings')} />;
}

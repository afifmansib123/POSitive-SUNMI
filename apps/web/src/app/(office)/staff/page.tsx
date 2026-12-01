import { load } from '@/lib/backend';
import type { Access, Employee, Role } from '@/lib/types';
import { Tabs } from '@/ui/rows';
import { NotAllowed } from '../NotAllowed';
import { Staff } from './Staff';
import { STAFF_TABS } from './tabs';

// Staff (WS-120). The backend shows the list only to someone who may edit staff; someone who
// may only edit roles is shown the way there.
export default async function StaffPage() {
  const access = await load<Access>('/auth/access');
  if (!access.permissions.includes('WEB_STAFF_EDIT')) return <><Tabs tabs={STAFF_TABS} here="staff" /><NotAllowed /></>;
  return <Staff employees={await load<Employee[]>('/employees')} roles={await load<Role[]>('/roles')} />;
}

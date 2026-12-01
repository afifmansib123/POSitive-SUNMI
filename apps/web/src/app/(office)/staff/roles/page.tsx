import { load } from '@/lib/backend';
import type { PermissionCatalogue, Role } from '@/lib/types';
import { Roles } from './Roles';

// Roles (WS-121): anyone in the shop may read them; changing one needs the right.
export default async function RolesPage() {
  return <Roles roles={await load<Role[]>('/roles')} catalogue={await load<PermissionCatalogue>('/permissions')} />;
}

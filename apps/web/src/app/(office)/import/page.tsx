import { load } from '@/lib/backend';
import type { Access, ImportRun } from '@/lib/types';
import { NotAllowed } from '../NotAllowed';
import { ImportList } from './ImportList';

// The opening data import (WS-021, WS-030): only for someone who may edit products.
export default async function ImportPage() {
  const access = await load<Access>('/auth/access');
  if (!access.permissions.includes('WEB_PRODUCTS_EDIT')) return <NotAllowed />;
  return <ImportList earlier={await load<ImportRun[]>('/products/imports')} />;
}

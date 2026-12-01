import { load } from '@/lib/backend';
import type { Access, PaymentMethod } from '@/lib/types';
import { NotAllowed } from '../NotAllowed';
import { dhakaToday } from '../reports/load';
import type { Reconciliation } from '../sales/types';
import { Reconcile } from './Reconcile';

// Reconciliation (WS-142): what the tills say was paid by one method on one day, against what
// the provider says. Only for someone who may reconcile.
export default async function ReconcilePage() {
  const access = await load<Access>('/auth/access');
  if (!access.permissions.includes('WEB_RECONCILE')) return <NotAllowed />;
  return <Reconcile methods={(await load<PaymentMethod[]>('/payment-methods')).filter((m) => m.type !== 'cash')} past={await load<Reconciliation[]>('/reconciliations')} today={dhakaToday()} />;
}

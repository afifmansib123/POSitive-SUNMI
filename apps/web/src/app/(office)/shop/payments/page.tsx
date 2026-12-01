import { load } from '@/lib/backend';
import type { PaymentMethod } from '@/lib/types';
import { PaymentMethods } from './PaymentMethods';

// Payment methods (WS-090 to WS-092): the ways of paying this shop accepts, each with its fee.
export default async function PaymentsPage() {
  return <PaymentMethods methods={await load<PaymentMethod[]>('/payment-methods')} />;
}

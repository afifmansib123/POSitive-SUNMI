import { load } from '@/lib/backend';
import type { Picture } from '@/lib/types';
import { Pictures } from './Pictures';

// The shop's pictures (POS-213, WS-104): its logo, what its receipts may print at
// the foot, what the customer's display shows when idle and behind a payment.
export default async function PicturesPage() {
  return <Pictures pictures={await load<Picture[]>('/pictures')} />;
}

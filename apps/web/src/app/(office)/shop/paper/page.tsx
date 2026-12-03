import { load } from '@/lib/backend';
import type { Picture, ReceiptTemplate, Setting, Shop, Station } from '@/lib/types';
import { Stations } from './Stations';
import { Templates } from './Templates';

// What the shop's paper looks like and which of it prints where (WS-101 to WS-103,
// section 7.1): a template for each of the till's three documents on each paper width, and the
// receipt stations. The preview is drawn with the shop's own head and its own way of writing
// numbers, so those are loaded with it.
export default async function PaperPage() {
  // one after another: each may send the person elsewhere (sign-in, the shop picker)
  const templates = await load<ReceiptTemplate[]>('/receipt-templates');
  const pictures = await load<Picture[]>('/pictures');
  const stations = await load<Station[]>('/receipt-stations');
  const shop = await load<Shop>('/shops/current');
  const settings = await load<Setting[]>('/settings');
  const setting = (key: string) => settings.find((s) => s.key === key)?.value;
  return (
    <>
      <Templates templates={templates} pictures={pictures} shop={shop}
        options={{ language: setting('receipt.language') as 'bn' | 'en' | 'both', numerals: setting('format.numerals') as 'western' | 'bangla', grouping: setting('format.grouping') as 'lakh' | 'thousands' }} />
      <Stations stations={stations} autoPrint={setting('selling.auto_print_receipt') !== false} />
    </>
  );
}

import type { Tx } from '../../catalogue/catalogue-writer.js';
import { vatItems } from './schemas/vat-item.schema.js';

// The VAT items every new shop starts with. `key` is how the rest of the system finds them:
// the setting tax.regime holds 'standard' or 'trading_stage', and the item with that key is
// the VAT of every category that names no item of its own.
export const DEFAULT_VAT_ITEMS = [
  { key: 'standard', name: 'Standard 15%', nameBn: 'স্ট্যান্ডার্ড ১৫%', rate: 1500, exempt: false },
  { key: 'trading_stage', name: 'Trading stage 7.5%', nameBn: 'ব্যবসায়ী পর্যায় ৭.৫%', rate: 750, exempt: false },
  { key: 'exempt', name: 'Exempt', nameBn: 'অব্যাহতিপ্রাপ্ত', rate: 0, exempt: true },
] as const;

// Called while a shop is being created, inside that transaction, next to insertDefaultUnits.
export async function insertDefaultVatItems(tx: Tx, shopId: string) {
  await tx.insert(vatItems).values(DEFAULT_VAT_ITEMS.map((v) => ({ ...v, shopId, isSystem: true, rev: 1 })));
}

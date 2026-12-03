import { z } from 'zod';

// Every shop setting, its allowed values and its default.
// A key that is not here does not exist. Adding a setting = adding one line.
export const SETTINGS = {
  'selling.merge_identical_lines': { schema: z.boolean(), default: true },
  'selling.auto_print_receipt': { schema: z.boolean(), default: true },
  'selling.request_timeout_seconds': { schema: z.number().int().min(1).max(30), default: 5 },
  'stock.oversell_policy': { schema: z.enum(['allow', 'warn', 'pin', 'block']), default: 'warn' },
  'tax.regime': { schema: z.enum(['standard', 'trading_stage']), default: 'standard' },
  'tax.prices_include_vat': { schema: z.boolean(), default: true },
  // BDT 25,000 in poisha: above this the POS asks for the buyer's name and BIN
  'tax.buyer_details_threshold': { schema: z.number().int().min(0), default: 2_500_000 },
  // The smallest coin in use, in poisha: cash is rounded to it. 100 = whole taka, 1 = no rounding.
  'payment.cash_rounding_unit': { schema: z.union([z.literal(1), z.literal(25), z.literal(50), z.literal(100), z.literal(500)]), default: 100 },
  // Labels from the shop's label scale (POS-025): an EAN-13 that starts with these two digits is
  // not a product's own barcode but "this item, this many grams". Empty: the shop has no such labels.
  // After the prefix come the item's digits (looked up among the barcodes), then the grams, then
  // the check digit: prefix 2 + item + grams = 12, so 5 item digits leave 5 for grams (up to 99.999 kg)
  // and 6 leave 4 (up to 9.999 kg). Not fewer than 5: a barcode has at least 5 digits (barcode.ts).
  'scale.weight_label_prefix': { schema: z.string().regex(/^(2[0-8])?$/), default: '' },
  'scale.weight_label_item_digits': { schema: z.union([z.literal(5), z.literal(6)]), default: 5 },
  'offline.price_age_warning_hours': { schema: z.number().int().min(1).max(168), default: 24 },
  'format.numerals': { schema: z.enum(['western', 'bangla']), default: 'western' },
  'format.grouping': { schema: z.enum(['lakh', 'thousands']), default: 'lakh' },
  'receipt.language': { schema: z.enum(['bn', 'en', 'both']), default: 'both' },
  // How long the customer's display shows each of the shop's pictures while no sale is on it (CF-005).
  'display.idle_seconds': { schema: z.number().int().min(3).max(60), default: 8 },
} as const;

export type SettingKey = keyof typeof SETTINGS;

export function isSettingKey(key: string): key is SettingKey {
  return key in SETTINGS;
}

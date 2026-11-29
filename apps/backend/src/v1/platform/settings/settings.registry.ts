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
  'offline.price_age_warning_hours': { schema: z.number().int().min(1).max(168), default: 24 },
  'format.numerals': { schema: z.enum(['western', 'bangla']), default: 'western' },
  'format.grouping': { schema: z.enum(['lakh', 'thousands']), default: 'lakh' },
  'receipt.language': { schema: z.enum(['bn', 'en', 'both']), default: 'both' },
} as const;

export type SettingKey = keyof typeof SETTINGS;

export function isSettingKey(key: string): key is SettingKey {
  return key in SETTINGS;
}

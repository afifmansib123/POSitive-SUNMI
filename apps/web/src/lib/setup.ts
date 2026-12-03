import { parseMoney } from '@positive/pricing';
import { moneyText } from './money';

// What the pages for staff and for the shop need besides words: rates as they are typed, and
// what each setting of the backend's registry looks like in a form.

// "15" -> 1500, "7.5" -> 750, "0" -> 0: a rate as it is typed, in basis points. At most two
// decimals, from 0 to 100, and never through a floating-point number.
export function parseRate(text: string): number | null {
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!m) return null;
  const points = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return points <= 10_000 ? points : null;
}

// 750 -> "7.5": what a rate field starts with.
export const rateText = (basisPoints: number) => {
  const rest = String(basisPoints % 100).padStart(2, '0').replace(/0+$/, '');
  return `${Math.trunc(basisPoints / 100)}${rest ? `.${rest}` : ''}`;
};

// What an employee signs in with: a Bangladeshi mobile number, or an e-mail address.
export const PHONE = /^01[3-9]\d{8}$/;
export const loginOf = (typed: string): { phone: string } | { email: string } | null => {
  const text = typed.trim();
  if (PHONE.test(text)) return { phone: text };
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text) ? { email: text } : null;
};

// The form of a setting. The backend's registry (settings.registry.ts) says what a value may
// be; this says how a person gives it. A key the registry has and this has not is shown as it
// is, without a control, and a check in the browser fails until it is added here.
export type SettingForm =
  | { kind: 'yesNo' }
  | { kind: 'pick'; options: readonly (string | number)[] }
  | { kind: 'whole'; min: number; max: number }
  | { kind: 'money' };

export const SETTING_FORMS: Record<string, SettingForm> = {
  'selling.merge_identical_lines': { kind: 'yesNo' },
  'selling.auto_print_receipt': { kind: 'yesNo' },
  'selling.request_timeout_seconds': { kind: 'whole', min: 1, max: 30 },
  'stock.oversell_policy': { kind: 'pick', options: ['allow', 'warn', 'pin', 'block'] },
  'tax.regime': { kind: 'pick', options: ['standard', 'trading_stage'] },
  'tax.prices_include_vat': { kind: 'yesNo' },
  'tax.buyer_details_threshold': { kind: 'money' },
  'payment.cash_rounding_unit': { kind: 'pick', options: [1, 25, 50, 100, 500] },
  'scale.weight_label_prefix': { kind: 'pick', options: ['', '20', '21', '22', '23', '24', '25', '26', '27', '28'] },
  'scale.weight_label_item_digits': { kind: 'pick', options: [5, 6] },
  'offline.price_age_warning_hours': { kind: 'whole', min: 1, max: 168 },
  'format.numerals': { kind: 'pick', options: ['western', 'bangla'] },
  'format.grouping': { kind: 'pick', options: ['lakh', 'thousands'] },
  'receipt.language': { kind: 'pick', options: ['bn', 'en', 'both'] },
  'display.idle_seconds': { kind: 'whole', min: 3, max: 60 },
};

// A stored value as the text a control holds...
export function settingText(form: SettingForm, value: unknown): string {
  if (form.kind === 'yesNo') return value ? 'yes' : 'no';
  if (form.kind === 'money') return moneyText(Number(value));
  return String(value);
}

// ...and the text of a control as the value to store: null when it is not one.
export function settingValue(form: SettingForm, text: string): { value: unknown } | null {
  if (form.kind === 'yesNo') return { value: text === 'yes' };
  if (form.kind === 'pick') {
    const found = form.options.find((o) => String(o) === text);
    return found === undefined ? null : { value: found };
  }
  if (form.kind === 'money') {
    const poisha = parseMoney(text);
    return poisha === null ? null : { value: poisha };
  }
  if (!/^\d{1,4}$/.test(text.trim())) return null;
  const n = Number(text.trim());
  return n >= form.min && n <= form.max ? { value: n } : null;
}

// The permissions in the order a person thinks of them: the till, the stock room, the office.
// The backend's catalogue (GET /permissions) says on which clients each exists; a key it has and
// this list has not is shown after these.
export const PERMISSION_ORDER = [
  'SELL', 'REFUND', 'VOID', 'PRICE_CHANGE', 'DISCOUNT_OVER_LIMIT', 'OVERSELL', 'OPEN_DRAWER', 'SHIFT_CLOSE',
  'STOCK_DOCUMENTS', 'PRODUCTS_EDIT', 'PROMOTIONS_EDIT', 'TAX_EDIT', 'PAYMENTS_EDIT', 'RECONCILE', 'REPORTS_VIEW',
  'STAFF_EDIT', 'ROLES_EDIT', 'SETTINGS_EDIT', 'DEVICES_EDIT', 'SHOP_EDIT',
];
export const CLIENTS = ['POS', 'HANDHELD', 'WEB'] as const;

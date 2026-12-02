import type { Client } from '../../../common/request-context.js';

// The catalogue: every permission, and the clients it exists on.
// A role stores full codes such as POS_REFUND or WEB_STAFF_EDIT.
export const PERMISSIONS = {
  SELL: ['POS', 'HANDHELD'],
  REFUND: ['POS', 'HANDHELD', 'WEB'],
  VOID: ['POS', 'HANDHELD'],
  PRICE_CHANGE: ['POS', 'HANDHELD'],
  DISCOUNT_OVER_LIMIT: ['POS', 'HANDHELD'],
  OVERSELL: ['POS', 'HANDHELD'], // sell what the books say is not there, when the shop's policy asks for a PIN
  OPEN_DRAWER: ['POS'],
  SHIFT_CLOSE: ['POS', 'HANDHELD'],
  STOCK_DOCUMENTS: ['HANDHELD', 'WEB'],
  CUSTOMERS_EDIT: ['POS', 'HANDHELD', 'WEB'], // add a customer, change one (chapter 35)
  STORE_CREDIT_ADJUST: ['WEB'], // change a customer's store credit by hand, with a reason
  PRODUCTS_EDIT: ['WEB'],
  PROMOTIONS_EDIT: ['WEB'],
  TAX_EDIT: ['WEB'],
  PAYMENTS_EDIT: ['WEB'],
  RECONCILE: ['WEB'],
  REPORTS_VIEW: ['POS', 'WEB'],
  STAFF_EDIT: ['WEB'],
  ROLES_EDIT: ['WEB'],
  SETTINGS_EDIT: ['POS', 'WEB'],
  DEVICES_EDIT: ['POS', 'WEB'],
  SHOP_EDIT: ['WEB'],
} as const satisfies Record<string, readonly Client[]>;

export type PermissionKey = keyof typeof PERMISSIONS;

export function permissionCode(client: Client, key: string): string {
  return `${client}_${key}`;
}

export const ALL_PERMISSION_CODES: string[] = Object.entries(PERMISSIONS).flatMap(([key, clients]) =>
  clients.map((c) => permissionCode(c, key)),
);

const codes = (...keys: PermissionKey[]) =>
  keys.flatMap((k) => PERMISSIONS[k].map((c) => permissionCode(c, k)));

// The roles every new shop starts with. The owner is not a role: an owner may do everything.
export const DEFAULT_ROLES = [
  { key: 'shop_manager', name: 'Shop manager', permissions: ALL_PERMISSION_CODES, limits: [null, null, null, null] },
  { key: 'cashier', name: 'Cashier', permissions: codes('SELL', 'OPEN_DRAWER', 'SHIFT_CLOSE').concat('POS_CUSTOMERS_EDIT', 'HANDHELD_CUSTOMERS_EDIT'), limits: [10, 10000, 5, 20000] },
  { key: 'floor_staff', name: 'Floor staff', permissions: codes('SELL').concat('HANDHELD_STOCK_DOCUMENTS'), limits: [5, 5000, 0, 0] },
  { key: 'stock_keeper', name: 'Stock keeper', permissions: codes('STOCK_DOCUMENTS'), limits: [0, 0, 0, 0] },
] as const;

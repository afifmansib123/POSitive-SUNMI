import { normalisePhone } from '@positive/documents';
import { api } from './api';
import * as basket from './basket';
import { one } from './db';
import { uuid } from './terminal';

// Customers at the till (POS-056, POS-150 to POS-154).
//
// Customers live at the backend and are not copied to the terminal: a shop may have thousands,
// and what matters about one (their store credit) is only true at the backend. So everything
// here asks, and needs a connection. A sale never does: it can always be made to nobody.
// The basket holds who was found (basket.setCustomer); this file is the only one that asks.
export interface Customer extends basket.Customer { version: number; note: string | null }
export interface Detail extends Customer { purchases: number; spent: number; refunded: number; lastSoldAt: string | null }
export interface Bought { id: string; invoiceNo: string; soldAt: string; total: number }

const ASK_MS = 4000;

// By a piece of the name, a piece of the phone (typed any way) or the code on a card.
export const find = async (q: string) => (await api<{ items: Customer[] }>(`/customers?q=${encodeURIComponent(q.trim())}&pageSize=8`, { timeoutMs: ASK_MS })).items;
// A card was scanned: the one customer with that code, or null.
export const byCode = async (code: string) => (await find(code)).find((c) => c.code === code.toUpperCase()) ?? null;
export const detail = (id: string) => api<Detail>(`/customers/${id}`, { timeoutMs: ASK_MS });
export const bought = async (id: string) => (await api<{ items: Bought[] }>(`/sales?customerId=${id}&pageSize=5`, { timeoutMs: ASK_MS })).items;

// What was typed about a customer: is it a name and a mobile number? (LOC-07, the shared rule.)
export const typed = (name: string, phone: string): 'name' | 'phone' | null => (!name.trim() ? 'name' : !normalisePhone(phone) ? 'phone' : null);

// A new customer, written down at the till. The key makes a second tap, or a retry after no
// answer, the same request: the backend answers both with the one customer.
export const add = (name: string, phone: string, key = uuid()) => api<Customer>('/customers', { method: 'POST', body: { name: name.trim(), phone }, key, timeoutMs: 6000 });
export const change = (c: Customer, patch: { name: string; phone: string }) => api<Customer>(`/customers/${c.id}`, { method: 'PATCH', body: { name: patch.name.trim(), phone: patch.phone, version: c.version }, timeoutMs: 6000 });

const onBasket = (c: basket.Customer): basket.Customer => ({ id: c.id, code: c.code, name: c.name, phone: c.phone, creditBalance: c.creditBalance });
// The sale is made to this customer.
export function attach(c: basket.Customer) {
  basket.setCustomer(onBasket(c));
  console.log(`POSITIVE_CUSTOMER ${JSON.stringify({ code: c.code, name: c.name, credit: c.creditBalance })}`);
}
export const detach = () => basket.setCustomer(null);

// Ask again what the basket's customer holds: before the payment box offers their credit, the
// figure should be the one of this moment. No answer leaves what was known.
export async function refresh() {
  const now = basket.get().customer;
  if (!now) return null;
  const fresh = await detail(now.id).catch(() => null);
  if (fresh && basket.get().customer?.id === now.id) basket.setCustomer(onBasket(fresh));
  return fresh;
}

// The shop's store credit method, if it has one and offers it: where a refund as credit goes.
export const creditMethod = () => one<{ id: string; name: string; nameBn: string | null }>("select id, name, name_bn as nameBn from payment_methods where type = 'store_credit' and enabled = 1") ?? null;

// A second shop of the seeded owner, for checks of chapter 40 on a device (the backend must be
// running, on a seeded database):
//   pnpm second:shop
// Made once, found afterwards: shop DH02 with a counter and two people, the owner's list pushed
// into it, one product only it has, and stock. Every run then sells twice in DH02 (the till in
// DH01 takes these back) and sends one transfer from DH02 to DH01 (the handheld receives it),
// and prints their numbers.
import { buildPriceData, type Cart, cashRounding, priceCart } from '@positive/pricing';
import { randomUUID } from 'node:crypto';
import { env } from '../src/config/env.js';
import { fiscalYearOf, formatInvoiceNo } from '../src/v1/sales/sale/invoice-number.js';

const api = `http://localhost:${env.PORT}/v1`;
const taka = (poisha: number) => (poisha / 100).toFixed(2);
async function call(method: string, path: string, headers: Record<string, string>, body?: unknown) {
  const res = await fetch(api + path, { method, headers: { 'content-type': 'application/json', ...(method === 'POST' ? { 'idempotency-key': randomUUID() } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  return (await res.json()) as any;
}
const must = (r: any, what: string) => { if (!r.ok) throw new Error(`${what}: ${r.error} ${r.message ?? ''}`); return r.data; };
const items = (d: any) => (Array.isArray(d) ? d : d.items);

// ----- the owner, the first shop, the second -----
let signIn = must(await call('POST', '/auth/sign-in', {}, { login: 'owner@positive.test', password: 'owner-password' }), 'sign-in');
const account = { authorization: `Bearer ${signIn.token}`, 'x-device-type': 'web' };
const first = signIn.shops.find((s: any) => s.code === 'DH01');
let second = signIn.shops.find((s: any) => s.code === 'DH02');
if (!second) {
  // through POST /shops, so that ShopService names the group
  second = must(await call('POST', '/shops', account, { code: 'DH02', name: 'GPOS Test, second shop' }), 'the shop');
  console.log('Made shop DH02');
}
const web = { ...account, 'x-shop-id': second.id };
const serial = 'DH02-D3-0001';
const terminal = items(must(await call('GET', '/terminals', web), 'terminals')).find((t: any) => t.serial === serial)
  ?? must(await call('POST', '/terminals', web, { serial, name: 'Counter', deviceType: 'counter' }), 'the terminal');
const pos = { ...web, 'x-device-type': 'counter', 'x-terminal-serial': serial };
const staff = items(must(await call('GET', '/employees', web), 'employees'));
const roles = must(await call('GET', '/roles', web), 'roles');
for (const [name, pin, role] of [['Manager two', '1111', 'shop_manager'], ['Cashier two', '2222', 'cashier']] as const) {
  if (!staff.some((e: any) => e.name === name)) must(await call('POST', '/employees', web, { name, pin, roleIds: [roles.find((r: any) => r.key === role).id] }), name);
}
const pin = must(await call('POST', '/pin/check', pos, { pin: '1111' }), 'the PIN');
const manager = { ...pos, 'x-employee-token': pin.employeeToken };
const employeeId = pin.employee.id;

// ----- the list: pushed once (a push that changes nothing writes nothing, but it reads 20,000 products) -----
const tied = async () => (await call('GET', '/products?search=Rice%201', web)).data?.items?.length ?? 0;
if (!(await tied())) {
  const id = randomUUID();
  const started = Date.now();
  must(await call('PUT', `/owner/catalogue/pushes/${id}`, account, { targetShopId: second.id, prices: true }), 'the push');
  for (;;) {
    const now = must(await call('GET', `/owner/catalogue/pushes/${id}`, account), 'the push');
    if (now.status !== 'running') { console.log(`Pushed the list into DH02: ${now.status} in ${Math.round((Date.now() - started) / 1000)} s`); break; }
    await new Promise((ok) => setTimeout(ok, 1000));
  }
}
// One product the first shop does not have: a line of it cannot be taken back there.
if (!(await call('GET', '/products?search=Second%20shop%20tea', web)).data.items.length) {
  const category = (await call('POST', '/categories', web, { name: 'Only here' })).data ?? items((await call('GET', '/categories', web)).data).find((c: any) => c.name === 'Only here');
  const unitId = items((await call('GET', '/units', web)).data).find((u: any) => u.symbol === 'pc').id;
  must(await call('POST', '/products', web, { name: 'Second shop tea', categoryId: category.id, unitId, variants: [{ price: 2500, isDefault: true, barcodes: [{ code: '8940110099991' }] }] }), 'the tea');
  console.log('Made "Second shop tea", which DH01 does not have');
}

// ----- the terminal's copy of the catalogue -----
const rows: Record<string, Map<string, any>> = {};
let cursor = '', rev = 0;
for (;;) {
  const { data } = await call('GET', `/catalogue/changes${cursor ? `?cursor=${cursor}` : ''}`, pos);
  for (const [kind, list] of Object.entries(data)) if (Array.isArray(list)) for (const row of list) (rows[kind] ??= new Map()).set(row.id, row);
  cursor = data.cursor; rev = data.rev;
  if (data.done) break;
}
const settings = Object.fromEntries((await call('GET', '/settings', pos)).data.map((s: any) => [s.key, s.value]));
const all = (kind: string) => [...(rows[kind]?.values() ?? [])];
const byCode = (code: string) => { const b = all('barcodes').find((x) => x.code === code && !x.deletedAt); if (!b) throw new Error(`DH02 has no barcode ${code}`); return b.variantId as string; };
const rice = byCode('8940110000014'), lentil = byCode('8940110000045'), oil = byCode('8940110000052'), tea = byCode('8940110099991');

// ----- stock: fifty of each at a cost of DH02's own, when fewer than twenty are left -----
for (const [variantId, unitCost] of [[rice, 600], [lentil, 700], [oil, 800], [tea, 1500]] as const) {
  const level = (await call('GET', `/stock/${variantId}`, web)).data;
  if ((level?.quantity ?? 0) < 20_000) must(await call('PUT', `/stock-documents/${randomUUID()}`, web, { type: 'in', lines: [{ variantId, quantity: 50_000, unitCost }] }), 'stock');
}

// ----- two sales in DH02 -----
let shift = (await call('GET', '/shifts/current', pos)).data;
if (!shift) shift = must(await call('PUT', `/shifts/${randomUUID()}`, manager, { employeeId, openedAt: new Date().toISOString(), openingFloat: 50000 }), 'the shift');
const fy = fiscalYearOf(new Date());
let last = (await call('GET', '/sales/sequences', pos)).data.find((s: any) => s.terminalId === terminal.id && s.fiscalYear === fy)?.last ?? 0;
const cashMethod = all('paymentMethods').find((m) => m.type === 'cash' && !m.deletedAt);
async function sell(lines: { variantId: string; quantity: number }[]) {
  const cart: Cart = { at: new Date().toISOString(), lines: lines.map((l, i) => ({ id: `L${i + 1}`, ...l })) };
  const result = priceCart(cart, buildPriceData(
    { vatItems: all('vatItems'), categories: all('categories'), products: all('products'), variants: all('variants'), barcodes: all('barcodes'), promotions: all('promotions'), promotionItems: all('promotionItems') },
    { regime: settings['tax.regime'], pricesIncludeVat: settings['tax.prices_include_vat'] },
  ));
  const total = result.totals.total;
  const rounding = cashRounding(total, settings['payment.cash_rounding_unit']);
  const tendered = Math.ceil((total + rounding) / 10000) * 10000;
  const sale = must(await call('PUT', `/sales/${randomUUID()}`, manager, {
    shiftId: shift.id, employeeId, offline: false, invoiceNo: formatInvoiceNo(second.code, terminal.code, fy, last + 1), priceRev: rev, cart, result,
    payments: [{ methodId: cashMethod.id, amount: total, rounding, tendered, change: tendered - (total + rounding) }],
  }), 'a sale');
  last = sale.serial;
  return sale;
}
const a = await sell([{ variantId: rice, quantity: 2000 }, { variantId: lentil, quantity: 1000 }, { variantId: tea, quantity: 1000 }]);
const b = await sell([{ variantId: oil, quantity: 3000 }]);
console.log(`SALE_A ${a.invoiceNo}  total ${taka(a.total)}  (2 Rice 1, 1 Lentil 2, 1 Second shop tea)`);
console.log(`SALE_B ${b.invoiceNo}  total ${taka(b.total)}  (3 Oil 3)`);

// ----- goods on their way from DH02 to DH01 -----
const transfer = must(await call('PUT', `/stock-transfers/${randomUUID()}`, web, { toShopId: first.id, lines: [{ variantId: rice, quantity: 5000 }, { variantId: lentil, quantity: 3000 }, { variantId: oil, quantity: 2000 }] }), 'the transfer');
console.log(`TRANSFER ${transfer.number}  ${transfer.id}  value ${taka(transfer.value)}  (5 Rice 1, 3 Lentil 2, 2 Oil 3 to DH01)`);

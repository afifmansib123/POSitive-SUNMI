// A terminal in one file: it syncs, opens a shift, prices and numbers sales itself, and hands
// them to the backend. Run it and read the output next to chapter 5.
//   pnpm sell:demo            (the backend must be running, on a seeded database)
import { buildPriceData, type Cart, cashRounding, priceCart, refundLine } from '@positive/pricing';
import { randomUUID } from 'node:crypto';
import { env } from '../src/config/env.js';
import { fiscalYearOf, formatCreditNoteNo, formatInvoiceNo } from '../src/v1/sales/sale/invoice-number.js';

const api = `http://localhost:${env.PORT}/v1`;
const taka = (poisha: number) => (poisha / 100).toFixed(2);
async function call(method: string, path: string, headers: Record<string, string>, body?: unknown) {
  const res = await fetch(api + path, { method, headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID(), ...headers }, body: body ? JSON.stringify(body) : undefined });
  return (await res.json()) as any;
}

// ----- sign in: the owner's account in the back office, the seeded counter terminal, the cashier's PIN -----
const signIn = await call('POST', '/auth/sign-in', {}, { login: 'owner@positive.test', password: 'owner-password' });
const shop = signIn.data.shops.find((s: any) => s.code === 'DH01');
const web = { authorization: `Bearer ${signIn.data.token}`, 'x-shop-id': shop.id };
const pos = { ...web, 'x-device-type': 'counter', 'x-terminal-serial': 'TEST-D3PRO-0001' };
const pin = await call('POST', '/pin/check', pos, { pin: '2222' });
const cashier = { ...pos, 'x-employee-token': pin.data.employeeToken };
const employeeId = pin.data.employee.id;
console.log(`Signed in at shop ${shop.code} as ${pin.data.employee.name}`);

// ----- something to sell -----
let demo = (await call('GET', '/products?search=Demo%20soap', web)).data.items[0];
if (!demo) {
  const category = (await call('POST', '/categories', web, { name: 'Demo' })).data ?? (await call('GET', '/categories', web)).data.find((c: any) => c.name === 'Demo');
  const unitId = (await call('GET', '/units', web)).data.find((u: any) => u.symbol === 'pc').id;
  demo = (await call('POST', '/products', web, { name: 'Demo soap', categoryId: category.id, unitId, variants: [{ price: 5500, isDefault: true }] })).data;
}
demo = (await call('GET', `/products/${demo.id}`, web)).data;
const variant = demo.variants[0];

// ----- the terminal's local copy of the catalogue -----
const rows: Record<string, Map<string, any>> = {};
let cursor = '', rev = 0;
async function sync() {
  for (;;) {
    const { data } = await call('GET', `/catalogue/changes${cursor ? `?cursor=${cursor}` : ''}`, pos);
    for (const [kind, list] of Object.entries(data)) if (Array.isArray(list)) for (const row of list) (rows[kind] ??= new Map()).set(row.id, row);
    cursor = data.cursor; rev = data.rev;
    if (data.done) break;
  }
}
const settings = Object.fromEntries((await call('GET', '/settings', pos)).data.map((s: any) => [s.key, s.value]));
const all = (kind: string) => [...(rows[kind]?.values() ?? [])];
const price = (cart: Cart) => priceCart(cart, buildPriceData(
  { vatItems: all('vatItems'), categories: all('categories'), products: all('products'), variants: all('variants'), barcodes: all('barcodes'), promotions: all('promotions'), promotionItems: all('promotionItems') },
  { regime: settings['tax.regime'], pricesIncludeVat: settings['tax.prices_include_vat'] },
));
await sync();
console.log(`Synced the catalogue to revision ${rev}`);

// ----- the shift, and where the terminal's invoice numbers stand -----
const terminal = (await call('GET', '/terminals', web)).data.find((t: any) => t.serial === 'TEST-D3PRO-0001');
let shift = (await call('GET', '/shifts/current', pos)).data;
if (!shift) shift = (await call('PUT', `/shifts/${randomUUID()}`, cashier, { employeeId, openedAt: new Date().toISOString(), openingFloat: 50000 })).data;
const fy = fiscalYearOf(new Date());
let serial = (await call('GET', '/sales/sequences', pos)).data.find((s: any) => s.terminalId === terminal.id && s.fiscalYear === fy)?.last ?? 0;
console.log(`Shift ${shift.id.slice(0, 8)} is open with a float of ${taka(shift.openingFloat)}; last invoice serial ${serial}\n`);

// ----- chapter 8: the shelf. Receive a hundred bars at 30.00 if fewer than fifty are left. -----
const stockOf = async () => (await call('GET', '/stock?search=Demo%20soap', web)).data.items.find((i: any) => i.variantId === variant.id);
if ((await stockOf()).quantity < 50_000) {
  await call('PUT', `/stock-documents/${randomUUID()}`, web, { type: 'in', lines: [{ variantId: variant.id, quantity: 100_000, unitCost: 3000 }] });
  console.log('Received 100 bars of Demo soap at 30.00');
}
const shelfBefore = (await stockOf()).quantity;

// ----- selling -----
// Chapter 6: the cash payment is rounded to the coin in use; other methods come from the shop's list.
const cashMethod = () => all('paymentMethods').find((m) => m.type === 'cash');
function cash(amount: number) {
  const rounding = cashRounding(amount, settings['payment.cash_rounding_unit']);
  const tendered = Math.ceil((amount + rounding) / 10000) * 10000;
  return { methodId: cashMethod().id, amount, rounding, tendered, change: tendered - (amount + rounding) };
}

function build(quantity: number, over: { offline?: boolean; at?: string; pay?: (total: number) => object[] } = {}) {
  const cart: Cart = { at: over.at ?? new Date().toISOString(), lines: [{ id: 'L1', variantId: variant.id, quantity }] };
  const result = price(cart);
  const total = result.totals.total;
  return {
    id: randomUUID(),
    body: { shiftId: shift.id, employeeId, offline: over.offline ?? false, invoiceNo: formatInvoiceNo(shop.code, terminal.code, fy, serial + 1), priceRev: rev, cart, result, payments: over.pay ? over.pay(total) : [cash(total)] },
  };
}
async function send(label: string, sale: ReturnType<typeof build>, headers: Record<string, string> = cashier) {
  const r = await call('PUT', `/sales/${sale.id}`, headers, sale.body);
  if (r.ok) {
    if (!r.data.invoiceRepeat) serial = Math.max(serial, r.data.serial);
    console.log(`${label}\n   stored  ${r.data.invoiceNo}  total ${taka(r.data.total)}  VAT ${taka(r.data.vat)}  ${r.data.flagged ? 'FLAGGED: ' + r.data.flags.map((f: any) => f.code).join(', ') : 'not flagged'}`);
  } else {
    console.log(`${label}\n   refused ${r.error} (${r.code}): ${r.message}${r.details?.differences ? '\n           ' + JSON.stringify(r.details.differences) : ''}`);
  }
  return r;
}

const first = build(2000);
await send('1. Two bars of soap, online', first);
await send('2. The same sale sent again', first);

const newPrice = variant.price + 500;
await call('PATCH', `/variants/${variant.id}`, web, { version: variant.version, price: newPrice });
const stale = build(1000);
await send(`3. The price went up to ${taka(newPrice)}; the terminal has not heard yet`, stale);
await send('4. The same thing, but the sale was made offline ten minutes ago', build(1000, { offline: true, at: new Date(Date.now() - 600_000).toISOString() }), pos);
await sync();
await send('5. After a sync, online again', build(1000));

// ----- chapter 6: a card payment typed in from the bank's terminal, mixed with cash -----
if (!all('paymentMethods').some((m) => m.name === 'Demo card' && !m.deletedAt)) {
  await call('POST', '/payment-methods', web, { type: 'card_manual', name: 'Demo card', feeRate: 180 });
  await sync();
}
const card = all('paymentMethods').find((m) => m.name === 'Demo card' && !m.deletedAt);
const mixed = await send('6. Three bars: 100.00 by card, the rest in cash', build(3000, { pay: (total) => [{ methodId: card.id, amount: 10000, approvalCode: 'A1B2C3', last4: '4242' }, cash(total - 10000)] }));
for (const p of mixed.data?.payments ?? []) console.log(`   ${p.methodName.padEnd(10)} ${taka(p.amount).padStart(8)}  fee ${taka(p.expectedFee)}  net ${taka(p.net)}${p.rounding ? `  cash rounding ${taka(p.rounding)}` : ''}`);

// ----- chapter 7: one bar of the very first sale comes back. The manager refunds it. -----
const managerPin = await call('POST', '/pin/check', pos, { pin: '1111' });
const manager = { ...pos, 'x-employee-token': managerPin.data.employeeToken };
const sold = (await call('GET', `/sales/${first.id}`, pos)).data;
const line = sold.lines[0];
if (line.returned < line.quantity) {
  const amounts = refundLine(line, line.returned, 1000, sold.pricesIncludeVat);
  const creditSerial = (await call('GET', '/refunds/sequences', pos)).data.find((s: any) => s.terminalId === terminal.id && s.fiscalYear === fy)?.last ?? 0;
  const back = cash(amounts.total);
  const refund = await call('PUT', `/refunds/${randomUUID()}`, manager, {
    saleId: sold.id, shiftId: shift.id, employeeId: managerPin.data.employee.id, refundedAt: new Date().toISOString(), reason: 'Wrong scent',
    creditNoteNo: formatCreditNoteNo(shop.code, terminal.code, fy, creditSerial + 1),
    lines: [{ lineId: line.lineId, quantity: 1000, amounts }],
    totals: { amount: amounts.amount, base: amounts.base, sd: amounts.sd, vat: amounts.vat, total: amounts.total },
    payments: [{ methodId: back.methodId, amount: back.amount, rounding: back.rounding }],
  });
  console.log(`7. One bar of ${sold.invoiceNo} comes back\n   ${refund.ok ? `credit note ${refund.data.creditNoteNo}  ${taka(refund.data.total)} back in cash, VAT ${taka(refund.data.vat)}` : `refused ${refund.error}`}`);
}

const summary = (await call('GET', `/shifts/${shift.id}`, pos)).data;
console.log(`\nShift so far: ${summary.sales} sales, ${taka(summary.total)} sold, ${summary.refunds} refunds, ${taka(summary.refundTotal)} back, ${taka(summary.expectedCash)} expected in the drawer`);
const sequence = (await call('GET', '/sales/sequences', pos)).data.find((s: any) => s.terminalId === terminal.id && s.fiscalYear === fy);
for (const m of summary.byMethod) console.log(`   ${m.name.padEnd(10)} ${String(m.payments).padStart(2)} payments  gross ${taka(m.gross)}  fee ${taka(m.fee)}  net ${taka(m.net)}`);
const shelf = await stockOf();
console.log(`Demo soap on the shelf: ${shelfBefore / 1000} before, ${shelf.quantity / 1000} now, worth ${taka(shelf.value)} at an average cost of ${taka(shelf.avgCost)}`);
console.log(`Invoice numbers of ${terminal.code}: 1 to ${sequence.last}, gaps ${JSON.stringify(sequence.gaps)}, repeats ${JSON.stringify(sequence.repeats)}`);
console.log(`Flagged and waiting for the manager: ${(await call('GET', '/sales?flagged=open', web)).data.total}`);

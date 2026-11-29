import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { buildPriceData, type Cart, type CartLine, cashRounding, priceCart } from '@positive/pricing';
import { Aedes } from 'aedes';
import mqtt from 'mqtt';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:net';
import pg from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';
import { fiscalYearOf, formatInvoiceNo } from '../src/v1/sales/sale/invoice-number.js';

let app: INestApplication;
let broker: Server;
let db: pg.Pool;
const pushed: any[] = [];

type Caller = { token?: string; shopId?: string; device?: 'counter' | 'handheld' | 'web'; serial?: string; employeeToken?: string };
function call(method: 'get' | 'post' | 'patch' | 'put' | 'delete', path: string, who: Caller = {}, body?: unknown) {
  const r = request(app.getHttpServer())[method](`/v1${path}`);
  if (who.token) r.set('Authorization', `Bearer ${who.token}`);
  if (who.shopId) r.set('X-Shop-Id', who.shopId);
  if (who.device) r.set('X-Device-Type', who.device);
  if (who.serial) r.set('X-Terminal-Serial', who.serial);
  if (who.employeeToken) r.set('X-Employee-Token', who.employeeToken);
  if (method === 'post') r.set('Idempotency-Key', randomUUID());
  return body === undefined ? r : r.send(body as object);
}

// ----- the terminal of chapter 5, which now knows the shop's payment methods -----
const KINDS = ['vatItems', 'units', 'categories', 'products', 'variants', 'barcodes', 'promotions', 'promotionItems', 'paymentMethods'] as const;
type Payment = Record<string, any>;
class Terminal {
  rows: Record<string, Map<string, any>> = Object.fromEntries(KINDS.map((k) => [k, new Map()]));
  settings: Record<string, any> = {};
  cursor?: string;
  rev = 0;
  serial = 0;
  shiftId = randomUUID();
  employee = { id: '', token: '' };
  constructor(public who: Caller, public shopCode: string, public code: string) {}

  get me(): Caller { return { ...this.who, employeeToken: this.employee.token }; }
  method(name: string) { return [...this.rows.paymentMethods!.values()].find((m) => m.name === name && !m.deletedAt); }

  async sync() {
    for (;;) {
      const r = await call('get', `/catalogue/changes${this.cursor ? `?cursor=${this.cursor}` : ''}`, this.who);
      for (const k of KINDS) for (const row of r.body.data[k]) this.rows[k]!.set(row.id, row);
      this.cursor = r.body.data.cursor;
      this.rev = r.body.data.rev;
      if (r.body.data.done) break;
    }
    for (const s of (await call('get', '/settings', this.who)).body.data) this.settings[s.key] = s.value;
  }

  // A cash payment the way the payment screen builds it: round to the coin in use, take notes, give change.
  cash(amount: number): Payment {
    const rounding = cashRounding(amount, this.settings['payment.cash_rounding_unit']);
    const tendered = Math.ceil((amount + rounding) / 10000) * 10000;
    return { methodId: this.method('Cash').id, amount, rounding, tendered, change: tendered - (amount + rounding) };
  }

  // A sale of `lines`. `pay` turns the total into payments; by default all of it in cash.
  sale(lines: Omit<CartLine, 'id'>[], pay: (total: number) => Payment[] = (total) => [this.cash(total)], over: Record<string, any> = {}) {
    const at: string = over.at ?? new Date().toISOString();
    const cart: Cart = { at, lines: lines.map((l, i) => ({ id: `L${i + 1}`, ...l })) };
    const all = (k: string) => [...this.rows[k]!.values()];
    const result = priceCart(cart, buildPriceData(
      { vatItems: all('vatItems'), categories: all('categories'), products: all('products'), variants: all('variants'), barcodes: all('barcodes'), promotions: all('promotions'), promotionItems: all('promotionItems') },
      { regime: this.settings['tax.regime'], pricesIncludeVat: this.settings['tax.prices_include_vat'] },
    ));
    const { at: _, id, ...rest } = over;
    return {
      id: (id as string) ?? randomUUID(), total: result.totals.total,
      body: {
        shiftId: this.shiftId, employeeId: this.employee.id, offline: false, priceRev: this.rev, cart, result,
        invoiceNo: formatInvoiceNo(this.shopCode, this.code, fiscalYearOf(new Date(at)), this.serial + 1),
        payments: result.totals.total ? pay(result.totals.total) : [], ...rest,
      } as Record<string, any>,
    };
  }

  async submit(s: { id: string; body: Record<string, any> }) {
    const r = await call('put', `/sales/${s.id}`, s.body.offline ? this.who : this.me, s.body);
    if (r.status === 200) this.serial = Math.max(this.serial, r.body.data.serial);
    return r;
  }
  sell(lines: Omit<CartLine, 'id'>[], pay?: (total: number) => Payment[], over?: Record<string, any>) { return this.submit(this.sale(lines, pay, over)); }
}

beforeAll(async () => {
  const aedes = await Aedes.createBroker();
  broker = createServer(aedes.handle).listen(1884);
  const sub = mqtt.connect('mqtt://localhost:1884');
  sub.subscribe('shop/#');
  sub.on('message', (topic, msg) => pushed.push({ topic, ...JSON.parse(msg.toString()) }));
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = setupApp(mod.createNestApplication());
  await app.init();
  db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
});

afterAll(async () => {
  await call('post', '/payments/test-provider', owner, { down: false, feeRate: 150 });
  await app.close();
  await db.end();
  broker.close();
});

const owner: Caller = { device: 'web' };
const other: Caller = { device: 'web' };
let till: Terminal;
let cashierWeb: Caller;
let soap: string, tea: string; // variant ids: soap 41.37, tea 250.00
const today = () => new Date(Date.now() + 6 * 3_600_000).toISOString().slice(0, 10); // the calendar day in Dhaka
// "Ten minutes ago", for sales made offline - but never before today began in Dhaka. The
// reconciliation tests count today's payments, and for the first ten minutes after midnight
// in Dhaka "ten minutes ago" was yesterday.
const earlierToday = () => new Date(Math.max(Date.now() - 600_000, new Date(`${today()}T00:00:00+06:00`).getTime() + 1000)).toISOString();
const setting = async (key: string, value: unknown) => {
  const version = (await call('get', '/settings', owner)).body.data.find((s: any) => s.key === key).version;
  expect((await call('put', `/settings/${key}`, owner, { value, version })).status).toBe(200);
  await till.sync();
};
const methods = async () => (await call('get', '/payment-methods', owner)).body.data as any[];
const addMethod = async (body: object) => call('post', '/payment-methods', owner, body);
const shift = async () => (await call('get', `/shifts/${till.shiftId}`, owner)).body.data;

describe('setup', () => {
  it('a new shop can take cash and nothing else', async () => {
    owner.token = (await call('post', '/auth/sign-up', {}, { name: 'Pay Owner', email: 'pay-owner@e2e.test', password: 'password-1' })).body.data.token;
    owner.shopId = (await call('post', '/shops', owner, { code: 'PAY1', name: 'Payments Shop' })).body.data.id;
    other.token = (await call('post', '/auth/sign-up', {}, { name: 'Other', email: 'pay-other@e2e.test', password: 'password-1' })).body.data.token;
    other.shopId = (await call('post', '/shops', other, { code: 'PAY2', name: 'Other Shop' })).body.data.id;
    expect((await methods()).map((m) => [m.name, m.nameBn, m.type, m.feeRate, m.isSystem, m.enabled])).toEqual([['Cash', 'নগদ', 'cash', 0, true, true]]);

    const t1 = (await call('post', '/terminals', owner, { serial: 'PAY-D3-0001', name: 'Counter', deviceType: 'counter' })).body.data;
    till = new Terminal({ token: owner.token, shopId: owner.shopId, device: 'counter', serial: 'PAY-D3-0001' }, 'PAY1', t1.code);
    const roles = (await call('get', '/roles', owner)).body.data;
    const cashier = (await call('post', '/employees', owner, { name: 'Cashier', pin: '2222', roleIds: [roles.find((r: any) => r.key === 'cashier').id], login: { email: 'pay-cashier@e2e.test', password: 'password-2' } })).body.data;
    till.employee = { id: cashier.id, token: (await call('post', '/pin/check', till.who, { pin: '2222' })).body.data.employeeToken };
    cashierWeb = { device: 'web', shopId: owner.shopId, token: (await call('post', '/auth/sign-in', {}, { login: 'pay-cashier@e2e.test', password: 'password-2' })).body.data.token };

    const category = (await call('post', '/categories', owner, { name: 'Things' })).body.data;
    const pc = (await call('get', '/units', owner)).body.data.find((u: any) => u.symbol === 'pc').id;
    const make = async (name: string, price: number) => (await call('post', '/products', owner, { name, categoryId: category.id, unitId: pc, variants: [{ price, isDefault: true }] })).body.data.variants[0].id;
    soap = await make('Soap', 4137);
    tea = await make('Tea', 25000);
    // Since chapter 8 a sale deducts stock, and an offline sale of something not in stock is flagged.
    // These tests are about other things, so the shop receives plenty of everything first.
    expect((await call('put', `/stock-documents/${randomUUID()}`, owner, { type: 'in', lines: [soap, tea].map((variantId) => ({ variantId, quantity: 100_000_000, unitCost: 1000 })) })).status).toBe(200);
    await till.sync();
    expect(till.method('Cash').type).toBe('cash'); // the terminal got the method through the feed
    await call('put', `/shifts/${till.shiftId}`, till.me, { employeeId: till.employee.id, openedAt: new Date().toISOString(), openingFloat: 0 });
  });
});

describe('payment methods', () => {
  it('are added with the fee from the contract: no default, and zero is a fee', async () => {
    expect((await addMethod({ type: 'record', name: 'bKash (printed QR)' })).body.error).toBe('VALIDATION'); // no fee rate
    const bkash = await addMethod({ type: 'record', name: 'bKash (printed QR)', nameBn: 'বিকাশ', feeRate: 0, requiresReference: true });
    expect(bkash.status).toBe(201);
    expect(bkash.body.data).toMatchObject({ type: 'record', feeRate: 0, requiresReference: true, enabled: true, sortOrder: 2, isSystem: false });
    expect((await addMethod({ type: 'card_manual', name: 'City Bank card', feeRate: 180 })).body.data.sortOrder).toBe(3);
    expect((await addMethod({ type: 'qr_dynamic', name: 'Bangla QR', feeRate: 150, feeReturnedOnRefund: true })).status).toBe(201);
    expect((await addMethod({ type: 'record', name: 'Bank transfer', feeRate: 0 })).status).toBe(201);

    expect((await addMethod({ type: 'record', name: 'BKASH (PRINTED QR)', feeRate: 0 })).body.error).toBe('PAYMENT_METHOD_NAME_TAKEN');
    expect((await addMethod({ type: 'cash', name: 'More cash', feeRate: 0 })).body.error).toBe('VALIDATION'); // one cash method per shop
    expect((await addMethod({ type: 'cheque', name: 'Cheque', feeRate: 0 })).body.error).toBe('VALIDATION');
    expect((await addMethod({ type: 'record', name: 'Odd', feeRate: 12.5 })).body.error).toBe('VALIDATION');
    expect((await call('post', '/payment-methods', cashierWeb, { type: 'record', name: 'Mine', feeRate: 0 })).body.error).toBe('NO_PERMISSION');
    expect((await call('get', '/payment-methods', till.who)).body.data).toHaveLength(5); // everyone in the shop may read them
    expect((await call('get', '/payment-methods', other)).body.data).toHaveLength(1);
    await till.sync();
  });

  it('cash can be renamed and moved, and nothing else', async () => {
    const cash = (await methods()).find((m) => m.type === 'cash');
    const patch = (body: object, id = cash.id) => call('patch', `/payment-methods/${id}`, owner, body);
    expect((await patch({ version: 1, enabled: false })).body.error).toBe('PAYMENT_METHOD_SYSTEM');
    expect((await patch({ version: 1, feeRate: 100 })).body.error).toBe('PAYMENT_METHOD_SYSTEM');
    expect((await call('delete', `/payment-methods/${cash.id}`, owner)).body.error).toBe('PAYMENT_METHOD_SYSTEM');
    expect((await patch({ version: 1, nameBn: 'ক্যাশ', sortOrder: 9 })).body.data).toMatchObject({ nameBn: 'ক্যাশ', sortOrder: 9, version: 2 });
    expect((await patch({ version: 1, sortOrder: 1 })).body.error).toBe('VERSION_CONFLICT');
    expect((await patch({ version: 2, sortOrder: 1 })).status).toBe(200);
    expect((await patch({ version: 1, type: 'cash', name: 'Bank transfer' }, (await methods()).find((m) => m.name === 'City Bank card').id)).body.error).toBe('PAYMENT_METHOD_NAME_TAKEN');
    expect((await patch({ version: 1, feeRate: 0 }, randomUUID())).body.error).toBe('NOT_FOUND');
  });
});

describe('cash rounding', () => {
  it('rounds what is handed over, never the sale', async () => {
    // one soap is 41.37. The shop works in whole taka, so the customer pays 41.00.
    const s = till.sale([{ variantId: soap, quantity: 1000 }]);
    expect(s.body.payments).toEqual([{ methodId: till.method('Cash').id, amount: 4137, rounding: -37, tendered: 10000, change: 5900 }]);
    const r = await till.submit(s);
    expect(r.status).toBe(200);
    expect(r.body.data.total).toBe(4137); // the invoice says 41.37
    expect(r.body.data.payments).toMatchObject([{ method: 'cash', methodName: 'Cash', amount: 4137, rounding: -37, tendered: 10000, change: 5900, expectedFee: 0, net: 4137 }]);
    // three soaps are 124.11 -> 124.00; two are 82.74 -> 83.00
    expect((await till.sell([{ variantId: soap, quantity: 2000 }])).body.data.payments[0]).toMatchObject({ amount: 8274, rounding: 26 });
    const sh = await shift();
    expect([sh.total, sh.cashSales, sh.expectedCash]).toEqual([4137 + 8274, 4100 + 8300, 4100 + 8300]); // the drawer holds what was handed over
    expect(sh.byMethod).toMatchObject([{ method: 'cash', payments: 2, gross: 12411, rounding: -11, fee: 0, net: 12411 }]);
  });

  it('is checked: the exact amount, or any other rounding, is refused', async () => {
    const exact = (total: number) => [{ methodId: till.method('Cash').id, amount: total, rounding: 0, tendered: total, change: 0 }];
    const r = await till.sell([{ variantId: soap, quantity: 1000 }], exact);
    expect([r.status, r.body.error]).toEqual([422, 'SALE_PAYMENT_MISMATCH']);
    expect(r.body.details).toMatchObject({ payment: 1, amount: 4137, rounding: -37, roundingUnit: 100 });
    const generous = (total: number) => [{ methodId: till.method('Cash').id, amount: total, rounding: -137, tendered: 4000, change: 0 }];
    expect((await till.sell([{ variantId: soap, quantity: 1000 }], generous)).body.error).toBe('SALE_PAYMENT_MISMATCH');
    const noChange = (total: number) => [{ ...till.cash(total), change: 0 }];
    expect((await till.sell([{ variantId: soap, quantity: 1000 }], noChange)).body.error).toBe('SALE_PAYMENT_MISMATCH');
    expect((await till.sell([{ variantId: soap, quantity: 1000 }], (t) => [{ methodId: till.method('Cash').id, amount: t }])).body.error).toBe('SALE_PAYMENT_MISMATCH'); // no tendered, no change
  });

  it('follows the shop setting: 5 taka, or none at all', async () => {
    await setting('payment.cash_rounding_unit', 500);
    expect((await till.sell([{ variantId: soap, quantity: 1000 }])).body.data.payments[0]).toMatchObject({ amount: 4137, rounding: -137, tendered: 10000, change: 6000 });
    await setting('payment.cash_rounding_unit', 1);
    expect((await till.sell([{ variantId: soap, quantity: 1000 }])).body.data.payments[0]).toMatchObject({ amount: 4137, rounding: 0, change: 5863 });
    expect((await call('put', '/settings/payment.cash_rounding_unit', owner, { value: 30, version: 2 })).body.error).toBe('VALIDATION');
    await setting('payment.cash_rounding_unit', 100);
  });
});

describe('payments the cashier records', () => {
  it('a printed-QR payment needs its reference; a card its approval code and last four digits', async () => {
    const bkash = till.method('bKash (printed QR)').id, card = till.method('City Bank card').id, transfer = till.method('Bank transfer').id;
    const lines = [{ variantId: tea, quantity: 1000 }];
    const missing = await till.sell(lines, (t) => [{ methodId: bkash, amount: t }]);
    expect([missing.status, missing.body.error, missing.body.details]).toEqual([422, 'PAYMENT_DETAILS_MISSING', { payment: 1, method: 'bKash (printed QR)', missing: 'reference' }]);
    const paid = await till.sell(lines, (t) => [{ methodId: bkash, amount: t, reference: 'TXN8841' }]);
    expect(paid.body.data.payments).toMatchObject([{ method: 'record', methodName: 'bKash (printed QR)', amount: 25000, rounding: 0, tendered: null, reference: 'TXN8841', feeRate: 0, expectedFee: 0, net: 25000 }]);
    // "Bank transfer" was set up without a required reference
    expect((await till.sell(lines, (t) => [{ methodId: transfer, amount: t }])).status).toBe(200);

    expect((await till.sell(lines, (t) => [{ methodId: card, amount: t, approvalCode: 'A1B2C3' }])).body.error).toBe('PAYMENT_DETAILS_MISSING');
    expect((await till.sell(lines, (t) => [{ methodId: card, amount: t, approvalCode: 'A1B2C3', last4: '12345' }])).body.error).toBe('VALIDATION');
    const byCard = await till.sell(lines, (t) => [{ methodId: card, amount: t, approvalCode: 'A1B2C3', last4: '4242' }]);
    // 1.8% of 250.00 is 4.50: gross 250.00, fee 4.50, net 245.50
    expect(byCard.body.data.payments).toMatchObject([{ method: 'card_manual', approvalCode: 'A1B2C3', last4: '4242', feeRate: 180, expectedFee: 450, net: 24550, actualFee: null }]);
    // only cash is rounded, tendered and given change
    expect((await till.sell([{ variantId: soap, quantity: 1000 }], (t) => [{ methodId: card, amount: t, approvalCode: 'A1', last4: '4242', rounding: -37 }])).body.error).toBe('SALE_PAYMENT_MISMATCH');
    expect((await till.sell(lines, (t) => [{ methodId: card, amount: t, approvalCode: 'A1', last4: '4242', tendered: t, change: 0 }])).body.error).toBe('SALE_PAYMENT_MISMATCH');
  });

  it('several methods settle one sale; only the cash part is rounded', async () => {
    const bkash = till.method('bKash (printed QR)').id, card = till.method('City Bank card').id;
    // tea and soap: 291.37. 100.00 by card, 150.00 by bKash, the remaining 41.37 in cash -> 41.00
    const mixed = (total: number) => [
      { methodId: card, amount: 10000, approvalCode: 'M1X3D', last4: '0007' },
      { methodId: bkash, amount: 15000, reference: 'TXN8842' },
      till.cash(total - 25000),
    ];
    const r = await till.sell([{ variantId: tea, quantity: 1000 }, { variantId: soap, quantity: 1000 }], mixed);
    expect(r.status).toBe(200);
    expect(r.body.data.total).toBe(29137);
    expect(r.body.data.payments.map((p: any) => [p.method, p.amount, p.rounding, p.expectedFee, p.net])).toEqual([
      ['card_manual', 10000, 0, 180, 9820], ['record', 15000, 0, 0, 15000], ['cash', 4137, -37, 0, 4137],
    ]);
    // the parts must add up to the total, to the poisha
    const short = await till.sell([{ variantId: tea, quantity: 1000 }], () => [{ methodId: bkash, amount: 15000, reference: 'X1' }, till.cash(9000)]);
    expect([short.body.error, short.body.details]).toEqual(['SALE_PAYMENT_MISMATCH', { total: 25000, paid: 24000 }]);
    expect((await till.sell([{ variantId: tea, quantity: 1000 }], () => [{ methodId: bkash, amount: 25000, reference: 'X1' }, { methodId: card, amount: 0, approvalCode: 'A', last4: '0000' }])).body.error).toBe('VALIDATION');
  });

  it('a method that is off, deleted or another shop\'s takes no payment', async () => {
    const transfer = (await methods()).find((m) => m.name === 'Bank transfer');
    const pay = (t: number) => [{ methodId: transfer.id, amount: t }];
    await call('patch', `/payment-methods/${transfer.id}`, owner, { version: 1, enabled: false });
    const off = await till.sell([{ variantId: tea, quantity: 1000 }], pay);
    expect([off.status, off.body.error, off.body.details]).toEqual([422, 'PAYMENT_METHOD_INVALID', { payment: 1, method: 'Bank transfer' }]);
    expect((await call('delete', `/payment-methods/${transfer.id}`, owner)).body.data.deleted).toBe(true);
    expect((await till.sell([{ variantId: tea, quantity: 1000 }], pay)).body.error).toBe('PAYMENT_METHOD_INVALID');
    const theirs = (await call('get', '/payment-methods', other)).body.data[0].id;
    expect((await till.sell([{ variantId: tea, quantity: 1000 }], (t) => [{ methodId: theirs, amount: t, tendered: t, change: 0 }])).body.error).toBe('PAYMENT_METHOD_INVALID');
    await till.sync();
    expect(till.method('Bank transfer')).toBeUndefined(); // the terminal was told it is gone
    expect((await methods()).length).toBe(4);
  });

  it('a payment keeps the fee rate of its moment', async () => {
    const card = (await methods()).find((m) => m.name === 'City Bank card');
    await call('patch', `/payment-methods/${card.id}`, owner, { version: 1, feeRate: 250 });
    const after = await till.sell([{ variantId: tea, quantity: 1000 }], (t) => [{ methodId: card.id, amount: t, approvalCode: 'N3W', last4: '4242' }]);
    expect(after.body.data.payments[0]).toMatchObject({ feeRate: 250, expectedFee: 625, net: 24375 });
    const earlier = (await db.query("select fee_rate, expected_fee from sale_payments where approval_code = 'A1B2C3'")).rows[0];
    expect([earlier.fee_rate, Number(earlier.expected_fee)]).toEqual([180, 450]);
    await call('patch', `/payment-methods/${card.id}`, owner, { version: 2, feeRate: 180 });
  });

  it('the shift shows gross, fee and net per method', async () => {
    const sh = await shift();
    const row = (name: string) => { const m = sh.byMethod.find((x: any) => x.name === name); return [m.payments, m.gross, m.fee, m.net]; };
    expect(row('City Bank card')).toEqual([3, 60000, 180 + 450 + 625, 60000 - 1255]);
    expect(row('bKash (printed QR)')).toEqual([2, 40000, 0, 40000]);
    expect(row('Bank transfer')).toEqual([1, 25000, 0, 25000]); // deleted since, still in the books under its name
    expect(sh.byMethod.map((m: any) => m.method)).toEqual(['card_manual', 'cash', 'record', 'record']);
  });

  it('made offline they are stored; a method the shop no longer has is flagged', async () => {
    const at = () => earlierToday();
    const bkash = till.method('bKash (printed QR)').id;
    const ok = await till.sell([{ variantId: tea, quantity: 1000 }], (t) => [{ methodId: bkash, amount: 20000, reference: 'TXN8850' }, till.cash(t - 20000)], { offline: true, at: at() });
    expect(ok.body.data).toMatchObject({ offline: true, flagged: false });

    const gone = await till.sell([{ variantId: tea, quantity: 1000 }], (t) => [{ methodId: randomUUID(), amount: t }], { offline: true, at: at() });
    expect(gone.status).toBe(200);
    expect(gone.body.data.flags).toMatchObject([{ code: 'payment_method_invalid' }]);
    expect(gone.body.data.payments).toMatchObject([{ method: 'unknown', methodName: '(unknown method)', methodId: null, amount: 25000 }]);

    const noRef = await till.sell([{ variantId: tea, quantity: 1000 }], (t) => [{ methodId: bkash, amount: t }], { offline: true, at: at() });
    expect(noRef.body.data.flags.map((f: any) => f.code)).toEqual(['payment_details_missing']);
    const unrounded = await till.sell([{ variantId: soap, quantity: 1000 }], (t) => [{ methodId: till.method('Cash').id, amount: t, rounding: 0, tendered: t, change: 0 }], { offline: true, at: at() });
    expect(unrounded.body.data.flags.map((f: any) => f.code)).toEqual(['payment_mismatch']);
  });
});

describe('a payment collected by the provider (dynamic QR)', () => {
  const lines = () => [{ variantId: tea, quantity: 2000 }]; // 500.00
  let qr: string;
  const ask = (id: string, saleId: string, amount = 50000, methodId = qr) => call('put', `/payments/${id}`, till.me, { methodId, saleId, amount, employeeId: till.employee.id });
  const withQr = (paymentId: string) => (t: number) => [{ methodId: qr, amount: t, providerPaymentId: paymentId }];

  it('the terminal asks for a code; asking again gives the same one', async () => {
    qr = till.method('Bangla QR').id;
    const id = randomUUID(), saleId = randomUUID();
    const r = await ask(id, saleId);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ id, saleId, amount: 50000, status: 'pending', attachedAt: null });
    expect(r.body.data.display).toBe(`TESTQR|${r.body.data.providerRef}|500.00|BDT`);
    expect((await ask(id, saleId)).body.data.providerRef).toBe(r.body.data.providerRef);
    expect((await call('get', `/payments/${id}`, till.who)).body.data.status).toBe('pending');
    expect((await call('get', `/payments/${id}`, other)).body.error).toBe('NOT_FOUND');

    // not paid yet: it settles nothing
    const early = await till.sell(lines(), withQr(id), { id: saleId });
    expect([early.status, early.body.error, early.body.details]).toEqual([409, 'PAYMENT_NOT_PAID', { status: 'pending' }]);

    // the customer pays. The terminal hears of it without asking.
    const before = pushed.length;
    expect((await call('post', `/payments/${id}/test-pay`, owner)).body.data.status).toBe('paid');
    await new Promise((ok) => setTimeout(ok, 100));
    expect(pushed.slice(before).find((p) => p.action === 'payment.updated')?.payload).toEqual({ id, saleId, status: 'paid' });

    const sale = till.sale(lines(), withQr(id), { id: saleId });
    const done = await till.submit(sale);
    expect(done.status).toBe(200);
    expect(done.body.data.payments).toMatchObject([{ method: 'qr_dynamic', methodName: 'Bangla QR', amount: 50000, providerPaymentId: id, feeRate: 150, expectedFee: 750, net: 49250 }]);
    expect((await call('get', `/payments/${id}`, owner)).body.data.attachedAt).not.toBe(null);
    // the same sale sent again is still the same sale
    expect((await till.submit(sale)).status).toBe(200);
  });

  it('a payment settles only the sale it was made for, once, for its amount', async () => {
    const id = randomUUID(), saleId = randomUUID();
    await ask(id, saleId);
    await call('post', `/payments/${id}/test-pay`, owner);
    // another sale tries to use it
    expect((await till.sell(lines(), withQr(id))).body.error).toBe('PAYMENT_NOT_PAID');
    // its own sale, but for another amount, or under another method
    expect((await till.sell([{ variantId: tea, quantity: 1000 }], withQr(id), { id: saleId })).body.error).toBe('PAYMENT_NOT_PAID');
    expect((await till.sell(lines(), (t) => [{ methodId: qr, amount: t }], { id: saleId })).body.error).toBe('PAYMENT_NOT_PAID'); // no payment named at all
    expect((await till.sell(lines(), withQr(randomUUID()), { id: saleId })).body.error).toBe('PAYMENT_NOT_PAID');
    // two requests for the right sale at once: both answers are the one stored sale
    const sale = till.sale(lines(), withQr(id), { id: saleId });
    const both = await Promise.all([call('put', `/sales/${sale.id}`, till.me, sale.body), call('put', `/sales/${sale.id}`, till.me, sale.body)]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    till.serial += 1;
    expect((await db.query('select count(*) from sale_payments where provider_payment_id = $1', [id])).rows[0].count).toBe('1');
  });

  it('cancel asks the provider first, so nobody pays twice', async () => {
    const id = randomUUID();
    await ask(id, randomUUID());
    expect((await call('post', `/payments/${id}/cancel`, till.me)).body.data.status).toBe('cancelled');
    expect((await call('post', `/payments/${id}/test-pay`, owner)).body.data.status).toBe('cancelled'); // too late to pay
    expect((await call('post', `/payments/${id}/cancel`, till.me)).body.data.status).toBe('cancelled');

    // the customer pays while the cashier's finger is on "cancel"
    const paid = randomUUID(), saleId = randomUUID();
    await ask(paid, saleId);
    await call('post', `/payments/${paid}/test-pay`, owner);
    const late = await call('post', `/payments/${paid}/cancel`, till.me);
    expect([late.status, late.body.error]).toEqual([409, 'PAYMENT_ALREADY_PAID']);
    expect((await till.sell(lines(), withQr(paid), { id: saleId })).status).toBe(200); // so the sale is completed instead
  });

  it('needs the provider and a connection', async () => {
    await call('post', '/payments/test-provider', owner, { down: true });
    const r = await ask(randomUUID(), randomUUID());
    expect([r.status, r.body.error]).toEqual([503, 'PAYMENT_PROVIDER_UNAVAILABLE']);
    await call('post', '/payments/test-provider', owner, { down: false });

    expect((await ask(randomUUID(), randomUUID(), 50000, till.method('Cash').id)).body.error).toBe('PAYMENT_METHOD_INVALID'); // cash is not collected by a provider
    expect((await call('put', `/payments/${randomUUID()}`, till.who, { methodId: qr, saleId: randomUUID(), amount: 100, employeeId: till.employee.id })).body.error).toBe('NO_PERMISSION');
    expect((await call('put', `/payments/${randomUUID()}`, owner, { methodId: qr, saleId: randomUUID(), amount: 100, employeeId: till.employee.id })).body.error).toBe('TERMINAL_NOT_BOUND');
    expect((await ask(randomUUID(), randomUUID(), 0)).body.error).toBe('VALIDATION');
    // an offline sale cannot have been paid through the provider
    const offline = await till.sell(lines(), (t) => [{ methodId: qr, amount: t }], { offline: true, at: earlierToday() });
    expect(offline.body.data.flags.map((f: any) => f.code)).toEqual(['payment_needs_connection']);
  });
});

describe('reconciliation', () => {
  const run = (body: object, who = owner) => call('post', '/reconciliations', who, { day: today(), ...body });

  it('compares the day\'s payments of a method with the provider\'s statement', async () => {
    const bkash = (await methods()).find((m) => m.name === 'bKash (printed QR)');
    // ours today: TXN8850 200.00 and one with no reference at all (both offline, sold ten minutes ago),
    // then TXN8841 250.00 and TXN8842 150.00, and the two made now
    await till.sell([{ variantId: tea, quantity: 1000 }], (t) => [{ methodId: bkash.id, amount: t, reference: 'TXN8860' }]);
    await till.sell([{ variantId: tea, quantity: 1000 }], (t) => [{ methodId: bkash.id, amount: t, reference: 'txn8870' }]);
    const csv = [
      'Date,Reference,Amount,Fee',
      `${today()},TXN8841,250.00,3.75`, // matches; the provider charged 1.5% where the contract said 0
      `${today()},TXN8842,150.00,0`, // matches exactly
      `${today()},TXN8850,180.00,0`, // we recorded 200.00
      `${today()},TXN8870,250.00,0`, // typed in small letters at the till: still the same reference
      `${today()},TXN9999,75.00,0`, // nobody recorded this one
    ].join('\n');
    const r = await run({ methodId: bkash.id, csv });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ methodName: 'bKash (printed QR)', day: today(), source: 'file', posPayments: 6, providerRecords: 5, matched: 3, posGross: 135000, providerGross: 90500, expectedFee: 0, actualFee: 375 });
    const d = r.body.data.differences;
    expect(d.map((x: any) => [x.type, x.reference, x.pos ?? null, x.provider ?? null])).toEqual([
      ['amount_differs', 'TXN8850', 20000, 18000],
      ['not_at_provider', '', 25000, null], // the offline payment that was flagged for its missing reference
      ['fee_differs', 'TXN8841', 0, 375],
      ['not_at_provider', 'TXN8860', 25000, null],
      ['not_at_pos', 'TXN9999', null, 7500],
    ]);
    expect(d[2].invoiceNo).toMatch(/^PAY1-/);

    // the provider's fee replaced the expected one on the payment, and the shift shows it
    const settled = (await db.query("select actual_fee, net, settled_at from sale_payments where reference = 'TXN8841'")).rows[0];
    expect([Number(settled.actual_fee), Number(settled.net), settled.settled_at !== null]).toEqual([375, 24625, true]);
    expect((await db.query("select settled_at from sale_payments where reference = 'TXN8850'")).rows[0].settled_at).toBe(null);
    const m = (await shift()).byMethod.find((x: any) => x.name === 'bKash (printed QR)');
    expect([m.gross, m.fee, m.net]).toEqual([135000, 375, 134625]);
  });

  it('done again for the same day it replaces the first comparison', async () => {
    const bkash = (await methods()).find((m) => m.name === 'bKash (printed QR)');
    const csv = 'reference,amount,fee\nTXN8841,250.00,0\nTXN8842,150.00,0\nTXN8850,200.00,0\nTXN8860,250.00,0\nTXN8870,250.00,0\nTXN8870,250.00,0';
    const r = await run({ methodId: bkash.id, csv });
    expect(r.body.data).toMatchObject({ matched: 4, actualFee: 0 });
    expect(r.body.data.differences).toEqual([
      { type: 'not_at_provider', reference: '', invoiceNo: expect.stringMatching(/^PAY1-/), pos: 25000 },
      { type: 'duplicate', reference: 'TXN8870', invoiceNo: expect.stringMatching(/^PAY1-/), pos: 1, provider: 2 },
    ]);
    expect(Number((await db.query("select actual_fee from sale_payments where reference = 'TXN8841'")).rows[0].actual_fee)).toBe(0);
    expect((await db.query("select settled_at from sale_payments where reference = 'txn8870'")).rows[0].settled_at).toBe(null);
    const list = (await call('get', `/reconciliations?day=${today()}`, owner)).body.data;
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(r.body.data.id);
  });

  it('for a provider method the records come through the adapter', async () => {
    const qr = (await methods()).find((m) => m.name === 'Bangla QR');
    // the provider's real fee turns out to be 2%, not the 1.5% of the contract; and one customer paid a code for a sale that was never completed
    await call('post', '/payments/test-provider', owner, { feeRate: 200 });
    const id = randomUUID(), saleId = randomUUID(), orphan = randomUUID();
    await call('put', `/payments/${id}`, till.me, { methodId: qr.id, saleId, amount: 25000, employeeId: till.employee.id });
    await call('post', `/payments/${id}/test-pay`, owner);
    await till.sell([{ variantId: tea, quantity: 1000 }], (t) => [{ methodId: qr.id, amount: t, providerPaymentId: id }], { id: saleId });
    const ref = (await call('put', `/payments/${orphan}`, till.me, { methodId: qr.id, saleId: randomUUID(), amount: 4100, employeeId: till.employee.id })).body.data.providerRef;
    await call('post', `/payments/${orphan}/test-pay`, owner);

    const r = await run({ methodId: qr.id });
    // ours: three paid by code earlier, this one, and the offline sale that claimed a QR payment it cannot have had
    expect(r.body.data).toMatchObject({ source: 'provider', posPayments: 5, matched: 4, posGross: 225000, expectedFee: 3375 });
    expect(r.body.data.differences.map((x: any) => [x.type, x.pos ?? null, x.provider ?? null])).toEqual([
      ['not_at_provider', 50000, null], ['fee_differs', 375, 500], ['paid_without_sale', null, 4100],
    ]);
    expect(r.body.data.differences[2].reference).toBe(ref);
    const m = (await shift()).byMethod.find((x: any) => x.name === 'Bangla QR');
    expect([m.gross, m.fee, m.net]).toEqual([225000, 750 * 3 + 500 + 750, 225000 - 3500]); // four actual fees, one still expected

    await call('post', '/payments/test-provider', owner, { down: true });
    expect((await run({ methodId: qr.id })).body.error).toBe('PAYMENT_PROVIDER_UNAVAILABLE');
    await call('post', '/payments/test-provider', owner, { down: false });
  });

  it('refuses what cannot be reconciled', async () => {
    const all = await methods();
    const cash = all.find((m) => m.type === 'cash'), bkash = all.find((m) => m.name === 'bKash (printed QR)');
    expect((await run({ methodId: cash.id, csv: 'reference,amount\nA,1' })).body.error).toBe('VALIDATION');
    const bad = await run({ methodId: bkash.id, csv: 'reference,amount\nTXN1,12.345' });
    expect([bad.status, bad.body.error, bad.body.details]).toEqual([422, 'STATEMENT_INVALID', { line: 2, message: 'the amount is not a number like 450.00' }]);
    expect((await run({ methodId: bkash.id, csv: 'a,b\n1,2' })).body.error).toBe('STATEMENT_INVALID');
    expect((await run({ methodId: bkash.id, day: '29/11/2026', csv: 'reference,amount' })).body.error).toBe('VALIDATION');
    expect((await run({ methodId: randomUUID(), csv: 'reference,amount' })).body.error).toBe('NOT_FOUND');
    expect((await run({ methodId: bkash.id, csv: 'reference,amount' }, other)).body.error).toBe('NOT_FOUND');
    expect((await run({ methodId: bkash.id, csv: 'reference,amount' }, cashierWeb)).body.error).toBe('NO_PERMISSION');
    expect((await call('get', '/reconciliations', cashierWeb)).body.error).toBe('NO_PERMISSION');
    // a day with nothing on either side is a clean comparison
    expect((await run({ methodId: bkash.id, day: '2026-01-01', csv: 'reference,amount' })).body.data).toMatchObject({ posPayments: 0, providerRecords: 0, differences: [] });
  });
});

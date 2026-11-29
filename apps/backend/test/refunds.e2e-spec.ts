import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { buildPriceData, type Cart, type CartLine, cashRounding, priceCart, refundLine, refundTotals } from '@positive/pricing';
import { Aedes } from 'aedes';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:net';
import pg from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';
import { PAYMENT_PROVIDER } from '../src/v1/payments/provider/payment-provider.js';
import type { TestProvider } from '../src/v1/payments/provider/test-provider.js';
import { fiscalYearOf, formatCreditNoteNo, formatInvoiceNo } from '../src/v1/sales/sale/invoice-number.js';

let app: INestApplication;
let broker: Server;
let db: pg.Pool;
let provider: TestProvider;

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

// ----- the terminal, which now also makes credit notes -----
const KINDS = ['vatItems', 'units', 'categories', 'products', 'variants', 'barcodes', 'promotions', 'promotionItems', 'paymentMethods'] as const;
type Employee = { id: string; token: string };
type Payment = Record<string, any>;
class Terminal {
  rows: Record<string, Map<string, any>> = Object.fromEntries(KINDS.map((k) => [k, new Map()]));
  settings: Record<string, any> = {};
  cursor?: string;
  rev = 0;
  serial = 0; // invoices
  creditSerial = 0; // credit notes: a sequence of their own
  shiftId = randomUUID();
  constructor(public who: Caller, public shopCode: string, public code: string) {}

  as(e: Employee): Caller { return { ...this.who, employeeToken: e.token }; }
  method(name: string) { return [...this.rows.paymentMethods!.values()].find((m) => m.name === name && !m.deletedAt); }
  async sync() {
    for (;;) {
      const r = await call('get', `/catalogue/changes${this.cursor ? `?cursor=${this.cursor}` : ''}`, this.who);
      for (const k of KINDS) for (const row of r.body.data[k]) this.rows[k]!.set(row.id, row);
      this.cursor = r.body.data.cursor; this.rev = r.body.data.rev;
      if (r.body.data.done) break;
    }
    for (const s of (await call('get', '/settings', this.who)).body.data) this.settings[s.key] = s.value;
  }
  cash(amount: number): Payment {
    const rounding = cashRounding(amount, this.settings['payment.cash_rounding_unit']);
    const tendered = Math.ceil((amount + rounding) / 10000) * 10000;
    return { methodId: this.method('Cash').id, amount, rounding, tendered, change: tendered - (amount + rounding) };
  }

  // Sell, and come back with the sale as the backend stored it.
  async sell(e: Employee, lines: Omit<CartLine, 'id'>[], over: Record<string, any> = {}, pay: (total: number) => Payment[] = (t) => [this.cash(t)]) {
    const { discount, id, at, ...rest } = over;
    const cart: Cart = { at: at ?? new Date().toISOString(), lines: lines.map((l, i) => ({ id: `L${i + 1}`, ...l })), ...(discount ? { discount } : {}) };
    const all = (k: string) => [...this.rows[k]!.values()];
    const result = priceCart(cart, buildPriceData(
      { vatItems: all('vatItems'), categories: all('categories'), products: all('products'), variants: all('variants'), barcodes: all('barcodes'), promotions: all('promotions'), promotionItems: all('promotionItems') },
      { regime: this.settings['tax.regime'], pricesIncludeVat: this.settings['tax.prices_include_vat'] },
    ));
    const body = {
      shiftId: this.shiftId, employeeId: e.id, offline: false, priceRev: this.rev, cart, result,
      invoiceNo: formatInvoiceNo(this.shopCode, this.code, fiscalYearOf(new Date(cart.at)), this.serial + 1),
      payments: result.totals.total ? pay(result.totals.total) : [], ...rest,
    };
    const r = await call('put', `/sales/${id ?? randomUUID()}`, body.offline ? this.who : this.as(e), body);
    if (r.status === 200) this.serial = Math.max(this.serial, r.body.data.serial);
    return r;
  }

  // Build a refund of `what` from a sale as the backend returned it: the amounts come from the
  // sale's recorded lines through refundLine(), exactly as the app will do it.
  refund(e: Employee, sale: any, what: { lineId: string; quantity: number; stock?: string }[], over: Record<string, any> = {}, pay?: (total: number) => Payment[]) {
    const lines = what.map((w) => {
      const line = sale.lines.find((l: any) => l.lineId === w.lineId);
      return { ...w, amounts: refundLine(line, line.returned, w.quantity, sale.pricesIncludeVat) };
    });
    const t = refundTotals(lines.map((l) => l.amounts));
    const at: string = over.refundedAt ?? new Date().toISOString();
    return {
      id: randomUUID(),
      body: {
        saleId: sale.id, shiftId: this.shiftId, employeeId: e.id, offline: false, refundedAt: at, reason: 'Customer changed their mind',
        creditNoteNo: formatCreditNoteNo(this.shopCode, this.code, fiscalYearOf(new Date(at)), this.creditSerial + 1),
        lines, totals: { amount: t.amount, base: t.base, sd: t.sd, vat: t.vat, total: t.total },
        payments: (pay ?? ((total) => { const c = this.cash(total); return [{ methodId: c.methodId, amount: c.amount, rounding: c.rounding }]; }))(t.total),
        ...over,
      } as Record<string, any>,
    };
  }
  async submit(e: Employee | null, r: { id: string; body: Record<string, any> }) {
    const res = await call('put', `/refunds/${r.id}`, e ? this.as(e) : this.who, r.body);
    if (res.status === 200 && !res.body.data.numberRepeat) this.creditSerial = Math.max(this.creditSerial, res.body.data.serial);
    return res;
  }
  async fresh(saleId: string) { return (await call('get', `/sales/${saleId}`, this.who)).body.data; }
}

beforeAll(async () => {
  const aedes = await Aedes.createBroker();
  broker = createServer(aedes.handle).listen(1884);
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = setupApp(mod.createNestApplication());
  await app.init();
  db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  provider = app.get(PAYMENT_PROVIDER);
});

afterAll(async () => {
  provider.down = false;
  await app.close();
  await db.end();
  broker.close();
});

const owner: Caller = { device: 'web' };
const other: Caller = { device: 'web' };
let till: Terminal;
let manager: Employee, cashier: Employee;
let soap: string, tea: string; // variants: soap 40.00, tea 250.00
let sale: any; // three bars of soap, 1.00 off the order: 119.00, which does not divide by three
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const authorise = async (permission: string) => (await call('post', '/pin/authorise', till.as(cashier), { pin: '1111', permission })).body.data.authorisationId as string;
const shift = async () => (await call('get', `/shifts/${till.shiftId}`, owner)).body.data;
const count = async (table: string) => Number((await db.query(`select count(*) from ${table} where shop_id = $1`, [owner.shopId])).rows[0].count);

describe('setup', () => {
  it('a shop, a till, a manager who may refund and a cashier who may not', async () => {
    owner.token = (await call('post', '/auth/sign-up', {}, { name: 'Refund Owner', email: 'refund-owner@e2e.test', password: 'password-1' })).body.data.token;
    owner.shopId = (await call('post', '/shops', owner, { code: 'RFD1', name: 'Refund Shop' })).body.data.id;
    other.token = (await call('post', '/auth/sign-up', {}, { name: 'Other', email: 'refund-other@e2e.test', password: 'password-1' })).body.data.token;
    other.shopId = (await call('post', '/shops', other, { code: 'RFD2', name: 'Other Shop' })).body.data.id;
    const t1 = (await call('post', '/terminals', owner, { serial: 'RFD-D3-0001', name: 'Counter', deviceType: 'counter' })).body.data;
    till = new Terminal({ token: owner.token, shopId: owner.shopId, device: 'counter', serial: 'RFD-D3-0001' }, 'RFD1', t1.code);
    const roles = (await call('get', '/roles', owner)).body.data;
    const hire = async (name: string, pin: string, role: string): Promise<Employee> => {
      const e = (await call('post', '/employees', owner, { name, pin, roleIds: [roles.find((r: any) => r.key === role).id] })).body.data;
      return { id: e.id, token: (await call('post', '/pin/check', till.who, { pin })).body.data.employeeToken };
    };
    manager = await hire('Manager', '1111', 'shop_manager');
    cashier = await hire('Cashier', '2222', 'cashier');

    const category = (await call('post', '/categories', owner, { name: 'Things' })).body.data;
    const pc = (await call('get', '/units', owner)).body.data.find((u: any) => u.symbol === 'pc').id;
    const make = async (name: string, price: number) => (await call('post', '/products', owner, { name, categoryId: category.id, unitId: pc, variants: [{ price, isDefault: true }] })).body.data.variants[0].id;
    soap = await make('Soap', 4000);
    tea = await make('Tea', 25000);
    // Since chapter 8 a sale deducts stock, and an offline sale of something not in stock is flagged.
    // These tests are about other things, so the shop receives plenty of everything first.
    expect((await call('put', `/stock-documents/${randomUUID()}`, owner, { type: 'in', lines: [soap, tea].map((variantId) => ({ variantId, quantity: 100_000_000, unitCost: 1000 })) })).status).toBe(200);
    await call('post', '/payment-methods', owner, { type: 'record', name: 'bKash', feeRate: 0, requiresReference: true });
    await call('post', '/payment-methods', owner, { type: 'qr_dynamic', name: 'Bangla QR', feeRate: 150, feeReturnedOnRefund: true });
    await till.sync();
    await call('put', `/shifts/${till.shiftId}`, till.as(cashier), { employeeId: cashier.id, openedAt: new Date().toISOString(), openingFloat: 100000 });

    sale = (await till.sell(cashier, [{ variantId: soap, quantity: 3000 }], { discount: { type: 'amount', value: 100 } })).body.data;
    expect([sale.total, sale.vat, sale.refunded, sale.lines[0].returned]).toEqual([11900, 1552, 0, 0]);
  });
});

describe('a refund is calculated from what the sale recorded', () => {
  it('one bar back: its share of every amount, a credit note with its own number, cash from the drawer', async () => {
    const r = till.refund(manager, sale, [{ lineId: 'L1', quantity: 1000 }]);
    expect(r.body.creditNoteNo).toBe(`RFD1-${till.code}-${fiscalYearOf(new Date())}-CN000001`);
    // 119.00 / 3 = 39.666...: the first bar gives back 39.66; in cash that is 40.00
    expect(r.body.lines[0].amounts).toEqual({ gross: 3999, promotionDiscount: 0, manualDiscount: 0, orderDiscount: 33, amount: 3966, base: 3449, sd: 0, vat: 517, total: 3966 });
    expect(r.body.payments).toEqual([{ methodId: till.method('Cash').id, amount: 3966, rounding: 34 }]);
    const res = await till.submit(manager, r);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id: r.id, saleId: sale.id, invoiceNo: sale.invoiceNo, kind: 'refund', serial: 1, total: 3966, vat: 517, employeeId: manager.id, flagged: false, reason: 'Customer changed their mind' });
    expect(res.body.data.requestHash).toBeUndefined();
    expect(res.body.data.lines).toMatchObject([{ lineId: 'L1', saleLineId: sale.lines[0].id, quantity: 1000, stock: 'restock', total: 3966 }]);
    expect(res.body.data.payments).toMatchObject([{ method: 'cash', methodName: 'Cash', amount: 3966, rounding: 34, status: 'done' }]);

    // the sale itself is as it was; what came back is added up beside it
    sale = await till.fresh(sale.id);
    expect([sale.total, sale.refunded, sale.lines[0].quantity, sale.lines[0].returned]).toEqual([11900, 3966, 3000, 1000]);
    const s = await shift();
    expect([s.refunds, s.refundTotal, s.cashSales, s.cashRefunds, s.expectedCash]).toEqual([1, 3966, 11900, 4000, 100000 + 11900 - 4000]);
    expect(s.refundsByMethod).toMatchObject([{ method: 'cash', payments: 1, amount: 3966, rounding: 34 }]);
  });

  it('the last unit takes the remainder: all refunds together are exactly the sale', async () => {
    const second = await till.submit(manager, till.refund(manager, sale, [{ lineId: 'L1', quantity: 1000, stock: 'write_off' }]));
    expect([second.body.data.total, second.body.data.vat, second.body.data.lines[0].stock]).toEqual([3967, 517, 'write_off']);
    sale = await till.fresh(sale.id);
    const third = await till.submit(manager, till.refund(manager, sale, [{ lineId: 'L1', quantity: 1000 }]));
    expect([third.body.data.total, third.body.data.vat]).toEqual([3967, 518]);
    sale = await till.fresh(sale.id);
    expect([sale.refunded, sale.lines[0].returned]).toEqual([11900, 3000]); // 39.66 + 39.67 + 39.67 = 119.00
    const sums = (await db.query('select sum(vat) as vat, sum(total) as total from refunds where sale_id = $1', [sale.id])).rows[0];
    expect([Number(sums.vat), Number(sums.total)]).toEqual([1552, 11900]);
  });

  it('nothing more can come back than was sold', async () => {
    // the terminal still believes one bar is left
    const stale = { ...sale, lines: [{ ...sale.lines[0], returned: 2000 }] };
    const r = await till.submit(manager, till.refund(manager, stale, [{ lineId: 'L1', quantity: 1000 }]));
    expect([r.status, r.body.error]).toEqual([409, 'REFUND_EXCEEDS_SALE']);
    expect(r.body.details).toEqual({ lineId: 'L1', sold: 3000, returnedBefore: 3000, returning: 1000 });
    expect(await count('refunds')).toBe(3);
  });

  it('is never re-priced: the price and a promotion since the sale change nothing', async () => {
    const old = (await till.sell(cashier, [{ variantId: tea, quantity: 2000 }])).body.data; // 2 x 250.00
    await call('patch', `/variants/${tea}`, owner, { version: 1, price: 30000 });
    await call('post', '/promotions', owner, { type: 'order_percent', name: 'Half price day', percent: 50, startsAt: new Date().toISOString() });
    await till.sync();
    const r = await till.submit(manager, till.refund(manager, old, [{ lineId: 'L1', quantity: 1000 }]));
    expect([r.status, r.body.data.total]).toEqual([200, 25000]); // not 300.00, not 150.00
    await call('post', `/promotions/${(await call('get', '/promotions?status=running', owner)).body.data[0].id}/end`, owner);
    await till.sync();
  });

  it('two refunds of the same last unit at the same moment: one is stored', async () => {
    const one = (await till.sell(cashier, [{ variantId: soap, quantity: 1000 }])).body.data;
    const base = till.creditSerial;
    const a = till.refund(manager, one, [{ lineId: 'L1', quantity: 1000 }]);
    till.creditSerial += 1;
    const b = till.refund(manager, one, [{ lineId: 'L1', quantity: 1000 }]);
    till.creditSerial -= 1;
    const results = await Promise.all([till.submit(manager, a), till.submit(manager, b)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(results.find((r) => r.status === 409)!.body.error).toBe('REFUND_EXCEEDS_SALE');
    expect((await till.fresh(one.id)).lines[0].returned).toBe(1000);
    // Which of the two won is chance. If it was the one with the higher number, the lower number
    // was never used: the terminal uses it for its next credit note, so its sequence has no hole.
    const won = results.find((r) => r.status === 200)!.body.data.serial as number;
    till.creditSerial = base; // submit() moved it to the winner's number
    if (won === base + 2) {
      const next = (await till.sell(cashier, [{ variantId: soap, quantity: 1000 }])).body.data;
      expect((await till.submit(manager, till.refund(manager, next, [{ lineId: 'L1', quantity: 1000 }]))).status).toBe(200);
    }
    till.creditSerial = won;
  });
});

describe('one refund sent twice at the same moment', () => {
  it('is stored once, and both requests get it back', async () => {
    // the second copy must not be told "nothing left to return" because the first copy returned it
    for (let round = 0; round < 5; round++) {
      const one = (await till.sell(cashier, [{ variantId: soap, quantity: 1000 }])).body.data;
      const r = till.refund(manager, one, [{ lineId: 'L1', quantity: 1000 }]);
      const both = await Promise.all([till.submit(manager, r), till.submit(manager, r), till.submit(manager, r)]);
      expect(both.map((x) => x.status)).toEqual([200, 200, 200]);
      expect(new Set(both.map((x) => x.body.data.receivedAt)).size).toBe(1);
    }
  });
});

describe('what a refund must be', () => {
  let big: any;
  it('needs REFUND: a cashier asks a manager, once', async () => {
    big = (await till.sell(cashier, [{ variantId: soap, quantity: 5000 }, { variantId: tea, quantity: 1000 }])).body.data; // 5 x 40.00 + 300.00
    const alone = await till.submit(cashier, till.refund(cashier, big, [{ lineId: 'L1', quantity: 1000 }]));
    expect([alone.status, alone.body.error, alone.body.details]).toEqual([403, 'APPROVAL_REQUIRED', { permission: 'POS_REFUND' }]);
    expect((await till.submit(manager, till.refund(cashier, big, [{ lineId: 'L1', quantity: 1000 }]))).body.error).toBe('NO_PERMISSION'); // the manager's token, the cashier's name
    const authorisationId = await authorise('REFUND');
    const ok = till.refund(cashier, big, [{ lineId: 'L1', quantity: 1000 }], { approvals: [{ permission: 'REFUND', authorisationId }] });
    expect((await till.submit(cashier, ok)).body.data).toMatchObject({ employeeId: cashier.id, total: 4000, approvals: [{ permission: 'REFUND', authorisationId }] });
    big = await till.fresh(big.id);
    expect((await till.submit(cashier, till.refund(cashier, big, [{ lineId: 'L1', quantity: 1000 }], { approvals: [{ permission: 'REFUND', authorisationId }] }))).body.error).toBe('APPROVAL_REQUIRED');

    // sent again it is the same refund; another refund under its id is refused
    expect((await till.submit(cashier, ok)).body.data.id).toBe(ok.id);
    expect(await count('refunds')).toBeGreaterThanOrEqual(11);
    expect((await call('put', `/refunds/${ok.id}`, till.as(cashier), { ...ok.body, reason: 'Another story' })).body.error).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('has the amounts the sale dictates, to the poisha', async () => {
    const bend = async (change: (b: Record<string, any>) => void) => {
      const r = till.refund(manager, big, [{ lineId: 'L1', quantity: 1000 }, { lineId: 'L2', quantity: 1000 }]);
      r.body = structuredClone(r.body);
      change(r.body);
      return till.submit(manager, r);
    };
    // 10.00 more for the bar of soap, consistently through line, totals and payment
    let r = await bend((b) => { for (const k of ['gross', 'amount', 'base', 'total']) b.lines[0].amounts[k] += 1000; b.totals.amount += 1000; b.totals.base += 1000; b.totals.total += 1000; b.payments[0].amount += 1000; });
    expect([r.status, r.body.error]).toEqual([422, 'REFUND_DOES_NOT_ADD_UP']);
    expect(r.body.details).toMatchObject({ lineId: 'L1', expected: { total: 4000 }, actual: { total: 5000 } });
    r = await bend((b) => { b.totals.total += 100; b.payments[0].amount += 100; });
    expect(r.body.details).toMatchObject({ field: 'totals.total' });
    expect((await bend((b) => { b.payments[0].amount -= 100; })).body.error).toBe('REFUND_PAYMENT_MISMATCH');
    expect((await bend((b) => { b.payments[0].rounding = 50; })).body.error).toBe('REFUND_PAYMENT_MISMATCH');
    expect((await bend((b) => { b.lines[1].lineId = 'L9'; })).body.error).toBe('REFUND_DOES_NOT_ADD_UP');
    expect((await bend((b) => { b.lines[1].lineId = 'L1'; })).body.error).toBe('VALIDATION'); // the same line twice
    expect((await bend((b) => { b.reason = ' '; })).body.error).toBe('VALIDATION'); // a reason is required
    expect((await bend((b) => { b.lines = []; })).body.error).toBe('VALIDATION');
    expect((await bend((b) => { b.saleId = randomUUID(); })).body.error).toBe('SALE_NOT_FOUND');
    expect((await bend((b) => { b.shiftId = randomUUID(); })).body.error).toBe('SHIFT_NOT_FOUND');
    expect((await bend((b) => { b.refundedAt = ago(6); })).body.error).toBe('PRICING_CLOCK_SKEW');
    expect((await call('put', `/refunds/${randomUUID()}`, owner, till.refund(manager, big, [{ lineId: 'L1', quantity: 1000 }]).body)).body.error).toBe('TERMINAL_NOT_BOUND');
  });

  it('carries a credit note number of this terminal, used once', async () => {
    const withNo = (creditNoteNo: string) => till.submit(manager, till.refund(manager, big, [{ lineId: 'L1', quantity: 1000 }], { creditNoteNo }));
    const fy = fiscalYearOf(new Date());
    expect((await withNo(`RFD1-${till.code}-${fy}-000099`)).body.error).toBe('VALIDATION'); // an invoice number is not a credit note number
    expect((await withNo(`RFD1-ZZ-${fy}-CN000099`)).body.error).toBe('CREDIT_NOTE_NUMBER_INVALID');
    expect((await withNo(`RFD1-${till.code}-2021-CN000099`)).body.error).toBe('CREDIT_NOTE_NUMBER_INVALID');
    const taken = await withNo(`RFD1-${till.code}-${fy}-CN000001`);
    expect([taken.status, taken.body.error]).toEqual([409, 'CREDIT_NOTE_NUMBER_TAKEN']);
    const seq = (await call('get', '/refunds/sequences', owner)).body.data;
    expect(seq).toMatchObject([{ terminalCode: till.code, fiscalYear: fy, documents: till.creditSerial, first: 1, last: till.creditSerial, gaps: [], repeats: [] }]);
    expect((await call('get', '/refunds/sequences', other)).body.data).toEqual([]);
  });
});

describe('the routes the money takes back', () => {
  it('a recorded method needs its reference; several routes may share one refund', async () => {
    const s = (await till.sell(cashier, [{ variantId: tea, quantity: 1000 }])).body.data; // 300.00
    const bkash = till.method('bKash').id;
    const noRef = await till.submit(manager, till.refund(manager, s, [{ lineId: 'L1', quantity: 1000 }], {}, (t) => [{ methodId: bkash, amount: t }]));
    expect(noRef.body.error).toBe('PAYMENT_DETAILS_MISSING');
    const split = await till.submit(manager, till.refund(manager, s, [{ lineId: 'L1', quantity: 1000 }], {}, (t) => [{ methodId: bkash, amount: 20000, reference: 'RVS7781' }, { methodId: till.method('Cash').id, amount: t - 20000 }]));
    expect(split.body.data.payments.map((p: any) => [p.method, p.amount, p.reference, p.status])).toEqual([['record', 20000, 'RVS7781', 'done'], ['cash', 10000, null, 'done']]);
    expect((await till.submit(manager, till.refund(manager, s, [{ lineId: 'L1', quantity: 1000 }], {}, (t) => [{ methodId: randomUUID(), amount: t }]))).body.error).toBe('PAYMENT_METHOD_INVALID');
  });

  // A sale of two teas paid by dynamic QR, for the provider tests.
  const paidByQr = async () => {
    const qr = till.method('Bangla QR').id, id = randomUUID(), saleId = randomUUID();
    const p = (await call('put', `/payments/${id}`, till.as(cashier), { methodId: qr, saleId, amount: 60000, employeeId: cashier.id })).body.data;
    await call('post', `/payments/${id}/test-pay`, owner);
    const s = (await till.sell(cashier, [{ variantId: tea, quantity: 2000 }], { id: saleId }, (t) => [{ methodId: qr, amount: t, providerPaymentId: id }])).body.data;
    return { sale: s, ref: p.providerRef as string, qr, original: s.payments[0] };
  };

  it('back through the provider: sent after the credit note is stored, with the fee that comes back', async () => {
    const { sale: s, ref, qr, original } = await paidByQr();
    const r = till.refund(manager, s, [{ lineId: 'L1', quantity: 1000 }], {}, (t) => [{ methodId: qr, amount: t, originalPaymentId: original.id }]);
    const res = await till.submit(manager, r);
    expect(res.status).toBe(200);
    // 1.5% of 300.00 comes back with the refund, because this method was set up to return its fee
    expect(res.body.data.payments).toMatchObject([{ method: 'qr_dynamic', amount: 30000, status: 'done', attempts: 1, originalPaymentId: original.id, feeReturned: 450 }]);
    expect(res.body.data.payments[0].providerRefundRef).toBe(`${ref}-R1`);
    expect(provider.refunded(ref)).toBe(30000);

    // it must name the payment of the sale it gives back, and cannot give back more than that payment took
    const unnamed = await till.submit(manager, till.refund(manager, await till.fresh(s.id), [{ lineId: 'L1', quantity: 1000 }], {}, (t) => [{ methodId: qr, amount: t }]));
    expect(unnamed.body.error).toBe('REFUND_PAYMENT_MISMATCH');
    await db.query('update sale_payments set amount = 50000 where id = $1', [original.id]); // pretend the QR payment had only been 500.00
    const tooMuch = await till.submit(manager, till.refund(manager, await till.fresh(s.id), [{ lineId: 'L1', quantity: 1000 }], {}, (t) => [{ methodId: qr, amount: t, originalPaymentId: original.id }]));
    expect([tooMuch.body.error, tooMuch.body.details]).toEqual(['REFUND_EXCEEDS_SALE', { originalPaymentId: original.id, paid: 50000, returnedBefore: 30000, returning: 30000 }]);
    await db.query('update sale_payments set amount = 60000 where id = $1', [original.id]);
  });

  it('when the provider does not answer the refund stands, and the money is sent on a retry, once', async () => {
    const { sale: s, ref, qr, original } = await paidByQr();
    provider.down = true;
    const res = await till.submit(manager, till.refund(manager, s, [{ lineId: 'L1', quantity: 2000 }], {}, (t) => [{ methodId: qr, amount: t, originalPaymentId: original.id }]));
    expect(res.status).toBe(200); // the goods are back and the credit note is issued
    const payment = res.body.data.payments[0];
    expect(payment).toMatchObject({ status: 'pending', attempts: 1, providerRefundRef: null });
    expect((await call('get', '/refunds?pending=true', owner)).body.data.items.map((x: any) => x.id)).toEqual([res.body.data.id]);

    const retry = () => call('post', `/refunds/${res.body.data.id}/payments/${payment.id}/retry`, till.as(manager));
    expect((await retry()).body.data.payments[0]).toMatchObject({ status: 'pending', attempts: 2 });
    provider.down = false;
    expect((await call('post', `/refunds/${res.body.data.id}/payments/${payment.id}/retry`, till.as(cashier))).body.error).toBe('NO_PERMISSION');
    expect((await retry()).body.data.payments[0]).toMatchObject({ status: 'done', attempts: 3, providerRefundRef: `${ref}-R2` });
    expect((await retry()).body.error).toBe('REFUND_PAYMENT_NOT_PENDING');
    expect(provider.refunded(ref)).toBe(60000); // paid back once
    expect((await call('get', '/refunds?pending=true', owner)).body.data.total).toBe(0);
    expect((await call('post', `/refunds/${res.body.data.id}/payments/${randomUUID()}/retry`, till.as(manager))).body.error).toBe('NOT_FOUND');
  });
});

describe('a refund made offline', () => {
  it('is stored as it happened; what was wrong with it is listed', async () => {
    const s = (await till.sell(cashier, [{ variantId: soap, quantity: 2000 }])).body.data;
    // by a cashier, with the manager's PIN checked on the terminal
    const fine = await till.submit(null, till.refund(cashier, s, [{ lineId: 'L1', quantity: 1000 }], { offline: true, refundedAt: ago(30), approvals: [{ permission: 'REFUND', approvedBy: manager.id }] }));
    expect(fine.body.data).toMatchObject({ offline: true, flagged: false, employeeId: cashier.id });
    // by a cashier with nobody's approval
    const alone = await till.submit(null, till.refund(cashier, await till.fresh(s.id), [{ lineId: 'L1', quantity: 1000 }], { offline: true, refundedAt: ago(20) }));
    expect(alone.body.data.flags.map((f: any) => f.code)).toEqual(['approval_missing']);
    // one bar more than was sold: the cash is gone, so it is recorded, loudly
    const stale = { ...s, lines: [{ ...s.lines[0], returned: 0 }] };
    const over = await till.submit(null, till.refund(manager, stale, [{ lineId: 'L1', quantity: 1000 }], { offline: true, refundedAt: ago(10) }));
    expect(over.status).toBe(200);
    expect(over.body.data.flags).toMatchObject([{ code: 'over_refund', lineId: 'L1', detail: { sold: 2000, returnedBefore: 2000, returning: 1000 } }]);
    expect((await till.fresh(s.id)).lines[0].returned).toBe(3000);
    // a number already used: both credit notes are kept
    const twice = till.refund(manager, (await till.sell(cashier, [{ variantId: soap, quantity: 1000 }])).body.data, [{ lineId: 'L1', quantity: 1000 }], { offline: true, refundedAt: ago(5) });
    twice.body.creditNoteNo = over.body.data.creditNoteNo;
    const repeat = await till.submit(null, twice);
    expect(repeat.body.data).toMatchObject({ numberRepeat: true, flagged: true });
    expect(repeat.body.data.flags.map((f: any) => f.code)).toEqual(['credit_note_repeat']);

    // it waits for its sale: sent before the sale, it is refused and sent again later
    const ghost = till.refund(manager, { ...s, id: randomUUID() }, [{ lineId: 'L1', quantity: 1000 }], { offline: true, refundedAt: ago(4) });
    expect((await till.submit(null, ghost)).body.error).toBe('SALE_NOT_FOUND');
  });

  it('flagged refunds are listed and reviewed like flagged sales', async () => {
    const open = (await call('get', '/refunds?flagged=open', owner)).body.data;
    expect(open.total).toBe(3);
    const id = open.items[0].id;
    expect((await call('post', `/refunds/${id}/review`, till.as(cashier), { note: 'ok' })).body.error).toBe('NO_PERMISSION');
    expect((await call('post', `/refunds/${id}/review`, till.as(manager), { note: 'Spoke to the cashier' })).body.data).toMatchObject({ reviewedBy: manager.id, reviewNote: 'Spoke to the cashier' });
    expect((await call('post', `/refunds/${id}/review`, owner, { note: 'again' })).body.data.reviewNote).toBe('Spoke to the cashier');
    expect((await call('get', '/refunds?flagged=open', owner)).body.data.total).toBe(2);
    expect((await call('get', `/refunds/${id}`, other)).body.error).toBe('NOT_FOUND');
    expect((await call('get', `/refunds?saleId=${sale.id}`, owner)).body.data.total).toBe(3);
  });
});

describe('an exchange', () => {
  it('a credit note for what comes back, a new invoice for what goes out, and only the difference is paid', async () => {
    // the customer brings back a tea (300.00) and takes ten bars of soap (400.00): 100.00 to pay
    const old = (await till.sell(cashier, [{ variantId: tea, quantity: 1000 }])).body.data;
    const newSaleId = randomUUID();
    const back = till.refund(manager, old, [{ lineId: 'L1', quantity: 1000 }], { kind: 'exchange', reason: 'Exchanged for soap' }, (t) => [{ exchangeSaleId: newSaleId, amount: t }]);
    const credit = await till.submit(manager, back);
    expect(credit.body.data).toMatchObject({ kind: 'exchange', total: 30000 });
    expect(credit.body.data.payments).toMatchObject([{ method: 'exchange', methodName: 'Exchange', amount: 30000, exchangeSaleId: newSaleId, usedAt: null }]);

    const pay = (t: number) => [{ exchangeRefundId: back.id, amount: 30000 }, till.cash(t - 30000)];
    // the credit is for one sale only
    expect((await till.sell(cashier, [{ variantId: soap, quantity: 10000 }], {}, pay)).body.error).toBe('EXCHANGE_CREDIT_INVALID');
    expect((await till.sell(cashier, [{ variantId: soap, quantity: 10000 }], { id: newSaleId }, (t) => [{ exchangeRefundId: back.id, amount: 20000 }, till.cash(t - 20000)])).body.error).toBe('EXCHANGE_CREDIT_INVALID');
    const out = await till.sell(cashier, [{ variantId: soap, quantity: 10000 }], { id: newSaleId }, pay);
    expect(out.status).toBe(200);
    expect(out.body.data.payments.map((p: any) => [p.method, p.amount, p.reference])).toEqual([['exchange', 30000, back.id], ['cash', 10000, null]]);
    expect((await call('get', `/refunds/${back.id}`, owner)).body.data.payments[0].usedAt).not.toBe(null);
    // and for one use only
    expect((await till.sell(cashier, [{ variantId: soap, quantity: 10000 }], {}, pay)).body.error).toBe('EXCHANGE_CREDIT_INVALID');
    // no cash left the drawer for the credit note; 100.00 came in for the new sale
    const s = await shift();
    expect(s.refundsByMethod.find((m: any) => m.method === 'exchange')).toMatchObject({ payments: 1, amount: 30000 });
    expect(s.byMethod.find((m: any) => m.method === 'exchange')).toMatchObject({ payments: 1, gross: 30000, fee: 0 });
  });

  it('when what comes back is worth more, the rest is refunded', async () => {
    const old = (await till.sell(cashier, [{ variantId: tea, quantity: 1000 }])).body.data;
    const newSaleId = randomUUID();
    // back: tea 300.00. out: one soap 40.00. 260.00 goes back in cash.
    const back = till.refund(manager, old, [{ lineId: 'L1', quantity: 1000 }], { kind: 'exchange', reason: 'Exchanged for soap' }, (t) => [{ exchangeSaleId: newSaleId, amount: 4000 }, { methodId: till.method('Cash').id, amount: t - 4000 }]);
    expect((await till.submit(manager, back)).status).toBe(200);
    const out = await till.sell(cashier, [{ variantId: soap, quantity: 1000 }], { id: newSaleId }, () => [{ exchangeRefundId: back.id, amount: 4000 }]);
    expect([out.status, out.body.data.total, out.body.data.payments.length]).toEqual([200, 4000, 1]);
    // an exchange credit on an ordinary refund is refused
    const plain = till.refund(manager, await till.fresh(out.body.data.id), [{ lineId: 'L1', quantity: 1000 }], {}, (t) => [{ exchangeSaleId: randomUUID(), amount: t }]);
    expect((await till.submit(manager, plain)).body.error).toBe('REFUND_PAYMENT_MISMATCH');
  });
});

describe('a number that was issued and not used', () => {
  it('is reported void with a reason, and then counts as accounted for', async () => {
    const fy = fiscalYearOf(new Date());
    const invoiceNo = formatInvoiceNo('RFD1', till.code, fy, till.serial + 1);
    const report = (body: object, who: Caller, id = randomUUID()) => call('put', `/voids/${id}`, who, { invoiceNo, voidedAt: new Date().toISOString(), reason: 'Card declined after the number was taken', total: 4000, ...body });
    expect((await report({ employeeId: cashier.id }, till.as(cashier))).body.error).toBe('APPROVAL_REQUIRED'); // VOID is not a cashier's permission
    expect((await report({ employeeId: manager.id, reason: '' }, till.as(manager))).body.error).toBe('VALIDATION');
    const id = randomUUID();
    const v = await report({ employeeId: cashier.id, approvals: [{ permission: 'VOID', authorisationId: await authorise('VOID') }] }, till.as(cashier), id);
    expect(v.status).toBe(200);
    expect(v.body.data).toMatchObject({ id, invoiceNo, serial: till.serial + 1, employeeId: cashier.id, total: 4000, flags: [] });
    expect((await report({ employeeId: cashier.id }, till.as(cashier), id)).body.data.id).toBe(id); // reported again: the same fact
    till.serial += 1;

    // the number is used up: it cannot come back as a sale
    const reuse = await till.sell(cashier, [{ variantId: soap, quantity: 1000 }], { invoiceNo });
    expect([reuse.status, reuse.body.error]).toEqual([409, 'INVOICE_NUMBER_TAKEN']);
    // and a number that was sold cannot be reported void
    expect((await report({ employeeId: manager.id, invoiceNo: sale.invoiceNo }, till.as(manager))).body.error).toBe('INVOICE_NUMBER_TAKEN');
    expect((await report({ employeeId: manager.id, invoiceNo: `RFD1-ZZ-${fy}-000001` }, till.as(manager))).body.error).toBe('INVOICE_NUMBER_INVALID');

    const next = await till.sell(cashier, [{ variantId: soap, quantity: 1000 }]);
    expect(next.body.data.serial).toBe(till.serial);
    const seq = (await call('get', '/sales/sequences', owner)).body.data[0];
    expect(seq).toMatchObject({ terminalCode: till.code, last: till.serial, gaps: [], repeats: [], voided: [till.serial - 1] });
    expect(seq.sales).toBe(till.serial - 1); // every number is a sale, except the one reported void
    expect((await call('get', '/voids', owner)).body.data).toHaveLength(1);
    expect((await call('get', '/voids', other)).body.data).toEqual([]);
  });
});

describe('after the shift is closed', () => {
  it('it takes no refund made now', async () => {
    const s = (await till.sell(cashier, [{ variantId: soap, quantity: 1000 }])).body.data;
    const before = await shift();
    await call('put', `/shifts/${till.shiftId}/close`, till.as(cashier), { employeeId: cashier.id, closedAt: new Date().toISOString(), countedCash: before.expectedCash });
    expect((await shift()).difference).toBe(0);
    expect((await till.submit(manager, till.refund(manager, s, [{ lineId: 'L1', quantity: 1000 }]))).body.error).toBe('SHIFT_CLOSED');
  });
});

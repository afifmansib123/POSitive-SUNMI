import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { buildPriceData, type Cart, type CartLine, priceCart, type PricingResult } from '@positive/pricing';
import { Aedes } from 'aedes';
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

// ----- a terminal -----
// Chapter 4's miniature terminal, grown by what this chapter is about: it has a shift, it
// numbers its own invoices, and it builds the whole sale before the backend hears of it.
const KINDS = ['vatItems', 'units', 'categories', 'products', 'variants', 'barcodes', 'promotions', 'promotionItems', 'paymentMethods'] as const;
type Employee = { id: string; token: string };
class Terminal {
  rows: Record<string, Map<string, any>> = Object.fromEntries(KINDS.map((k) => [k, new Map()]));
  settings: Record<string, any> = {};
  cursor?: string;
  rev = 0;
  serial = 0; // the last invoice serial this terminal issued
  shiftId = '';
  constructor(public who: Caller, public shopCode: string, public code: string) {}

  as(e: Employee): Caller { return { ...this.who, employeeToken: e.token }; }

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

  price(cart: Cart): PricingResult {
    const all = (k: string) => [...this.rows[k]!.values()];
    return priceCart(cart, buildPriceData(
      { vatItems: all('vatItems'), categories: all('categories'), products: all('products'), variants: all('variants'), barcodes: all('barcodes'), promotions: all('promotions'), promotionItems: all('promotionItems') },
      { regime: this.settings['tax.regime'], pricesIncludeVat: this.settings['tax.prices_include_vat'] },
    ));
  }

  // Since chapter 6 a payment names its method by id; the terminal has the shop's methods from the feed.
  get cashId(): string { return [...this.rows.paymentMethods!.values()].find((m) => m.type === 'cash').id; }

  nextInvoiceNo(at = new Date()) { return formatInvoiceNo(this.shopCode, this.code, fiscalYearOf(at), this.serial + 1); }

  // Everything a sale is, built on the terminal: priced, numbered, paid in cash.
  sale(e: Employee, lines: Omit<CartLine, 'id'>[], over: Record<string, any> = {}) {
    const at: string = over.at ?? new Date().toISOString();
    const cart: Cart = { at, lines: lines.map((l, i) => ({ id: `L${i + 1}`, ...l })), ...(over.discount ? { discount: over.discount } : {}) };
    const result = this.price(cart);
    const total = result.totals.total;
    const tendered = Math.ceil(total / 10000) * 10000; // the customer hands over whole 100-taka notes
    const { at: _a, discount: _d, ...rest } = over;
    return {
      id: randomUUID(),
      body: {
        shiftId: this.shiftId, employeeId: e.id, offline: false, invoiceNo: this.nextInvoiceNo(new Date(at)), priceRev: this.rev,
        cart, result, payments: total ? [{ methodId: this.cashId, amount: total, tendered, change: tendered - total }] : [],
        ...rest,
      } as Record<string, any>,
    };
  }

  // Send it. The terminal only counts the number as used once the sale is safely stored (or, offline, printed).
  async submit(e: Employee | null, s: { id: string; body: Record<string, any> }) {
    const r = await call('put', `/sales/${s.id}`, e ? this.as(e) : this.who, s.body);
    if (r.status === 200 && !r.body.data.invoiceRepeat) this.serial = Math.max(this.serial, Number(s.body.invoiceNo.split('-')[3]));
    return r;
  }
}

beforeAll(async () => {
  const aedes = await Aedes.createBroker();
  broker = createServer(aedes.handle).listen(1884);
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = setupApp(mod.createNestApplication());
  await app.init();
  db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
});

afterAll(async () => {
  await app.close();
  await db.end();
  broker.close();
});

const owner: Caller = { device: 'web' };
const other: Caller = { device: 'web' };
let till: Terminal, handheld: Terminal;
let manager: Employee, cashier: Employee, floor: Employee;
let rice: any, novel: any, tv: any;
const v = (p: any) => p.variants[0].id as string;
const now = () => new Date().toISOString();
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const countSales = async () => Number((await db.query('select count(*) from sales where shop_id = $1', [owner.shopId])).rows[0].count);
const authorise = async (permission: string) => (await call('post', '/pin/authorise', till.as(cashier), { pin: '1111', permission })).body.data.authorisationId as string;

describe('setup', () => {
  it('a shop with two terminals, three employees and three products', async () => {
    owner.token = (await call('post', '/auth/sign-up', {}, { name: 'Sales Owner', email: 'sales-owner@e2e.test', password: 'password-1' })).body.data.token;
    owner.shopId = (await call('post', '/shops', owner, { code: 'SAL1', name: 'Sales Shop' })).body.data.id;
    other.token = (await call('post', '/auth/sign-up', {}, { name: 'Other', email: 'sales-other@e2e.test', password: 'password-1' })).body.data.token;
    other.shopId = (await call('post', '/shops', other, { code: 'SAL2', name: 'Other Shop' })).body.data.id;

    const t1 = (await call('post', '/terminals', owner, { serial: 'SAL-D3-0001', name: 'Counter', deviceType: 'counter' })).body.data;
    const t2 = (await call('post', '/terminals', owner, { serial: 'SAL-V3-0001', name: 'Handheld', deviceType: 'handheld' })).body.data;
    till = new Terminal({ token: owner.token, shopId: owner.shopId, device: 'counter', serial: 'SAL-D3-0001' }, 'SAL1', t1.code);
    handheld = new Terminal({ token: owner.token, shopId: owner.shopId, device: 'handheld', serial: 'SAL-V3-0001' }, 'SAL1', t2.code);

    const roles = (await call('get', '/roles', owner)).body.data;
    const hire = async (name: string, pin: string, role: string, t: Terminal): Promise<Employee> => {
      const e = (await call('post', '/employees', owner, { name, pin, roleIds: [roles.find((r: any) => r.key === role).id] })).body.data;
      return { id: e.id, token: (await call('post', '/pin/check', t.who, { pin })).body.data.employeeToken };
    };
    manager = await hire('Manager', '1111', 'shop_manager', till);
    cashier = await hire('Cashier', '2222', 'cashier', till); // may discount a line 10% or 100.00, an order 5% or 200.00
    floor = await hire('Floor', '3333', 'floor_staff', handheld);

    const exempt = (await call('get', '/vat-items', owner)).body.data.find((i: any) => i.key === 'exempt');
    const grocery = (await call('post', '/categories', owner, { name: 'Grocery' })).body.data;
    const books = (await call('post', '/categories', owner, { name: 'Books', vatItemId: exempt.id })).body.data;
    const pc = (await call('get', '/units', owner)).body.data.find((u: any) => u.symbol === 'pc').id;
    const make = async (name: string, categoryId: string, price: number, extra: object = {}) =>
      (await call('post', '/products', owner, { name, categoryId, unitId: pc, variants: [{ price, isDefault: true }], ...extra })).body.data;
    rice = await make('Rice 1 kg', grocery.id, 5500, { nameBn: 'চাল ১ কেজি' });
    novel = await make('Novel', books.id, 30000);
    tv = await make('Television', grocery.id, 3_000_000);
    // Since chapter 8 a sale deducts stock, and an offline sale of something not in stock is flagged.
    // These tests are about other things, so the shop receives plenty of everything first.
    expect((await call('put', `/stock-documents/${randomUUID()}`, owner, { type: 'in', lines: [v(rice), v(novel), v(tv)].map((variantId) => ({ variantId, quantity: 100_000_000, unitCost: 1000 })) })).status).toBe(200);
    await till.sync();
    await handheld.sync();
  });
});

describe('shifts', () => {
  it('opens with a float; sending the same request again changes nothing', async () => {
    till.shiftId = randomUUID();
    const open = { employeeId: cashier.id, openedAt: now(), openingFloat: 50000 };
    const r = await call('put', `/shifts/${till.shiftId}`, till.as(cashier), open);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ id: till.shiftId, state: 'open', openedBy: cashier.id, openingFloat: 50000, expectedCash: 50000, sales: 0, difference: null });
    const again = await call('put', `/shifts/${till.shiftId}`, till.as(cashier), open);
    expect(again.body.data.version).toBe(1);
    expect((await db.query("select count(*) from audit_log where action = 'shift.open' and entity_id = $1", [till.shiftId])).rows[0].count).toBe('1');
    expect((await call('get', '/shifts/current', till.who)).body.data.id).toBe(till.shiftId);
    expect((await call('get', '/shifts/current', handheld.who)).body.data).toBe(null);
  });

  it('one open shift per terminal; each terminal has its own', async () => {
    expect((await call('put', `/shifts/${randomUUID()}`, till.as(cashier), { employeeId: cashier.id, openedAt: now(), openingFloat: 0 })).body.error).toBe('SHIFT_ALREADY_OPEN');
    handheld.shiftId = randomUUID();
    expect((await call('put', `/shifts/${handheld.shiftId}`, handheld.as(floor), { employeeId: floor.id, openedAt: now(), openingFloat: 0 })).status).toBe(200);
    expect((await call('get', '/shifts?state=open', owner)).body.data.total).toBe(2);
  });

  it('refuses a request under another name, without a terminal, or with nonsense', async () => {
    const id = randomUUID();
    const open = { employeeId: manager.id, openedAt: now(), openingFloat: 0 };
    expect((await call('put', `/shifts/${id}`, till.as(cashier), open)).body.error).toBe('NO_PERMISSION'); // the cashier's token, the manager's name
    expect((await call('put', `/shifts/${id}`, till.who, open)).body.error).toBe('NO_PERMISSION'); // nobody has typed a PIN
    expect((await call('put', `/shifts/${id}`, owner, open)).body.error).toBe('TERMINAL_NOT_BOUND'); // the back office has no drawer
    expect((await call('put', `/shifts/${id}`, till.as(cashier), { ...open, openingFloat: -1 })).body.error).toBe('VALIDATION');
    expect((await call('put', '/shifts/not-an-id', till.as(cashier), open)).status).toBe(400);
  });

  it('cash in, cash out and opening the drawer are recorded once each', async () => {
    const put = (id: string, body: object, who = till.as(cashier), shift = till.shiftId) => call('put', `/shifts/${shift}/movements/${id}`, who, { employeeId: cashier.id, at: now(), ...body });
    const inId = randomUUID();
    expect((await put(inId, { type: 'in', amount: 10000, reason: 'Change from the bank' })).status).toBe(200);
    expect((await put(inId, { type: 'in', amount: 10000, reason: 'Change from the bank' })).status).toBe(200);
    await put(randomUUID(), { type: 'out', amount: 3000, reason: 'Tea for the staff' });
    await put(randomUUID(), { type: 'drawer', amount: 0, reason: 'Customer wanted coins' });
    const s = (await call('get', `/shifts/${till.shiftId}`, till.who)).body.data;
    expect([s.cashIn, s.cashOut, s.expectedCash, s.movements.length]).toEqual([10000, 3000, 57000, 3]);

    expect((await put(randomUUID(), { type: 'drawer', amount: 500, reason: 'x' })).body.error).toBe('VALIDATION');
    expect((await put(randomUUID(), { type: 'out', amount: 0, reason: 'x' })).body.error).toBe('VALIDATION');
    expect((await put(randomUUID(), { type: 'out', amount: 100 })).body.error).toBe('VALIDATION'); // a reason is required
    expect((await put(randomUUID(), { type: 'in', amount: 100, reason: 'x' }, till.as(cashier), randomUUID())).body.error).toBe('SHIFT_NOT_FOUND');
    // the handheld's shift is not the till's to touch, and floor staff may not handle the drawer at all
    expect((await put(randomUUID(), { type: 'in', amount: 100, reason: 'x' }, till.as(cashier), handheld.shiftId)).body.error).toBe('SHIFT_NOT_FOUND');
    const byFloor = await call('put', `/shifts/${handheld.shiftId}/movements/${randomUUID()}`, handheld.as(floor), { employeeId: floor.id, at: now(), type: 'out', amount: 100, reason: 'x' });
    expect(byFloor.body.error).toBe('APPROVAL_REQUIRED'); // since chapter 17 a manager can lend this permission
  });
});

describe('a sale, online', () => {
  let first: { id: string; body: Record<string, any> };

  it('is stored exactly as the terminal priced and numbered it', async () => {
    first = till.sale(cashier, [{ variantId: v(rice), quantity: 2000 }, { variantId: v(novel), quantity: 1000 }, { quantity: 1000, open: { name: 'Carrier bag', price: 500 } }]);
    expect(first.body.invoiceNo).toBe(`SAL1-${till.code}-${fiscalYearOf(new Date())}-000001`);
    const r = await till.submit(cashier, first);
    expect(r.status).toBe(200);
    const s = r.body.data;
    expect(s).toMatchObject({
      id: first.id, invoiceNo: first.body.invoiceNo, serial: 1, offline: false, flagged: false, flags: [],
      status: 'completed', paymentStatus: 'paid', fulfilmentStatus: 'fulfilled',
      employeeId: cashier.id, shiftId: till.shiftId, total: 41500, vat: 1500, priceRev: till.rev, engine: 1,
    });
    expect(s.requestHash).toBeUndefined();
    expect(s.lines.map((l: any) => [l.lineNo, l.name, l.nameBn, l.open, l.quantity, l.price, l.total, l.vat, l.exempt])).toEqual([
      [1, 'Rice 1 kg', 'চাল ১ কেজি', false, 2000, 5500, 11000, 1435, false],
      [2, 'Novel', null, false, 1000, 30000, 30000, 0, true],
      [3, 'Carrier bag', null, true, 1000, 500, 500, 65, false],
    ]);
    // every number of every line is the terminal's own
    for (const [i, { id, ...numbers }] of first.body.result.lines.entries()) expect(s.lines[i]).toMatchObject({ lineId: id, ...numbers });
    expect(s.payments).toMatchObject([{ method: 'cash', amount: 41500, tendered: 50000, change: 8500 }]);
    expect(s.vatSummary).toEqual(first.body.result.totals.byVat);
  });

  it('can be read by id and by invoice number, by this shop only', async () => {
    expect((await call('get', `/sales/${first.id}`, till.who)).body.data.invoiceNo).toBe(first.body.invoiceNo);
    expect((await call('get', `/sales/by-invoice/${first.body.invoiceNo}`, owner)).body.data.id).toBe(first.id);
    expect((await call('get', `/sales/${first.id}`, other)).body.error).toBe('NOT_FOUND');
    expect((await call('get', `/sales/by-invoice/${first.body.invoiceNo}`, other)).body.error).toBe('NOT_FOUND');
    expect((await call('get', `/sales?shiftId=${till.shiftId}`, owner)).body.data.items.map((s: any) => s.invoiceNo)).toEqual([first.body.invoiceNo]);
  });

  it('counts in its shift: cash expected is float + cash in - cash out + cash sales', async () => {
    const s = (await call('get', `/shifts/${till.shiftId}`, till.who)).body.data;
    expect([s.sales, s.total, s.vat, s.cashSales, s.expectedCash]).toEqual([1, 41500, 1500, 41500, 98500]);
    expect(s.byMethod).toMatchObject([{ method: 'cash', name: 'Cash', payments: 1, gross: 41500, fee: 0, net: 41500 }]);
  });

  it('sent again it answers the same and stores nothing; another sale under its id is refused', async () => {
    const again = await till.submit(cashier, first);
    expect(again.status).toBe(200);
    expect(again.body.data.receivedAt).toBe((await call('get', `/sales/${first.id}`, owner)).body.data.receivedAt);
    expect(await countSales()).toBe(1);
    // even long after, with the shift's cashier gone home: a repeat is answered before anything is checked
    expect((await call('put', `/sales/${first.id}`, till.who, first.body)).status).toBe(200);
    const changed = { ...first.body, note: 'something else' };
    expect((await call('put', `/sales/${first.id}`, till.as(cashier), changed)).body.error).toBe('IDEMPOTENCY_KEY_REUSED');
    expect((await call('put', `/sales/${first.id}`, { ...other, device: 'counter' }, first.body)).status).toBeGreaterThanOrEqual(400);
  });

  it('with an out-of-date price it is refused before it exists; after a sync the same number is used', async () => {
    const stale = till.sale(cashier, [{ variantId: v(rice), quantity: 1000 }]);
    await call('patch', `/variants/${v(rice)}`, owner, { version: 1, price: 6000 });
    const r = await till.submit(cashier, stale);
    expect([r.status, r.body.error]).toEqual([409, 'SALE_PRICES_CHANGED']);
    expect(r.body.details.differences).toEqual([{ lineId: 'L1', reason: 'price_changed', submitted: 5500, current: 6000 }]);
    expect(r.body.details.rev).toBeGreaterThan(till.rev);
    expect(await countSales()).toBe(1);

    await till.sync();
    const fresh = till.sale(cashier, [{ variantId: v(rice), quantity: 1000 }]);
    expect(fresh.body.invoiceNo).toBe(stale.body.invoiceNo); // the refused sale did not use up a number
    expect((await till.submit(cashier, fresh)).body.data).toMatchObject({ serial: 2, total: 6000 });
  });

  it('is refused when its numbers do not add up or its payments do not settle it', async () => {
    const bend = async (change: (b: Record<string, any>) => void) => {
      const s = till.sale(cashier, [{ variantId: v(rice), quantity: 3000 }]);
      s.body = structuredClone(s.body);
      change(s.body);
      return till.submit(cashier, s);
    };
    // a total 10.00 lower than its lines: the classic way to pocket money
    let r = await bend((b) => { b.result.totals.total -= 1000; b.payments[0].amount -= 1000; b.payments[0].change += 1000; });
    expect([r.status, r.body.error]).toEqual([422, 'SALE_DOES_NOT_ADD_UP']);
    expect(r.body.details.issues).toEqual([{ field: 'totals.total', expected: 18000, actual: 17000 }, { field: 'totals.byVat', expected: 17000, actual: 18000 }]);
    // a discount that is not in the cart
    r = await bend((b) => { b.result.lines[0].manualDiscount = 500; b.result.lines[0].amount -= 500; });
    expect(r.body.error).toBe('SALE_DOES_NOT_ADD_UP');
    // a line dropped from the result
    r = await bend((b) => { b.cart.lines.push({ id: 'L2', variantId: v(novel), quantity: 1000 }); });
    expect(r.body.details.issues).toContainEqual({ lineId: 'L2', field: 'line', expected: 'L2', actual: null });

    expect((await bend((b) => { b.payments[0].amount -= 100; b.payments[0].change += 100; })).body.error).toBe('SALE_PAYMENT_MISMATCH');
    expect((await bend((b) => { b.payments[0].change += 100; })).body.error).toBe('SALE_PAYMENT_MISMATCH'); // tendered - change is not the amount
    expect((await bend((b) => { b.payments = []; })).body.error).toBe('SALE_PAYMENT_MISMATCH');
    expect((await bend((b) => { b.payments[0].methodId = 'cheque'; })).body.error).toBe('VALIDATION');
    expect((await bend((b) => { delete b.result.lines[0].vat; })).body.error).toBe('VALIDATION');
    expect(await countSales()).toBe(2);
  });

  it('checks the invoice number: this shop, this terminal, this fiscal year, never used', async () => {
    const withNo = (invoiceNo: string) => { const s = till.sale(cashier, [{ variantId: v(novel), quantity: 1000 }]); s.body.invoiceNo = invoiceNo; return till.submit(cashier, s); };
    const fy = fiscalYearOf(new Date());
    expect((await withNo(`SAL1-${handheld.code}-${fy}-000003`)).body.error).toBe('INVOICE_NUMBER_INVALID'); // the handheld's number
    expect((await withNo(`SAL2-${till.code}-${fy}-000003`)).body.error).toBe('INVOICE_NUMBER_INVALID');
    expect((await withNo(`SAL1-${till.code}-2021-000003`)).body.error).toBe('INVOICE_NUMBER_INVALID');
    expect((await withNo(`SAL1-${till.code}-${fy}-000000`)).body.error).toBe('INVOICE_NUMBER_INVALID');
    expect((await withNo('three')).body.error).toBe('VALIDATION');
    const taken = await withNo(`SAL1-${till.code}-${fy}-000001`);
    expect([taken.status, taken.body.error]).toEqual([409, 'INVOICE_NUMBER_TAKEN']);
    expect(await countSales()).toBe(2);
  });

  it('must come from the employee at the terminal, on an open shift, with a right clock', async () => {
    const s = () => till.sale(cashier, [{ variantId: v(novel), quantity: 1000 }]);
    expect((await till.submit(manager, s())).body.error).toBe('NO_PERMISSION'); // the manager's token, the cashier's name
    expect((await till.submit(null, s())).body.error).toBe('NO_PERMISSION');
    expect((await call('put', `/sales/${randomUUID()}`, owner, s().body)).body.error).toBe('TERMINAL_NOT_BOUND');
    expect((await call('put', `/sales/${randomUUID()}`, {}, s().body)).status).toBe(401);
    expect((await till.submit(cashier, till.sale(cashier, [{ variantId: v(novel), quantity: 1000 }], { at: ago(6) }))).body.error).toBe('PRICING_CLOCK_SKEW');
    expect((await till.submit(cashier, { ...s(), body: { ...s().body, shiftId: handheld.shiftId } })).body.error).toBe('SHIFT_NOT_FOUND');
    expect((await till.submit(cashier, { ...s(), body: { ...s().body, salespersonId: randomUUID() } })).body.error).toBe('VALIDATION');
    const served = await till.submit(cashier, { ...s(), body: { ...s().body, salespersonId: floor.id } });
    expect(served.body.data).toMatchObject({ employeeId: cashier.id, salespersonId: floor.id, serial: 3 });
  });

  it('a sale of nothing is settled without a payment line', async () => {
    const free = till.sale(cashier, [{ quantity: 1000, open: { name: 'Free sample', price: 0 } }]);
    expect(free.body.payments).toEqual([]);
    const r = await till.submit(cashier, free);
    expect([r.status, r.body.data.total, r.body.data.payments.length]).toEqual([200, 0, 0]);
  });
});

describe('what a cashier may not do alone', () => {
  it('a discount above the limit needs a manager, once', async () => {
    const lines = [{ variantId: v(novel), quantity: 1000, discount: { type: 'percent' as const, value: 11 } }];
    const alone = await till.submit(cashier, till.sale(cashier, lines));
    expect([alone.status, alone.body.error]).toEqual([403, 'APPROVAL_REQUIRED']);
    expect(alone.body.details).toEqual({ permission: 'POS_DISCOUNT_OVER_LIMIT', overLimit: [{ scope: 'item', lineId: 'L1', kind: 'percent', limit: 10, value: 11 }] });

    const authorisationId = await authorise('DISCOUNT_OVER_LIMIT');
    const approved = till.sale(cashier, lines, { approvals: [{ permission: 'DISCOUNT_OVER_LIMIT', authorisationId }] });
    const ok = await till.submit(cashier, approved);
    expect(ok.body.data).toMatchObject({ total: 26700, flagged: false, approvals: [{ permission: 'DISCOUNT_OVER_LIMIT', authorisationId }] });
    // the same approval does not cover a second sale
    const second = await till.submit(cashier, till.sale(cashier, lines, { approvals: [{ permission: 'DISCOUNT_OVER_LIMIT', authorisationId }] }));
    expect(second.body.error).toBe('APPROVAL_REQUIRED');
    // an approval for something else does not cover it either
    const wrong = await authorise('PRICE_CHANGE');
    expect((await till.submit(cashier, till.sale(cashier, lines, { approvals: [{ permission: 'DISCOUNT_OVER_LIMIT', authorisationId: wrong }] }))).body.error).toBe('APPROVAL_REQUIRED');
    // inside the limit nobody is asked
    expect((await till.submit(cashier, till.sale(cashier, [{ variantId: v(novel), quantity: 1000, discount: { type: 'percent', value: 10 } }]))).status).toBe(200);
  });

  it('a typed price needs PRICE_CHANGE; a manager has both and asks nobody', async () => {
    const lines = [{ variantId: v(rice), quantity: 1000, manualPrice: 5000 }];
    const alone = await till.submit(cashier, till.sale(cashier, lines));
    expect([alone.body.error, alone.body.details]).toEqual(['APPROVAL_REQUIRED', { permission: 'POS_PRICE_CHANGE' }]);
    const authorisationId = await authorise('PRICE_CHANGE');
    const ok = await till.submit(cashier, till.sale(cashier, lines, { approvals: [{ permission: 'PRICE_CHANGE', authorisationId }] }));
    expect(ok.body.data.lines[0]).toMatchObject({ price: 5000, priceChanged: true, total: 5000 });

    // the manager takes over the till for one sale: big discount and typed price, no approval
    const byManager = till.sale(manager, [{ variantId: v(rice), quantity: 1000, manualPrice: 4000 }, { variantId: v(novel), quantity: 1000, discount: { type: 'percent', value: 50 } }]);
    expect((await till.submit(manager, byManager)).body.data).toMatchObject({ employeeId: manager.id, total: 19000, flagged: false });
  });

  it('above the buyer-details threshold the invoice needs a name and a BIN', async () => {
    const lines = [{ variantId: v(tv), quantity: 1000 }];
    const without = await till.submit(cashier, till.sale(cashier, lines));
    expect([without.status, without.body.error, without.body.details]).toEqual([422, 'BUYER_DETAILS_REQUIRED', { threshold: 2_500_000 }]);
    expect((await till.submit(cashier, till.sale(cashier, lines, { buyer: { name: 'Karim Traders', bin: '12345' } }))).body.error).toBe('VALIDATION');
    const ok = await till.submit(cashier, till.sale(cashier, lines, { buyer: { name: 'Karim Traders', bin: '0012345678901' } }));
    expect(ok.body.data).toMatchObject({ total: 3_000_000, buyerName: 'Karim Traders', buyerBin: '0012345678901' });
  });
});

describe('many at once', () => {
  it('two terminals selling at the same moment do not wait for or disturb each other', async () => {
    const before = await countSales();
    const batch: Promise<any>[] = [];
    for (let i = 0; i < 12; i++) {
      // each terminal numbers its own sales, so it prepares them one after another ...
      const a = till.sale(cashier, [{ variantId: v(rice), quantity: 1000 * (i + 1) }]);
      a.body.invoiceNo = formatInvoiceNo('SAL1', till.code, fiscalYearOf(new Date()), till.serial + 1 + i);
      const b = handheld.sale(floor, [{ variantId: v(novel), quantity: 1000 }]);
      b.body.invoiceNo = formatInvoiceNo('SAL1', handheld.code, fiscalYearOf(new Date()), handheld.serial + 1 + i);
      // ... but they all reach the backend together
      batch.push(till.submit(cashier, a), handheld.submit(floor, b));
    }
    const results = await Promise.all(batch);
    expect(results.map((r) => r.status)).toEqual(Array(24).fill(200));
    expect(await countSales()).toBe(before + 24);
    expect(new Set(results.map((r) => r.body.data.invoiceNo)).size).toBe(24);
  });

  it('one sale sent five times at the same moment is stored once', async () => {
    const before = await countSales();
    const s = till.sale(cashier, [{ variantId: v(rice), quantity: 1000 }]);
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => call('put', `/sales/${s.id}`, till.as(cashier), s.body)));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(new Set(results.map((r) => r.body.data.receivedAt)).size).toBe(1);
    expect(await countSales()).toBe(before + 1);
    till.serial += 1;
    expect((await db.query('select count(*) from sale_payments where sale_id = $1', [s.id])).rows[0].count).toBe('1');
  });
});

let stale: { id: string; body: Record<string, any> };

describe('a sale made offline is stored as sold', () => {

  it('at the price it was sold at, with the change listed for the manager', async () => {
    // the till sells rice at 60.00; the price then goes to 65.00; the sale arrives twenty minutes later
    stale = till.sale(cashier, [{ variantId: v(rice), quantity: 2000 }, { variantId: v(novel), quantity: 1000 }], { at: ago(20), offline: true });
    await call('patch', `/variants/${v(rice)}`, owner, { version: 2, price: 6500 });
    const r = await till.submit(null, stale); // uploaded by the terminal itself: nobody needs to be signed in
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ offline: true, flagged: true, total: 42000, employeeId: cashier.id, priceRev: till.rev });
    expect(r.body.data.flags).toEqual([{ code: 'price_changed', lineId: 'L1', detail: { submitted: 6000, current: 6500 } }]);
    expect(r.body.data.lines[0]).toMatchObject({ price: 6000, total: 12000 }); // not re-priced
    expect(new Date(r.body.data.soldAt).getTime()).toBeLessThan(Date.now() - 19 * 60_000);
  });

  it('uploaded again it is the same sale', async () => {
    const before = await countSales();
    expect((await till.submit(null, stale)).body.data.flags).toHaveLength(1);
    expect(await countSales()).toBe(before);
    await till.sync();
  });

  it('an item taken off sale meanwhile, and a sale that does not add up, are flagged too', async () => {
    const gone = till.sale(cashier, [{ variantId: v(novel), quantity: 1000 }], { at: ago(30), offline: true });
    await call('post', '/products/batch/status', owner, { productIds: [novel.id], status: 'off_sale' });
    expect((await till.submit(null, gone)).body.data.flags).toEqual([{ code: 'off_sale', lineId: 'L1' }]);
    await call('post', '/products/batch/status', owner, { productIds: [novel.id], status: 'on_sale' });

    const short = till.sale(cashier, [{ variantId: v(rice), quantity: 1000 }], { at: ago(10), offline: true });
    short.body = structuredClone(short.body);
    short.body.result.totals.total -= 500;
    short.body.payments[0].amount -= 500;
    short.body.payments[0].tendered -= 500;
    const r = await till.submit(null, short);
    expect(r.status).toBe(200);
    expect(r.body.data.total).toBe(6000); // stored as submitted, wrong as it is
    expect(r.body.data.flags.map((f: any) => f.code)).toEqual(['does_not_add_up', 'total_mismatch']);
  });

  it('a discount over the limit needs the name of a manager who could approve it', async () => {
    const lines = [{ variantId: v(novel), quantity: 1000, discount: { type: 'percent' as const, value: 20 } }];
    const none = await till.submit(null, till.sale(cashier, lines, { at: ago(9), offline: true }));
    expect(none.body.data.flags).toMatchObject([{ code: 'approval_missing', detail: { permission: 'POS_DISCOUNT_OVER_LIMIT' } }]);
    const byCashier = await till.submit(null, till.sale(cashier, lines, { at: ago(8), offline: true, approvals: [{ permission: 'DISCOUNT_OVER_LIMIT', approvedBy: cashier.id }] }));
    expect(byCashier.body.data.flags.map((f: any) => f.code)).toEqual(['approval_missing']);
    const byManager = await till.submit(null, till.sale(cashier, lines, { at: ago(7), offline: true, approvals: [{ permission: 'DISCOUNT_OVER_LIMIT', approvedBy: manager.id }] }));
    expect(byManager.body.data).toMatchObject({ flagged: false, flags: [] });
  });

  it('is kept whoever it names, whatever number it carries, and without buyer details', async () => {
    const stranger = till.sale(cashier, [{ variantId: v(rice), quantity: 1000 }], { at: ago(6), offline: true, employeeId: randomUUID() });
    let r = await till.submit(null, stranger);
    expect(r.body.data).toMatchObject({ employeeId: null, flagged: true });
    expect(r.body.data.flags.map((f: any) => f.code)).toEqual(['employee_unknown']);

    const big = await till.submit(null, till.sale(cashier, [{ variantId: v(tv), quantity: 1000 }], { at: ago(5), offline: true }));
    expect(big.body.data.flags.map((f: any) => f.code)).toEqual(['buyer_details_missing']);

    // a number of another terminal
    const foreign = till.sale(cashier, [{ variantId: v(rice), quantity: 1000 }], { at: ago(4), offline: true });
    foreign.body.invoiceNo = `SAL1-ZZ-${fiscalYearOf(new Date())}-000001`;
    r = await till.submit(null, foreign);
    expect(r.body.data.flags.map((f: any) => f.code)).toEqual(['invoice_number_invalid']);

    // a number this terminal has already used: both sales are kept, the second marked
    const twice = till.sale(cashier, [{ variantId: v(rice), quantity: 1000 }], { at: ago(3), offline: true });
    twice.body.invoiceNo = stale.body.invoiceNo;
    r = await till.submit(null, twice);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ invoiceRepeat: true, flagged: true });
    expect(r.body.data.flags.map((f: any) => f.code)).toEqual(['invoice_repeat']);
    expect((await call('get', `/sales/by-invoice/${stale.body.invoiceNo}`, owner)).body.data.id).toBe(stale.id); // the original answers to the number
  });

  it('still needs its shift, a terminal and a well-formed body', async () => {
    const s = till.sale(cashier, [{ variantId: v(rice), quantity: 1000 }], { at: ago(2), offline: true });
    expect((await till.submit(null, { ...s, body: { ...s.body, shiftId: randomUUID() } })).body.error).toBe('SHIFT_NOT_FOUND');
    expect((await call('put', `/sales/${s.id}`, owner, s.body)).body.error).toBe('TERMINAL_NOT_BOUND');
    expect((await till.submit(null, { ...s, body: { ...s.body, cart: { ...s.body.cart, lines: [] } } })).body.error).toBe('VALIDATION');
    expect((await till.submit(null, s)).status).toBe(200); // the well-formed one goes through
  });
});

describe('a sale asked about online, then uploaded as an offline sale (OFF-16)', () => {
  it('is the same sale: the upload gets the first result and nothing is recorded twice', async () => {
    const before = await countSales();
    const s = till.sale(cashier, [{ variantId: v(rice), quantity: 1000 }]);
    const first = await till.submit(cashier, s); // the terminal never saw this answer
    expect(first.status).toBe(200);
    const later = await call('put', `/sales/${s.id}`, till.who, { ...s.body, offline: true }); // uploaded hours later, nobody signed in
    expect(later.status).toBe(200);
    expect(later.body.data).toMatchObject({ id: s.id, invoiceNo: s.body.invoiceNo, offline: false, flagged: false });
    expect(await countSales()).toBe(before + 1);
    // Anything else different under the same id is still a different sale.
    const other = await call('put', `/sales/${s.id}`, till.who, { ...s.body, offline: true, note: 'changed' });
    expect(other.body.error).toBe('IDEMPOTENCY_KEY_REUSED');
  });
});

describe('the names on the lines', () => {
  it('are the ones the terminal printed, when it says them; otherwise the catalogue\'s', async () => {
    const lines = [{ variantId: v(rice), quantity: 1000 }];
    const asPrinted = await till.submit(null, till.sale(cashier, lines, { at: ago(2), offline: true, names: { L1: { name: 'Rice, as it was called last week', nameBn: 'চাল' } } }));
    expect(asPrinted.status).toBe(200);
    expect(asPrinted.body.data.lines[0]).toMatchObject({ name: 'Rice, as it was called last week', nameBn: 'চাল' });
    const plain = await till.submit(null, till.sale(cashier, lines, { at: ago(1), offline: true }));
    expect(plain.body.data.lines[0].name).toBe(rice.name);
    // Online too: the receipt is the terminal's either way.
    const online = await till.submit(cashier, till.sale(cashier, lines, { names: { L1: { name: 'Rice (promo pack)' } } }));
    expect(online.body.data.lines[0]).toMatchObject({ name: 'Rice (promo pack)', nameBn: null });
    // A name for a line that is not in the sale does nothing, and an empty name is refused.
    expect((await till.submit(cashier, till.sale(cashier, lines, { names: { L9: { name: 'Nothing' } } }))).status).toBe(200);
    expect((await till.submit(cashier, till.sale(cashier, lines, { names: { L1: { name: ' ' } } }))).status).toBe(400);
  });
});

describe('a whole shift that happened offline', () => {
  it('is uploaded in order: shift, movements, sales, close', async () => {
    // the handheld's shift from earlier is closed first, online
    const closed = await call('put', `/shifts/${handheld.shiftId}/close`, handheld.as(floor), { employeeId: floor.id, closedAt: now(), countedCash: 12 * 30000 });
    expect(closed.body.error).toBe('APPROVAL_REQUIRED'); // floor staff may not close a shift alone
    const byManager = { ...handheld.who, employeeToken: (await call('post', '/pin/check', handheld.who, { pin: '1111' })).body.data.employeeToken };
    const done = await call('put', `/shifts/${handheld.shiftId}/close`, byManager, { employeeId: manager.id, closedAt: now(), countedCash: 12 * 30000 });
    expect(done.body.data).toMatchObject({ state: 'closed', closedBy: manager.id, expectedCash: 360000, difference: 0 });

    // then a shift the handheld ran with no connection at all
    handheld.shiftId = randomUUID();
    const up = (path: string, body: object) => call('put', path, handheld.who, { offline: true, ...body });
    expect((await up(`/shifts/${handheld.shiftId}`, { employeeId: floor.id, openedAt: ago(120), openingFloat: 20000 })).body.data).toMatchObject({ state: 'open', offline: true });
    // floor staff took 5.00 out for a rickshaw. Offline it happened, so it is recorded.
    expect((await up(`/shifts/${handheld.shiftId}/movements/${randomUUID()}`, { employeeId: floor.id, at: ago(100), type: 'out', amount: 500, reason: 'Rickshaw' })).status).toBe(200);
    const sale = handheld.sale(floor, [{ variantId: v(novel), quantity: 1000 }], { at: ago(90), offline: true });
    expect((await handheld.submit(null, sale)).body.data.flagged).toBe(false);
    const close = await up(`/shifts/${handheld.shiftId}/close`, { employeeId: floor.id, closedAt: ago(60), countedCash: 49000, note: 'End of the market day' });
    expect(close.body.data).toMatchObject({ state: 'closed', sales: 1, cashSales: 30000, cashOut: 500, expectedCash: 49500, countedCash: 49000, difference: -500 });

    // a sale of that shift that arrives after its close still lands in it
    const late = handheld.sale(floor, [{ variantId: v(novel), quantity: 1000 }], { at: ago(70), offline: true });
    expect((await handheld.submit(null, late)).status).toBe(200);
    const after = (await call('get', `/shifts/${handheld.shiftId}`, owner)).body.data;
    expect([after.sales, after.expectedCash, after.difference]).toEqual([2, 79500, -30500]);
  });
});

describe('the invoice sequence of each terminal', () => {
  it('lists the last number, the gaps and the repeats', async () => {
    const fy = fiscalYearOf(new Date());
    // the till sells three more, but the middle one is still on the terminal
    const a = till.sale(cashier, [{ variantId: v(rice), quantity: 1000 }]);
    await till.submit(cashier, a);
    const held = till.sale(cashier, [{ variantId: v(rice), quantity: 1000 }], { offline: true, at: ago(1) });
    till.serial += 1;
    const c = till.sale(cashier, [{ variantId: v(rice), quantity: 1000 }]);
    await till.submit(cashier, c);

    const mine = async () => (await call('get', '/sales/sequences', owner)).body.data.find((s: any) => s.terminalCode === till.code && s.fiscalYear === fy);
    let s = await mine();
    const missing = Number(held.body.invoiceNo.split('-')[3]);
    expect(s.last).toBe(missing + 1);
    expect(s.gaps).toEqual([{ from: missing, to: missing }]);
    // two numbers were used twice in the offline tests: serial 1 (sent under a made-up terminal code,
    // stored under the till that sent it) and the one deliberately repeated
    expect(s.repeats).toEqual([{ serial: 1, times: 2 }, { serial: Number(stale.body.invoiceNo.split('-')[3]), times: 2 }]);

    // the held sale arrives: the gap closes
    await till.submit(null, held);
    s = await mine();
    expect(s.gaps).toEqual([]);
    expect(s.sales).toBe(s.last + 2); // every number once, two of them twice
  });
});

describe('flagged sales', () => {
  it('are listed for the manager, who reviews each once', async () => {
    const open = (await call('get', '/sales?flagged=open&pageSize=100', owner)).body.data;
    expect(open.total).toBe(9);
    expect(new Set(open.items.flatMap((s: any) => s.flags.map((f: any) => f.code)))).toEqual(new Set([
      'price_changed', 'off_sale', 'does_not_add_up', 'total_mismatch', 'approval_missing', 'employee_unknown', 'buyer_details_missing', 'invoice_number_invalid', 'invoice_repeat',
    ]));
    const id = open.items[0].id;
    expect((await call('post', `/sales/${id}/review`, till.as(cashier), { note: 'fine' })).body.error).toBe('NO_PERMISSION');
    const reviewed = await call('post', `/sales/${id}/review`, till.as(manager), { note: 'Price change was announced late' });
    expect(reviewed.body.data).toMatchObject({ flagged: true, reviewedBy: manager.id, reviewNote: 'Price change was announced late' });
    expect((await call('post', `/sales/${id}/review`, owner, { note: 'second look' })).body.data.reviewNote).toBe('Price change was announced late');
    expect((await call('get', '/sales?flagged=open', owner)).body.data.total).toBe(8);
    expect((await call('get', '/sales?flagged=reviewed', owner)).body.data.total).toBe(1);
    expect((await call('get', '/sales?offline=true&pageSize=1', owner)).body.data.total).toBeGreaterThan(9);

    const clean = (await call('get', `/sales?shiftId=${till.shiftId}&pageSize=100`, owner)).body.data.items.find((s: any) => !s.flagged);
    expect((await call('post', `/sales/${clean.id}/review`, owner, { note: 'x' })).body.error).toBe('VALIDATION');
    expect((await call('post', `/sales/${id}/review`, other, { note: 'x' })).body.error).toBe('NOT_FOUND');
  });
});

describe('closing the shift', () => {
  it('compares the counted cash with what the sales and movements say', async () => {
    const before = (await call('get', `/shifts/${till.shiftId}`, till.who)).body.data;
    const paid = Number((await db.query("select coalesce(sum(amount), 0) as s from sale_payments where shift_id = $1 and method = 'cash'", [till.shiftId])).rows[0].s);
    expect(before.expectedCash).toBe(50000 + 10000 - 3000 + paid);

    const close = { employeeId: cashier.id, closedAt: now(), countedCash: before.expectedCash - 2000, note: 'Short 20.00' };
    const r = await call('put', `/shifts/${till.shiftId}/close`, till.as(cashier), close);
    expect(r.body.data).toMatchObject({ state: 'closed', closedBy: cashier.id, countedCash: before.expectedCash - 2000, difference: -2000, closeNote: 'Short 20.00' });
    // closing again, even with another count, changes nothing
    const again = await call('put', `/shifts/${till.shiftId}/close`, till.as(cashier), { ...close, countedCash: 1 });
    expect(again.body.data).toMatchObject({ countedCash: before.expectedCash - 2000, version: 2 });
  });

  it('after that the shift takes no online sale and no cash movement, and a new shift can open', async () => {
    expect((await till.submit(cashier, till.sale(cashier, [{ variantId: v(rice), quantity: 1000 }]))).body.error).toBe('SHIFT_CLOSED');
    const move = await call('put', `/shifts/${till.shiftId}/movements/${randomUUID()}`, till.as(cashier), { employeeId: cashier.id, at: now(), type: 'in', amount: 100, reason: 'x' });
    expect(move.body.error).toBe('SHIFT_CLOSED');
    expect((await call('get', '/shifts/current', till.who)).body.data).toBe(null);

    till.shiftId = randomUUID();
    expect((await call('put', `/shifts/${till.shiftId}`, till.as(cashier), { employeeId: cashier.id, openedAt: now(), openingFloat: 50000 })).body.data.state).toBe('open');
    const next = await till.submit(cashier, till.sale(cashier, [{ variantId: v(rice), quantity: 1000 }]));
    expect(next.status).toBe(200); // the numbers go on across shifts
    expect((await call('get', '/shifts?state=closed', owner)).body.data.total).toBe(3);
    expect((await call('get', `/shifts/${till.shiftId}`, other)).body.error).toBe('NOT_FOUND');
  });
});

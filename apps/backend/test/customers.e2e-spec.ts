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

// ----- the terminal: it sells and makes credit notes, as in refunds.e2e-spec -----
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

// Chapter 35: customers, and the store credit a shop owes them.
// AC-27: a refund to store credit, part of it spent on a new sale; the balance is right in
// the answer the receipt is printed from and in the ledger; refused where it cannot be checked.
const owner: Caller = { device: 'web' };
const other: Caller = { device: 'web' };
let till: Terminal;
let manager: Employee, cashier: Employee, floor: Employee;
let soap: string, tea: string; // variants: soap 40.00, tea 250.00
let amina: any, babul: any; // customers
let credit: any; // the shop's store credit method
let first: any; // Amina's first sale: three bars of soap, 120.00 in cash
const customer = async (id: string, who: Caller = owner) => (await call('get', `/customers/${id}`, who)).body.data;
const ledger = async (id: string) => (await call('get', `/customers/${id}/credit`, owner)).body.data;
const shift = async () => (await call('get', `/shifts/${till.shiftId}`, owner)).body.data;
const count = async (table: string) => Number((await db.query(`select count(*) from ${table} where shop_id = $1`, [owner.shopId])).rows[0].count);
const next = (ahead: number) => formatInvoiceNo('CUS1', till.code, fiscalYearOf(new Date()), till.serial + ahead);
// so much from the customer's credit and the rest in cash
const partly = (fromCredit: number) => (total: number) => [{ methodId: credit.id, amount: fromCredit }, till.cash(total - fromCredit)];

describe('setup', () => {
  it('a shop, a till, a manager, a cashier and someone from the floor', async () => {
    owner.token = (await call('post', '/auth/sign-up', {}, { name: 'Customer Owner', email: 'customer-owner@e2e.test', password: 'password-1' })).body.data.token;
    owner.shopId = (await call('post', '/shops', owner, { code: 'CUS1', name: 'Customer Shop' })).body.data.id;
    other.token = (await call('post', '/auth/sign-up', {}, { name: 'Other', email: 'customer-other@e2e.test', password: 'password-1' })).body.data.token;
    other.shopId = (await call('post', '/shops', other, { code: 'CUS2', name: 'Other Shop' })).body.data.id;
    const t1 = (await call('post', '/terminals', owner, { serial: 'CUS-D3-0001', name: 'Counter', deviceType: 'counter' })).body.data;
    till = new Terminal({ token: owner.token, shopId: owner.shopId, device: 'counter', serial: 'CUS-D3-0001' }, 'CUS1', t1.code);
    const roles = (await call('get', '/roles', owner)).body.data;
    const hire = async (name: string, pin: string, role: string): Promise<Employee> => {
      const e = (await call('post', '/employees', owner, { name, pin, roleIds: [roles.find((r: any) => r.key === role).id] })).body.data;
      return { id: e.id, token: (await call('post', '/pin/check', till.who, { pin })).body.data.employeeToken };
    };
    manager = await hire('Manager', '1111', 'shop_manager');
    cashier = await hire('Cashier', '2222', 'cashier');
    floor = await hire('Floor', '3333', 'floor_staff');

    const category = (await call('post', '/categories', owner, { name: 'Things' })).body.data;
    const pc = (await call('get', '/units', owner)).body.data.find((u: any) => u.symbol === 'pc').id;
    const make = async (name: string, price: number) => (await call('post', '/products', owner, { name, categoryId: category.id, unitId: pc, variants: [{ price, isDefault: true }] })).body.data.variants[0].id;
    soap = await make('Soap', 4000);
    tea = await make('Tea', 25000);
    expect((await call('put', `/stock-documents/${randomUUID()}`, owner, { type: 'in', lines: [soap, tea].map((variantId) => ({ variantId, quantity: 100_000_000, unitCost: 1000 })) })).status).toBe(200);
    await call('put', `/shifts/${till.shiftId}`, till.as(cashier), { employeeId: cashier.id, openedAt: new Date().toISOString(), openingFloat: 100000 });
  });

  it('store credit is a payment method the shop adds: one, without a fee, and it reaches the till', async () => {
    const made = await call('post', '/payment-methods', owner, { type: 'store_credit', name: 'Store credit', nameBn: 'স্টোর ক্রেডিট', feeRate: 0 });
    expect([made.status, made.body.data.type, made.body.data.feeRate]).toEqual([201, 'store_credit', 0]);
    const second = await call('post', '/payment-methods', owner, { type: 'store_credit', name: 'Credit again', feeRate: 0 });
    expect([second.status, second.body.error]).toEqual([409, 'STORE_CREDIT_METHOD_EXISTS']);
    // nobody charges a fee for it, and there is nothing for a cashier to type
    expect((await call('patch', `/payment-methods/${made.body.data.id}`, owner, { version: 1, feeRate: 150 })).body.error).toBe('VALIDATION');
    expect((await call('patch', `/payment-methods/${made.body.data.id}`, owner, { version: 1, requiresReference: true })).body.error).toBe('VALIDATION');
    expect((await call('post', '/payment-methods', other, { type: 'store_credit', name: 'Store credit', feeRate: 100 })).body.error).toBe('VALIDATION');
    // its place in the list can change like any method's
    expect((await call('patch', `/payment-methods/${made.body.data.id}`, owner, { version: 1, sortOrder: 5 })).body.data).toMatchObject({ version: 2, sortOrder: 5, type: 'store_credit' });
    await till.sync();
    credit = till.method('Store credit');
    expect(credit).toMatchObject({ type: 'store_credit', enabled: true });
  });
});

describe('customers', () => {
  it('a cashier adds a customer at the till: the phone is stored one way, the shop gives the code', async () => {
    const made = await call('post', '/customers', till.as(cashier), { name: 'Amina', phone: '+880 1712-345678', note: 'Pays on Fridays' });
    expect(made.status).toBe(201);
    amina = made.body.data;
    expect(amina).toMatchObject({ code: 'C0000001', name: 'Amina', phone: '01712345678', note: 'Pays on Fridays', creditBalance: 0, version: 1 });
    babul = (await call('post', '/customers', owner, { name: 'Babul Mia', phone: '01812345678' })).body.data;
    expect([babul.code, babul.note]).toEqual(['C0000002', null]);
  });

  it('one customer per phone, however the number is typed; what is no mobile number is refused', async () => {
    const again = await call('post', '/customers', till.as(cashier), { name: 'Amina again', phone: '8801712345678' });
    expect([again.status, again.body.error, again.body.details]).toEqual([409, 'CUSTOMER_PHONE_TAKEN', { customerId: amina.id, name: 'Amina' }]);
    for (const phone of ['12345', '02-9876543', '01212345678', '']) expect((await call('post', '/customers', owner, { name: 'X', phone })).body.error).toBe('VALIDATION');
    expect((await call('post', '/customers', owner, { name: '', phone: '01912345678' })).body.error).toBe('VALIDATION');
    // the same phone in another shop is another shop's customer
    expect((await call('post', '/customers', other, { name: 'Theirs', phone: '01712345678' })).body.data.code).toBe('C0000001');
  });

  it('someone who may not add customers can still look one up', async () => {
    const no = await call('post', '/customers', till.as(floor), { name: 'By the floor', phone: '01912345670' });
    expect([no.status, no.body.error]).toEqual([403, 'NO_PERMISSION']);
    expect((await call('get', '/customers?q=amina', till.as(floor))).body.data.items).toMatchObject([{ id: amina.id }]);
  });

  it('found by a piece of the name, a piece of the phone, the phone typed any way, or the code on the card', async () => {
    const find = async (q: string, who: Caller = owner) => (await call('get', `/customers?q=${encodeURIComponent(q)}`, who)).body.data.items.map((c: any) => c.name);
    expect(await find('mia')).toEqual(['Babul Mia']);
    expect(await find('2345')).toEqual(['Amina', 'Babul Mia']); // both numbers end in 12345678
    expect(await find('0171')).toEqual(['Amina']);
    expect(await find('+880 1812-345678')).toEqual(['Babul Mia']);
    expect(await find('c0000002')).toEqual(['Babul Mia']);
    expect(await find('nobody')).toEqual([]);
    expect(await find('amina', other)).toEqual([]);
    expect((await call('get', '/customers', owner)).body.data).toMatchObject({ total: 2, page: 1 });
    expect((await call('get', `/customers/${amina.id}`, other)).status).toBe(404);
  });

  it('an edit carries the version it loaded; what it does not send stays', async () => {
    const edited = (await call('patch', `/customers/${amina.id}`, till.as(cashier), { version: 1, name: 'Amina Begum' })).body.data;
    expect(edited).toMatchObject({ version: 2, name: 'Amina Begum', phone: '01712345678', note: 'Pays on Fridays', code: 'C0000001' });
    expect((await call('patch', `/customers/${amina.id}`, owner, { version: 1, name: 'Late' })).body.error).toBe('VERSION_CONFLICT');
    expect((await call('patch', `/customers/${amina.id}`, owner, { version: 2, phone: '01812345678' })).body.error).toBe('CUSTOMER_PHONE_TAKEN');
    expect((await call('patch', `/customers/${amina.id}`, owner, { version: 2, phone: 'not a phone' })).body.error).toBe('VALIDATION');
    expect((await call('patch', `/customers/${babul.id}`, owner, { version: 1, phone: '01812-345679' })).body.data).toMatchObject({ version: 2, phone: '01812345679' });
    expect((await call('patch', `/customers/${amina.id}`, till.as(floor), { version: 2, name: 'No' })).status).toBe(403);
    // the code and the balance are not fields of an edit
    const sneaky = (await call('patch', `/customers/${amina.id}`, owner, { version: 2, code: 'C9999999', creditBalance: 99999 })).body.data;
    expect(sneaky).toMatchObject({ version: 3, code: 'C0000001', creditBalance: 0 });
    amina = sneaky;
  });

  it('the customers a shop already had come in from a file: bad rows are reported, known phones skipped', async () => {
    const rows = [
      { name: 'Chanda', phone: '01912345678', note: 'From the old book' },
      { name: 'Chanda twice', phone: '+8801912345678' },
      { name: 'Amina under another name', phone: '01712345678' },
      { name: 'No phone', phone: '12345' },
      { name: '', phone: '01612345670' },
      { name: 'Dipu', phone: '01612345678' },
    ];
    const done = await call('post', '/customers/import', owner, { rows });
    expect(done.body.data).toEqual({ created: 2, skipped: 2, problems: [{ row: 4, reason: 'phone' }, { row: 5, reason: 'name' }] });
    const all = (await call('get', '/customers', owner)).body.data.items.map((c: any) => [c.code, c.name]);
    expect(all).toEqual([['C0000001', 'Amina Begum'], ['C0000002', 'Babul Mia'], ['C0000003', 'Chanda'], ['C0000004', 'Dipu']]);
    // the same file again adds nobody
    expect((await call('post', '/customers/import', owner, { rows })).body.data).toMatchObject({ created: 0, skipped: 4 });
    expect((await call('post', '/customers/import', till.as(floor), { rows })).status).toBe(403);
  });

  it('a customer taken off the list is gone from it, and the phone is free again', async () => {
    const eva = (await call('post', '/customers', owner, { name: 'Eva', phone: '01512345678' })).body.data;
    expect((await call('delete', `/customers/${eva.id}`, till.as(floor))).status).toBe(403);
    expect((await call('delete', `/customers/${eva.id}`, till.as(cashier))).body.data).toEqual({ deleted: true });
    expect((await call('get', `/customers/${eva.id}`, owner)).status).toBe(404);
    expect((await call('delete', `/customers/${eva.id}`, owner)).status).toBe(404);
    expect((await call('get', '/customers?q=eva', owner)).body.data.total).toBe(0);
    expect((await call('post', '/customers', owner, { name: 'Eva', phone: '01512345678' })).body.data.code).toBe('C0000006');
  });
});

describe('a sale to a customer', () => {
  it('names the customer, and is found again under them', async () => {
    const r = await till.sell(cashier, [{ variantId: soap, quantity: 3000 }], { customerId: amina.id });
    expect(r.status).toBe(200);
    first = r.body.data;
    expect([first.total, first.customerId, first.customer, first.storeCredit]).toEqual([12000, amina.id, { id: amina.id, code: 'C0000001', name: 'Amina Begum', phone: '01712345678' }, null]);
    await till.sell(cashier, [{ variantId: soap, quantity: 1000 }]); // somebody else's
    const hers = (await call('get', `/sales?customerId=${amina.id}`, owner)).body.data;
    expect([hers.total, hers.items[0].invoiceNo]).toEqual([1, first.invoiceNo]);
    expect(await customer(amina.id)).toMatchObject({ purchases: 1, spent: 12000, refunded: 0, creditBalance: 0 });
    expect((await customer(babul.id)).lastSoldAt).toBeNull();
  });

  it('a customer the backend does not know: refused while the cashier waits, stored without one when already sold', async () => {
    const before = await count('sales');
    const stranger = randomUUID();
    const online = await till.sell(cashier, [{ variantId: soap, quantity: 1000 }], { customerId: stranger });
    expect([online.status, online.body.error, await count('sales')]).toEqual([404, 'CUSTOMER_NOT_FOUND', before]);
    // another shop's customer is no customer here
    const theirs = (await call('get', '/customers', other)).body.data.items[0].id;
    expect((await till.sell(cashier, [{ variantId: soap, quantity: 1000 }], { customerId: theirs })).body.error).toBe('CUSTOMER_NOT_FOUND');
    const offline = await till.sell(cashier, [{ variantId: soap, quantity: 1000 }], { customerId: stranger, offline: true });
    expect(offline.status).toBe(200);
    expect([offline.body.data.customerId, offline.body.data.customer, offline.body.data.flags.map((f: any) => f.code)]).toEqual([null, null, ['customer_unknown']]);
  });
});

describe('AC-27: a refund to store credit, and part of it spent', () => {
  it('one bar back as store credit: nothing leaves the drawer, the answer and the ledger say 40.00', async () => {
    const before = await shift();
    const r = till.refund(manager, await till.fresh(first.id), [{ lineId: 'L1', quantity: 1000 }], {}, (total) => [{ methodId: credit.id, amount: total }]);
    const res = await till.submit(manager, r);
    expect(res.status).toBe(200);
    expect(res.body.data.payments).toMatchObject([{ method: 'store_credit', methodName: 'Store credit', amount: 4000, rounding: 0, status: 'done' }]);
    expect([res.body.data.storeCredit, res.body.data.customer]).toEqual([{ issued: 4000, balanceAfter: 4000 }, { id: amina.id, code: 'C0000001', name: 'Amina Begum', phone: '01712345678' }]);
    const l = await ledger(amina.id);
    expect(l.balance).toBe(4000);
    expect(l.items).toMatchObject([{ type: 'refund', amount: 4000, balanceAfter: 4000, creditNoteNo: r.body.creditNoteNo, refundId: r.id, invoiceNo: null, shopCode: 'CUS1', by: 'Manager', reason: null }]);
    const after = await shift();
    expect([after.cashRefunds, after.expectedCash]).toEqual([before.cashRefunds, before.expectedCash]);
    expect(after.refundsByMethod).toMatchObject([{ method: 'store_credit', name: 'Store credit', amount: 4000 }]);
    // the same credit note sent again gives the same answer and no second credit
    const again = await call('put', `/refunds/${r.id}`, till.as(manager), r.body);
    expect([again.status, again.body.data.storeCredit, (await ledger(amina.id)).total]).toEqual([200, { issued: 4000, balanceAfter: 4000 }, 1]);
    // the back office reads the same
    expect((await call('get', `/refunds/${r.id}`, owner)).body.data).toMatchObject({ storeCredit: { issued: 4000, balanceAfter: 4000 }, customer: { name: 'Amina Begum' } });
  });

  it('store credit for a sale that has no customer: refused; already done offline, it is stored and nothing is issued', async () => {
    const nobody = (await till.sell(cashier, [{ variantId: soap, quantity: 2000 }])).body.data;
    const refunds = await count('refunds');
    const online = await till.submit(manager, till.refund(manager, nobody, [{ lineId: 'L1', quantity: 1000 }], {}, (total) => [{ methodId: credit.id, amount: total }]));
    expect([online.status, online.body.error, await count('refunds')]).toEqual([409, 'STORE_CREDIT_NEEDS_CUSTOMER', refunds]);
    const offline = await till.submit(null, till.refund(manager, nobody, [{ lineId: 'L1', quantity: 1000 }], { offline: true }, (total) => [{ methodId: credit.id, amount: total }]));
    expect(offline.status).toBe(200);
    expect([offline.body.data.flags.map((f: any) => f.code), offline.body.data.storeCredit, offline.body.data.customer]).toEqual([['store_credit_no_customer'], null, null]);
    expect(await count('store_credit_entries')).toBe(1);
  });

  it('30.00 of it spent on tea, the rest in cash: the sale says 10.00 is left, and so does the ledger', async () => {
    const r = await till.sell(cashier, [{ variantId: tea, quantity: 1000 }], { customerId: amina.id }, partly(3000));
    expect(r.status).toBe(200);
    expect(r.body.data.payments).toMatchObject([{ method: 'store_credit', methodName: 'Store credit', amount: 3000, rounding: 0, feeRate: 0, net: 3000 }, { method: 'cash', amount: 22000 }]);
    expect(r.body.data.storeCredit).toEqual({ used: 3000, balanceAfter: 1000 });
    const l = await ledger(amina.id);
    expect([l.balance, l.total]).toEqual([1000, 2]);
    expect(l.items[0]).toMatchObject({ type: 'sale', amount: -3000, balanceAfter: 1000, invoiceNo: r.body.data.invoiceNo, saleId: r.body.data.id, creditNoteNo: null, by: 'Cashier' });
    expect((await customer(amina.id)).creditBalance).toBe(1000);
    expect((await shift()).byMethod.find((m: any) => m.method === 'store_credit')).toMatchObject({ payments: 1 });
  });

  it('more than the customer has: refused, and nothing of the sale is stored', async () => {
    const [sales, moves] = [await count('sales'), await count('stock_movements')];
    const r = await till.sell(cashier, [{ variantId: tea, quantity: 1000 }], { customerId: amina.id }, partly(1500));
    expect([r.status, r.body.error, r.body.details]).toEqual([409, 'STORE_CREDIT_INSUFFICIENT', { balance: 1000, wanted: 1500 }]);
    expect([await count('sales'), await count('stock_movements'), (await ledger(amina.id)).balance]).toEqual([sales, moves, 1000]);
  });

  it('store credit without a customer on the sale: refused; and it is always the credit of the customer on the sale', async () => {
    const r = await till.sell(cashier, [{ variantId: soap, quantity: 1000 }], {}, partly(1000));
    expect([r.status, r.body.error]).toEqual([409, 'STORE_CREDIT_NEEDS_CUSTOMER']);
    const his = await till.sell(cashier, [{ variantId: soap, quantity: 1000 }], { customerId: babul.id }, partly(1000));
    expect([his.status, his.body.error, his.body.details]).toEqual([409, 'STORE_CREDIT_INSUFFICIENT', { balance: 0, wanted: 1000 }]);
  });

  it('offline it cannot be checked: a sale that arrives paid that way is stored as sold, flagged, and the credit is taken', async () => {
    const r = await till.sell(cashier, [{ variantId: soap, quantity: 1000 }], { customerId: amina.id, offline: true }, partly(1500));
    expect(r.status).toBe(200);
    expect(r.body.data.flags.map((f: any) => f.code)).toEqual(['payment_needs_connection', 'store_credit_overdrawn']);
    expect(r.body.data.storeCredit).toEqual({ used: 1500, balanceAfter: -500 });
    expect((await customer(amina.id)).creditBalance).toBe(-500);
  });
});

describe('the balance by hand', () => {
  it('with a reason, by someone who may: an entry in the ledger like any other', async () => {
    const r = await call('post', `/customers/${amina.id}/credit`, owner, { amount: 1500, reason: 'Put right after an offline sale' });
    expect([r.status, r.body.data]).toEqual([201, { customerId: amina.id, amount: 1500, balance: 1000 }]);
    expect((await ledger(amina.id)).items[0]).toMatchObject({ type: 'adjustment', amount: 1500, balanceAfter: 1000, reason: 'Put right after an offline sale', by: 'Customer Owner', invoiceNo: null, creditNoteNo: null });
  });

  it('not without a reason, not of nothing, not below zero, not at the till', async () => {
    const bad = async (body: object, who: Caller = owner) => { const r = await call('post', `/customers/${amina.id}/credit`, who, body); return [r.status, r.body.error]; };
    expect(await bad({ amount: 500 })).toEqual([400, 'VALIDATION']);
    expect(await bad({ amount: 500, reason: ' ' })).toEqual([400, 'VALIDATION']);
    expect(await bad({ amount: 0, reason: 'Nothing' })).toEqual([400, 'VALIDATION']);
    expect(await bad({ amount: 10.5, reason: 'Half a poisha' })).toEqual([400, 'VALIDATION']);
    expect(await bad({ amount: -1001, reason: 'Too much' })).toEqual([409, 'STORE_CREDIT_INSUFFICIENT']);
    expect(await bad({ amount: 500, reason: 'A cashier' }, till.as(cashier))).toEqual([403, 'NO_PERMISSION']);
    expect(await bad({ amount: 500, reason: 'A manager at the till' }, till.as(manager))).toEqual([403, 'NO_PERMISSION']);
    expect((await call('post', `/customers/${amina.id}/credit`, other, { amount: 500, reason: 'Another shop' })).status).toBe(404);
    expect((await ledger(amina.id)).balance).toBe(1000);
  });
});

describe('the same credit cannot be spent twice', () => {
  it('two sales at the same moment, each for all of it: one is stored, one is refused', async () => {
    const lines = [{ variantId: soap, quantity: 1000 }];
    const both = await Promise.all([
      till.sell(cashier, lines, { customerId: amina.id, invoiceNo: next(1) }, partly(1000)),
      till.sell(cashier, lines, { customerId: amina.id, invoiceNo: next(2) }, partly(1000)),
    ]);
    expect(both.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 409]);
    expect(both.find((r) => r.status === 409)!.body.error).toBe('STORE_CREDIT_INSUFFICIENT');
    expect(both.find((r) => r.status === 200)!.body.data.storeCredit).toEqual({ used: 1000, balanceAfter: 0 });
    expect((await ledger(amina.id)).balance).toBe(0);
  });

  it('one sale sent twice takes its credit once', async () => {
    await call('post', `/customers/${amina.id}/credit`, owner, { amount: 2000, reason: 'A voucher from the opening day' });
    const fixed = { customerId: amina.id, id: randomUUID(), at: new Date().toISOString(), invoiceNo: next(1) };
    const a = await till.sell(cashier, [{ variantId: soap, quantity: 1000 }], fixed, partly(2000));
    const b = await till.sell(cashier, [{ variantId: soap, quantity: 1000 }], fixed, partly(2000));
    expect([a.status, b.status, b.body.data.storeCredit]).toEqual([200, 200, { used: 2000, balanceAfter: 0 }]);
    const l = await ledger(amina.id);
    expect([l.balance, l.items.filter((e: any) => e.saleId === fixed.id).length]).toEqual([0, 1]);
  });
});

describe('what the shop owes', () => {
  const dhaka = (ms: number) => new Date(Date.now() + ms + 6 * 3_600_000).toISOString().slice(0, 10);
  // yesterday to tomorrow: whatever the clock says, everything this file did is inside
  const range = () => `from=${dhaka(-86_400_000)}&to=${dhaka(86_400_000)}`;

  it('a customer who holds credit stays on the list', async () => {
    expect((await call('post', `/customers/${amina.id}/credit`, owner, { amount: 700, reason: 'Goodwill' })).body.data.balance).toBe(700);
    const r = await call('delete', `/customers/${amina.id}`, owner);
    expect([r.status, r.body.error]).toEqual([409, 'CUSTOMER_HAS_CREDIT']);
    expect((await call('get', '/customers?credit=true', owner)).body.data.items.map((c: any) => [c.name, c.creditBalance])).toEqual([['Amina Begum', 700]]);
  });

  it('the report: what is outstanding now, what was given, spent and adjusted', async () => {
    const r = (await call('get', `/reports/store-credit?${range()}`, owner)).body.data;
    expect(r).toMatchObject({
      outstanding: 700, customers: 1,
      issued: { entries: 1, amount: 4000 }, used: { entries: 4, amount: 7500 }, adjusted: { entries: 3, amount: 4200 },
      holders: [{ id: amina.id, code: 'C0000001', name: 'Amina Begum', phone: '01712345678', balance: 700 }],
    });
    // the ledger adds up to the balance
    expect((await ledger(amina.id)).items.reduce((a: number, e: any) => a + e.amount, 0)).toBe(700);
    expect((await call('get', `/reports/store-credit?${range()}`, other)).body.data).toMatchObject({ outstanding: 0, customers: 0, holders: [] });
    expect((await call('get', '/reports/store-credit', till.as(cashier))).status).toBe(403);
  });

  it('the customer page: what she bought and what came back, on her page and in the list', async () => {
    expect(await customer(amina.id)).toMatchObject({ purchases: 5, spent: 49000, refunded: 4000, creditBalance: 700 });
    expect((await call('get', `/sales?customerId=${amina.id}`, owner)).body.data.total).toBe(5);
    // the list carries the same figures for every customer, for the page and its file
    const list = (await call('get', '/customers', owner)).body.data.items.map((c: any) => [c.code, c.name, c.creditBalance, c.purchases, c.spent]);
    expect(list).toEqual([['C0000001', 'Amina Begum', 700, 5, 49000], ['C0000002', 'Babul Mia', 0, 0, 0], ['C0000003', 'Chanda', 0, 0, 0], ['C0000004', 'Dipu', 0, 0, 0], ['C0000006', 'Eva', 0, 0, 0]]);
  });

  it('store credit is a line of the payments report, and no money in the drawer', async () => {
    const r = (await call('get', `/reports/payments?${range()}`, owner)).body.data;
    expect(r.rows.find((x: any) => x.method === 'store_credit')).toMatchObject({ name: 'Store credit', payments: 4, gross: 7500, fee: 0, refunds: 2, refunded: 8000 });
    // two refunds: Amina's, and the offline one that named store credit for a sale without a customer.
    // That one is in the books as it was sent, flagged; the ledger above shows that only one gave credit.
  });
});

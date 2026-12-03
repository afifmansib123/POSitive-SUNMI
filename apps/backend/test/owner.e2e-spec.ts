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

// Chapter 37: the two shops of one owner. They are a group: customers and store credit are
// shared (POS-154, WS-070, WS-081, AC-36's balance), and the owner sees both side by side and
// together (HQ-001 to HQ-003, HQ-017, AC-20).
const owner: Caller = { device: 'web' };
const stranger: Caller = { device: 'web' };
type Shop = { id: string; who: Caller; till: Terminal; manager: Employee; cashier: Employee; soap: string; credit: any };
let one: Shop, two: Shop, theirs: Shop;
let amina: any;
const ledger = async (shop: Shop) => (await call('get', `/customers/${amina.id}/credit`, shop.who)).body.data;
const dhaka = (ms: number) => new Date(Date.now() + ms + 6 * 3_600_000).toISOString().slice(0, 10);
// yesterday to tomorrow: whatever the clock says, everything this file did is inside
const range = () => `from=${dhaka(-86_400_000)}&to=${dhaka(86_400_000)}`;

// A shop that can sell: a counter, a manager and a cashier, soap at 40.00 in stock, a store
// credit method, an open shift.
async function open(account: Caller, code: string): Promise<Shop> {
  const id = (await call('post', '/shops', account, { code, name: `Shop ${code}` })).body.data.id as string;
  const who: Caller = { ...account, shopId: id };
  const serial = `${code}-D3-0001`;
  const t = (await call('post', '/terminals', who, { serial, name: 'Counter', deviceType: 'counter' })).body.data;
  const till = new Terminal({ token: account.token, shopId: id, device: 'counter', serial }, code, t.code);
  const roles = (await call('get', '/roles', who)).body.data;
  const hire = async (name: string, pin: string, role: string): Promise<Employee> => {
    const e = (await call('post', '/employees', who, { name, pin, roleIds: [roles.find((r: any) => r.key === role).id] })).body.data;
    return { id: e.id, token: (await call('post', '/pin/check', till.who, { pin })).body.data.employeeToken };
  };
  const manager = await hire(`Manager ${code}`, '1111', 'shop_manager');
  const cashier = await hire(`Cashier ${code}`, '2222', 'cashier');
  const category = (await call('post', '/categories', who, { name: 'Things' })).body.data;
  const pc = (await call('get', '/units', who)).body.data.find((u: any) => u.symbol === 'pc').id;
  const soap = (await call('post', '/products', who, { name: 'Soap', categoryId: category.id, unitId: pc, variants: [{ price: 4000, isDefault: true }] })).body.data.variants[0].id as string;
  expect((await call('put', `/stock-documents/${randomUUID()}`, who, { type: 'in', lines: [{ variantId: soap, quantity: 100_000, unitCost: 3000 }] })).status).toBe(200);
  await call('post', '/payment-methods', who, { type: 'store_credit', name: 'Store credit', feeRate: 0 });
  await till.sync();
  await call('put', `/shifts/${till.shiftId}`, till.as(cashier), { employeeId: cashier.id, openedAt: new Date().toISOString(), openingFloat: 100000 });
  return { id, who, till, manager, cashier, soap, credit: till.method('Store credit') };
}
const partly = (shop: Shop, fromCredit: number) => (total: number) => [{ methodId: shop.credit.id, amount: fromCredit }, shop.till.cash(total - fromCredit)];

describe('the shops of one owner are a group', () => {
  it('a second shop joins the group of the first; another owner is another group', async () => {
    owner.token = (await call('post', '/auth/sign-up', {}, { name: 'Two Shops', email: 'two-shops@e2e.test', password: 'password-1' })).body.data.token;
    stranger.token = (await call('post', '/auth/sign-up', {}, { name: 'Stranger', email: 'two-shops-stranger@e2e.test', password: 'password-1' })).body.data.token;
    one = await open(owner, 'OWN1');
    two = await open(owner, 'OWN2');
    theirs = await open(stranger, 'OWN9');
    const groups = (await db.query(`select code, group_id = id as first, group_id from shops where code in ('OWN1', 'OWN2', 'OWN9') order by code`)).rows;
    expect(groups.map((g) => [g.code, g.first])).toEqual([['OWN1', true], ['OWN2', false], ['OWN9', true]]);
    expect(groups[1].group_id).toBe(one.id);
    expect((await call('get', '/owner/shops', owner)).body.data.map((s: any) => s.code)).toEqual(['OWN1', 'OWN2']);
    expect((await call('get', '/owner/shops', stranger)).body.data.map((s: any) => s.code)).toEqual(['OWN9']);
  });
});

describe('one customer record serves both shops (POS-154)', () => {
  it('written down in one shop, found in the other; the phone is one phone and the codes are one sequence', async () => {
    amina = (await call('post', '/customers', one.till.as(one.cashier), { name: 'Amina', phone: '01712345678' })).body.data;
    expect(amina.code).toBe('C0000001');
    const found = (await call('get', '/customers?q=0171234', two.till.as(two.cashier))).body.data.items;
    expect(found).toMatchObject([{ id: amina.id, code: 'C0000001', name: 'Amina' }]);
    expect((await call('get', `/customers/${amina.id}`, two.who)).body.data.name).toBe('Amina');
    const again = await call('post', '/customers', two.till.as(two.cashier), { name: 'Amina in shop two', phone: '+8801712345678' });
    expect([again.status, again.body.error, again.body.details]).toEqual([409, 'CUSTOMER_PHONE_TAKEN', { customerId: amina.id, name: 'Amina' }]);
    // the second shop's first customer is the group's second
    expect((await call('post', '/customers', two.who, { name: 'Babul', phone: '01812345678' })).body.data.code).toBe('C0000002');
    expect((await call('post', '/customers', one.who, { name: 'Chanda', phone: '01912345678' })).body.data.code).toBe('C0000003');
    expect((await call('get', '/customers', two.who)).body.data.items.map((c: any) => c.name)).toEqual(['Amina', 'Babul', 'Chanda']);
  });

  it('she is changed from either shop, under the version rule; a file brought in at the other shop skips her', async () => {
    const edited = (await call('patch', `/customers/${amina.id}`, two.till.as(two.cashier), { version: 1, name: 'Amina Begum' })).body.data;
    expect(edited).toMatchObject({ version: 2, name: 'Amina Begum', shopId: one.id });
    expect((await call('patch', `/customers/${amina.id}`, one.who, { version: 1, name: 'Late' })).body.error).toBe('VERSION_CONFLICT');
    const done = (await call('post', '/customers/import', two.who, { rows: [{ name: 'Amina again', phone: '01712345678' }, { name: 'Dipu', phone: '01612345678' }] })).body.data;
    expect(done).toEqual({ created: 1, skipped: 1, problems: [] });
    expect((await call('get', '/customers?q=dipu', one.who)).body.data.items.map((c: any) => c.code)).toEqual(['C0000004']);
  });

  it('another owner sees none of them, and has a sequence of their own', async () => {
    expect((await call('get', '/customers', theirs.who)).body.data.total).toBe(0);
    expect((await call('get', `/customers/${amina.id}`, theirs.who)).status).toBe(404);
    expect((await call('patch', `/customers/${amina.id}`, theirs.who, { version: 2, name: 'Not theirs' })).status).toBe(404);
    expect((await call('post', '/customers', theirs.who, { name: 'Their Amina', phone: '01712345678' })).body.data.code).toBe('C0000001');
    const r = await theirs.till.sell(theirs.cashier, [{ variantId: theirs.soap, quantity: 1000 }], { customerId: amina.id });
    expect([r.status, r.body.error]).toEqual([404, 'CUSTOMER_NOT_FOUND']);
  });
});

describe('AC-36: store credit given in shop one, spent in shop two', () => {
  let bought: any;
  it('she buys in shop one and brings one bar back for credit', async () => {
    bought = (await one.till.sell(one.cashier, [{ variantId: one.soap, quantity: 3000 }], { customerId: amina.id })).body.data;
    expect(bought.total).toBe(12000);
    const r = one.till.refund(one.manager, bought, [{ lineId: 'L1', quantity: 1000 }], {}, (total) => [{ methodId: one.credit.id, amount: total }]);
    expect((await one.till.submit(one.manager, r)).body.data.storeCredit).toEqual({ issued: 4000, balanceAfter: 4000 });
    // both shops say the same balance
    expect([(await ledger(one)).balance, (await ledger(two)).balance]).toEqual([4000, 4000]);
  });

  it('in shop two she pays 30.00 of a sale with it: the balance is right in both shops, and the ledger names the shop of each entry', async () => {
    const r = await two.till.sell(two.cashier, [{ variantId: two.soap, quantity: 2000 }], { customerId: amina.id }, partly(two, 3000));
    expect(r.status).toBe(200);
    expect([r.body.data.storeCredit, r.body.data.customer.name]).toEqual([{ used: 3000, balanceAfter: 1000 }, 'Amina Begum']);
    for (const shop of [one, two]) {
      const l = await ledger(shop);
      expect(l.balance).toBe(1000);
      expect(l.items.map((e: any) => [e.type, e.amount, e.balanceAfter, e.shopCode])).toEqual([['sale', -3000, 1000, 'OWN2'], ['refund', 4000, 4000, 'OWN1']]);
    }
    // her page counts what she bought anywhere in the group
    expect((await call('get', `/customers/${amina.id}`, one.who)).body.data).toMatchObject({ purchases: 2, spent: 20000, refunded: 4000, creditBalance: 1000 });
    // each shop lists the sales made in it
    expect((await call('get', `/sales?customerId=${amina.id}`, one.who)).body.data.items.map((s: any) => s.invoiceNo)).toEqual([bought.invoiceNo]);
    expect((await call('get', `/sales?customerId=${amina.id}`, two.who)).body.data.items.map((s: any) => s.invoiceNo)).toEqual([r.body.data.invoiceNo]);
  });

  it('what is owed is owed by the group; what moved is reported by the shop it moved in', async () => {
    const [a, b] = [(await call('get', `/reports/store-credit?${range()}`, one.who)).body.data, (await call('get', `/reports/store-credit?${range()}`, two.who)).body.data];
    expect([a.outstanding, a.customers, a.issued, a.used]).toEqual([1000, 1, { entries: 1, amount: 4000 }, { entries: 0, amount: 0 }]);
    expect([b.outstanding, b.customers, b.issued, b.used]).toEqual([1000, 1, { entries: 0, amount: 0 }, { entries: 1, amount: 3000 }]);
    expect((await call('get', `/reports/store-credit?${range()}`, theirs.who)).body.data).toMatchObject({ outstanding: 0, customers: 0 });
  });

  it('the last 10.00, asked for in both shops at the same moment: one sale is stored', async () => {
    const both = await Promise.all([one, two].map((shop) => shop.till.sell(shop.cashier, [{ variantId: shop.soap, quantity: 1000 }], { customerId: amina.id }, partly(shop, 1000))));
    expect(both.map((r) => r.status).sort((x, y) => x - y)).toEqual([200, 409]);
    expect(both.find((r) => r.status === 409)!.body.error).toBe('STORE_CREDIT_INSUFFICIENT');
    expect((await ledger(two)).balance).toBe(0);
  });

  it('a hand in either shop may put a balance right; the entry says where', async () => {
    expect((await call('post', `/customers/${amina.id}/credit`, two.who, { amount: 500, reason: 'Goodwill' })).body.data.balance).toBe(500);
    expect((await ledger(one)).items[0]).toMatchObject({ type: 'adjustment', amount: 500, shopCode: 'OWN2', by: 'Two Shops' });
    expect((await call('post', `/customers/${amina.id}/credit`, theirs.who, { amount: 500, reason: 'Not theirs' })).status).toBe(404);
  });
});

describe('the owner sees both shops, side by side and together (HQ-017)', () => {
  it('each shop\'s figures are those of its own reports, and together is their sum', async () => {
    const view = (await call('get', `/owner/view?${range()}`, owner)).body.data;
    expect(view.shops.map((s: any) => s.shop.code)).toEqual(['OWN1', 'OWN2']);
    const own = async (shop: Shop, report: string) => (await call('get', `/reports/${report}?${range()}`, shop.who)).body.data;
    for (const [i, shop] of [one, two].entries()) {
      const [o, p, v, s] = [await own(shop, 'overview'), await own(shop, 'payments'), await own(shop, 'vat'), await own(shop, 'stock')];
      const mine = view.shops[i];
      for (const k of ['sales', 'total', 'refunds', 'refundTotal', 'net', 'netVat', 'cost', 'profit']) expect([k, mine.overview[k]]).toEqual([k, o[k]]);
      expect(mine.payments.map((x: any) => [x.name, x.gross, x.expected])).toEqual(p.rows.map((x: any) => [x.name, x.gross, x.expected]));
      expect([mine.vat.netVat, mine.vat.netTotal]).toEqual([v.totals.netVat, v.totals.netTotal]);
      expect(mine.stock).toEqual(s.now);
    }
    const [a, b, t] = [view.shops[0], view.shops[1], view.together];
    // worked out by hand. Shop one: 3 bars (120.00), one came back (40.00), and one more if it won the last 10.00.
    // Shop two: 2 bars (80.00), and one more if it won. Between them: 6 bars sold, 240.00; 40.00 refunded.
    expect([a.overview.sales + b.overview.sales, t.overview.sales, t.overview.total, t.overview.refunds, t.overview.refundTotal, t.overview.net]).toEqual([3, 3, 24000, 1, 4000, 20000]);
    for (const k of ['total', 'netVat', 'cost', 'profit', 'flagged']) expect([k, t.overview[k]]).toEqual([k, a.overview[k] + b.overview[k]]);
    // 40.00 of store credit was spent between them (30.00 and the last 10.00), and it is one line
    expect(t.payments.find((x: any) => x.method === 'store_credit')).toMatchObject({ name: 'Store credit', payments: 2, gross: 4000 });
    expect(t.payments.find((x: any) => x.method === 'cash').gross).toBe(20000);
    expect(t.vat.netVat).toBe(a.vat.netVat + b.vat.netVat);
    expect(t.vat.byRate).toMatchObject([{ vatRate: 1500, exempt: false, vat: t.vat.netVat }]);
    // 200 bars came in at 30.00; 6 went out and 1 came back
    expect([t.stock.variants, t.stock.value, t.stock.negative]).toEqual([2, 195 * 3000, 0]);
  });

  it('is for the days asked, is refused for a bad range, and shows another owner only their own', async () => {
    const quiet = (await call('get', `/owner/view?from=${dhaka(-3 * 86_400_000)}&to=${dhaka(-2 * 86_400_000)}`, owner)).body.data;
    expect([quiet.together.overview.sales, quiet.together.overview.total, quiet.together.payments]).toEqual([0, 0, []]);
    expect(quiet.together.stock.value).toBe(195 * 3000); // the stock is as of now, whatever days are asked
    expect((await call('get', `/owner/view?from=${dhaka(86_400_000)}&to=${dhaka(-86_400_000)}`, owner)).body.error).toBe('VALIDATION');
    const other = (await call('get', `/owner/view?${range()}`, stranger)).body.data;
    expect([other.shops.map((s: any) => s.shop.code), other.together.overview.sales]).toEqual([['OWN9'], 0]);
  });

  it('is not for an employee, whatever their role: only for who owns the shops', async () => {
    const roles = (await call('get', '/roles', one.who)).body.data;
    await call('post', '/employees', one.who, { name: 'Web Manager', pin: '5555', roleIds: [roles.find((r: any) => r.key === 'shop_manager').id], login: { email: 'two-shops-manager@e2e.test', password: 'password-1' } });
    const token = (await call('post', '/auth/sign-in', {}, { login: 'two-shops-manager@e2e.test', password: 'password-1' })).body.data.token;
    const r = await call('get', `/owner/view?${range()}`, { token, device: 'web' });
    expect([r.status, r.body.error]).toEqual([403, 'NO_SHOP_ACCESS']);
    expect((await call('get', '/owner/shops', { token, device: 'web' })).body.data).toEqual([]);
    expect((await call('get', '/owner/view', { device: 'web' })).status).toBe(401);
  });
});

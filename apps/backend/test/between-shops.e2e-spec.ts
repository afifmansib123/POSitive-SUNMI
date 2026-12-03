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

// Chapter 40: a sale of one shop taken back at the other, and what the shops then owe each
// other (POS-134, HQ-023, AC-18, the rest of AC-36).
//
// The figures, worked out by hand before any of this ran. Soap sells at 40.00 (VAT inside).
// Shop one bought it at 30.00, shop two at 20.00 and holds 10. Every bar of shop one's that
// comes back in shop two enters shop two's stock at 30.00, so shop two's average moves:
//   10 at 20.00 + 1 at 30.00 = 230.00 / 11 = 20.909 -> 20.91
//   11 at 20.91 + 1 at 30.00 = 260.01 / 12 = 21.6675 -> 21.67
//   12 at 21.67 + 1 at 30.00 = 290.04 / 13 = 22.3108 -> 22.31
//   13 at 22.31 + 1 at 30.00 = 320.03 / 14 = 22.8593 -> 22.86
//   14 at 22.86 + 1 at 30.00 = 350.04 / 15 = 23.336  -> 23.34
//   15 at 23.34 + 1 at 30.00 = 380.10 / 16 = 23.756  -> 23.76
// What shop one owes shop two for returns grows by 40.00 with each of them (the last one by
// 60.00: a soap and a biscuit), whatever way the money went back: 40, 80, 120, 160, 200, 260.
const owner: Caller = { device: 'web' };
const stranger: Caller = { device: 'web' };
type Shop = { id: string; code: string; who: Caller; till: Terminal; manager: Employee; cashier: Employee; credit: any };
let one: Shop, two: Shop, theirs: Shop;
let soap: string, tea: string, biscuit: string; // the variants, as shop one (the list) has them
let amina: any;
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const dhaka = (ms: number) => new Date(Date.now() + ms + 6 * 3_600_000).toISOString().slice(0, 10);
// yesterday to tomorrow: whatever the clock says, everything this file did is inside
const range = () => `from=${dhaka(-86_400_000)}&to=${dhaka(86_400_000)}`;

// A shop with a counter, a manager, a cashier and a store credit method. No products: shop
// one makes the list, shop two gets it by a push.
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
  await call('post', '/payment-methods', who, { type: 'store_credit', name: 'Store credit', feeRate: 0 });
  return { id, code, who, till, manager, cashier, credit: null };
}
// The till takes the catalogue and opens its shift.
async function start(shop: Shop) {
  await shop.till.sync();
  shop.credit = shop.till.method('Store credit');
  expect((await call('put', `/shifts/${shop.till.shiftId}`, shop.till.as(shop.cashier), { employeeId: shop.cashier.id, openedAt: new Date().toISOString(), openingFloat: 100000 })).status).toBe(200);
}
const make = async (s: Shop, name: string, price: number) => {
  const category = (await call('get', '/categories', s.who)).body.data.find((c: any) => c.name === 'Things') ?? (await call('post', '/categories', s.who, { name: 'Things' })).body.data;
  const pc = (await call('get', '/units', s.who)).body.data.find((u: any) => u.symbol === 'pc').id;
  return (await call('post', '/products', s.who, { name, categoryId: category.id, unitId: pc, variants: [{ price, isDefault: true }] })).body.data.variants[0].id as string;
};
const push = async (target: Shop) => {
  const id = randomUUID();
  expect((await call('put', `/owner/catalogue/pushes/${id}`, owner, { targetShopId: target.id, prices: true })).status).toBe(200);
  for (let i = 0; i < 200; i++) {
    const now = (await call('get', `/owner/catalogue/pushes/${id}`, owner)).body.data;
    if (now.status !== 'running') return now;
    await sleep(50);
  }
  throw new Error('the push did not finish');
};
// The same thing in another shop: the variant tied to the list's.
const there = async (s: Shop, variantId: string) => (await db.query('select id from variants where shop_id = $1 and source_id = $2 and deleted_at is null', [s.id, variantId])).rows[0]?.id as string;
const stockIn = async (s: Shop, variantId: string, quantity: number, unitCost: number) =>
  expect((await call('put', `/stock-documents/${randomUUID()}`, s.who, { type: 'in', lines: [{ variantId, quantity, unitCost }] })).status).toBe(200);
// [quantity, average cost] as the database has it.
const level = async (s: Shop, variantId: string) => {
  const [r] = (await db.query('select quantity::int, avg_cost::int from stock_levels where shop_id = $1 and variant_id = $2', [s.id, variantId])).rows;
  return r ? [r.quantity, r.avg_cost] : null;
};
const moves = async (documentId: string) => (await db.query('select s.code, m.type, m.quantity::int, m.balance_after::int as balance, m.unit_cost::int as cost, m.note from stock_movements m join shops s on s.id = m.shop_id where m.document_id = $1 order by m.quantity desc', [documentId])).rows.map((m) => [m.code, m.type, m.quantity, m.balance, m.cost, m.note]);
const stored = async (saleId: string) => (await db.query('select s.code, o.code as other, r.total::int, r.flagged from refunds r join shops s on s.id = r.shop_id left join shops o on o.id = r.other_shop_id where r.sale_id = $1 order by r.received_at', [saleId])).rows.map((r) => [r.code, r.other, r.total, r.flagged]);
// A sale of shop one, as shop two's till finds it: by its number.
const found = async (at: Shop, invoiceNo: string) => (await call('get', `/sales/by-invoice/${invoiceNo}`, at.till.as(at.cashier))).body.data;
const sellSoap = async (quantity = 1000, over: Record<string, any> = {}) => {
  const r = await one.till.sell(one.cashier, [{ variantId: soap, quantity }], over);
  expect(r.status).toBe(200);
  return r.body.data;
};
const settle = async (who: Caller = owner, days = range()) => (await call('get', `/owner/settlement?${days}`, who)).body.data;
// [what shop one owes shop two: returns, store credit], [the other way], and what is left: who pays whom how much
const owed = async () => {
  const [p] = (await settle()).pairs;
  return [[p.aOwesB.returns, p.aOwesB.credit, p.aOwesB.total], [p.bOwesA.returns, p.bOwesA.credit, p.bOwesA.total], p.net ? [p.net.from.code, p.net.to.code, p.net.amount] : null];
};

describe('setup', () => {
  it('an owner with two shops and one list; somebody else', async () => {
    owner.token = (await call('post', '/auth/sign-up', {}, { name: 'Between Owner', email: 'between-owner@e2e.test', password: 'password-1' })).body.data.token;
    stranger.token = (await call('post', '/auth/sign-up', {}, { name: 'Between Stranger', email: 'between-stranger@e2e.test', password: 'password-1' })).body.data.token;
    one = await open(owner, 'BTW1');
    two = await open(owner, 'BTW2');
    theirs = await open(stranger, 'BTW9');
    soap = await make(one, 'Soap', 4000);
    tea = await make(one, 'Tea', 25000);
    expect((await push(two)).status).toBe('done');
    biscuit = await make(one, 'Biscuit', 2000); // on the list, not yet in shop two
    await stockIn(one, soap, 100_000, 3000);
    await stockIn(one, tea, 10_000, 20000);
    await stockIn(one, biscuit, 10_000, 1000);
    await stockIn(two, await there(two, soap), 10_000, 2000);
    await stockIn(two, await there(two, tea), 10_000, 26000);
    await make(theirs, 'Soap', 4000);
    for (const s of [one, two, theirs]) await start(s);
    amina = (await call('post', '/customers', one.who, { name: 'Amina', phone: '01711000040' })).body.data;
    expect(await settle()).toMatchObject({ shops: [{ code: 'BTW1' }, { code: 'BTW2' }], returns: [], credit: [] });
    expect(await owed()).toEqual([[0, 0, 0], [0, 0, 0], null]);
  });
});

describe('sell in shop one, return in shop two (AC-18)', () => {
  let sale: any, seen: any, note: any;
  it('shop two finds the sale by its number: who sold it, no method of the other shop, every line it can take', async () => {
    sale = await sellSoap(3000);
    expect(sale.total).toBe(12000);
    seen = await found(two, sale.invoiceNo);
    expect(seen).toMatchObject({ id: sale.id, shopId: one.id, invoiceNo: sale.invoiceNo, total: 12000, otherShop: { id: one.id, code: 'BTW1', name: 'Shop BTW1' } });
    expect(seen.lines).toMatchObject([{ lineId: 'L1', variantId: soap, quantity: 3000, returned: 0, notHere: false }]);
    expect(seen.payments).toMatchObject([{ method: 'cash', methodId: null, amount: 12000 }]);
    // shop one finds its own sale as before, and the page of a sale stays one shop's
    const own = await found(one, sale.invoiceNo);
    expect([own.otherShop, own.lines[0].notHere, own.payments[0].methodId]).toEqual([undefined, undefined, one.till.method('Cash').id]);
    expect((await call('get', `/sales/${sale.id}`, two.who)).status).toBe(404);
    expect((await call('get', `/sales/by-invoice/${sale.invoiceNo}`, theirs.till.as(theirs.cashier))).status).toBe(404);
    expect((await call('get', '/sales/by-invoice/BTW1-T1-2627-999999', two.till.as(two.cashier))).status).toBe(404);
  });

  it('one bar back for cash: the credit note, the money and the stock are shop two\'s', async () => {
    const r = two.till.refund(two.manager, seen, [{ lineId: 'L1', quantity: 1000 }]);
    const res = await two.till.submit(two.manager, r);
    expect(res.status).toBe(200);
    note = res.body.data;
    expect(note).toMatchObject({ id: r.id, shopId: two.id, otherShopId: one.id, saleId: sale.id, invoiceNo: sale.invoiceNo, total: 4000, flagged: false, creditNoteNo: r.body.creditNoteNo });
    expect(note.creditNoteNo.startsWith('BTW2-T1-')).toBe(true);
    expect(note.payments).toMatchObject([{ method: 'cash', methodId: two.till.method('Cash').id, amount: 4000, originalPaymentId: null }]);
    // 10 at 20.00 and 1 at 30.00: 11 at 20.91, in shop two, on shop two's row of the soap
    const mine = await there(two, soap);
    expect(await level(two, mine)).toEqual([11000, 2091]);
    expect(await moves(r.id)).toEqual([['BTW2', 'refund', 1000, 11000, 3000, `sold at another shop: ${sale.invoiceNo}`]]);
    // shop one: its stock is as the sale left it
    expect(await level(one, soap)).toEqual([97000, 3000]);
  });

  it('shop one\'s reports do not know of it; shop two\'s have a refund and no sale', async () => {
    const [a, b] = [(await call('get', `/reports/overview?${range()}`, one.who)).body.data, (await call('get', `/reports/overview?${range()}`, two.who)).body.data];
    expect([a.sales, a.total, a.refunds, a.refundTotal, a.net]).toEqual([1, 12000, 0, 0, 12000]);
    expect([b.sales, b.total, b.refunds, b.refundTotal, b.net]).toEqual([0, 0, 1, 4000, -4000]);
    const cash = (await call('get', `/reports/payments?${range()}`, two.who)).body.data.rows.find((x: any) => x.method === 'cash');
    expect([cash.refunds, cash.refunded, cash.expected]).toEqual([1, 4000, -4000]);
    // the drawer of shop two gave the 40.00
    const shift = (await call('get', `/shifts/${two.till.shiftId}`, two.who)).body.data;
    expect([shift.cashRefunds, shift.expectedCash]).toEqual([4000, 100000 - 4000]);
  });

  it('each shop reads its own document: the sale says where a bar came back, the credit note says who sold it', async () => {
    const page = (await call('get', `/sales/${sale.id}`, one.who)).body.data;
    expect([page.refunded, page.lines[0].returned]).toEqual([4000, 1000]);
    expect(page.creditNotes).toMatchObject([{ id: note.id, creditNoteNo: note.creditNoteNo, total: 4000, takenBackAt: { id: two.id, code: 'BTW2', name: 'Shop BTW2' } }]);
    expect((await call('get', `/refunds/${note.id}`, one.who)).status).toBe(404); // not opened from the other shop
    expect((await call('get', `/refunds?saleId=${sale.id}`, one.who)).body.data.total).toBe(0);
    expect((await call('get', `/refunds/${note.id}`, two.who)).body.data).toMatchObject({ otherShopId: one.id, otherShop: { code: 'BTW1', name: 'Shop BTW1' }, invoiceNo: sale.invoiceNo, lines: [{ name: 'Soap', quantity: 1000 }] });
    expect((await call('get', '/refunds', two.who)).body.data.items).toMatchObject([{ id: note.id, otherShopId: one.id, otherShopCode: 'BTW1', otherShopName: 'Shop BTW1', invoiceNo: sale.invoiceNo }]);
  });

  it('the owner sees the amount to settle: shop one owes shop two the 40.00', async () => {
    const view = (await call('get', `/owner/view?${range()}`, owner)).body.data;
    expect(view.settle).toEqual([{
      a: { id: one.id, code: 'BTW1', name: 'Shop BTW1', nameBn: null }, b: { id: two.id, code: 'BTW2', name: 'Shop BTW2', nameBn: null },
      aOwesB: { returns: 4000, credit: 0, total: 4000 }, bOwesA: { returns: 0, credit: 0, total: 0 },
      net: { from: { id: one.id, code: 'BTW1', name: 'Shop BTW1', nameBn: null }, to: { id: two.id, code: 'BTW2', name: 'Shop BTW2', nameBn: null }, amount: 4000 },
    }]);
    const listed = await settle();
    expect(listed.pairs).toEqual(view.settle);
    expect(listed.returns).toMatchObject([{ id: note.id, creditNoteNo: note.creditNoteNo, invoiceNo: sale.invoiceNo, kind: 'refund', total: 4000, soldIn: { code: 'BTW1' }, returnedIn: { code: 'BTW2' }, paid: [{ method: 'cash', name: 'Cash', amount: 4000 }] }]);
    expect(listed.credit).toEqual([]);
  });

  it('what is left of the sale is counted across both shops', async () => {
    // one more bar comes back where it was sold: an ordinary return, nothing to settle
    const home = await one.till.submit(one.manager, one.till.refund(one.manager, await one.till.fresh(sale.id), [{ lineId: 'L1', quantity: 1000 }]));
    expect([home.status, home.body.data.otherShopId]).toEqual([200, null]);
    expect(await level(one, soap)).toEqual([98000, 3000]);
    // two of three are back. Shop two is asked for two more (built from what it saw earlier): one too many
    const tooMany = await two.till.submit(two.manager, two.till.refund(two.manager, seen, [{ lineId: 'L1', quantity: 2000 }]));
    expect([tooMany.status, tooMany.body.error, tooMany.body.details]).toEqual([409, 'REFUND_EXCEEDS_SALE', { lineId: 'L1', sold: 3000, returnedBefore: 2000, returning: 2000 }]);
    const now = await found(two, sale.invoiceNo);
    expect([now.refunded, now.lines[0].returned]).toEqual([8000, 2000]);
    const last = await two.till.submit(two.manager, two.till.refund(two.manager, now, [{ lineId: 'L1', quantity: 1000 }]));
    expect(last.status).toBe(200);
    expect(await stored(sale.id)).toEqual([['BTW2', 'BTW1', 4000, false], ['BTW1', null, 4000, false], ['BTW2', 'BTW1', 4000, false]]);
    // 11 at 20.91 and 1 at 30.00: 12 at 21.67
    expect(await level(two, await there(two, soap))).toEqual([12000, 2167]);
    expect(await owed()).toEqual([[8000, 0, 8000], [0, 0, 0], ['BTW1', 'BTW2', 8000]]);
    const nothing = await two.till.submit(two.manager, two.till.refund(two.manager, now, [{ lineId: 'L1', quantity: 1000 }]));
    expect([nothing.status, nothing.body.error]).toEqual([409, 'REFUND_EXCEEDS_SALE']);
  });
});

describe('asked twice', () => {
  it('the same bar asked back twice at the same moment, and the same credit note sent twice: one credit note', async () => {
    const sale = await sellSoap();
    const seen = await found(two, sale.invoiceNo);
    const number = (n: number) => formatCreditNoteNo('BTW2', two.till.code, fiscalYearOf(new Date()), two.till.creditSerial + n);
    const [a, b] = [1, 2].map((n) => two.till.refund(two.manager, seen, [{ lineId: 'L1', quantity: 1000 }], { creditNoteNo: number(n) }));
    const both = await Promise.all([two.till.submit(two.manager, a!), two.till.submit(two.manager, b!)]);
    expect(both.map((r) => r.status).sort((x, y) => x - y)).toEqual([200, 409]);
    expect(both.find((r) => r.status === 409)!.body.error).toBe('REFUND_EXCEEDS_SALE');
    const won = both[0]!.status === 200 ? a! : b!;
    const again = await Promise.all([two.till.submit(two.manager, won), two.till.submit(two.manager, won)]);
    expect(again.map((r) => [r.status, r.body.data.id])).toEqual([[200, won.id], [200, won.id]]);
    expect(await stored(sale.id)).toEqual([['BTW2', 'BTW1', 4000, false]]);
    // 12 at 21.67 and 1 at 30.00: 13 at 22.31. Once.
    expect(await level(two, await there(two, soap))).toEqual([13000, 2231]);
    expect(await owed()).toEqual([[12000, 0, 12000], [0, 0, 0], ['BTW1', 'BTW2', 12000]]);
  });
});

describe('an exchange in shop two', () => {
  it('shop one\'s soap for shop two\'s tea: the credit goes into a sale of shop two, and shop one owes it', async () => {
    const sale = await sellSoap();
    const seen = await found(two, sale.invoiceNo);
    const newSaleId = randomUUID();
    const back = two.till.refund(two.manager, seen, [{ lineId: 'L1', quantity: 1000 }], { kind: 'exchange', reason: 'Exchanged for tea' }, (t) => [{ exchangeSaleId: newSaleId, amount: t }]);
    const credit = await two.till.submit(two.manager, back);
    expect(credit.body.data).toMatchObject({ kind: 'exchange', total: 4000, otherShopId: one.id, payments: [{ method: 'exchange', amount: 4000, exchangeSaleId: newSaleId }] });
    // tea at 250.00: 40.00 from the exchange, 210.00 in cash
    const tea2 = await there(two, tea);
    const out = await two.till.sell(two.cashier, [{ variantId: tea2, quantity: 1000 }], { id: newSaleId }, (t) => [{ exchangeRefundId: back.id, amount: 4000 }, two.till.cash(t - 4000)]);
    expect(out.status).toBe(200);
    expect(out.body.data.payments.map((p: any) => [p.method, p.amount])).toEqual([['exchange', 4000], ['cash', 21000]]);
    expect(out.body.data.shopId).toBe(two.id);
    // 13 at 22.31 and 1 at 30.00: 14 at 22.86; one tea less
    expect(await level(two, await there(two, soap))).toEqual([14000, 2286]);
    expect(await level(two, tea2)).toEqual([9000, 26000]);
    expect(await owed()).toEqual([[16000, 0, 16000], [0, 0, 0], ['BTW1', 'BTW2', 16000]]);
    expect((await settle()).returns.at(-1)).toMatchObject({ kind: 'exchange', total: 4000, paid: [{ method: 'exchange', amount: 4000 }] });
  });
});

describe('store credit between the shops', () => {
  let bought: any;
  it('a return in shop two as store credit: for the customer of the sale, and only for a sale that has one', async () => {
    bought = await sellSoap(2000, { customerId: amina.id });
    const seen = await found(two, bought.invoiceNo);
    expect(seen.customer).toMatchObject({ id: amina.id, name: 'Amina' });
    const res = await two.till.submit(two.manager, two.till.refund(two.manager, seen, [{ lineId: 'L1', quantity: 1000 }], {}, (t) => [{ methodId: two.credit.id, amount: t }]));
    expect(res.status).toBe(200);
    expect([res.body.data.otherShopId, res.body.data.storeCredit]).toEqual([one.id, { issued: 4000, balanceAfter: 4000 }]);
    const ledger = (await call('get', `/customers/${amina.id}/credit`, one.who)).body.data;
    expect([ledger.balance, ledger.items.map((e: any) => [e.type, e.amount, e.shopCode])]).toEqual([4000, [['refund', 4000, 'BTW2']]]);
    // 14 at 22.86 and 1 at 30.00: 15 at 23.34
    expect(await level(two, await there(two, soap))).toEqual([15000, 2334]);
    expect(await owed()).toEqual([[20000, 0, 20000], [0, 0, 0], ['BTW1', 'BTW2', 20000]]);
    // a sale without a customer cannot come back as credit, here as anywhere
    const plain = await found(two, (await sellSoap()).invoiceNo);
    const no = await two.till.submit(two.manager, two.till.refund(two.manager, plain, [{ lineId: 'L1', quantity: 1000 }], {}, (t) => [{ methodId: two.credit.id, amount: t }]));
    expect([no.status, no.body.error]).toEqual([409, 'STORE_CREDIT_NEEDS_CUSTOMER']);
    expect(await stored(plain.id)).toEqual([]);
  });

  it('spent back in shop one, it nets to nothing: shop two now owes shop one the 40.00 it issued', async () => {
    const r = await one.till.sell(one.cashier, [{ variantId: soap, quantity: 1000 }], { customerId: amina.id }, (t) => [{ methodId: one.credit.id, amount: t }]);
    expect([r.status, r.body.data.storeCredit]).toEqual([200, { used: 4000, balanceAfter: 0 }]);
    // returns: 200.00 owed by shop one. Credit: 40.00 owed by shop two. Left: 160.00, what it was before she came.
    expect(await owed()).toEqual([[20000, 0, 20000], [0, 4000, 4000], ['BTW1', 'BTW2', 16000]]);
    expect((await settle()).credit).toMatchObject([{ amount: 4000, customer: { id: amina.id, name: 'Amina', code: amina.code }, invoiceNo: r.body.data.invoiceNo, issuedIn: { code: 'BTW2' }, spentIn: { code: 'BTW1' } }]);
  });

  it('AC-36: credit given in shop one, 30.00 of it spent in shop two: shop one owes shop two the 30.00', async () => {
    // the second bar of her sale comes back where it was sold, as credit: an ordinary return
    const home = await one.till.submit(one.manager, one.till.refund(one.manager, await one.till.fresh(bought.id), [{ lineId: 'L1', quantity: 1000 }], {}, (t) => [{ methodId: one.credit.id, amount: t }]));
    expect(home.body.data.storeCredit).toEqual({ issued: 4000, balanceAfter: 4000 });
    const soap2 = await there(two, soap);
    const r = await two.till.sell(two.cashier, [{ variantId: soap2, quantity: 1000 }], { customerId: amina.id }, (t) => [{ methodId: two.credit.id, amount: 3000 }, two.till.cash(t - 3000)]);
    expect([r.status, r.body.data.storeCredit]).toEqual([200, { used: 3000, balanceAfter: 1000 }]);
    for (const shop of [one, two]) expect((await call('get', `/customers/${amina.id}/credit`, shop.who)).body.data.balance).toBe(1000);
    // shop one owes: 200.00 of returns and this 30.00. Shop two owes the 40.00. Left: 190.00.
    expect(await owed()).toEqual([[20000, 3000, 23000], [0, 4000, 4000], ['BTW1', 'BTW2', 19000]]);
    const listed = await settle();
    expect(listed.credit.map((c: any) => [c.issuedIn.code, c.spentIn.code, c.amount, c.invoiceNo])).toEqual([['BTW2', 'BTW1', 4000, expect.any(String)], ['BTW1', 'BTW2', 3000, r.body.data.invoiceNo]]);
    expect((await call('get', `/owner/view?${range()}`, owner)).body.data.settle).toEqual(listed.pairs);
    // shop two sold one of its 15 bars: the average does not move when stock leaves
    expect(await level(two, soap2)).toEqual([14000, 2334]);
  });
});

describe('a product shop two does not have from the list', () => {
  let sale: any, seen: any;
  it('is marked on the sale shop two finds, and is refused by name while that can still be done', async () => {
    const r = await one.till.sell(one.cashier, [{ variantId: biscuit, quantity: 1000 }, { variantId: soap, quantity: 1000 }]);
    sale = r.body.data;
    expect(sale.total).toBe(6000);
    seen = await found(two, sale.invoiceNo);
    expect(seen.lines.map((l: any) => [l.name, l.notHere])).toEqual([['Biscuit', true], ['Soap', false]]);
    const no = await two.till.submit(two.manager, two.till.refund(two.manager, seen, [{ lineId: 'L1', quantity: 1000 }]));
    expect([no.status, no.body.error, no.body.details]).toEqual([422, 'RETURN_PRODUCT_NOT_HERE', { lineId: 'L1', name: 'Biscuit' }]);
    expect(await stored(sale.id)).toEqual([]);
  });

  it('a return that already happened offline is stored as it happened, flagged, and moves no stock for that line', async () => {
    const r = two.till.refund(two.manager, seen, [{ lineId: 'L1', quantity: 1000 }, { lineId: 'L2', quantity: 1000 }], { offline: true });
    const res = await two.till.submit(null, r);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ total: 6000, otherShopId: one.id, flagged: true });
    expect(res.body.data.flags).toEqual([{ code: 'product_not_here', lineId: 'L1', detail: { lineId: 'L1', name: 'Biscuit' } }]);
    // only the soap went on a shelf: 14 at 23.34 and 1 at 30.00 = 356.76 / 15 = 23.784 -> 23.78
    expect(await moves(r.id)).toEqual([['BTW2', 'refund', 1000, 15000, 3000, `sold at another shop: ${sale.invoiceNo}`]]);
    expect(await level(two, await there(two, soap))).toEqual([15000, 2378]);
    // the money went back all the same: 60.00 more to settle
    expect(await owed()).toEqual([[26000, 3000, 29000], [0, 4000, 4000], ['BTW1', 'BTW2', 25000]]);
  });

  it('after the list is pushed into shop two the product is there', async () => {
    const again = await one.till.sell(one.cashier, [{ variantId: biscuit, quantity: 1000 }]);
    expect((await found(two, again.body.data.invoiceNo)).lines[0].notHere).toBe(true);
    expect((await push(two)).status).toBe('done');
    const seenNow = await found(two, again.body.data.invoiceNo);
    expect(seenNow.lines[0].notHere).toBe(false);
    const r = two.till.refund(two.manager, seenNow, [{ lineId: 'L1', quantity: 1000 }]);
    expect((await two.till.submit(two.manager, r)).status).toBe(200);
    // the first biscuit shop two ever held, at what it cost shop one: 10.00
    expect(await moves(r.id)).toEqual([['BTW2', 'refund', 1000, 1000, 1000, `sold at another shop: ${again.body.data.invoiceNo}`]]);
    expect(await level(two, await there(two, biscuit))).toEqual([1000, 1000]);
    expect(await owed()).toEqual([[28000, 3000, 31000], [0, 4000, 4000], ['BTW1', 'BTW2', 27000]]);
  });
});

describe('what is refused', () => {
  let seen: any;
  it('a sale of another owner is not found', async () => {
    seen = await found(two, (await sellSoap()).invoiceNo);
    const r = await theirs.till.submit(theirs.manager, theirs.till.refund(theirs.manager, seen, [{ lineId: 'L1', quantity: 1000 }]));
    expect([r.status, r.body.error]).toEqual([404, 'SALE_NOT_FOUND']);
  });

  it('money for another shop\'s sale goes back in cash, as credit or into an exchange: no transfer, no provider, no payment of the sale', async () => {
    await call('post', '/payment-methods', two.who, { type: 'record', name: 'Bank transfer', feeRate: 0 });
    await call('post', '/payment-methods', two.who, { type: 'qr_dynamic', name: 'Bangla QR', feeRate: 150 });
    await two.till.sync();
    const [bank, qr, cash] = ['Bank transfer', 'Bangla QR', 'Cash'].map((n) => two.till.method(n).id);
    const tryWith = async (pay: (t: number) => Payment[], over: Record<string, any> = {}) => two.till.submit(over.offline ? null : two.manager, two.till.refund(two.manager, seen, [{ lineId: 'L1', quantity: 1000 }], over, pay));
    const transfer = await tryWith((t) => [{ methodId: bank, amount: t }]);
    expect([transfer.status, transfer.body.error, transfer.body.details.reason]).toEqual([422, 'REFUND_PAYMENT_MISMATCH', 'a sale of another shop is paid back in cash, as store credit or into an exchange']);
    const provider1 = await tryWith((t) => [{ methodId: qr, amount: t }]);
    expect([provider1.status, provider1.body.error]).toEqual([422, 'REFUND_PAYMENT_MISMATCH']);
    const provider2 = await tryWith((t) => [{ methodId: qr, amount: t, originalPaymentId: seen.payments[0].id }]);
    expect([provider2.status, provider2.body.error]).toEqual([422, 'REFUND_PAYMENT_MISMATCH']);
    const named = await tryWith((t) => [{ methodId: cash, amount: t, originalPaymentId: seen.payments[0].id }]);
    expect([named.status, named.body.error, named.body.details.reason]).toEqual([422, 'REFUND_PAYMENT_MISMATCH', 'not a payment of this sale']);
    expect(await stored(seen.id)).toEqual([]);
  });

  it('a cashier may not alone, as for any return', async () => {
    const r = await two.till.submit(two.cashier, two.till.refund(two.cashier, seen, [{ lineId: 'L1', quantity: 1000 }]));
    expect([r.status, r.body.error, r.body.details]).toEqual([403, 'APPROVAL_REQUIRED', { permission: 'POS_REFUND' }]);
    expect(await stored(seen.id)).toEqual([]);
  });
});

describe('the amounts to settle', () => {
  it('are for the days asked, and refused for a bad range', async () => {
    const quiet = await settle(owner, `from=${dhaka(-3 * 86_400_000)}&to=${dhaka(-2 * 86_400_000)}`);
    expect([quiet.returns, quiet.credit]).toEqual([[], []]);
    expect(quiet.pairs).toMatchObject([{ a: { code: 'BTW1' }, b: { code: 'BTW2' }, aOwesB: { returns: 0, credit: 0, total: 0 }, bOwesA: { returns: 0, credit: 0, total: 0 }, net: null }]);
    expect((await call('get', `/owner/settlement?from=${dhaka(86_400_000)}&to=${dhaka(-86_400_000)}`, owner)).body.error).toBe('VALIDATION');
    // left out: today
    expect((await call('get', '/owner/settlement', owner)).body.data.from).toBe(dhaka(0));
  });

  it('are the owner\'s: another owner sees only their own, an employee nothing', async () => {
    expect(await settle(stranger)).toMatchObject({ shops: [{ code: 'BTW9' }], pairs: [], returns: [], credit: [] });
    const roles = (await call('get', '/roles', two.who)).body.data;
    await call('post', '/employees', two.who, { name: 'Web Manager', pin: '5555', roleIds: [roles.find((r: any) => r.key === 'shop_manager').id], login: { email: 'between-manager@e2e.test', password: 'password-1' } });
    const token = (await call('post', '/auth/sign-in', {}, { login: 'between-manager@e2e.test', password: 'password-1' })).body.data.token;
    const r = await call('get', `/owner/settlement?${range()}`, { token, device: 'web' });
    expect([r.status, r.body.error]).toEqual([403, 'NO_SHOP_ACCESS']);
    expect((await call('get', '/owner/settlement', { device: 'web' })).status).toBe(401);
  });

  it('every figure of the pair is the sum of the two lists', async () => {
    const s = await settle();
    const [p] = s.pairs;
    const sum = (list: any[], from: string, to: string, a: string, b: string) => list.filter((x) => x[a].code === from && x[b].code === to).reduce((t, x) => t + (x.total ?? x.amount), 0);
    expect(p.aOwesB).toEqual({ returns: sum(s.returns, 'BTW1', 'BTW2', 'soldIn', 'returnedIn'), credit: sum(s.credit, 'BTW1', 'BTW2', 'issuedIn', 'spentIn'), total: 31000 });
    expect(p.bOwesA).toEqual({ returns: sum(s.returns, 'BTW2', 'BTW1', 'soldIn', 'returnedIn'), credit: sum(s.credit, 'BTW2', 'BTW1', 'issuedIn', 'spentIn'), total: 4000 });
    expect(s.returns.length).toBe(7);
  });
});

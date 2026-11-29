import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { buildPriceData, type Cart, type CartLine, cashRounding, priceCart, refundLine, refundTotals } from '@positive/pricing';
import { Aedes } from 'aedes';
import mqtt from 'mqtt';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:net';
import pg from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';
import { fiscalYearOf, formatCreditNoteNo, formatInvoiceNo } from '../src/v1/sales/sale/invoice-number.js';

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

const KINDS = ['vatItems', 'units', 'categories', 'products', 'variants', 'barcodes', 'promotions', 'promotionItems', 'paymentMethods'] as const;
type Employee = { id: string; token: string };
class Terminal {
  rows: Record<string, Map<string, any>> = Object.fromEntries(KINDS.map((k) => [k, new Map()]));
  settings: Record<string, any> = {};
  cursor?: string;
  rev = 0;
  serial = 0;
  creditSerial = 0;
  shiftId = randomUUID();
  constructor(public who: Caller, public shopCode: string, public code: string) {}
  as(e: Employee): Caller { return { ...this.who, employeeToken: e.token }; }
  async sync() {
    for (;;) {
      const r = await call('get', `/catalogue/changes${this.cursor ? `?cursor=${this.cursor}` : ''}`, this.who);
      for (const k of KINDS) for (const row of r.body.data[k]) this.rows[k]!.set(row.id, row);
      this.cursor = r.body.data.cursor; this.rev = r.body.data.rev;
      if (r.body.data.done) break;
    }
    for (const s of (await call('get', '/settings', this.who)).body.data) this.settings[s.key] = s.value;
  }
  // Build a sale; `serial` lets a test prepare many numbers before sending them together.
  sale(e: Employee, lines: Omit<CartLine, 'id'>[], over: Record<string, any> = {}, serial = this.serial + 1) {
    const { at, ...rest } = over;
    const cart: Cart = { at: at ?? new Date().toISOString(), lines: lines.map((l, i) => ({ id: `L${i + 1}`, ...l })) };
    const all = (k: string) => [...this.rows[k]!.values()];
    const result = priceCart(cart, buildPriceData(
      { vatItems: all('vatItems'), categories: all('categories'), products: all('products'), variants: all('variants'), barcodes: all('barcodes'), promotions: all('promotions'), promotionItems: all('promotionItems') },
      { regime: this.settings['tax.regime'], pricesIncludeVat: this.settings['tax.prices_include_vat'] },
    ));
    const total = result.totals.total, rounding = cashRounding(total, this.settings['payment.cash_rounding_unit']);
    const cash = all('paymentMethods').find((m) => m.type === 'cash').id;
    return {
      id: randomUUID(),
      body: { shiftId: this.shiftId, employeeId: e.id, offline: false, priceRev: this.rev, cart, result, invoiceNo: formatInvoiceNo(this.shopCode, this.code, fiscalYearOf(new Date(cart.at)), serial),
        payments: [{ methodId: cash, amount: total, rounding, tendered: total + rounding, change: 0 }], ...rest } as Record<string, any>,
    };
  }
  async submit(e: Employee | null, s: { id: string; body: Record<string, any> }) {
    const r = await call('put', `/sales/${s.id}`, e ? this.as(e) : this.who, s.body);
    if (r.status === 200) this.serial = Math.max(this.serial, r.body.data.serial);
    return r;
  }
  sell(e: Employee, lines: Omit<CartLine, 'id'>[], over?: Record<string, any>) { return this.submit(over?.offline ? null : e, this.sale(e, lines, over)); }
  async refund(e: Employee, sale: any, lineId: string, quantity: number, stock: 'restock' | 'write_off') {
    const line = sale.lines.find((l: any) => l.lineId === lineId);
    const amounts = refundLine(line, line.returned, quantity, sale.pricesIncludeVat);
    const t = refundTotals([amounts]);
    const cash = [...this.rows.paymentMethods!.values()].find((m) => m.type === 'cash').id;
    const r = await call('put', `/refunds/${randomUUID()}`, this.as(e), {
      saleId: sale.id, shiftId: this.shiftId, employeeId: e.id, refundedAt: new Date().toISOString(), reason: 'Returned',
      creditNoteNo: formatCreditNoteNo(this.shopCode, this.code, fiscalYearOf(new Date()), this.creditSerial + 1),
      lines: [{ lineId, quantity, stock, amounts }], totals: { amount: t.amount, base: t.base, sd: t.sd, vat: t.vat, total: t.total },
      payments: [{ methodId: cash, amount: t.total, rounding: cashRounding(t.total, this.settings['payment.cash_rounding_unit']) }],
    });
    if (r.status === 200) this.creditSerial = r.body.data.serial;
    return r;
  }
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
  await app.close();
  await db.end();
  broker.close();
});

const owner: Caller = { device: 'web' };
const other: Caller = { device: 'web' };
let till: Terminal;
let keeper: Caller; // the stock keeper, on a handheld
let manager: Employee, cashier: Employee;
let soap: string, rice: string, tea: string, milk: string;
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const doc = (body: object, who: Caller = owner, id = randomUUID()) => call('put', `/stock-documents/${id}`, who, body);
const stockIn = (variantId: string, quantity: number, unitCost: number, extra: object = {}) => doc({ type: 'in', lines: [{ variantId, quantity, unitCost, ...extra }] });
const level = async (variantId: string) => {
  const row = (await db.query('select quantity, avg_cost from stock_levels where shop_id = $1 and variant_id = $2', [owner.shopId, variantId])).rows[0];
  return row ? [Number(row.quantity), Number(row.avg_cost)] : null;
};
const ledger = async (variantId: string) => (await call('get', `/stock/${variantId}/movements`, owner)).body.data as any[];
const policy = async (value: string) => {
  const version = (await call('get', '/settings', owner)).body.data.find((s: any) => s.key === 'stock.oversell_policy').version;
  expect((await call('put', '/settings/stock.oversell_policy', owner, { value, version })).status).toBe(200);
};
const countSales = async () => Number((await db.query('select count(*) from sales where shop_id = $1', [owner.shopId])).rows[0].count);

describe('setup', () => {
  it('a shop with products and no stock at all', async () => {
    owner.token = (await call('post', '/auth/sign-up', {}, { name: 'Stock Owner', email: 'stock-owner@e2e.test', password: 'password-1' })).body.data.token;
    owner.shopId = (await call('post', '/shops', owner, { code: 'STK1', name: 'Stock Shop' })).body.data.id;
    other.token = (await call('post', '/auth/sign-up', {}, { name: 'Other', email: 'stock-other@e2e.test', password: 'password-1' })).body.data.token;
    other.shopId = (await call('post', '/shops', other, { code: 'STK2', name: 'Other Shop' })).body.data.id;
    const t1 = (await call('post', '/terminals', owner, { serial: 'STK-D3-0001', name: 'Counter', deviceType: 'counter' })).body.data;
    await call('post', '/terminals', owner, { serial: 'STK-V3-0001', name: 'Handheld', deviceType: 'handheld' });
    till = new Terminal({ token: owner.token, shopId: owner.shopId, device: 'counter', serial: 'STK-D3-0001' }, 'STK1', t1.code);
    const roles = (await call('get', '/roles', owner)).body.data;
    const role = (key: string) => roles.find((r: any) => r.key === key).id;
    const hire = async (name: string, pin: string, key: string, who: Caller) => {
      const e = (await call('post', '/employees', owner, { name, pin, roleIds: [role(key)] })).body.data;
      return { id: e.id as string, token: (await call('post', '/pin/check', who, { pin })).body.data.employeeToken as string };
    };
    manager = await hire('Manager', '1111', 'shop_manager', till.who);
    cashier = await hire('Cashier', '2222', 'cashier', till.who);
    const handheld: Caller = { token: owner.token, shopId: owner.shopId, device: 'handheld', serial: 'STK-V3-0001' };
    keeper = { ...handheld, employeeToken: (await hire('Keeper', '3333', 'stock_keeper', handheld)).token };

    const category = (await call('post', '/categories', owner, { name: 'Things' })).body.data;
    const units = (await call('get', '/units', owner)).body.data;
    const unit = (s: string) => units.find((u: any) => u.symbol === s).id;
    const make = async (name: string, price: number, symbol = 'pc') => (await call('post', '/products', owner, { name, categoryId: category.id, unitId: unit(symbol), ...(symbol === 'kg' ? { priceMethod: 'weight' } : {}), variants: [{ price, isDefault: true }] })).body.data.variants[0].id;
    soap = await make('Soap', 4000);
    rice = await make('Rice (loose)', 6000, 'kg');
    tea = await make('Tea', 25000);
    milk = await make('Milk', 9000);
    await till.sync();
    await call('put', `/shifts/${till.shiftId}`, till.as(cashier), { employeeId: cashier.id, openedAt: new Date().toISOString(), openingFloat: 0 });
    expect(await level(soap)).toBe(null);
    expect((await call('get', '/stock', owner)).body.data).toMatchObject({ total: 4, value: 0 });
  });
});

describe('stock coming in', () => {
  it('raises the level and sets the moving average cost', async () => {
    const id = randomUUID();
    const first = await doc({ type: 'in', lines: [{ variantId: soap, quantity: 10000, unitCost: 3000 }] }, owner, id);
    expect(first.status).toBe(200);
    expect(first.body.data).toMatchObject({ id, type: 'in', status: 'submitted', lines: 1, value: 30000 });
    expect(first.body.data.requestHash).toBeUndefined();
    expect(await level(soap)).toEqual([10000, 3000]);
    // ten more at 40.00: (10 x 30.00 + 10 x 40.00) / 20 = 35.00
    await stockIn(soap, 10000, 4000);
    expect(await level(soap)).toEqual([20000, 3500]);
    const row = (await call('get', '/stock?search=soap', owner)).body.data;
    expect(row.items).toMatchObject([{ variantId: soap, name: 'Soap', quantity: 20000, avgCost: 3500, value: 70000, soldOut: false }]);
    expect(row.value).toBe(70000);
    // the ledger, newest first: every change with the balance it left
    expect((await ledger(soap)).map((m) => [m.type, m.quantity, m.balanceAfter, m.unitCost])).toEqual([['stock_in', 10000, 20000, 4000], ['stock_in', 10000, 10000, 3000]]);
  });

  it('a document changes stock once, however often it is sent', async () => {
    const id = randomUUID();
    const body = { type: 'in', lines: [{ variantId: tea, quantity: 5000, unitCost: 20000 }] };
    const all = await Promise.all([doc(body, owner, id), doc(body, owner, id), doc(body, owner, id)]);
    expect(all.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(await level(tea)).toEqual([5000, 20000]);
    expect((await doc(body, owner, id)).status).toBe(200);
    expect(await level(tea)).toEqual([5000, 20000]);
    expect((await doc({ type: 'in', lines: [{ variantId: tea, quantity: 9000, unitCost: 20000 }] }, owner, id)).body.error).toBe('STOCK_DOCUMENT_SUBMITTED');
    expect((await doc(body, other, id)).body.error).toBe('NOT_FOUND');
  });

  it('is refused when it says too little, and from whoever may not', async () => {
    const bad = async (body: object) => (await doc(body)).body.error;
    expect(await bad({ type: 'in', lines: [{ variantId: soap, quantity: 1000 }] })).toBe('VALIDATION'); // no cost
    expect(await bad({ type: 'in', lines: [{ variantId: soap, quantity: 0, unitCost: 1 }] })).toBe('VALIDATION');
    expect(await bad({ type: 'in', lines: [{ variantId: randomUUID(), quantity: 1000, unitCost: 1 }] })).toBe('VALIDATION');
    expect(await bad({ type: 'in', lines: [] })).toBe('VALIDATION');
    expect(await bad({ type: 'loss', lines: [{ variantId: soap, quantity: 1000 }] })).toBe('VALIDATION'); // no reason
    expect(await bad({ type: 'out', reason: 'x', lines: [{ variantId: soap, quantity: 1000, unitCost: 5 }] })).toBe('VALIDATION');
    expect(await bad({ type: 'in', hold: true, lines: [{ variantId: soap, quantity: 1000, unitCost: 5 }] })).toBe('VALIDATION');
    expect((await doc({ type: 'in', lines: [{ variantId: soap, quantity: 1000, unitCost: 5 }] }, till.as(cashier))).body.error).toBe('NO_PERMISSION');
    // the stock keeper receives on the handheld: 25 kg of rice at 50.00 a kilo
    expect((await doc({ type: 'in', lines: [{ variantId: rice, quantity: 25000, unitCost: 5000 }] }, keeper)).status).toBe(200);
    expect(await level(rice)).toEqual([25000, 5000]);
    expect(await level(soap)).toEqual([20000, 3500]);
  });
});

describe('a sale takes its stock with it', () => {
  it('in the same transaction: level, ledger and the cost of the goods on the sale line', async () => {
    const r = await till.sell(cashier, [{ variantId: soap, quantity: 3000 }, { variantId: rice, quantity: 1250 }, { quantity: 1000, open: { name: 'Bag', price: 500 } }]);
    expect(r.status).toBe(200);
    expect(await level(soap)).toEqual([17000, 3500]); // the average cost does not move when stock leaves
    expect(await level(rice)).toEqual([23750, 5000]);
    // three bars at 35.00, 1.250 kg at 50.00; the open-price bag has no stock and no cost
    expect(r.body.data.lines.map((l: any) => l.cost)).toEqual([10500, 6250, null]);
    expect((await ledger(soap))[0]).toMatchObject({ type: 'sale', quantity: -3000, balanceAfter: 17000, unitCost: 3500, documentId: r.body.data.id });
  });

  it('a sale that is refused takes nothing; a sale sent twice takes once', async () => {
    const refused = till.sale(cashier, [{ variantId: soap, quantity: 5000 }]);
    refused.body.invoiceNo = 'STK1-ZZ-2627-000001';
    expect((await till.submit(cashier, refused)).body.error).toBe('INVOICE_NUMBER_INVALID');
    expect(await level(soap)).toEqual([17000, 3500]);
    const s = till.sale(cashier, [{ variantId: soap, quantity: 1000 }]);
    const all = await Promise.all([1, 2, 3, 4].map(() => call('put', `/sales/${s.id}`, till.as(cashier), s.body)));
    expect(all.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    till.serial += 1;
    expect(await level(soap)).toEqual([16000, 3500]);
    expect((await ledger(soap)).filter((m) => m.documentId === s.id)).toHaveLength(1);
  });

  it('forty sales at the same moment are all counted, and none waits for ever', async () => {
    // Half of them list soap then tea, the other half tea then soap: the order that makes two
    // transactions wait for each other if rows are locked in the order of the lines.
    await stockIn(soap, 100000, 3500);
    await stockIn(tea, 100000, 20000);
    const [soapBefore, teaBefore] = [(await level(soap))![0]!, (await level(tea))![0]!];
    const sales = Array.from({ length: 40 }, (_, i) =>
      till.sale(cashier, i % 2 ? [{ variantId: soap, quantity: 1000 }, { variantId: tea, quantity: 1000 }] : [{ variantId: tea, quantity: 1000 }, { variantId: soap, quantity: 2000 }], {}, till.serial + 1 + i));
    const results = await Promise.all(sales.map((s) => till.submit(cashier, s)));
    expect(results.map((r) => r.status)).toEqual(Array(40).fill(200));
    expect((await level(soap))![0]).toBe(soapBefore - 20 * 1000 - 20 * 2000);
    expect((await level(tea))![0]).toBe(teaBefore - 40 * 1000);
    // the ledger agrees with the level, to the last unit
    const sum = (await db.query('select sum(quantity) as q from stock_movements where shop_id = $1 and variant_id = $2', [owner.shopId, soap])).rows[0].q;
    expect(Number(sum)).toBe((await level(soap))![0]);
  });
});

describe('goods that come back', () => {
  it('return to the shelf, or come back and leave again as a loss', async () => {
    const sale = (await till.sell(cashier, [{ variantId: soap, quantity: 2000 }])).body.data;
    const before = (await level(soap))![0]!;
    expect((await till.refund(manager, sale, 'L1', 1000, 'restock')).status).toBe(200);
    expect((await level(soap))![0]).toBe(before + 1000);
    const again = (await call('get', `/sales/${sale.id}`, owner)).body.data;
    const written = await till.refund(manager, again, 'L1', 1000, 'write_off');
    expect((await level(soap))![0]).toBe(before + 1000); // back and out again
    expect((await ledger(soap)).filter((m) => m.documentId === written.body.data.id).map((m) => [m.type, m.quantity]).sort()).toEqual([['loss', -1000], ['refund', 1000]]);
    expect((await level(soap))![1]).toBe(3500); // a return does not change the average cost
  });
});

describe('selling what the books say is not there', () => {
  it('follows the shop\'s policy: warn lets it through and the shortage is listed', async () => {
    // one milk in stock, two sold
    await stockIn(milk, 1000, 7000);
    expect((await till.sell(cashier, [{ variantId: milk, quantity: 2000 }])).status).toBe(200); // the default policy is "warn"
    expect(await level(milk)).toEqual([-1000, 7000]);
    const negative = (await call('get', '/stock?filter=negative', owner)).body.data;
    expect(negative.items).toMatchObject([{ variantId: milk, quantity: -1000, value: 0 }]); // what is not there has no value
  });

  it('block refuses the sale and nothing of it is kept', async () => {
    await policy('block');
    const before = await countSales(), soapBefore = (await level(soap))![0];
    const r = await till.sell(cashier, [{ variantId: soap, quantity: 1000 }, { variantId: milk, quantity: 1000 }]);
    expect([r.status, r.body.error]).toEqual([409, 'STOCK_INSUFFICIENT']);
    expect(r.body.details).toEqual({ short: [{ variantId: milk, quantity: -2000 }] });
    expect(await countSales()).toBe(before);
    expect((await level(soap))![0]).toBe(soapBefore); // the soap of the refused sale is back too
    expect(await level(milk)).toEqual([-1000, 7000]);
    expect((await till.sell(cashier, [{ variantId: soap, quantity: 1000 }])).status).toBe(200); // what is in stock still sells
  });

  it('pin asks for someone who may oversell, once', async () => {
    await policy('pin');
    const alone = await till.sell(cashier, [{ variantId: milk, quantity: 1000 }]);
    expect([alone.status, alone.body.error]).toEqual([403, 'APPROVAL_REQUIRED']);
    expect(alone.body.details).toEqual({ permission: 'POS_OVERSELL', short: [{ variantId: milk, quantity: -2000 }] });
    expect(await level(milk)).toEqual([-1000, 7000]);
    const authorisationId = (await call('post', '/pin/authorise', till.as(cashier), { pin: '1111', permission: 'OVERSELL' })).body.data.authorisationId;
    const approvals = [{ permission: 'OVERSELL', authorisationId }];
    expect((await till.sell(cashier, [{ variantId: milk, quantity: 1000 }], { approvals })).status).toBe(200);
    expect((await till.sell(cashier, [{ variantId: milk, quantity: 1000 }], { approvals })).body.error).toBe('APPROVAL_REQUIRED');
    expect((await till.sell(manager, [{ variantId: milk, quantity: 1000 }])).status).toBe(200); // a manager needs nobody
    expect(await level(milk)).toEqual([-3000, 7000]);
  });

  it('a sale made offline is stored whatever the policy, and flagged', async () => {
    await policy('block');
    const r = await till.sell(cashier, [{ variantId: milk, quantity: 1000 }], { offline: true, at: ago(10) });
    expect(r.status).toBe(200);
    expect(r.body.data.flags).toEqual([{ code: 'stock_negative', detail: { short: [{ variantId: milk, quantity: -4000 }] } }]);
    expect(await level(milk)).toEqual([-4000, 7000]);
    await policy('warn');
  });

  it('stock arriving on a negative level: only what arrives has a cost', async () => {
    // ten milk at 80.00 arrive while the books say -4: six are left, each worth 80.00
    await stockIn(milk, 10000, 8000);
    expect(await level(milk)).toEqual([6000, 8000]);
  });
});

describe('stock leaving without a sale', () => {
  it('needs a reason and is valued at the average cost', async () => {
    const out = await doc({ type: 'out', reason: 'Samples for the school fair', lines: [{ variantId: soap, quantity: 2000 }] });
    expect(out.body.data).toMatchObject({ type: 'out', value: -7000 });
    const loss = await doc({ type: 'loss', reason: 'Water damage', lines: [{ variantId: rice, quantity: 500 }] }, keeper);
    expect(loss.body.data).toMatchObject({ type: 'loss', value: -2500, reason: 'Water damage' });
    expect((await ledger(rice))[0]).toMatchObject({ type: 'loss', quantity: -500, note: 'Water damage', unitCost: 5000 });
    expect((await call('get', '/stock-documents?type=loss', owner)).body.data.items).toHaveLength(1);
    expect((await call('get', `/stock-documents/${loss.body.data.id}`, other)).body.error).toBe('NOT_FOUND');
  });
});

describe('batches', () => {
  it('the earliest expiry goes out first', async () => {
    const before = (await level(milk))![0]!; // 6 without a date
    await stockIn(milk, 5000, 8000, { batchNo: 'A-JAN', expiry: '2027-01-10' });
    await stockIn(milk, 5000, 8000, { batchNo: 'B-DEC', expiry: '2026-12-20' });
    const batches = async () => (await call('get', `/stock/${milk}/batches`, owner)).body.data.map((b: any) => [b.batchNo, b.expiry, b.remaining]);
    expect(await batches()).toEqual([['B-DEC', '2026-12-20', 5000], ['A-JAN', '2027-01-10', 5000]]);
    await till.sell(cashier, [{ variantId: milk, quantity: 6000 }]);
    expect(await batches()).toEqual([['A-JAN', '2027-01-10', 4000]]); // December's five, then one of January's
    expect((await level(milk))![0]).toBe(before + 10000 - 6000);
    const soon = (await call('get', '/stock/expiring?days=3650', owner)).body.data;
    expect(soon).toMatchObject([{ variantId: milk, name: 'Milk', batchNo: 'A-JAN', expiry: '2027-01-10', remaining: 4000 }]);
    expect((await call('get', '/stock/expiring?days=0', owner)).body.data).toEqual([]);
  });
});

describe('a stocktake', () => {
  const id = randomUUID();
  it('held, it changes nothing and can be counted again', async () => {
    const before = await level(tea);
    const held = await doc({ type: 'stocktake', hold: true, lines: [{ variantId: tea, quantity: 50000 }] }, keeper, id);
    expect(held.body.data).toMatchObject({ status: 'held', submittedAt: null });
    expect(await level(tea)).toEqual(before);
    const recount = await doc({ type: 'stocktake', hold: true, lines: [{ variantId: tea, quantity: 60000 }, { variantId: rice, quantity: 23000 }] }, keeper, id);
    expect(recount.body.data.items.map((l: any) => [l.variantId, l.quantity, l.systemQuantity])).toEqual([[tea, 60000, null], [rice, 23000, null]]);
    expect((await call('get', '/stock-documents?status=held', owner)).body.data.total).toBe(1);
    expect((await doc({ type: 'stocktake', lines: [{ variantId: tea, quantity: 1 }, { variantId: tea, quantity: 2 }] })).body.error).toBe('VALIDATION'); // counted twice
  });

  it('submitted, the books are corrected to the count, against what they said at that moment', async () => {
    await till.sell(cashier, [{ variantId: tea, quantity: 1000 }]); // sold while the count was held
    const [teaBooks] = (await level(tea))!, [riceBooks] = (await level(rice))!;
    const body = { type: 'stocktake', lines: [{ variantId: tea, quantity: 60000 }, { variantId: rice, quantity: 23000 }] };
    const done = await doc(body, keeper, id);
    expect(done.body.data.status).toBe('submitted');
    expect(done.body.data.items.map((l: any) => [l.quantity, l.systemQuantity, l.difference])).toEqual([[60000, teaBooks, 60000 - teaBooks!], [23000, riceBooks, 23000 - riceBooks!]]);
    expect([(await level(tea))![0], (await level(rice))![0]]).toEqual([60000, 23000]);
    expect((await ledger(rice))[0]).toMatchObject({ type: 'stocktake', quantity: 23000 - riceBooks!, balanceAfter: 23000 });
    // 0.250 kg of rice missing at 50.00 a kilo is 12.50; tea found at 200.00 each
    expect(done.body.data.value).toBe(((60000 - teaBooks!) / 1000) * 20000 + ((23000 - riceBooks!) / 1000) * 5000);
    // it is done: the same again changes nothing, another count under its id is refused
    expect((await doc(body, keeper, id)).status).toBe(200);
    expect((await doc({ ...body, lines: [{ variantId: tea, quantity: 1 }] }, keeper, id)).body.error).toBe('STOCK_DOCUMENT_SUBMITTED');
    expect((await level(tea))![0]).toBe(60000);
    // a count that agrees with the books writes no movement
    const same = await doc({ type: 'stocktake', lines: [{ variantId: tea, quantity: 60000 }] });
    expect(same.body.data.items[0].difference).toBe(0);
    expect((await ledger(tea))[0].type).toBe('stocktake');
    expect((await ledger(tea)).filter((m) => m.documentId === same.body.data.id)).toHaveLength(0);
  });
});

describe('what the terminals see', () => {
  it('fetch the levels that changed since they last asked', async () => {
    const first = (await call('get', '/stock/levels', till.who)).body.data;
    expect(first.levels.map((l: any) => l.variantId).sort()).toEqual([soap, rice, tea, milk].sort());
    expect(first.more).toBe(false);
    // nothing changed for two minutes (as far as the feed can tell), then one sale
    await db.query("update stock_levels set updated_at = updated_at - interval '5 minutes' where shop_id = $1", [owner.shopId]);
    await till.sell(cashier, [{ variantId: soap, quantity: 1000 }]);
    const next = (await call('get', `/stock/levels?since=${encodeURIComponent(first.since)}`, till.who)).body.data;
    expect(next.levels.map((l: any) => [l.variantId, l.quantity])).toEqual([[soap, (await level(soap))![0]]]);
    expect((await call('get', `/stock/levels?since=${encodeURIComponent(first.since)}`, other)).body.data.levels).toEqual([]);
    // in pages
    // In pages - also when every level changed in the very same instant (one import, one big stocktake):
    // a page must go on exactly where the one before ended, never begin again.
    await db.query('update stock_levels set updated_at = now() where shop_id = $1', [owner.shopId]);
    const page = (await call('get', '/stock/levels?limit=3', till.who)).body.data;
    expect([page.levels.length, page.more, page.since]).toEqual([3, true, null]);
    const rest = (await call('get', `/stock/levels?limit=3&cursor=${encodeURIComponent(page.cursor)}`, till.who)).body.data;
    expect([rest.levels.length, rest.more, rest.cursor]).toEqual([1, false, null]);
    expect(new Set([...page.levels, ...rest.levels].map((l: any) => l.variantId)).size).toBe(4);
    expect(typeof rest.since).toBe('string');
    expect((await call('get', '/stock/levels?cursor=nonsense', till.who)).body.error).toBe('VALIDATION');
  });

  it('sold out is marked at the till and pushed; a low level is set by the stock keeper', async () => {
    const before = pushed.length;
    expect((await call('patch', `/stock/${tea}/sold-out`, till.as(cashier), { soldOut: true })).body.data).toMatchObject({ variantId: tea, soldOut: true, quantity: 60000 });
    await new Promise((ok) => setTimeout(ok, 100));
    expect(pushed.slice(before).find((p) => p.action === 'stock.changed')?.payload).toEqual({ variantIds: [tea] });
    expect((await call('get', '/stock?filter=sold_out', owner)).body.data.items.map((i: any) => i.variantId)).toEqual([tea]);
    expect((await call('patch', `/stock/${tea}/sold-out`, till.who, { soldOut: false })).body.error).toBe('NO_PERMISSION');
    expect((await call('patch', `/stock/${randomUUID()}/sold-out`, till.as(cashier), { soldOut: true })).body.error).toBe('NOT_FOUND');

    expect((await call('patch', `/stock/${rice}`, till.as(cashier), { minStock: 30000 })).body.error).toBe('NO_PERMISSION');
    expect((await call('patch', `/stock/${rice}`, keeper, { minStock: 30000 })).body.data.minStock).toBe(30000);
    expect((await call('get', '/stock?filter=low', owner)).body.data.items.map((i: any) => i.variantId)).toEqual([rice]); // 23 kg, at or below 30
    expect((await call('get', '/stock', other)).body.data.value).toBe(0);
  });
});

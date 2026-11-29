import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { buildPriceData, type Cart, type CartLine, priceCart, type PricingResult } from '@positive/pricing';
import { Aedes } from 'aedes';
import mqtt from 'mqtt';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:net';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';

let app: INestApplication;
let broker: Server;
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

// ----- a terminal, in a few lines -----
// It keeps the rows the feed gave it, and prices carts from them with the shared engine.
// That is all a real terminal does (chapter 5 stores the rows in SQLite instead of an object).
const KINDS = ['vatItems', 'units', 'categories', 'products', 'variants', 'barcodes', 'promotions', 'promotionItems'] as const;
class Terminal {
  rows: Record<string, Map<string, any>> = Object.fromEntries(KINDS.map((k) => [k, new Map()]));
  settings: Record<string, any> = {};
  cursor?: string;
  order: string[] = [];
  constructor(private who: Caller) {}

  async sync() {
    for (;;) {
      const r = await call('get', `/catalogue/changes?limit=3${this.cursor ? `&cursor=${this.cursor}` : ''}`, this.who);
      expect(r.status).toBe(200);
      for (const k of KINDS) {
        for (const row of r.body.data[k]) this.rows[k]!.set(row.id, row);
        if (r.body.data[k].length && this.order.at(-1) !== k) this.order.push(k);
      }
      this.cursor = r.body.data.cursor;
      if (r.body.data.done) break;
    }
    for (const s of (await call('get', '/settings', this.who)).body.data) this.settings[s.key] = s.value;
  }

  price(cart: Cart): PricingResult {
    const all = (k: string) => [...this.rows[k]!.values()];
    const data = buildPriceData(
      { vatItems: all('vatItems'), categories: all('categories'), products: all('products'), variants: all('variants'), barcodes: all('barcodes'), promotions: all('promotions'), promotionItems: all('promotionItems') },
      { regime: this.settings['tax.regime'], pricesIncludeVat: this.settings['tax.prices_include_vat'] },
    );
    return priceCart(cart, data);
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
});

afterAll(async () => {
  await app.close();
  broker.close();
});

const owner: Caller = { device: 'web' };
const other: Caller = { device: 'web' };
let cashier: Caller;
let till: Terminal;
let vat: Record<string, any> = {};
let grocery: any, books: any, tobacco: any;
let rice: any, novel: any, cigarettes: any, cola: any, onion: any;
const v = (p: any) => p.variants[0].id as string;

const now = () => new Date().toISOString();
const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();
const cart = (lines: Omit<CartLine, 'id'>[], discount?: Cart['discount']): Cart => ({
  at: now(), lines: lines.map((l, i) => ({ id: `L${i + 1}`, ...l })), ...(discount ? { discount } : {}),
});
const check = (who: Caller, c: Cart, submitted?: PricingResult) => call('post', '/pricing/check', who, { cart: c, submitted });

describe('setup', () => {
  it('a new shop starts with three VAT items', async () => {
    owner.token = (await call('post', '/auth/sign-up', {}, { name: 'Price Owner', email: 'price-owner@e2e.test', password: 'password-1' })).body.data.token;
    owner.shopId = (await call('post', '/shops', owner, { code: 'PRC1', name: 'Pricing Shop' })).body.data.id;
    const items = (await call('get', '/vat-items', owner)).body.data;
    expect(items.map((i: any) => [i.key, i.rate, i.exempt, i.isSystem]).sort()).toEqual([
      ['exempt', 0, true, true], ['standard', 1500, false, true], ['trading_stage', 750, false, true],
    ]);
    for (const i of items) vat[i.key] = i;
    expect((await call('get', '/shops/current', owner)).body.data.catalogueRev).toBe(1);

    other.token = (await call('post', '/auth/sign-up', {}, { name: 'Other', email: 'price-other@e2e.test', password: 'password-1' })).body.data.token;
    other.shopId = (await call('post', '/shops', other, { code: 'PRC2', name: 'Other Shop' })).body.data.id;

    await call('post', '/terminals', owner, { serial: 'PRC-D3-0001', name: 'Counter', deviceType: 'counter' });
    const roles = (await call('get', '/roles', owner)).body.data;
    // the cashier role allows: line 10% or ৳100, order 5% or ৳200
    await call('post', '/employees', owner, { name: 'Cashier', pin: '2222', roleIds: [roles.find((r: any) => r.key === 'cashier').id] });
    const pos: Caller = { token: owner.token, shopId: owner.shopId, device: 'counter', serial: 'PRC-D3-0001' };
    cashier = { ...pos, employeeToken: (await call('post', '/pin/check', pos, { pin: '2222' })).body.data.employeeToken };
    till = new Terminal(cashier);
  });
});

describe('VAT items', () => {
  it('creates a custom item, and refuses nonsense', async () => {
    const r = await call('post', '/vat-items', owner, { name: 'Tobacco 15% + SD 65%', rate: 1500, sdRate: 6500 });
    expect(r.status).toBe(201);
    vat.tobacco = r.body.data;
    expect(vat.tobacco.key).toMatch(/^custom_[0-9a-f]{8}$/);
    expect(vat.tobacco.isSystem).toBe(false);
    expect((await call('post', '/vat-items', owner, { name: 'tobacco 15% + sd 65%', rate: 1500 })).body.error).toBe('VAT_ITEM_NAME_TAKEN');
    expect((await call('post', '/vat-items', owner, { name: 'Odd', rate: 500, exempt: true })).body.error).toBe('VALIDATION');
    expect((await call('post', '/vat-items', owner, { name: 'Odd', rate: 7.5 })).body.error).toBe('VALIDATION');
    expect((await call('post', '/vat-items', owner, { name: 'Odd', rate: 10001 })).body.error).toBe('VALIDATION');
  });

  it('edits with a version; a built-in item keeps its key and cannot be deleted', async () => {
    const edited = (await call('patch', `/vat-items/${vat.standard.id}`, owner, { version: 1, name: 'Standard rate 15%' })).body.data;
    expect([edited.key, edited.version, edited.name]).toEqual(['standard', 2, 'Standard rate 15%']);
    expect((await call('patch', `/vat-items/${vat.standard.id}`, owner, { version: 1, rate: 1000 })).body.error).toBe('VERSION_CONFLICT');
    expect((await call('patch', `/vat-items/${vat.exempt.id}`, owner, { version: 1, rate: 500 })).body.error).toBe('VALIDATION');
    expect((await call('delete', `/vat-items/${vat.standard.id}`, owner)).body.error).toBe('VAT_ITEM_SYSTEM');
    // `exempt` cannot be changed after creation: the field is not part of an edit
    const still = (await call('patch', `/vat-items/${vat.tobacco.id}`, owner, { version: 1, exempt: true, nameBn: 'তামাক' })).body.data;
    expect([still.exempt, still.nameBn]).toEqual([false, 'তামাক']);
  });

  it('a category points at a VAT item of its own shop, or at none', async () => {
    grocery = (await call('post', '/categories', owner, { name: 'Grocery' })).body.data;
    expect(grocery.vatItemId).toBe(null);
    books = (await call('post', '/categories', owner, { name: 'Books', vatItemId: vat.exempt.id })).body.data;
    tobacco = (await call('post', '/categories', owner, { name: 'Tobacco' })).body.data;
    tobacco = (await call('patch', `/categories/${tobacco.id}`, owner, { version: 1, vatItemId: vat.tobacco.id })).body.data;
    expect([books.vatItemId, tobacco.vatItemId]).toEqual([vat.exempt.id, vat.tobacco.id]);
    // renaming a category must not clear its VAT item
    tobacco = (await call('patch', `/categories/${tobacco.id}`, owner, { version: 2, nameBn: 'তামাক' })).body.data;
    expect(tobacco.vatItemId).toBe(vat.tobacco.id);

    const theirs = (await call('get', '/vat-items', other)).body.data[0];
    expect((await call('post', '/categories', owner, { name: 'Wrong', vatItemId: theirs.id })).body.error).toBe('VALIDATION');
    expect((await call('post', '/categories', owner, { name: 'Wrong', vatItemId: randomUUID() })).body.error).toBe('VALIDATION');
  });

  it('an item in use cannot be deleted; an unused one can', async () => {
    expect((await call('delete', `/vat-items/${vat.tobacco.id}`, owner)).body.error).toBe('VAT_ITEM_IN_USE');
    const spare = (await call('post', '/vat-items', owner, { name: 'Spare', rate: 500 })).body.data;
    expect((await call('delete', `/vat-items/${spare.id}`, owner)).body.data.deleted).toBe(true);
    expect((await call('get', '/vat-items', owner)).body.data).toHaveLength(4);
    expect((await call('post', '/categories', owner, { name: 'Wrong', vatItemId: spare.id })).body.error).toBe('VALIDATION');
  });

  it('only TAX_EDIT may change them; everyone in the shop may read them', async () => {
    expect((await call('get', '/vat-items', cashier)).body.data).toHaveLength(4);
    expect((await call('post', '/vat-items', cashier, { name: 'Mine', rate: 0 })).body.error).toBe('NO_PERMISSION');
    expect((await call('patch', `/vat-items/${vat.standard.id}`, other, { version: 2, rate: 0 })).body.error).toBe('NOT_FOUND');
  });
});

describe('the terminal prices from the feed', () => {
  it('products for the tests', async () => {
    const units = (await call('get', '/units', owner)).body.data;
    const unit = (s: string) => units.find((u: any) => u.symbol === s).id;
    const make = async (body: object) => (await call('post', '/products', owner, body)).body.data;
    rice = await make({ name: 'Rice 1 kg', categoryId: grocery.id, unitId: unit('pc'), variants: [{ price: 5500, isDefault: true }] });
    novel = await make({ name: 'Novel', categoryId: books.id, unitId: unit('pc'), variants: [{ price: 30000, isDefault: true }] });
    cigarettes = await make({ name: 'Cigarettes', categoryId: tobacco.id, unitId: unit('pc'), variants: [{ price: 18000, isDefault: true }] });
    cola = await make({ name: 'Cola', categoryId: grocery.id, unitId: unit('pc'), variants: [{ price: 2500, isDefault: true, barcodes: [{ code: '18941100500016', quantity: 24000, packPrice: 57600 }] }] });
    onion = await make({ name: 'Onion', categoryId: grocery.id, unitId: unit('kg'), priceMethod: 'weight', variants: [{ price: 12000, isDefault: true }] });
  });

  it('the feed sends VAT items first and promotions last', async () => {
    await call('post', '/promotions', owner, { type: 'order_percent', name: 'Later', percent: 3, startsAt: inDays(30) });
    await till.sync();
    expect(till.order).toEqual(['vatItems', 'units', 'categories', 'products', 'variants', 'barcodes', 'promotions']);
    expect(till.rows.vatItems!.size).toBe(5); // 4 live + the deleted "Spare", so a terminal that had it drops it
  });

  it('a mixed basket: terminal and backend agree to the poisha', async () => {
    const basket = cart([
      { variantId: v(rice), quantity: 2000 },
      { variantId: v(novel), quantity: 1000 },
      { variantId: v(cigarettes), quantity: 1000 },
      { variantId: v(cola), quantity: 24000, packBarcodeId: cola.variants[0].barcodes[0].id },
      { variantId: v(onion), quantity: 1250 },
      { quantity: 1000, open: { name: 'Carrier bag', price: 500 } },
    ]);
    const mine = till.price(basket);
    // by hand, prices include VAT:
    //   rice        2 x 55.00            = 110.00   VAT 110.00 x 15/115 = 14.35
    //   novel       exempt               = 300.00   VAT 0
    //   cigarettes  180.00 with 15% VAT  -> without VAT 156.52, of which SD 65/165 = 61.66, base 94.86
    //   cola        the pack price        = 576.00  (not 24 x 25.00 = 600.00)
    //   onion       1.250 kg x 120.00    = 150.00
    //   bag         5.00, open price, VAT of the shop's regime
    expect(mine.lines.map((l) => l.total)).toEqual([11000, 30000, 18000, 57600, 15000, 500]);
    expect(mine.lines.map((l) => l.vat)).toEqual([1435, 0, 2348, 7513, 1957, 65]);
    expect([mine.lines[2]!.sd, mine.lines[2]!.base]).toEqual([6166, 9486]);
    expect(mine.totals.total).toBe(132100);
    expect(mine.totals.byVat.map((b) => [b.vatRate, b.sdRate, b.exempt])).toEqual([[1500, 6500, false], [1500, 0, false], [0, 0, true]]);

    const r = await check(cashier, basket, mine);
    expect(r.status).toBe(200);
    expect(r.body.data.matches).toBe(true);
    expect(r.body.data.differences).toEqual([]);
    expect(r.body.data.result).toEqual(mine);
  });

  it('without a submitted result the backend simply prices the cart', async () => {
    const r = (await check(cashier, cart([{ variantId: v(rice), quantity: 3000 }]))).body.data;
    expect([r.matches, r.result.totals.total, r.result.totals.vat]).toEqual([true, 16500, 2152]);
  });
});

describe('when the terminal is behind', () => {
  it('a price change it has not fetched: the backend names the line and both prices', async () => {
    const basket = cart([{ variantId: v(rice), quantity: 1000 }, { variantId: v(novel), quantity: 1000 }]);
    const stale = till.price(basket);
    const before = pushed.length;
    await call('patch', `/variants/${v(rice)}`, owner, { version: 1, price: 6000 });
    const r = (await check(cashier, basket, stale)).body.data;
    expect(r.matches).toBe(false);
    expect(r.differences).toEqual([{ lineId: 'L1', reason: 'price_changed', submitted: 5500, current: 6000 }]);
    expect(r.result.totals.total).toBe(36000);
    // the push that tells the terminal to fetch arrived; after fetching, it agrees again
    await new Promise((ok) => setTimeout(ok, 100));
    expect(pushed.slice(before).some((p) => p.action === 'catalogue.changed')).toBe(true);
    await till.sync();
    expect((await check(cashier, basket, till.price(basket))).body.data.matches).toBe(true);
  });

  it('a VAT rate change, a regime change and VAT on top are all noticed', async () => {
    const basket = cart([{ variantId: v(rice), quantity: 1000 }]);
    const stale = till.price(basket);

    await call('patch', `/categories/${grocery.id}`, owner, { version: 1, vatItemId: vat.exempt.id });
    let r = (await check(cashier, basket, stale)).body.data;
    expect(r.differences).toEqual([{ lineId: 'L1', reason: 'vat_changed', submitted: 1500, current: 0 }]);
    await call('patch', `/categories/${grocery.id}`, owner, { version: 2, vatItemId: null });
    expect((await check(cashier, basket, stale)).body.data.matches).toBe(true);

    // the shop moves to the trading-stage regime: every category without its own VAT item follows
    await call('put', '/settings/tax.regime', owner, { value: 'trading_stage', version: 0 });
    r = (await check(cashier, basket, stale)).body.data;
    expect(r.differences[0]).toMatchObject({ reason: 'vat_changed', submitted: 1500, current: 750 });
    expect([r.result.lines[0].total, r.result.lines[0].vat]).toEqual([6000, 419]); // 6000 x 7.5/107.5

    // prices without VAT: VAT is added on top
    await call('put', '/settings/tax.prices_include_vat', owner, { value: false, version: 0 });
    r = (await check(cashier, basket, stale)).body.data;
    expect([r.result.lines[0].base, r.result.lines[0].vat, r.result.lines[0].total]).toEqual([6000, 450, 6450]);
    expect(r.result.pricesIncludeVat).toBe(false);

    await call('put', '/settings/tax.regime', owner, { value: 'standard', version: 1 });
    await call('put', '/settings/tax.prices_include_vat', owner, { value: true, version: 1 });
    await till.sync();
    expect((await check(cashier, basket, till.price(basket))).body.data.matches).toBe(true);
  });

  it('an item taken off sale or deleted is a problem, not a price', async () => {
    const basket = cart([{ variantId: v(onion), quantity: 500 }, { variantId: v(rice), quantity: 1000 }, { variantId: randomUUID(), quantity: 1000 }]);
    await call('post', '/products/batch/status', owner, { productIds: [onion.id], status: 'off_sale' });
    const r = (await check(cashier, basket)).body.data;
    expect(r.matches).toBe(false);
    expect(r.result.problems).toEqual([{ lineId: 'L1', code: 'off_sale' }, { lineId: 'L3', code: 'not_found' }]);
    expect(r.result.lines.map((l: any) => l.id)).toEqual(['L2']);
    await call('post', '/products/batch/status', owner, { productIds: [onion.id], status: 'on_sale' });
    // a pack barcode on the wrong quantity
    const loose = cart([{ variantId: v(cola), quantity: 5000, packBarcodeId: cola.variants[0].barcodes[0].id }]);
    expect((await check(cashier, loose)).body.data.result.problems).toEqual([{ lineId: 'L1', code: 'pack_mismatch' }]);
    // another shop's variant does not exist here
    expect((await check(other, cart([{ variantId: v(rice), quantity: 1000 }]))).body.data.result.problems[0].code).toBe('not_found');
    await till.sync();
  });
});

describe('promotions', () => {
  let special: any, tenOff: any, catOff: any, later: any;

  it('validates by type', async () => {
    const base = { name: 'X', startsAt: now() };
    const bad = async (body: object) => (await call('post', '/promotions', owner, { ...base, ...body })).body.error;
    expect(await bad({ type: 'category_percent', percent: 10 })).toBe('VALIDATION'); // no categories
    expect(await bad({ type: 'product_percent', percent: 100, productIds: [rice.id] })).toBe('VALIDATION');
    expect(await bad({ type: 'product_percent', percent: 10, productIds: [rice.id, rice.id] })).toBe('VALIDATION');
    expect(await bad({ type: 'product_percent', percent: 10, productIds: [randomUUID()] })).toBe('VALIDATION');
    expect(await bad({ type: 'special_price', prices: [] })).toBe('VALIDATION');
    expect(await bad({ type: 'order_percent', percent: 5, endsAt: inDays(-1) })).toBe('VALIDATION'); // ends before it starts
    expect(await bad({ type: 'buy_one_get_one' })).toBe('VALIDATION');
    expect((await call('post', '/promotions', cashier, { ...base, type: 'order_percent', percent: 5 })).body.error).toBe('NO_PERMISSION');
  });

  it('pending, running, finished come from the dates', async () => {
    later = (await call('get', '/promotions?status=pending', owner)).body.data[0];
    expect([later.name, later.status, later.priority]).toEqual(['Later', 'pending', 100]);
    special = (await call('post', '/promotions', owner, { type: 'special_price', name: 'Rice week', startsAt: now(), endsAt: inDays(7), prices: [{ variantId: v(rice), price: 5000 }] })).body.data;
    expect([special.status, special.percent]).toEqual(['running', null]);
    const old = (await call('post', '/promotions', owner, { type: 'order_percent', name: 'Last month', percent: 50, startsAt: inDays(-40), endsAt: inDays(-10) })).body.data;
    expect(old.status).toBe('finished');
    expect((await call('get', '/promotions', owner)).body.data.map((p: any) => p.status).sort()).toEqual(['finished', 'pending', 'running']);
    const full = (await call('get', `/promotions/${special.id}`, owner)).body.data;
    expect(full.items.map((i: any) => [i.variantId, i.price])).toEqual([[v(rice), 5000]]);
    expect((await call('get', `/promotions/${special.id}`, other)).body.error).toBe('NOT_FOUND');
  });

  it('only a pending promotion can be edited or deleted; a running one can be ended', async () => {
    const edit = { type: 'product_percent', name: 'Later (products)', priority: 50, percent: 20, startsAt: inDays(20), productIds: [novel.id] };
    expect((await call('patch', `/promotions/${special.id}`, owner, { ...edit, version: 1 })).body.error).toBe('PROMOTION_NOT_PENDING');
    expect((await call('delete', `/promotions/${special.id}`, owner)).body.error).toBe('PROMOTION_NOT_PENDING');
    expect((await call('post', `/promotions/${later.id}/end`, owner)).body.error).toBe('PROMOTION_NOT_RUNNING');
    expect((await call('patch', `/promotions/${later.id}`, owner, { ...edit, version: 9 })).body.error).toBe('VERSION_CONFLICT');
    const edited = (await call('patch', `/promotions/${later.id}`, owner, { ...edit, version: 1 })).body.data;
    expect([edited.type, edited.percent, edited.priority, edited.version]).toEqual(['product_percent', 20, 50, 2]);
    expect((await call('get', `/promotions/${later.id}`, owner)).body.data.items.map((i: any) => i.productId)).toEqual([novel.id]);
    expect((await call('delete', `/promotions/${later.id}`, owner)).body.data.deleted).toBe(true);
    expect((await call('get', `/promotions/${later.id}`, owner)).body.error).toBe('NOT_FOUND');
  });

  it('the terminal learns of a promotion through the feed and applies the same one', async () => {
    const basket = cart([{ variantId: v(rice), quantity: 2000 }]);
    const stale = till.price(basket); // the till has not fetched "Rice week" yet
    const r = (await check(cashier, basket, stale)).body.data;
    expect(r.differences).toEqual([{ lineId: 'L1', reason: 'promotion_changed', submitted: null, current: special.id }]);
    await till.sync();
    expect(till.order.slice(-2)).toEqual(['promotions', 'promotionItems']);
    const mine = till.price(basket);
    expect(mine.lines[0]).toMatchObject({ gross: 12000, promotionId: special.id, promotionDiscount: 2000, total: 10000 });
    expect((await check(cashier, basket, mine)).body.data.matches).toBe(true);
  });

  it('one promotion per line: the one that is best for the customer', async () => {
    // 10% off the product: 6.00 off a 60.00 bag. The special price takes 10.00 off. The special price wins.
    tenOff = (await call('post', '/promotions', owner, { type: 'product_percent', name: 'Ten off', percent: 10, startsAt: now(), productIds: [rice.id, cola.id] })).body.data;
    // 25% off the category takes 15.00 off: now that one wins, for rice and for everything else in Grocery.
    catOff = (await call('post', '/promotions', owner, { type: 'category_percent', name: 'Grocery quarter', percent: 25, startsAt: now(), categoryIds: [grocery.id] })).body.data;
    await till.sync();
    const basket = cart([{ variantId: v(rice), quantity: 1000 }, { variantId: v(cola), quantity: 2000 }, { variantId: v(novel), quantity: 1000 }]);
    const mine = till.price(basket);
    expect(mine.lines.map((l) => [l.promotionId, l.promotionDiscount])).toEqual([[catOff.id, 1500], [catOff.id, 1250], [null, 0]]);
    expect((await check(cashier, basket, mine)).body.data.matches).toBe(true);

    await call('post', `/promotions/${catOff.id}/end`, owner);
    // The time of the sale decides. A cart from before the end still gets the promotion ...
    expect((await check(cashier, basket, mine)).body.data.matches).toBe(true);
    // ... one rung up after it does not.
    const r = (await check(cashier, { ...basket, at: now() }, mine)).body.data;
    expect(r.differences.map((d: any) => [d.lineId, d.reason, d.current])).toEqual([['L1', 'promotion_changed', special.id], ['L2', 'promotion_changed', tenOff.id]]);
    expect(r.result.lines.map((l: any) => l.promotionDiscount)).toEqual([1000, 500, 0]);
  });

  it('a price typed by the cashier gets no promotion; a whole-order promotion is spread over the lines', async () => {
    const order = (await call('post', '/promotions', owner, { type: 'order_percent', name: 'Friday 5%', percent: 5, startsAt: now() })).body.data;
    await till.sync();
    const basket = cart([{ variantId: v(rice), quantity: 1000, manualPrice: 5800 }, { variantId: v(novel), quantity: 1000 }, { quantity: 1000, open: { name: 'Bag', price: 500 } }]);
    const mine = till.price(basket);
    expect(mine.lines[0]).toMatchObject({ priceChanged: true, promotionId: null, gross: 5800 });
    // 5% of 58.00 + 300.00 = 17.90, shared 2.90 + 15.00. The open-price bag takes no share.
    expect(mine.totals).toMatchObject({ orderPromotionId: order.id, orderPromotionDiscount: 1790 });
    expect(mine.lines.map((l) => l.orderDiscount)).toEqual([290, 1500, 0]);
    expect((await check(cashier, basket, mine)).body.data.matches).toBe(true);
    await call('post', `/promotions/${order.id}/end`, owner);
    await call('post', `/promotions/${tenOff.id}/end`, owner);
    await call('post', `/promotions/${special.id}/end`, owner);
    await till.sync();
  });
});

describe('discount limits', () => {
  it('reports each discount above the cashier\'s limits, and none for the owner', async () => {
    const basket = cart(
      [
        { variantId: v(rice), quantity: 1000, discount: { type: 'percent', value: 10 } }, // at the limit: fine
        { variantId: v(novel), quantity: 1000, discount: { type: 'percent', value: 11 } }, // over 10%
        { variantId: v(cigarettes), quantity: 1000, discount: { type: 'amount', value: 10001 } }, // over ৳100
      ],
      { type: 'percent', value: 6 }, // over 5%
    );
    const r = (await check(cashier, basket, till.price(basket))).body.data;
    expect(r.matches).toBe(true); // the arithmetic is right; whether it is ALLOWED is a second question
    expect(r.overLimit).toEqual([
      { scope: 'item', lineId: 'L2', kind: 'percent', limit: 10, value: 11 },
      { scope: 'item', lineId: 'L3', kind: 'amount', limit: 10000, value: 10001 },
      { scope: 'order', kind: 'percent', limit: 5, value: 6 },
    ]);
    expect((await check(owner, basket)).body.data.overLimit).toEqual([]);
    const within = cart([{ variantId: v(rice), quantity: 1000 }], { type: 'amount', value: 500 });
    expect((await check(cashier, within)).body.data.overLimit).toEqual([]);
  });
});

describe('what the check refuses', () => {
  it('a wrong clock, a malformed cart, a made-up total', async () => {
    const line = { variantId: v(rice), quantity: 1000 };
    const late = { ...cart([line]), at: new Date(Date.now() - 6 * 60_000).toISOString() };
    const r = await check(cashier, late);
    expect([r.status, r.body.error]).toEqual([409, 'PRICING_CLOCK_SKEW']);
    expect((await check(cashier, { ...cart([line]), at: new Date(Date.now() - 4 * 60_000).toISOString() })).status).toBe(200);
    expect((await check(cashier, { ...cart([line]), at: 'yesterday' })).body.error).toBe('VALIDATION');
    expect((await check(cashier, cart([]))).body.error).toBe('VALIDATION');
    expect((await check(cashier, cart([{ variantId: v(rice), quantity: 0.5 }]))).body.error).toBe('VALIDATION');
    expect((await check(cashier, cart([{ quantity: 1000 }]))).body.error).toBe('VALIDATION'); // neither variant nor open
    expect((await check(cashier, { at: now(), lines: [{ id: 'a', ...line }, { id: 'a', ...line }] })).body.error).toBe('VALIDATION');
    expect((await check(cashier, cart([{ ...line, discount: { type: 'percent', value: 101 } }]))).body.error).toBe('VALIDATION');
    expect((await check({}, cart([line]))).status).toBe(401);

    // the right lines but a total that is not their sum
    const good = till.price(cart([line]));
    const forged = { ...good, totals: { ...good.totals, total: good.totals.total - 100 } };
    const f = (await check(cashier, { ...cart([line]) }, forged)).body.data;
    expect(f.differences).toEqual([{ reason: 'total_mismatch', submitted: good.totals.total - 100, current: good.totals.total }]);
    // a line the terminal did not send, and one the backend does not know
    const two = cart([line, { variantId: v(novel), quantity: 1000 }]);
    const d = (await check(cashier, two, { ...good, lines: [{ ...good.lines[0]!, id: 'ZZ' }] })).body.data.differences;
    expect(d.map((x: any) => [x.lineId, x.reason])).toEqual([['ZZ', 'line_missing'], ['L1', 'line_unexpected'], ['L2', 'line_unexpected']]);
  });
});

describe('the feed after all of this', () => {
  it('a terminal that starts from nothing ends with the same data and the same prices', async () => {
    const fresh = new Terminal(cashier);
    await fresh.sync();
    const basket = cart([{ variantId: v(rice), quantity: 3000 }, { variantId: v(cigarettes), quantity: 2000 }, { variantId: v(onion), quantity: 333 }], { type: 'amount', value: 777 });
    expect(fresh.price(basket)).toEqual(till.price(basket));
    expect((await check(cashier, basket, fresh.price(basket))).body.data.matches).toBe(true);
    // deleted promotion items and promotions travel too, marked deleted
    expect([...fresh.rows.promotions!.values()].filter((p) => p.deletedAt)).toHaveLength(1);
    expect([...fresh.rows.promotionItems!.values()].filter((p) => p.deletedAt).length).toBeGreaterThanOrEqual(1);
  });

  it('a cursor from before this chapter still works', async () => {
    const START = [0, '00000000-0000-0000-0000-000000000000'];
    const old = Buffer.from(JSON.stringify({ units: START, categories: START, products: START, variants: START, barcodes: START })).toString('base64url');
    const r = await call('get', `/catalogue/changes?limit=5000&cursor=${old}`, cashier);
    expect(r.status).toBe(200);
    expect(r.body.data.vatItems).toHaveLength(5);
    expect(r.body.data.done).toBe(true);
  });
});

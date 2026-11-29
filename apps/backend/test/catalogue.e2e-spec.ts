import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Aedes } from 'aedes';
import mqtt from 'mqtt';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:net';
import pg from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';
import { isValidEan13 } from '../src/v1/catalogue/product/barcode.js';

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

// Pull the whole catalogue (or what is new since `cursor`) the way a terminal does.
async function pull(who: Caller, cursor?: string, limit = 2000): Promise<any> {
  const all: Record<string, any[]> = { units: [], categories: [], products: [], variants: [], barcodes: [] };
  const order: string[] = [];
  let calls = 0;
  for (;;) {
    const r = await call('get', `/catalogue/changes?limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`, who);
    expect(r.status).toBe(200);
    calls++;
    for (const k of Object.keys(all)) {
      all[k]!.push(...r.body.data[k]);
      if (r.body.data[k].length) order.push(k);
    }
    cursor = r.body.data.cursor;
    if (r.body.data.done) return { ...all, cursor: cursor!, rev: r.body.data.rev as number, calls, order };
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
let cashier: Caller;
let shop: any;
let unit: Record<string, any> = {};
let grocery: any;
let drinks: any;
let rice: any;
let cola: any;
let onion: any;

const product = (over: object = {}) => ({
  name: 'Test', categoryId: grocery.id, unitId: unit.pc.id,
  variants: [{ price: 1000, isDefault: true }],
  ...over,
});

describe('setup', () => {
  it('a new shop starts with five units at catalogue revision 1', async () => {
    owner.token = (await call('post', '/auth/sign-up', {}, { name: 'Cat Owner', email: 'cat-owner@e2e.test', password: 'password-1' })).body.data.token;
    shop = (await call('post', '/shops', owner, { code: 'CAT1', name: 'Catalogue Shop' })).body.data;
    owner.shopId = shop.id;
    const units = (await call('get', '/units', owner)).body.data;
    expect(units.map((u: any) => u.symbol).sort()).toEqual(['dz', 'g', 'kg', 'l', 'pc']);
    for (const u of units) unit[u.symbol] = u;
    expect((await call('get', '/shops/current', owner)).body.data.catalogueRev).toBe(1);

    // a second shop of another owner, to prove shops never see each other's catalogue
    other.token = (await call('post', '/auth/sign-up', {}, { name: 'Other', email: 'cat-other@e2e.test', password: 'password-1' })).body.data.token;
    other.shopId = (await call('post', '/shops', other, { code: 'CAT2', name: 'Other Shop' })).body.data.id;

    // a cashier on a counter terminal
    await call('post', '/terminals', owner, { serial: 'CAT-D3-0001', name: 'Counter', deviceType: 'counter' });
    const roles = (await call('get', '/roles', owner)).body.data;
    await call('post', '/employees', owner, { name: 'Cashier', pin: '2222', roleIds: [roles.find((r: any) => r.key === 'cashier').id] });
    const pos: Caller = { token: owner.token, shopId: shop.id, device: 'counter', serial: 'CAT-D3-0001' };
    cashier = { ...pos, employeeToken: (await call('post', '/pin/check', pos, { pin: '2222' })).body.data.employeeToken };
  });
});

describe('units', () => {
  it('creates, renames and refuses a name that exists (in any letter case)', async () => {
    const box = (await call('post', '/units', owner, { name: 'Box', symbol: 'bx' })).body.data;
    expect(box.allowsDecimal).toBe(false);
    expect((await call('post', '/units', owner, { name: 'box', symbol: 'b2' })).body.error).toBe('UNIT_NAME_TAKEN');
    expect((await call('patch', `/units/${box.id}`, owner, { version: 1, name: 'KILOGRAM' })).body.error).toBe('UNIT_NAME_TAKEN');
    expect((await call('patch', `/units/${box.id}`, owner, { version: 1, name: 'Carton' })).body.data.version).toBe(2);
    expect((await call('patch', `/units/${box.id}`, owner, { version: 1, name: 'Late' })).body.error).toBe('VERSION_CONFLICT');
    unit.box = box;
  });
});

describe('categories', () => {
  it('creates in order, refuses a taken name, and reorders', async () => {
    grocery = (await call('post', '/categories', owner, { name: 'Grocery', nameBn: 'মুদি' })).body.data;
    drinks = (await call('post', '/categories', owner, { name: 'Drinks' })).body.data;
    const empty = (await call('post', '/categories', owner, { name: 'Empty' })).body.data;
    expect([grocery.sortOrder, drinks.sortOrder, empty.sortOrder]).toEqual([1, 2, 3]);
    expect((await call('post', '/categories', owner, { name: 'GROCERY' })).body.error).toBe('CATEGORY_NAME_TAKEN');
    const sorted = (await call('put', '/categories/order', owner, { ids: [drinks.id, empty.id, grocery.id] })).body.data;
    expect(sorted.map((c: any) => c.name)).toEqual(['Drinks', 'Empty', 'Grocery']);
    expect((await call('put', '/categories/order', owner, { ids: [drinks.id, randomUUID()] })).body.error).toBe('VALIDATION');
    // delete an empty category; its name is free again
    expect((await call('delete', `/categories/${empty.id}`, owner)).body.data.deleted).toBe(true);
    expect((await call('post', '/categories', owner, { name: 'Empty' })).status).toBe(201);
  });
});

describe('products', () => {
  it('creates a simple product with a manufacturer barcode', async () => {
    cola = (await call('post', '/products', owner, product({
      name: 'Cola 250 ml', nameBn: 'কোলা ২৫০ মিলি', categoryId: drinks.id, brand: 'Fizz', shortCode: 'cola',
      variants: [{ price: 2500, cost: 2000, isDefault: true, barcodes: [{ code: '8941100500019' }, { code: '18941100500016', quantity: 24000, packPrice: 57600 }] }],
    }))).body.data;
    expect(cola.variants).toHaveLength(1);
    expect(cola.variants[0].barcodes.map((b: any) => [b.code, b.quantity, b.packPrice])).toEqual([
      ['8941100500019', 1000, null],
      ['18941100500016', 24000, 57600],
    ]);
  });

  it('generates a valid in-store barcode when none is given', async () => {
    onion = (await call('post', '/products', owner, product({
      name: 'Onion (loose)', nameBn: 'পেঁয়াজ', unitId: unit.kg.id, priceMethod: 'weight',
      variants: [{ price: 12000, isDefault: true, barcodes: [{}] }],
    }))).body.data;
    const code = onion.variants[0].barcodes[0].code;
    expect(code).toMatch(/^29\d{11}$/);
    expect(isValidEan13(code)).toBe(true);
    const again = (await call('post', '/products', owner, product({ name: 'Garlic', variants: [{ price: 500, isDefault: true, barcodes: [{}] }] }))).body.data;
    expect(again.variants[0].barcodes[0].code).not.toBe(code);
  });

  it('creates several variants, default first', async () => {
    rice = (await call('post', '/products', owner, product({
      name: 'Miniket Rice', nameBn: 'মিনিকেট চাল',
      variants: [
        { name: '25 kg sack', price: 215000, barcodes: [{ code: '8940000000257' }] },
        { name: '5 kg bag', price: 45000, isDefault: true, barcodes: [{ code: '8940000000059' }] },
      ],
    }))).body.data;
    expect(rice.variants.map((v: any) => v.name)).toEqual(['5 kg bag', '25 kg sack']);
  });

  it('refuses products that break a rule, and saves nothing of them', async () => {
    const bad = async (over: object) => (await call('post', '/products', owner, product(over))).body;
    expect((await bad({ variants: [{ price: 1 }] })).error).toBe('VALIDATION'); // no default
    expect((await bad({ variants: [{ name: 'A', price: 1, isDefault: true }, { name: 'B', price: 1, isDefault: true }] })).error).toBe('VALIDATION'); // two defaults
    expect((await bad({ variants: [{ name: 'A', price: 1, isDefault: true }, { name: 'a', price: 1 }] })).error).toBe('VALIDATION'); // same name
    expect((await bad({ variants: [{ price: 1, isDefault: true, barcodes: [{ code: '55555' }, { code: '55555', quantity: 6000 }] }] })).error).toBe('VALIDATION'); // code twice
    expect((await bad({ variants: [{ price: 1, isDefault: true, barcodes: [{ code: '12AB' }] }] })).error).toBe('VALIDATION'); // not digits
    expect((await bad({ variants: [{ price: -5, isDefault: true }] })).error).toBe('VALIDATION');
    expect((await bad({ variants: [{ price: 10_000_000_000, isDefault: true }] })).error).toBe('VALIDATION'); // above the cap
    expect((await bad({ priceMethod: 'weight' })).error).toBe('VALIDATION'); // weight product on "piece"
    expect((await bad({ categoryId: randomUUID() })).error).toBe('VALIDATION');
    expect((await bad({ shortCode: 'COLA' })).error).toBe('SHORT_CODE_TAKEN');
    const taken = await bad({ name: 'Copy', variants: [{ price: 1, isDefault: true, barcodes: [{ code: '77777' }, { code: '8941100500019' }] }] });
    expect(taken.error).toBe('BARCODE_TAKEN');
    expect(taken.details).toEqual({ code: '8941100500019', product: 'Cola 250 ml' });
    const { rows } = await db.query("select count(*)::int as n from products where name in ('Test', 'Copy')");
    expect(rows[0].n).toBe(0);
    expect((await call('get', '/catalogue/lookup/77777', owner)).body.error).toBe('NOT_FOUND');
  });

  it('keeps shops apart', async () => {
    expect((await call('get', `/products/${cola.id}`, other)).body.error).toBe('NOT_FOUND');
    expect((await call('get', '/products', other)).body.data.total).toBe(0);
    // the same barcode is free in another shop
    const cat = (await call('post', '/categories', other, { name: 'Grocery' })).body.data;
    const units = (await call('get', '/units', other)).body.data;
    const r = await call('post', '/products', other, { name: 'Their Cola', categoryId: cat.id, unitId: units[0].id, variants: [{ price: 1, isDefault: true, barcodes: [{ code: '8941100500019' }] }] });
    expect(r.status).toBe(201);
    // and one shop cannot use the other's category
    expect((await call('post', '/products', owner, product({ categoryId: cat.id }))).body.error).toBe('VALIDATION');
  });

  it('lets a cashier read but not change', async () => {
    expect((await call('get', '/products', cashier)).body.data.total).toBe(4);
    expect((await call('get', '/catalogue/lookup/8941100500019', cashier)).status).toBe(200);
    expect((await call('post', '/products', cashier, product())).body.error).toBe('NO_PERMISSION');
    expect((await call('delete', `/products/${cola.id}`, cashier)).body.error).toBe('NO_PERMISSION');
  });
});

describe('finding products', () => {
  const find = async (q: string) => (await call('get', `/products?${q}`, owner)).body.data;
  it('searches by English name, Bangla name, short code and barcode', async () => {
    expect((await find('search=rice')).items.map((p: any) => p.name)).toEqual(['Miniket Rice']);
    expect((await find(`search=${encodeURIComponent('পেঁয়াজ')}`)).items[0].name).toBe('Onion (loose)');
    expect((await find('search=COLA')).items[0].name).toBe('Cola 250 ml');
    expect((await find('search=8940000000257')).items[0].name).toBe('Miniket Rice');
    expect((await find(`search=${encodeURIComponent('100%')}`)).total).toBe(0);
  });
  it('filters by category and status, and pages', async () => {
    expect((await find(`categoryId=${drinks.id}`)).total).toBe(1);
    expect((await find('status=off_sale')).total).toBe(0);
    const page2 = await find('pageSize=3&page=2');
    expect(page2.total).toBe(4);
    expect(page2.items).toHaveLength(1);
    expect((await call('get', '/products?pageSize=1000', owner)).body.error).toBe('VALIDATION');
  });
  it('says what a barcode sells', async () => {
    const carton = (await call('get', '/catalogue/lookup/18941100500016', owner)).body.data;
    expect(carton).toMatchObject({ sellable: true, barcode: { quantity: 24000, packPrice: 57600 }, variant: { price: 2500 }, product: { name: 'Cola 250 ml' } });
    expect((await call('get', '/catalogue/lookup/00000', owner)).body.error).toBe('NOT_FOUND');
    expect((await call('get', '/catalogue/lookup/abc', owner)).body.error).toBe('NOT_FOUND');
  });
});

describe('editing', () => {
  it('checks the version, and records a price change under its own name', async () => {
    const v = cola.variants[0];
    const after = (await call('patch', `/variants/${v.id}`, owner, { version: v.version, price: 2800 })).body.data;
    expect(after.variants[0].price).toBe(2800);
    expect((await call('patch', `/variants/${v.id}`, owner, { version: v.version, price: 9999 })).body.error).toBe('VERSION_CONFLICT');
    expect((await call('patch', `/products/${cola.id}`, owner, { version: 99, name: 'X' })).body.error).toBe('VERSION_CONFLICT');
    const log = (await call('get', '/audit?limit=200', owner)).body.data;
    const entry = log.find((l: any) => l.action === 'variant.price');
    expect([entry.before.price, entry.after.price]).toEqual([2500, 2800]);
    cola = after;
  });
  it('moves the default to another variant and protects the rules of variants', async () => {
    const [bag, sack] = rice.variants;
    expect((await call('delete', `/variants/${bag.id}`, owner)).body.error).toBe('VARIANT_IS_DEFAULT');
    const switched = (await call('patch', `/variants/${sack.id}`, owner, { version: sack.version, isDefault: true })).body.data;
    expect(switched.variants.map((v: any) => [v.name, v.isDefault])).toEqual([['25 kg sack', true], ['5 kg bag', false]]);
    expect((await call('delete', `/variants/${bag.id}`, owner)).body.data.variants).toHaveLength(1);
    expect((await call('delete', `/variants/${sack.id}`, owner)).body.error).toBe('VARIANT_LAST');
    // the deleted variant's barcode is free again
    const added = await call('post', `/products/${rice.id}/variants`, owner, { name: '1 kg', price: 9500, barcodes: [{ code: '8940000000059' }] });
    expect(added.status).toBe(201);
    expect((await call('post', `/products/${rice.id}/variants`, owner, { name: '1 KG', price: 1 })).body.error).toBe('VALIDATION');
    rice = added.body.data;
  });
  it('adds and removes barcodes', async () => {
    const v = cola.variants[0];
    expect((await call('post', `/variants/${v.id}/barcodes`, owner, { code: '8940000000257' })).body.error).toBe('BARCODE_TAKEN');
    const withSix = (await call('post', `/variants/${v.id}/barcodes`, owner, { code: '66666', quantity: 6000 })).body.data;
    const six = withSix.variants[0].barcodes.find((b: any) => b.code === '66666');
    expect((await call('delete', `/barcodes/${six.id}`, owner)).body.data.deleted).toBe(true);
    expect((await call('delete', `/barcodes/${six.id}`, owner)).body.error).toBe('NOT_FOUND');
    expect((await call('get', '/catalogue/lookup/66666', owner)).body.error).toBe('NOT_FOUND');
  });
  it('refuses to delete a category or unit that products use', async () => {
    expect((await call('delete', `/categories/${drinks.id}`, owner)).body.error).toBe('CATEGORY_HAS_PRODUCTS');
    expect((await call('delete', `/units/${unit.kg.id}`, owner)).body.error).toBe('UNIT_IN_USE');
    expect((await call('delete', `/units/${unit.box.id}`, owner)).body.data.deleted).toBe(true);
    expect((await call('patch', `/products/${onion.id}`, owner, { version: onion.version, unitId: unit.pc.id })).body.error).toBe('VALIDATION'); // still sold by weight
    const kept = (await call('patch', `/products/${onion.id}`, owner, { version: onion.version, brand: 'Local' })).body.data;
    expect(kept).toMatchObject({ brand: 'Local', priceMethod: 'weight', unitId: unit.kg.id });
    onion = kept;
  });
});

describe('batch tools', () => {
  it('changes many prices at once, or none', async () => {
    const ids = [cola.variants[0].id, onion.variants[0].id, rice.variants[0].id];
    const before = (await call('get', '/shops/current', owner)).body.data.catalogueRev;
    const bad = await call('post', '/products/batch/price', owner, { items: [{ variantId: ids[0], price: 1 }, { variantId: randomUUID(), price: 1 }] });
    expect(bad.body.error).toBe('VALIDATION');
    expect((await call('get', `/products/${cola.id}`, owner)).body.data.variants[0].price).toBe(2800);
    const ok = await call('post', '/products/batch/price', owner, { items: ids.map((variantId) => ({ variantId, price: 3000 })) });
    expect(ok.body.data.changed).toBe(3);
    // one batch is one revision
    expect((await call('get', '/shops/current', owner)).body.data.catalogueRev).toBe(before + 1);
    cola = (await call('get', `/products/${cola.id}`, owner)).body.data;
  });
  it('takes products off sale and puts them back', async () => {
    expect((await call('post', '/products/batch/status', owner, { productIds: [cola.id, onion.id], status: 'off_sale' })).body.data.changed).toBe(2);
    expect((await call('get', '/products?status=off_sale', owner)).body.data.total).toBe(2);
    expect((await call('get', '/catalogue/lookup/8941100500019', owner)).body.data.sellable).toBe(false);
    await call('post', '/products/batch/status', owner, { productIds: [cola.id, onion.id], status: 'on_sale' });
    expect((await call('post', '/products/batch/status', owner, { productIds: [randomUUID()], status: 'off_sale' })).body.error).toBe('VALIDATION');
  });
});

describe('sync to terminals', () => {
  let cursor: string;
  it('delivers the whole catalogue in small pages, parents before children', async () => {
    const full = await pull(cashier, undefined, 4);
    expect(full.calls).toBeGreaterThan(3);
    // kinds arrive in dependency order and never go backwards
    const rank = ['units', 'categories', 'products', 'variants', 'barcodes'];
    const ranks: number[] = full.order.map((k: string) => rank.indexOf(k));
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    const live = (rows: any[]) => rows.filter((r) => !r.deletedAt);
    expect(live(full.products).map((p: any) => p.name).sort()).toEqual(['Cola 250 ml', 'Garlic', 'Miniket Rice', 'Onion (loose)']);
    expect(live(full.units)).toHaveLength(5);
    expect(full.units.some((u: any) => u.name === 'Carton' && u.deletedAt)).toBe(true); // deletions are delivered too
    // nothing is delivered twice in one pull
    for (const k of rank) expect(new Set(full[k].map((r: any) => r.id)).size).toBe(full[k].length);
    expect(full.rev).toBe((await call('get', '/shops/current', owner)).body.data.catalogueRev);
    cursor = full.cursor;
  });
  it('then delivers only what changed', async () => {
    expect((await pull(cashier, cursor)).products).toHaveLength(0);
    cola = (await call('get', `/products/${cola.id}`, owner)).body.data;
    const renamed = await call('patch', `/products/${cola.id}`, owner, { version: cola.version, name: 'Cola 250 ml can' });
    // an edit changes only what was sent
    expect(renamed.body.data).toMatchObject({ name: 'Cola 250 ml can', brand: 'Fizz', shortCode: 'cola', status: 'on_sale', categoryId: drinks.id });
    const delta = await pull(cashier, cursor);
    expect(delta.products.map((p: any) => p.name)).toEqual(['Cola 250 ml can']);
    expect(delta.variants).toHaveLength(0);
    cursor = delta.cursor;
  });
  it('delivers a deleted product, its variants and barcodes as deleted', async () => {
    const garlic = (await call('get', '/products?search=garlic', owner)).body.data.items[0];
    await call('delete', `/products/${garlic.id}`, owner);
    expect((await call('get', `/products/${garlic.id}`, owner)).body.error).toBe('NOT_FOUND');
    const delta = await pull(cashier, cursor);
    expect([delta.products.length, delta.variants.length, delta.barcodes.length]).toEqual([1, 1, 1]);
    expect([...delta.products, ...delta.variants, ...delta.barcodes].every((r: any) => r.deletedAt)).toBe(true);
    cursor = delta.cursor;
  });
  it('gives every change its own revision when twenty arrive at once', async () => {
    const before = (await call('get', '/shops/current', owner)).body.data.catalogueRev;
    const made = await Promise.all(Array.from({ length: 20 }, (_, i) => call('post', '/products', owner, product({ name: `Bulk ${i}`, variants: [{ price: 100 + i, isDefault: true, barcodes: [{}] }] }))));
    expect(made.every((r) => r.status === 201)).toBe(true);
    const revs = made.map((r) => r.body.data.rev);
    expect(new Set(revs).size).toBe(20);
    expect(Math.max(...revs)).toBe(before + 20);
    const codes = made.map((r) => r.body.data.variants[0].barcodes[0].code);
    expect(new Set(codes).size).toBe(20); // generated barcodes never repeat
    const delta = await pull(cashier, cursor, 7);
    expect(delta.products).toHaveLength(20);
    expect(delta.barcodes).toHaveLength(20);
  });
  it('refuses a cursor it did not give out, and another shop sees nothing of this one', async () => {
    expect((await call('get', '/catalogue/changes?cursor=abc', cashier)).body.error).toBe('VALIDATION');
    expect((await call('get', '/catalogue/changes?limit=0', cashier)).body.error).toBe('VALIDATION');
    const theirs = await pull(other);
    expect(theirs.products.map((p: any) => p.name)).toEqual(['Their Cola']);
    expect((await call('get', '/catalogue/changes', { token: owner.token })).body.error).toBe('NO_SHOP_ACCESS');
  });
  it('tells the devices of the shop after each change', async () => {
    await new Promise((r) => setTimeout(r, 300));
    const mine = pushed.filter((m) => m.action === 'catalogue.changed' && m.topic === `shop/${shop.id}`);
    expect(mine.length).toBeGreaterThan(30);
    expect(Math.max(...mine.map((m) => m.payload.rev))).toBe((await call('get', '/shops/current', owner)).body.data.catalogueRev);
  });
});

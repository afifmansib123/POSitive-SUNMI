import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Aedes } from 'aedes';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:net';
import pg from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';

// Chapter 26: what the pages for promotions and for changing many prices needed from the
// backend and did not find there. A promotion read with the names of what it covers; the list
// saying how much each covers; a batch of prices that is refused whole when a price moved since
// the sender looked, and that may hold 5,000 prices.
let app: INestApplication;
let broker: Server;
let db: pg.Pool;

type Caller = { token?: string; shopId?: string; device?: 'counter' | 'handheld' | 'web' };
function call(method: 'get' | 'post' | 'patch' | 'put' | 'delete', path: string, who: Caller = {}, body?: unknown, key: string = randomUUID()) {
  const r = request(app.getHttpServer())[method](`/v1${path}`);
  if (who.token) r.set('Authorization', `Bearer ${who.token}`);
  if (who.shopId) r.set('X-Shop-Id', who.shopId);
  if (who.device) r.set('X-Device-Type', who.device);
  if (method === 'post') r.set('Idempotency-Key', key);
  return body === undefined ? r : r.send(body as object);
}

beforeAll(async () => {
  const aedes = await Aedes.createBroker();
  broker = createServer(aedes.handle).listen(1884);
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = setupApp(mod.createNestApplication());
  await app.init();
  db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
});
afterAll(async () => { await app.close(); await db.end(); broker.close(); });

const owner: Caller = { device: 'web' };
const other: Caller = { device: 'web' };
let rice: any, shirt: any, onion: any;
let categories: any[];
const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();
const find = async (search: string, who: Caller = owner) => (await call('get', `/products?search=${encodeURIComponent(search)}`, who)).body.data.items as any[];
const price = async (variantId: string) => Number((await db.query('select price from variants where id = $1', [variantId])).rows[0].price);
const rev = async () => (await call('get', '/shops/current', owner)).body.data.catalogueRev as number;

describe('setup', () => {
  it('a shop with three products, one of them in two sizes; another shop', async () => {
    owner.token = (await call('post', '/auth/sign-up', {}, { name: 'Price Owner', email: 'batch-owner@e2e.test', password: 'password-1' })).body.data.token;
    owner.shopId = (await call('post', '/shops', owner, { code: 'BPR1', name: 'Price Shop' })).body.data.id;
    other.token = (await call('post', '/auth/sign-up', {}, { name: 'Other', email: 'batch-other@e2e.test', password: 'password-1' })).body.data.token;
    other.shopId = (await call('post', '/shops', other, { code: 'BPR2', name: 'Other Shop' })).body.data.id;
    const rows = [
      { name: 'Miniket Rice 5 kg', nameBn: 'মিনিকেট চাল ৫ কেজি', category: 'Rice', price: '450', barcodes: '8941100000017' },
      { name: 'T-shirt', category: 'Clothes', variant: 'Small', price: '350', barcodes: '8941100000048' },
      { name: 'T-shirt', category: 'Clothes', variant: 'Large', price: '380', barcodes: '8941100000055' },
      { name: 'Onion', category: 'Vegetables', price: '85.50', barcodes: '8941100000062' },
    ];
    const made = await call('post', '/products/import', owner, { rows: rows.map((r, i) => ({ row: i + 2, ...r })) });
    expect(made.body.data.created).toBe(4);
    [rice] = await find('Miniket');
    [shirt] = await find('T-shirt');
    [onion] = await find('Onion');
    categories = (await call('get', '/categories', owner)).body.data;
  });
});

describe('a promotion read with what it covers', () => {
  const category = (name: string) => categories.find((c) => c.name === name);
  let special: any, products: any, cats: any, order: any;

  it('special prices: each variant by its product and its own name, with the price it has today', async () => {
    const small = shirt.variants.find((v: any) => v.name === 'Small');
    special = (await call('post', '/promotions', owner, { type: 'special_price', name: 'Opening week', startsAt: inDays(1), endsAt: inDays(8), prices: [{ variantId: small.id, price: 30000 }, { variantId: rice.variants[0].id, price: 42000 }] })).body.data;
    const full = (await call('get', `/promotions/${special.id}`, owner)).body.data;
    expect(full).toMatchObject({ name: 'Opening week', type: 'special_price', status: 'pending', percent: null });
    expect(full.items.map((i: any) => [i.name, i.nameBn, i.variantName, i.price, i.normalPrice, i.variantId, i.productId, i.categoryId])).toEqual([
      ['Miniket Rice 5 kg', 'মিনিকেট চাল ৫ কেজি', '', 42000, 45000, rice.variants[0].id, null, null],
      ['T-shirt', null, 'Small', 30000, 35000, small.id, null, null],
    ]);
  });

  it('products and categories by their names; a whole-order promotion covers nothing by name', async () => {
    products = (await call('post', '/promotions', owner, { type: 'product_percent', name: 'Ten off', percent: 10, startsAt: inDays(2), productIds: [shirt.id, onion.id] })).body.data;
    cats = (await call('post', '/promotions', owner, { type: 'category_percent', name: 'Rice day', percent: 5, startsAt: inDays(3), categoryIds: [category('Rice').id] })).body.data;
    order = (await call('post', '/promotions', owner, { type: 'order_percent', name: 'Eid', percent: 3, startsAt: inDays(4) })).body.data;
    const items = async (id: string) => (await call('get', `/promotions/${id}`, owner)).body.data.items.map((i: any) => [i.name, i.variantName, i.price, i.normalPrice, i.productId, i.categoryId]);
    expect(await items(products.id)).toEqual([['Onion', null, null, null, onion.id, null], ['T-shirt', null, null, null, shirt.id, null]]);
    expect(await items(cats.id)).toEqual([['Rice', null, null, null, null, category('Rice').id]]);
    expect(await items(order.id)).toEqual([]);
  });

  it('the list says how much each covers, and the other shop sees none of it', async () => {
    const list = (await call('get', '/promotions', owner)).body.data;
    expect(list.map((p: any) => [p.name, p.covers, p.status])).toEqual([['Eid', 0, 'pending'], ['Rice day', 1, 'pending'], ['Ten off', 2, 'pending'], ['Opening week', 2, 'pending']]);
    expect((await call('get', '/promotions', other)).body.data).toEqual([]);
    expect((await call('get', `/promotions/${special.id}`, other)).body.error).toBe('NOT_FOUND');
  });

  it('after an edit only what it covers now is counted and named', async () => {
    const edited = await call('patch', `/promotions/${products.id}`, owner, { type: 'product_percent', name: 'Ten off', priority: 100, percent: 10, startsAt: inDays(2), productIds: [onion.id], version: products.version });
    expect(edited.status).toBe(200);
    expect((await call('get', '/promotions', owner)).body.data.find((p: any) => p.id === products.id).covers).toBe(1);
    expect((await call('get', `/promotions/${products.id}`, owner)).body.data.items.map((i: any) => i.name)).toEqual(['Onion']);
  });

  it('a product deleted since is still named', async () => {
    expect((await call('delete', `/products/${onion.id}`, owner)).status).toBe(200);
    expect((await call('get', `/promotions/${products.id}`, owner)).body.data.items.map((i: any) => i.name)).toEqual(['Onion']);
  });
});

describe('many prices at once (POST /products/batch/price)', () => {
  const small = () => shirt.variants.find((v: any) => v.name === 'Small').id as string;
  const large = () => shirt.variants.find((v: any) => v.name === 'Large').id as string;

  it('with the prices the sender saw: changed, in one revision', async () => {
    const before = await rev();
    const r = await call('post', '/products/batch/price', owner, { items: [{ variantId: small(), price: 36000, was: 35000 }, { variantId: large(), price: 39000, was: 38000 }, { variantId: rice.variants[0].id, price: 45000, was: 45000 }] });
    expect(r.body.data).toEqual({ changed: 2 }); // the rice keeps its price: not a change
    expect([await price(small()), await price(large()), await price(rice.variants[0].id)]).toEqual([36000, 39000, 45000]);
    expect(await rev()).toBe(before + 1);
  });

  it('a price that moved since the sender looked: nothing at all is changed', async () => {
    const before = await rev();
    const r = await call('post', '/products/batch/price', owner, { items: [{ variantId: small(), price: 37000, was: 36000 }, { variantId: large(), price: 40000, was: 38000 }] });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('VERSION_CONFLICT');
    expect(r.body.details).toEqual({ variants: 1 });
    expect([await price(small()), await price(large())]).toEqual([36000, 39000]);
    expect(await rev()).toBe(before);
  });

  it('without `was` it changes what it is told to, as since chapter 3', async () => {
    expect((await call('post', '/products/batch/price', owner, { items: [{ variantId: small(), price: 35000 }] })).body.data).toEqual({ changed: 1 });
    expect(await price(small())).toBe(35000);
  });

  it('the same variant twice, a variant of another shop, a price that is no price: refused whole', async () => {
    const theirs = (await call('post', '/products/import', other, { rows: [{ row: 2, name: 'Theirs', category: 'X', price: '10', barcodes: '8941100000109' }] })).body.data;
    expect(theirs.created).toBe(1);
    const [their] = await find('Theirs', other);
    const bad = async (items: object[]) => (await call('post', '/products/batch/price', owner, { items })).body.error;
    expect(await bad([{ variantId: small(), price: 1 }, { variantId: small(), price: 2 }])).toBe('VALIDATION');
    expect(await bad([{ variantId: small(), price: 1 }, { variantId: their.variants[0].id, price: 2 }])).toBe('VALIDATION');
    expect(await bad([{ variantId: small(), price: -1 }])).toBe('VALIDATION');
    expect(await bad([{ variantId: small(), price: 10.5 }])).toBe('VALIDATION');
    expect(await bad([])).toBe('VALIDATION');
    expect(await price(small())).toBe(35000);
    expect((await find('Theirs', other))[0].variants[0].price).toBe(1000);
  });

  it('5,000 prices in one request and one revision; 5,001 are refused', async () => {
    const rows = Array.from({ length: 5001 }, (_, i) => ({ row: i + 2, name: `Bulk item ${i}`, category: 'Bulk', price: '100', barcodes: String(8942000000000 + i) }));
    expect((await call('post', '/products/import', owner, { rows })).body.data.created).toBe(5001);
    const bulk = (await call('get', '/categories', owner)).body.data.find((c: any) => c.name === 'Bulk');
    const ids: string[] = [];
    for (let page = 1; ids.length < 5001; page++) {
      const { items } = (await call('get', `/products?categoryId=${bulk.id}&pageSize=200&page=${page}`, owner)).body.data;
      ids.push(...items.map((p: any) => p.variants[0].id));
    }
    const before = await rev();
    const from = Date.now();
    const r = await call('post', '/products/batch/price', owner, { items: ids.slice(0, 5000).map((variantId) => ({ variantId, price: 10500, was: 10000 })) });
    console.log(`BATCH 5000 prices: ${Date.now() - from} ms`);
    expect(r.body.data).toEqual({ changed: 5000 });
    expect(await rev()).toBe(before + 1);
    expect(await price(ids[0]!)).toBe(10500);
    expect(await price(ids[5000]!)).toBe(10000);
    const tooMany = await call('post', '/products/batch/price', owner, { items: ids.map((variantId) => ({ variantId, price: 11000 })) });
    expect(tooMany.body.error).toBe('VALIDATION');
    expect(await price(ids[0]!)).toBe(10500);
  });

  it('needs the right to edit products', async () => {
    const roles = (await call('get', '/roles', owner)).body.data;
    await call('post', '/employees', owner, { name: 'Manager', pin: '1111', roleIds: [roles.find((r: any) => r.key === 'shop_manager').id] });
    await call('post', '/employees', owner, { name: 'Keeper', pin: '2222', roleIds: [roles.find((r: any) => r.key === 'stock_keeper').id], login: { email: 'batch-keeper@e2e.test', password: 'password-2' } });
    const session = (await call('post', '/auth/sign-in', {}, { login: 'batch-keeper@e2e.test', password: 'password-2' })).body.data;
    const keeper: Caller = { token: session.token, shopId: owner.shopId, device: 'web' };
    expect((await call('post', '/products/batch/price', keeper, { items: [{ variantId: small(), price: 1 }] })).body.error).toBe('NO_PERMISSION');
    expect(await price(small())).toBe(35000);
  });
});

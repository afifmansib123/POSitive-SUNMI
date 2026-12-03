import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Aedes } from 'aedes';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:net';
import pg from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';

// Chapter 38: the shared catalogue. The owner keeps one product list, in the first shop, and
// pushes it into the other shops; each push is a task that can be followed (HQ-004 to HQ-007,
// HQ-010, HQ-012).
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
const stranger: Caller = { device: 'web' };
type Shop = { id: string; who: Caller; till: Caller; units: any[]; grocery?: any };
let list: Shop, two: Shop, three: Shop, theirs: Shop;
let soap: any, rice: any, tea: any;

const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const shop = async (who: Caller, code: string, name: string): Promise<Shop> => {
  const id = (await call('post', '/shops', who, { code, name })).body.data.id;
  const mine = { ...who, shopId: id };
  await call('post', '/terminals', mine, { serial: `${code}-D3-0001`, name: 'Counter', deviceType: 'counter' });
  return { id, who: mine, till: { token: who.token, shopId: id, device: 'counter', serial: `${code}-D3-0001` }, units: (await call('get', '/units', mine)).body.data };
};
const piece = (s: Shop) => s.units.find((u) => u.symbol === 'pc').id;
const fresh = async (s: Shop, id: string) => (await call('get', `/products/${id}`, s.who)).body.data;
// What a shop holds, one line per variant, as the database has it.
const shelf = async (s: Shop) => (await db.query(
  `select p.name, p.status as product, p.short_code as short, p.source_id is not null as tied, v.name as variant, v.price::int, v.cost::int, v.is_default as "default", v.status,
          coalesce((select string_agg(b.code || 'x' || b.quantity || coalesce('@' || b.pack_price, ''), ' ' order by b.code) from barcodes b where b.variant_id = v.id and b.deleted_at is null), '') as codes
   from products p join variants v on v.product_id = p.id and v.deleted_at is null where p.shop_id = $1 and p.deleted_at is null order by p.name, v.name`, [s.id])).rows;
const line = async (s: Shop, name: string, variant = '') => (await shelf(s)).find((r) => r.name === name && r.variant === variant);
const rev = async (s: Shop) => Number((await db.query('select catalogue_rev from shops where id = $1', [s.id])).rows[0].catalogue_rev);
// What a terminal of the shop is told, from the start.
const feed = async (s: Shop) => {
  const got: Record<string, any[]> = {};
  let cursor: string | undefined;
  for (;;) {
    const d = (await call('get', `/catalogue/changes${cursor ? `?cursor=${cursor}` : ''}`, s.till)).body.data;
    for (const k of ['products', 'variants', 'barcodes', 'categories', 'vatItems']) got[k] = [...(got[k] ?? []), ...d[k]];
    cursor = d.cursor;
    if (d.done) return got;
  }
};
const task = async (id: string, who: Caller = owner) => call('get', `/owner/catalogue/pushes/${id}`, who);
// Start a push and wait until it is over.
const push = async (target: Shop, prices = true, id: string = randomUUID()) => {
  const started = await call('put', `/owner/catalogue/pushes/${id}`, owner, { targetShopId: target.id, prices });
  if (started.status !== 200) return started.body;
  for (let i = 0; i < 200; i++) {
    const now = (await task(id)).body.data;
    if (now.status !== 'running') return now;
    await sleep(50);
  }
  throw new Error('the push did not finish');
};
const counts = (t: any) => ({ created: t.created, linked: t.linked, updated: t.updated, unchanged: t.unchanged, retired: t.retired, failed: t.failed });

describe('setup', () => {
  it('an owner with two shops, a list in the first, and something of its own in the second', async () => {
    owner.token = (await call('post', '/auth/sign-up', {}, { name: 'List Owner', email: 'shared-list-owner@e2e.test', password: 'password-1' })).body.data.token;
    stranger.token = (await call('post', '/auth/sign-up', {}, { name: 'Somebody', email: 'shared-list-stranger@e2e.test', password: 'password-1' })).body.data.token;
    list = await shop(owner, 'SCL1', 'The first shop');
    two = await shop(owner, 'SCL2', 'The second shop');
    theirs = await shop(stranger, 'SCL9', 'Somebody else');

    // The list: a VAT rate the owner added, a category that carries it, three products.
    const reduced = (await call('post', '/vat-items', list.who, { name: 'Reduced 5%', rate: 500 })).body.data;
    list.grocery = (await call('post', '/categories', list.who, { name: 'Grocery', nameBn: 'মুদি', vatItemId: reduced.id })).body.data;
    const make = async (s: Shop, categoryId: string, p: object) => (await call('post', '/products', s.who, { categoryId, unitId: piece(s), ...p })).body.data;
    soap = await make(list, list.grocery.id, { name: 'Soap', nameBn: 'সাবান', shortCode: 'SOAP', variants: [{ price: 4000, cost: 2500, isDefault: true, barcodes: [{ code: '8930000000011' }] }] });
    rice = await make(list, list.grocery.id, { name: 'Rice', variants: [
      { name: '1 kg', price: 9000, isDefault: true, barcodes: [{ code: '8930000000028' }, { code: '8930000000035', quantity: 24000, packPrice: 200000 }] },
      { name: '5 kg', price: 42000, barcodes: [{ code: '8930000000042' }] },
    ] });
    tea = await make(list, list.grocery.id, { name: 'Tea', shortCode: 'TEA', variants: [{ price: 12000, isDefault: true, barcodes: [{ code: '8930000000059' }] }] });
    expect([soap.id, rice.id, tea.id].every(Boolean)).toBe(true);

    // The second shop already sells the same soap, under its own name and price, and has a
    // product of its own that happens to use the short code TEA.
    two.grocery = (await call('post', '/categories', two.who, { name: 'grocery' })).body.data;
    await make(two, two.grocery.id, { name: 'Lux bar', variants: [{ price: 4500, cost: 3000, isDefault: true, barcodes: [{ code: '8930000000011' }] }] });
    await make(two, two.grocery.id, { name: 'Shop two only', shortCode: 'TEA', variants: [{ price: 700, isDefault: true, barcodes: [{ code: '8930000000998' }] }] });
    expect(await shelf(two)).toHaveLength(2);
  });
});

describe('where the list is kept, and what a push would do', () => {
  it('the list is the first shop\'s; the other shop has nothing tied to it yet', async () => {
    const s = (await call('get', '/owner/catalogue', owner)).body.data;
    expect(s.source).toMatchObject({ code: 'SCL1', products: 3 });
    expect(s.shops).toEqual([expect.objectContaining({ code: 'SCL2', products: 2, tied: 0, last: null })]);
  });

  it('a check says what would happen and writes nothing', async () => {
    const before = await rev(two);
    const c = (await call('get', `/owner/catalogue/check?target=${two.id}`, owner)).body.data;
    expect(c).toMatchObject({ products: 3, created: 2, linked: 1, updated: 0, unchanged: 0, retired: 0, failed: 0, faultCount: 1 });
    expect(c.faults).toEqual([{ name: 'Tea', problem: 'short_code_taken', detail: 'TEA' }]);
    expect(await shelf(two)).toHaveLength(2);
    expect(await rev(two)).toBe(before);
    expect((await call('get', '/owner/catalogue/pushes', owner)).body.data).toEqual([]);
  });
});

describe('the first push', () => {
  const id = randomUUID();
  it('makes what the shop lacks, ties what it has by its barcode, and says so', async () => {
    const t = await push(two, true, id);
    expect(t).toMatchObject({ status: 'done', prices: true, products: 3, handled: 3, faultCount: 1, error: null });
    expect(counts(t)).toEqual({ created: 2, linked: 1, updated: 0, unchanged: 0, retired: 0, failed: 0 });
    expect(t.faults).toEqual([{ name: 'Tea', problem: 'short_code_taken', detail: 'TEA' }]);
    expect(t.finishedAt).toBeTruthy();
  });

  it('the soap the shop had is the list\'s soap now: its name and price from the list, its cost its own', async () => {
    expect(await line(two, 'Lux bar')).toBeUndefined();
    expect(await line(two, 'Soap')).toMatchObject({ tied: true, short: 'SOAP', price: 4000, cost: 3000, default: true, codes: '8930000000011x1000' });
  });

  it('what was made has the list\'s variants, packs and prices, and no cost', async () => {
    expect(await line(two, 'Rice', '1 kg')).toMatchObject({ tied: true, price: 9000, cost: null, default: true, codes: '8930000000028x1000 8930000000035x24000@200000' });
    expect(await line(two, 'Rice', '5 kg')).toMatchObject({ price: 42000, default: false, codes: '8930000000042x1000' });
    // The short code was taken in this shop: the tea goes without it, and the shop's own product keeps it.
    expect(await line(two, 'Tea')).toMatchObject({ tied: true, short: null, price: 12000 });
    expect(await line(two, 'Shop two only')).toMatchObject({ tied: false, short: 'TEA', price: 700 });
  });

  it('the category is the shop\'s own category of that name, with the VAT rate made in this shop', async () => {
    const cats = (await db.query('select c.name, c.name_bn, c.source_id is not null as tied, v.key, v.rate, v.shop_id from categories c left join vat_items v on v.id = c.vat_item_id where c.shop_id = $1 and c.deleted_at is null', [two.id])).rows;
    expect(cats).toEqual([{ name: 'Grocery', name_bn: 'মুদি', tied: true, key: expect.stringMatching(/^custom_/), rate: 500, shop_id: two.id }]);
    const units = (await db.query('select count(*)::int as n, count(source_id)::int as tied from units where shop_id = $1 and deleted_at is null', [two.id])).rows[0];
    expect(units.tied).toBe(units.n); // every shop starts with the same units: tied, none made twice
    expect(units.n).toBe(list.units.length);
  });

  it('the shop\'s terminals are told through the shop\'s own feed', async () => {
    const f = await feed(two);
    expect(f.products!.filter((p) => !p.deletedAt).map((p) => p.name).sort((a, b) => a.localeCompare(b))).toEqual(['Rice', 'Shop two only', 'Soap', 'Tea']);
    expect(f.variants!.find((v) => v.name === '5 kg').price).toBe(42000);
    expect(f.barcodes!.find((b) => b.code === '8930000000035')).toMatchObject({ quantity: 24000, packPrice: 200000 });
    expect(f.vatItems!.some((v) => v.rate === 500)).toBe(true);
  });

  it('is in the shop\'s audit log, once, and the summary shows it', async () => {
    const log = (await db.query("select after from audit_log where shop_id = $1 and action = 'catalogue.push'", [two.id])).rows;
    expect(log).toHaveLength(1);
    expect(log[0].after).toMatchObject({ created: 2, linked: 1, prices: true, sourceShopId: list.id });
    const s = (await call('get', '/owner/catalogue', owner)).body.data;
    expect(s.shops[0]).toMatchObject({ products: 4, tied: 3, last: { id, status: 'done' } });
  });

  it('started again under the same id: the same task, nothing done twice', async () => {
    const again = await call('put', `/owner/catalogue/pushes/${id}`, owner, { targetShopId: two.id, prices: false });
    expect(again.body.data).toMatchObject({ id, status: 'done', prices: true, created: 2 });
    expect((await call('get', '/owner/catalogue/pushes', owner)).body.data).toHaveLength(1);
  });

  it('pushed again with nothing new: every product found as it is, and the shop\'s revision does not move', async () => {
    const before = await rev(two);
    const t = await push(two);
    expect(counts(t)).toEqual({ created: 0, linked: 0, updated: 0, unchanged: 3, retired: 0, failed: 0 });
    expect(await rev(two)).toBe(before);
  });
});

describe('a central price change (HQ-004 to HQ-007)', () => {
  it('a price, a name and a new barcode changed in the list reach the shop and its terminals with the next push', async () => {
    const v = (await fresh(list, soap.id)).variants[0];
    await call('patch', `/variants/${v.id}`, list.who, { version: v.version, price: 4400 });
    await call('post', `/variants/${v.id}/barcodes`, list.who, { code: '8930000000066' });
    const p = await fresh(list, soap.id);
    await call('patch', `/products/${soap.id}`, list.who, { version: p.version, name: 'Soap 100 g' });
    const before = await rev(two);
    const t = await push(two);
    expect(counts(t)).toEqual({ created: 0, linked: 0, updated: 1, unchanged: 2, retired: 0, failed: 0 });
    expect(await line(two, 'Soap 100 g')).toMatchObject({ price: 4400, cost: 3000, codes: '8930000000011x1000 8930000000066x1000' });
    expect(await rev(two)).toBeGreaterThan(before);
    const f = await feed(two);
    expect(f.variants!.filter((x) => x.price === 4400)).toHaveLength(1);
    expect(f.products!.some((x) => x.name === 'Soap 100 g')).toBe(true);
  });

  it('pushed without prices: the shop keeps the price it set itself, and still gets the rest', async () => {
    const mine = (await db.query("select v.id, v.version from variants v join products p on p.id = v.product_id where p.shop_id = $1 and p.name = 'Rice' and v.name = '1 kg'", [two.id])).rows[0];
    await call('patch', `/variants/${mine.id}`, two.who, { version: mine.version, price: 9500 });
    const v = (await fresh(list, rice.id)).variants.find((x: any) => x.name === '1 kg');
    await call('patch', `/variants/${v.id}`, list.who, { version: v.version, price: 9900, name: '1 kg bag' });
    const t = await push(two, false);
    expect(t).toMatchObject({ status: 'done', prices: false });
    expect(counts(t)).toMatchObject({ updated: 1, unchanged: 2 });
    expect(await line(two, 'Rice', '1 kg bag')).toMatchObject({ price: 9500 });
  });

  it('pushed with prices: the list\'s price is the shop\'s price again', async () => {
    expect(counts(await push(two, true))).toMatchObject({ updated: 1, unchanged: 2 });
    expect(await line(two, 'Rice', '1 kg bag')).toMatchObject({ price: 9900 });
  });
});

describe('what stays the shop\'s own', () => {
  it('a barcode it added, a cost it set and a product it made are left alone', async () => {
    const mine = (await db.query("select v.id, v.version from variants v join products p on p.id = v.product_id where p.shop_id = $1 and p.name = 'Soap 100 g'", [two.id])).rows[0];
    await call('post', `/variants/${mine.id}/barcodes`, two.who, { code: '2900000000017' });
    await call('patch', `/variants/${mine.id}`, two.who, { version: mine.version, cost: 3100 });
    const t = await push(two);
    expect(counts(t)).toMatchObject({ updated: 0, unchanged: 3 });
    expect(await line(two, 'Soap 100 g')).toMatchObject({ cost: 3100, codes: '2900000000017x1000 8930000000011x1000 8930000000066x1000' });
    expect(await line(two, 'Shop two only')).toMatchObject({ tied: false, price: 700, product: 'on_sale' });
  });
});

describe('what a push cannot do is said, and the rest is done', () => {
  it('a barcode of the list that another product of the shop holds: the product is made without it', async () => {
    await call('post', '/products', list.who, { name: 'Salt', categoryId: list.grocery.id, unitId: piece(list), variants: [{ price: 3000, isDefault: true, barcodes: [{ code: '2900000000017' }, { code: '8930000000073' }] }] });
    const t = await push(two);
    expect(counts(t)).toMatchObject({ created: 1, unchanged: 3, failed: 0 });
    expect(t.faults).toContainEqual({ name: 'Salt', problem: 'barcode_elsewhere', detail: '2900000000017: Soap 100 g' });
    expect(await line(two, 'Salt')).toMatchObject({ tied: true, codes: '8930000000073x1000' });
  });

  it('barcodes of one product of the list on two products of the shop: nothing is tied and nothing is made', async () => {
    const make = (name: string, code: string) => call('post', '/products', two.who, { name, categoryId: two.grocery.id, unitId: piece(two), variants: [{ price: 100, isDefault: true, barcodes: [{ code }] }] });
    await make('Sugar loose', '8930000000080'); await make('Sugar packed', '8930000000097');
    await call('post', '/products', list.who, { name: 'Sugar', categoryId: list.grocery.id, unitId: piece(list), variants: [
      { name: 'loose', price: 1, isDefault: true, barcodes: [{ code: '8930000000080' }] }, { name: 'packed', price: 2, barcodes: [{ code: '8930000000097' }] }] });
    const t = await push(two);
    expect(counts(t)).toMatchObject({ created: 0, linked: 0, failed: 1 });
    expect(t.faults).toContainEqual({ name: 'Sugar', problem: 'two_products', detail: 'Sugar loose / Sugar packed' });
    expect(await line(two, 'Sugar', 'loose')).toBeUndefined();
    expect(await line(two, 'Sugar loose')).toMatchObject({ tied: false, price: 100 });
  });
});

describe('what leaves the list', () => {
  it('a variant taken off the list goes off sale in the shop; the default follows the list', async () => {
    const p = await fresh(list, rice.id);
    const big = p.variants.find((x: any) => x.name === '5 kg');
    await call('patch', `/variants/${big.id}`, list.who, { version: big.version, isDefault: true });
    expect((await push(two)).status).toBe('done');
    expect(await line(two, 'Rice', '5 kg')).toMatchObject({ default: true });
    expect(await line(two, 'Rice', '1 kg bag')).toMatchObject({ default: false });
    const small = (await fresh(list, rice.id)).variants.find((x: any) => x.name === '1 kg bag');
    expect((await call('delete', `/variants/${small.id}`, list.who)).status).toBe(200);
    const t = await push(two);
    expect(t.status).toBe('done');
    expect(await line(two, 'Rice', '1 kg bag')).toMatchObject({ status: 'off_sale', default: false });
    expect(await line(two, 'Rice', '5 kg')).toMatchObject({ status: 'on_sale', default: true });
  });

  it('a product deleted from the list is taken off sale in the shop, not deleted', async () => {
    expect((await call('delete', `/products/${tea.id}`, list.who)).status).toBe(200);
    const t = await push(two);
    expect(counts(t)).toMatchObject({ retired: 1, created: 0 });
    expect(await line(two, 'Tea')).toMatchObject({ tied: true, product: 'off_sale' });
    expect(counts(await push(two))).toMatchObject({ retired: 0 }); // once
  });
});

describe('a third shop joins', () => {
  it('gets the whole list as it stands, and the first two are not touched', async () => {
    three = await shop(owner, 'SCL3', 'The third shop');
    const before = [await rev(list), await rev(two)];
    const t = await push(three);
    expect(t).toMatchObject({ status: 'done', faultCount: 0 });
    expect(counts(t)).toEqual({ created: 4, linked: 0, updated: 0, unchanged: 0, retired: 0, failed: 0 });
    expect((await shelf(three)).map((r) => `${r.name}|${r.variant}|${r.price}`)).toEqual(['Rice|5 kg|42000', 'Salt||3000', 'Soap 100 g||4400', 'Sugar|loose|1', 'Sugar|packed|2']);
    expect((await line(three, 'Soap 100 g'))!.short).toBe('SOAP');
    expect([await rev(list), await rev(two)]).toEqual(before);
    const s = (await call('get', '/owner/catalogue', owner)).body.data;
    expect(s.shops.map((x: any) => [x.code, x.tied])).toEqual([['SCL2', 4], ['SCL3', 4]]); // the second shop: soap, rice, tea, salt; sugar was not tied
  });
});

describe('who may push, and where', () => {
  it('not into the shop that keeps the list; not into a shop of somebody else; not without a shop that is yours', async () => {
    expect(await push(list)).toMatchObject({ error: 'PUSH_NOT_THIS_SHOP' });
    expect(await push(theirs)).toMatchObject({ error: 'NOT_FOUND' });
    expect((await call('get', `/owner/catalogue/check?target=${theirs.id}`, owner)).body.error).toBe('NOT_FOUND');
    expect((await call('put', `/owner/catalogue/pushes/${randomUUID()}`, stranger, { targetShopId: two.id })).body.error).toBe('NOT_FOUND');
    expect((await call('put', `/owner/catalogue/pushes/${randomUUID()}`, owner, { targetShopId: 'nothing' })).body.error).toBe('VALIDATION');
  });

  it('another owner sees none of these tasks, and has a list of their own with no other shop', async () => {
    const mine = (await call('get', '/owner/catalogue/pushes', owner)).body.data;
    expect((await task(mine[0].id, stranger)).body.error).toBe('NOT_FOUND');
    expect((await call('get', '/owner/catalogue/pushes', stranger)).body.data).toEqual([]);
    expect((await call('get', '/owner/catalogue', stranger)).body.data).toMatchObject({ source: { code: 'SCL9' }, shops: [] });
  });

  it('is not for an employee, whatever their role', async () => {
    const roles = (await call('get', '/roles', list.who)).body.data;
    await call('post', '/employees', list.who, { name: 'Web Manager', pin: '5656', roleIds: [roles.find((r: any) => r.key === 'shop_manager').id], login: { email: 'shared-list-manager@e2e.test', password: 'password-1' } });
    const token = (await call('post', '/auth/sign-in', {}, { login: 'shared-list-manager@e2e.test', password: 'password-1' })).body.data.token;
    const manager: Caller = { token, device: 'web' };
    expect((await call('get', '/owner/catalogue', manager)).body.error).toBe('NO_SHOP_ACCESS');
    expect((await call('put', `/owner/catalogue/pushes/${randomUUID()}`, manager, { targetShopId: two.id })).body.error).toBe('NO_SHOP_ACCESS');
    expect((await call('get', '/owner/catalogue', { device: 'web' })).status).toBe(401);
  });
});

describe('one push into a shop at a time; a task nobody is working on is closed', () => {
  const ghost = randomUUID();
  it('while one runs, another is refused', async () => {
    // A push another server process would be running: a row that says so, touched just now.
    await db.query("insert into catalogue_pushes (id, group_id, source_shop_id, target_shop_id, prices, source_rev) values ($1, $2, $2, $3, true, 1)", [ghost, list.id, two.id]);
    expect(await push(two)).toMatchObject({ error: 'PUSH_RUNNING' });
    expect((await task(ghost)).body.data.status).toBe('running');
    expect(counts(await push(three))).toMatchObject({ unchanged: 4 }); // another shop is not kept waiting
  });

  it('untouched for a minute and nobody working on it: it is closed as failed, and the next push runs', async () => {
    await db.query("update catalogue_pushes set updated_at = now() - interval '2 minutes' where id = $1", [ghost]);
    const t = await push(two);
    expect(t.status).toBe('done');
    expect((await task(ghost)).body.data).toMatchObject({ status: 'failed', error: 'interrupted: the server stopped while it ran' });
  });
});

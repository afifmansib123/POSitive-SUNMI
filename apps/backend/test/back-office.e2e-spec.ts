import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ROW_PROBLEMS } from '@positive/error-codes';
import { Aedes } from 'aedes';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:net';
import pg from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';

// Chapter 23: what the back office needed from the backend and did not find there. Who may do
// what in a shop (the menu), the stock beside each variant of the product list, and the import
// of the shop's own product list (WS-021, WS-030, AC-23).
let app: INestApplication;
let broker: Server;
let db: pg.Pool;

type Caller = { token?: string; shopId?: string; device?: 'counter' | 'handheld' | 'web'; serial?: string; employeeToken?: string };
function call(method: 'get' | 'post' | 'patch' | 'put' | 'delete', path: string, who: Caller = {}, body?: unknown, key: string = randomUUID()) {
  const r = request(app.getHttpServer())[method](`/v1${path}`);
  if (who.token) r.set('Authorization', `Bearer ${who.token}`);
  if (who.shopId) r.set('X-Shop-Id', who.shopId);
  if (who.device) r.set('X-Device-Type', who.device);
  if (who.serial) r.set('X-Terminal-Serial', who.serial);
  if (who.employeeToken) r.set('X-Employee-Token', who.employeeToken);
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
const keeper: Caller = { device: 'web' }; // a stock keeper with a back-office login: may not edit products
let cashier: Caller;
let shop: any;

type Row = Record<string, string | number>;
const numbered = (rows: Row[]) => rows.map((r, i) => ({ row: i + 2, ...r })); // row 1 of a file is its header
const check = (rows: Row[], who: Caller = owner) => call('post', '/products/import/check', who, { rows: numbered(rows) });
const load = (rows: Row[], who: Caller = owner, key?: string) => call('post', '/products/import', who, { rows: numbered(rows) }, key);
const total = async (who: Caller = owner) => (await call('get', '/products?pageSize=1', who)).body.data.total as number;
const find = async (search: string, who: Caller = owner) => (await call('get', `/products?search=${encodeURIComponent(search)}`, who)).body.data.items as any[];
const counts = (r: { body: { data: any } }) => { const { created, updated, unchanged, failed } = r.body.data; return { created, updated, unchanged, failed }; };
// The one fault of a file's one bad row.
const faultOf = async (row: Row) => {
  const r = await check([row]);
  expect(r.status).toBe(200);
  expect(r.body.data.failed).toBe(1);
  return r.body.data.faults[0].faults.map((f: any) => `${f.field}: ${f.problem}`).join(', ');
};

// The list a shop might bring: two plain products, one in two sizes, one by weight, one with a carton.
const LIST: Row[] = [
  { name: 'Miniket Rice 5 kg', nameBn: 'মিনিকেট চাল ৫ কেজি', category: 'Rice', price: '450.00', cost: '410', barcodes: '8941100000017', brand: 'Chashi' },
  { name: 'Lentil 1 kg', category: 'Pulses', price: '10.37', barcodes: '8941100000024, 8941100000031' },
  { name: 'T-shirt', category: 'Clothes', variant: 'Small', price: '350', barcodes: '8941100000048' },
  { name: 'T-shirt', category: 'Clothes', variant: 'Large', price: '380', barcodes: '8941100000055' },
  { name: 'Onion (loose)', category: 'Vegetables', soldBy: 'weight', unit: 'kg', price: '85.50', barcodes: '00123', shortCode: 'ONION' },
  { name: 'Cola 250 ml', category: 'Drinks', price: '25', barcodes: '8941100000062', packBarcode: '18941100000069', packQuantity: '24', packPrice: '576.00', supplierItemCode: 'FZ-250' },
];

describe('setup', () => {
  it('a shop, another shop, a cashier at a counter and a stock keeper who can sign in to the back office', async () => {
    owner.token = (await call('post', '/auth/sign-up', {}, { name: 'Office Owner', email: 'office-owner@e2e.test', password: 'password-1' })).body.data.token;
    shop = (await call('post', '/shops', owner, { code: 'OFF1', name: 'Office Shop', nameBn: 'অফিস শপ' })).body.data;
    owner.shopId = shop.id;
    other.token = (await call('post', '/auth/sign-up', {}, { name: 'Other', email: 'office-other@e2e.test', password: 'password-1' })).body.data.token;
    other.shopId = (await call('post', '/shops', other, { code: 'OFF2', name: 'Other Shop' })).body.data.id;
    await call('post', '/terminals', owner, { serial: 'OFF-D3-0001', name: 'Counter', deviceType: 'counter' });
    const roles = (await call('get', '/roles', owner)).body.data;
    const role = (key: string) => roles.find((r: any) => r.key === key).id;
    await call('post', '/employees', owner, { name: 'Cashier', pin: '2222', roleIds: [role('cashier')] });
    const made = await call('post', '/employees', owner, { name: 'Keeper', pin: '4444', roleIds: [role('stock_keeper')], login: { email: 'office-keeper@e2e.test', password: 'password-2' } });
    expect(made.status).toBe(201);
    const pos: Caller = { token: owner.token, shopId: shop.id, device: 'counter', serial: 'OFF-D3-0001' };
    cashier = { ...pos, employeeToken: (await call('post', '/pin/check', pos, { pin: '2222' })).body.data.employeeToken };
    const session = (await call('post', '/auth/sign-in', {}, { login: 'office-keeper@e2e.test', password: 'password-2' })).body.data;
    keeper.token = session.token;
    keeper.shopId = session.shops[0].id;
    expect(keeper.shopId).toBe(shop.id);
  });
});

describe('who may do what here (GET /auth/access)', () => {
  it('an owner may do everything the back office has', async () => {
    const a = (await call('get', '/auth/access', owner)).body.data;
    expect(a).toMatchObject({ shop: { id: shop.id, code: 'OFF1', name: 'Office Shop', nameBn: 'অফিস শপ' }, isOwner: true, employee: null });
    expect(a.permissions).toContain('WEB_PRODUCTS_EDIT');
    expect(a.permissions).toContain('WEB_STAFF_EDIT');
    expect(a.permissions.every((p: string) => p.startsWith('WEB_'))).toBe(true);
  });
  it('an employee with a login may do what the roles say, and is named', async () => {
    const a = (await call('get', '/auth/access', keeper)).body.data;
    expect(a).toMatchObject({ isOwner: false, employee: { name: 'Keeper' }, permissions: ['WEB_STOCK_DOCUMENTS'] });
  });
  it('at a terminal it answers for the person who typed the PIN', async () => {
    const a = (await call('get', '/auth/access', cashier)).body.data;
    expect(a.employee.name).toBe('Cashier');
    // chapter 35 gave the cashier one more: adding a customer at the till
    expect(a.permissions.sort()).toEqual(['POS_CUSTOMERS_EDIT', 'POS_OPEN_DRAWER', 'POS_SELL', 'POS_SHIFT_CLOSE']);
  });
  it('needs a shop, and one the account belongs to', async () => {
    expect((await call('get', '/auth/access', { ...owner, shopId: undefined })).body.error).toBe('NO_SHOP_ACCESS');
    expect((await call('get', '/auth/access', { ...owner, shopId: other.shopId })).body.error).toBe('NO_SHOP_ACCESS');
    expect((await call('get', '/auth/access', { device: 'web' })).body.error).toBe('UNAUTHENTICATED');
  });
});

describe('checking a list keeps nothing', () => {
  it('says what the import would do, and the shop is as it was', async () => {
    const rev = (await call('get', '/shops/current', owner)).body.data.catalogueRev;
    const r = await check(LIST);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ checkOnly: true, rows: 6, created: 6, updated: 0, unchanged: 0, failed: 0, newProducts: 5, faults: [] });
    expect(r.body.data.newCategories).toEqual(['Rice', 'Pulses', 'Clothes', 'Vegetables', 'Drinks']);
    expect(await total()).toBe(0);
    expect((await call('get', '/categories', owner)).body.data).toHaveLength(0);
    expect((await call('get', '/shops/current', owner)).body.data.catalogueRev).toBe(rev);
    expect((await db.query("select count(*)::int as n from audit_log where shop_id = $1 and action = 'catalogue.import'", [shop.id])).rows[0].n).toBe(0);
  });
  it('is refused to someone who may not edit products, and so is the import', async () => {
    expect((await check(LIST, keeper)).body.error).toBe('NO_PERMISSION');
    expect((await load(LIST, keeper)).body.error).toBe('NO_PERMISSION');
    expect((await load(LIST, cashier)).body.error).toBe('NO_PERMISSION');
    expect(await total()).toBe(0);
  });
});

describe('the import', () => {
  it('makes products, variants, barcodes, a pack and the categories they name', async () => {
    const r = await load(LIST);
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ checkOnly: false, rows: 6, created: 6, updated: 0, unchanged: 0, failed: 0, newProducts: 5 });
    expect(await total()).toBe(5);
    expect((await call('get', '/categories', owner)).body.data.map((c: any) => [c.name, c.sortOrder])).toEqual([['Rice', 1], ['Pulses', 2], ['Clothes', 3], ['Vegetables', 4], ['Drinks', 5]]);

    const [rice] = await find('Miniket');
    expect(rice).toMatchObject({ name: 'Miniket Rice 5 kg', nameBn: 'মিনিকেট চাল ৫ কেজি', brand: 'Chashi', priceMethod: 'piece', status: 'on_sale' });
    expect(rice.variants).toHaveLength(1);
    expect(rice.variants[0]).toMatchObject({ name: '', price: 45000, cost: 41000, isDefault: true });
    // 10.37 x 100 is 1036.9999999999999 as a floating-point number
    const [lentil] = await find('Lentil');
    expect(lentil.variants[0].price).toBe(1037);
    expect(lentil.variants[0].barcodes.map((b: any) => b.code).sort()).toEqual(['8941100000024', '8941100000031']);
    // two rows with one name are one product with two variants; the first is the default
    const [shirt] = await find('T-shirt');
    expect(shirt.variants.map((v: any) => [v.name, v.price, v.isDefault])).toEqual([['Small', 35000, true], ['Large', 38000, false]]);
    const [onion] = await find('ONION');
    const units = (await call('get', '/units', owner)).body.data;
    expect(onion).toMatchObject({ priceMethod: 'weight', shortCode: 'ONION', unitId: units.find((u: any) => u.symbol === 'kg').id });
    expect(rice.unitId).toBe(units.find((u: any) => u.symbol === 'pc').id); // no unit written: pieces
    const [cola] = await find('18941100000069');
    expect(cola.supplierItemCode).toBe('FZ-250');
    expect(cola.variants[0].barcodes.map((b: any) => [b.code, b.quantity, b.packPrice])).toEqual([['8941100000062', 1000, null], ['18941100000069', 24000, 57600]]);
  });

  it('writes one line in the audit log for the file', async () => {
    const { rows } = await db.query("select after from audit_log where shop_id = $1 and action = 'catalogue.import'", [shop.id]);
    expect(rows).toHaveLength(1);
    expect(rows[0].after).toMatchObject({ rows: 6, created: 6, failed: 0, newProducts: 5 });
    expect(rows[0].after.faults).toBeUndefined();
  });

  it('reaches the terminals as any other change of the catalogue does', async () => {
    const pos: Caller = { token: owner.token, shopId: shop.id, device: 'counter', serial: 'OFF-D3-0001' };
    const page = (await call('get', '/catalogue/changes?limit=5000', pos)).body.data;
    expect(page.products).toHaveLength(5);
    expect(page.variants).toHaveLength(6);
    expect(page.barcodes).toHaveLength(8);
    expect((await call('get', '/catalogue/lookup/18941100000069', cashier)).body.data).toMatchObject({ sellable: true, barcode: { quantity: 24000 } });
  });

  it('a second import of the same file finds everything and changes nothing (AC-23)', async () => {
    const before = (await call('get', '/catalogue/changes?limit=5000', owner)).body.data;
    const r = await load(LIST);
    expect(counts(r)).toEqual({ created: 0, updated: 0, unchanged: 6, failed: 0 });
    expect(r.body.data.newCategories).toEqual([]);
    expect(await total()).toBe(5);
    const after = (await call('get', '/catalogue/changes?limit=5000', owner)).body.data;
    const ids = (page: any) => ['categories', 'products', 'variants', 'barcodes'].map((k) => page[k].map((x: any) => `${x.id}:${x.rev}:${x.version ?? ''}`).sort());
    expect(ids(after)).toEqual(ids(before)); // the same rows, none touched
  });

  it('answers a request sent twice with the first answer', async () => {
    const key = randomUUID();
    const rows = [{ name: 'Sent twice', category: 'Rice', price: '5' }];
    const first = await load(rows, owner, key);
    const again = await load(rows, owner, key);
    expect(counts(first)).toEqual({ created: 1, updated: 0, unchanged: 0, failed: 0 });
    expect(again.body.data).toEqual(first.body.data); // 'created', not 'unchanged': the first answer, not a second run
    expect(await find('Sent twice')).toHaveLength(1);
  });

  it('two imports of one file at the same moment make each product once', async () => {
    const rows = Array.from({ length: 40 }, (_, i) => ({ name: `Race ${i}`, category: 'Rice', price: '12', barcodes: String(77000000 + i) }));
    const both = await Promise.all([load(rows), load(rows)]);
    expect(both.map((r) => r.status)).toEqual([201, 201]);
    expect(both.map((r) => r.body.data.created).sort((a, b) => a - b)).toEqual([0, 40]);
    expect(both.map((r) => r.body.data.unchanged).sort((a, b) => a - b)).toEqual([0, 40]);
    expect((await call('get', '/products?search=Race&pageSize=1', owner)).body.data.total).toBe(40);
  });

  it('keeps shops apart: the other shop has none of it, and may use the same barcodes', async () => {
    expect(await total(other)).toBe(0);
    expect(counts(await load(LIST, other))).toEqual({ created: 6, updated: 0, unchanged: 0, failed: 0 });
    expect(await total(other)).toBe(5);
    expect(await total()).toBe(46);
  });
});

describe('a file that was corrected', () => {
  it('changes what differs and leaves the rest; an empty cell changes nothing', async () => {
    const r = await load([
      { name: 'Miniket Rice 5 kg', price: '460' }, // a new price; no category, cost or barcode written
      { name: 'Lentil 1 kg', barcodes: '8941100000093' }, // one more barcode
      { name: 'Cola 250 ml', packBarcode: '18941100000069', packQuantity: '12' }, // the carton holds 12
      { name: 'Onion (loose)', category: 'Vegetables', price: '85.50' }, // as it is
    ]);
    expect(counts(r)).toEqual({ created: 0, updated: 3, unchanged: 1, failed: 0 });
    const [rice] = await find('Miniket');
    expect(rice).toMatchObject({ nameBn: 'মিনিকেট চাল ৫ কেজি', brand: 'Chashi', version: 1 });
    expect(rice.variants[0]).toMatchObject({ price: 46000, cost: 41000, version: 2 });
    expect((await find('Lentil'))[0].variants[0].barcodes).toHaveLength(3);
    expect((await find('Cola'))[0].variants[0].barcodes.find((b: any) => b.code === '18941100000069')).toMatchObject({ quantity: 12000, packPrice: 57600 });
  });

  it('finds a product by its barcode when its name was changed, and renames it', async () => {
    const r = await load([{ name: 'Miniket Rice 5 kg bag', barcodes: '8941100000017' }]);
    expect(counts(r)).toEqual({ created: 0, updated: 1, unchanged: 0, failed: 0 });
    expect(await find('Miniket')).toHaveLength(1);
    expect((await find('8941100000017'))[0].name).toBe('Miniket Rice 5 kg bag');
  });

  it('adds a variant to a product that has named variants, and can rename one found by its barcode', async () => {
    const r = await load([{ name: 'T-shirt', variant: 'Medium', price: '365' }, { name: 'T-shirt', variant: 'S', barcodes: '8941100000048' }]);
    expect(counts(r)).toEqual({ created: 1, updated: 1, unchanged: 0, failed: 0 });
    expect((await find('T-shirt'))[0].variants.map((v: any) => [v.name, v.isDefault])).toEqual([['S', true], ['Large', false], ['Medium', false]]);
  });

  it('takes a product off sale by its row, and with variants only the variant of the row', async () => {
    await load([{ name: 'Lentil 1 kg', status: 'off sale' }, { name: 'T-shirt', variant: 'Large', status: 'OFF_SALE' }]);
    expect((await find('Lentil'))[0].status).toBe('off_sale');
    const [shirt] = await find('T-shirt');
    expect(shirt.status).toBe('on_sale');
    expect(shirt.variants.map((v: any) => v.status)).toEqual(['on_sale', 'off_sale', 'on_sale']);
    await load([{ name: 'Lentil 1 kg', status: 'on sale' }]);
    expect((await find('Lentil'))[0].status).toBe('on_sale');
  });
});

describe('rows that cannot be used', () => {
  const ok = { name: 'Good one', category: 'Rice', price: '1' };
  it('are left out with the cell and the reason, and never stop the rows around them', async () => {
    const before = await total();
    const r = await load([{ ...ok, name: 'Before' }, { name: '', category: 'Rice', price: '1' }, { name: 'No price', category: 'Rice' }, { ...ok, name: 'After' }]);
    expect(counts(r)).toEqual({ created: 2, updated: 0, unchanged: 0, failed: 2 });
    expect(r.body.data.faults).toEqual([
      { row: 3, name: '', faults: [{ field: 'name', problem: 'name_missing' }] },
      { row: 4, name: 'No price', faults: [{ field: 'price', problem: 'price_missing' }] },
    ]);
    expect(await total()).toBe(before + 2);
  });

  it('every reason a row can be refused for', async () => {
    const seen: Record<string, string> = {
      name_missing: await faultOf({ ...ok, name: '  ' }),
      too_long: await faultOf({ ...ok, brand: 'x'.repeat(61) }),
      category_missing: await faultOf({ name: 'New thing', price: '1' }),
      unit_unknown: await faultOf({ ...ok, unit: 'crate' }),
      unit_not_weight: await faultOf({ ...ok, soldBy: 'weight', unit: 'pc' }),
      sold_by_bad: await faultOf({ ...ok, soldBy: 'volume' }),
      price_missing: await faultOf({ name: 'New thing', category: 'Rice' }),
      amount_bad: await faultOf({ ...ok, price: '12.345' }),
      barcode_bad: await faultOf({ ...ok, barcodes: '8.94011E+12' }), // what a spreadsheet makes of a long number
      barcode_twice: await faultOf({ ...ok, barcodes: '55555 55555' }),
      barcodes_many: await faultOf({ ...ok, barcodes: Array.from({ length: 21 }, (_, i) => 6600000 + i).join(' ') }),
      barcodes_differ: await faultOf({ ...ok, barcodes: '8941100000024 8941100000062' }), // lentil's and cola's
      pack_incomplete: await faultOf({ ...ok, packBarcode: '18941100000090' }),
      quantity_bad: await faultOf({ ...ok, packBarcode: '18941100000090', packQuantity: 'a dozen' }),
      short_code_bad: await faultOf({ ...ok, shortCode: 'two words' }),
      short_code_taken: await faultOf({ ...ok, shortCode: 'onion' }),
      status_bad: await faultOf({ ...ok, status: 'maybe' }),
      variant_name_missing: await faultOf({ name: 'T-shirt', price: '1' }),
      variant_unnamed: await faultOf({ name: 'Cola 250 ml', variant: 'Can', price: '1' }),
      variant_name_taken: await faultOf({ name: 'T-shirt', variant: 'Large', barcodes: '8941100000048' }), // S would become a second Large
      // opening stock (chapter 24)
      stock_cost_missing: await faultOf({ ...ok, stock: '5' }),
      quantity_whole: await faultOf({ ...ok, cost: '1', stock: '1.5' }),
      date_bad: await faultOf({ ...ok, expiry: 'June' }),
    };
    expect(seen).toEqual({
      name_missing: 'name: name_missing', too_long: 'brand: too_long', category_missing: 'category: category_missing', unit_unknown: 'unit: unit_unknown',
      unit_not_weight: 'unit: unit_not_weight', sold_by_bad: 'soldBy: sold_by_bad', price_missing: 'price: price_missing', amount_bad: 'price: amount_bad',
      barcode_bad: 'barcodes: barcode_bad', barcode_twice: 'barcodes: barcode_twice', barcodes_many: 'barcodes: barcodes_many', barcodes_differ: 'barcodes: barcodes_differ',
      pack_incomplete: 'packQuantity: pack_incomplete', quantity_bad: 'packQuantity: quantity_bad', short_code_bad: 'shortCode: short_code_bad',
      short_code_taken: 'shortCode: short_code_taken', status_bad: 'status: status_bad', variant_name_missing: 'variant: variant_name_missing',
      variant_unnamed: 'variant: variant_unnamed', variant_name_taken: 'variant: variant_name_taken',
      stock_cost_missing: 'cost: stock_cost_missing', quantity_whole: 'stock: quantity_whole', date_bad: 'expiry: date_bad',
    });

    // Two that need more than one row.
    const twice = await check([{ ...ok, name: 'Twice', barcodes: '4440001' }, { ...ok, name: 'Twice' }, { ...ok, name: 'Other name', barcodes: '4440001' }]);
    expect(twice.body.data.faults.map((f: any) => [f.row, f.faults])).toEqual([
      [3, [{ field: 'name', problem: 'duplicate_row', detail: '2' }]],
      [4, [{ field: 'name', problem: 'duplicate_row', detail: '2' }]],
    ]);
    seen.duplicate_row = 'seen';
    // Two products of one name can exist (made by hand): a row that names them needs a barcode.
    const cats = (await call('get', '/categories', owner)).body.data;
    const units = (await call('get', '/units', owner)).body.data;
    for (const code of ['3330001', '3330002']) await call('post', '/products', owner, { name: 'Same name', categoryId: cats[0].id, unitId: units[0].id, variants: [{ price: 100, isDefault: true, barcodes: [{ code }] }] });
    expect(await faultOf({ name: 'same NAME', price: '2' })).toBe('name: name_ambiguous');
    expect(counts(await check([{ name: 'Same name', price: '2', barcodes: '3330002' }]))).toEqual({ created: 0, updated: 1, unchanged: 0, failed: 0 });
    seen.name_ambiguous = 'seen';
    // A product whose stock has already moved is not opened by a list.
    const [lentil] = await find('Lentil');
    await call('put', `/stock-documents/${randomUUID()}`, owner, { type: 'in', lines: [{ variantId: lentil.variants[0].id, quantity: 3000, unitCost: 900 }] });
    expect(await faultOf({ name: 'Lentil 1 kg', cost: '9', stock: '5' })).toBe('stock: stock_already_there');
    seen.stock_already_there = 'seen';

    // Nothing in the list of reasons is without a test, and each has its words in both languages.
    expect(Object.keys(seen).sort()).toEqual(Object.keys(ROW_PROBLEMS).sort());
    for (const words of Object.values(ROW_PROBLEMS)) { expect(words.en).toBeTruthy(); expect(words.bn).toBeTruthy(); }
  });

  it('a request that is not rows of text is refused whole', async () => {
    expect((await call('post', '/products/import', owner, { rows: [] })).body.error).toBe('VALIDATION');
    expect((await call('post', '/products/import', owner, { rows: [{ row: 2, name: 'Rice', price: 450 }] })).body.error).toBe('VALIDATION');
    expect((await call('post', '/products/import/check', owner, { rows: [{ name: 'No row number' }] })).body.error).toBe('VALIDATION');
  });
});

describe('a list the size of a shop', () => {
  // 3,000 rows are about 600 kB: six times what any other route accepts in one request.
  const big: Row[] = Array.from({ length: 3000 }, (_, i) => ({
    name: `Bulk item ${i + 1}`, nameBn: `পণ্য ${i + 1}`, category: `Bulk ${i % 12}`, price: `${10 + (i % 500)}.${String(i % 100).padStart(2, '0')}`, cost: String(8 + (i % 400)),
    barcodes: String(5000000000000 + i), ...(i % 2 ? {} : { packBarcode: String(15000000000000 + i), packQuantity: '12' }),
  }));
  it('is checked in one request, imported, and imported again with nothing to do', async () => {
    const before = await total();
    const checked = await check(big);
    expect(counts(checked)).toEqual({ created: 3000, updated: 0, unchanged: 0, failed: 0 });
    expect(await total()).toBe(before);
    // in parts, as the back office sends it
    for (let from = 0; from < big.length; from += 500) {
      const part = await call('post', '/products/import', owner, { rows: numbered(big).slice(from, from + 500) });
      expect(counts(part)).toEqual({ created: 500, updated: 0, unchanged: 0, failed: 0 });
    }
    expect(await total()).toBe(before + 3000);
    expect(counts(await load(big))).toEqual({ created: 0, updated: 0, unchanged: 3000, failed: 0 });
    expect(await total()).toBe(before + 3000);
    const { rows } = await db.query('select count(*)::int as n from categories where shop_id = $1 and deleted_at is null', [shop.id]);
    expect(rows[0].n).toBe(5 + 12);
  }, 60_000);
  it('sees two rows far apart that are the same product when the file is checked whole', async () => {
    const r = await check([...big.slice(0, 1200), { name: 'bulk ITEM 7', price: '1' }]);
    expect(r.body.data.faults).toEqual([{ row: 1202, name: 'bulk ITEM 7', faults: [{ field: 'name', problem: 'duplicate_row', detail: '8' }] }]);
  }, 30_000);
  it('leaves the limit of every other route as it was', async () => {
    const r = await call('post', '/products', owner, { name: 'x'.repeat(200_000) });
    expect(r.status).toBe(400); // too large, refused before it is read
    expect((await call('post', '/products/import/check', owner, { rows: numbered(big) })).status).toBe(200);
  }, 30_000);
});

describe('the product list with stock (GET /products?stock=true)', () => {
  it('shows what is on the shelf beside each variant, and nothing when not asked', async () => {
    const [shirt] = await find('T-shirt');
    expect(shirt.variants[0].stock).toBeUndefined();
    const large = shirt.variants.find((v: any) => v.name === 'Large');
    const doc = await call('put', `/stock-documents/${randomUUID()}`, owner, { type: 'in', lines: [{ variantId: large.id, quantity: 7000, unitCost: 30000 }] });
    expect(doc.status).toBe(200);
    const listed = (await call('get', '/products?search=T-shirt&stock=true', owner)).body.data.items[0];
    expect(listed.variants.map((v: any) => [v.name, v.stock])).toEqual([['S', 0], ['Large', 7000], ['Medium', 0]]);
    expect((await call('get', '/products?search=T-shirt&stock=true', other)).body.data.items[0].variants.map((v: any) => v.stock)).toEqual([0, 0]);
  });
});

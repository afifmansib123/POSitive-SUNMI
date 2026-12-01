import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Aedes } from 'aedes';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:net';
import pg from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';

// Chapter 24: opening stock in the import of a shop's list, a trial import wiped and repeated
// (the rest of WS-030, AC-23), and what the stock pages of the back office read.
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
const keeper: Caller = { device: 'web' }; // may make stock documents, may not edit products
const clerk: Caller = { device: 'web' }; // may edit products, may not touch stock

type Row = Record<string, string>;
const numbered = (rows: Row[]) => rows.map((r, i) => ({ row: i + 2, ...r }));
const check = (rows: Row[], extra: object = {}, who: Caller = owner) => call('post', '/products/import/check', who, { rows: numbered(rows), ...extra });
const load = (rows: Row[], extra: object = {}, who: Caller = owner, key?: string) => call('post', '/products/import', who, { rows: numbered(rows), ...extra }, key);
const counts = (r: { body: { data: any } }) => { const { created, updated, unchanged, failed, stockLines, stockValue } = r.body.data; return { created, updated, unchanged, failed, stockLines, stockValue }; };
const total = async (who: Caller = owner) => (await call('get', '/products?pageSize=1', who)).body.data.total as number;
const find = async (search: string) => (await call('get', `/products?stock=true&search=${encodeURIComponent(search)}`, owner)).body.data.items as any[];
const stockValue = async (who: Caller = owner) => (await call('get', '/stock?pageSize=1', who)).body.data.value as number;
const faultOf = async (row: Row) => {
  const r = await check([row]);
  expect(r.body.data.failed).toBe(1);
  return r.body.data.faults[0].faults.map((f: any) => `${f.field}: ${f.problem}`).join(', ');
};

// A shop's list with what is on the shelf. Worth: 40 x 410 + 12.5 x 70 + 7 x 220 + 3 x 240 = 16,400 + 875 + 1,540 + 720 = 19,535.00
const LIST: Row[] = [
  { name: 'Miniket Rice 5 kg', category: 'Rice', price: '450', cost: '410', barcodes: '8941100000017', stock: '40', batch: 'LOT-7', expiry: '2027-06-30' },
  { name: 'Onion (loose)', category: 'Vegetables', soldBy: 'weight', unit: 'kg', price: '85.50', cost: '70', stock: '12.5' },
  { name: 'T-shirt', category: 'Clothes', variant: 'Small', price: '350', cost: '220', barcodes: '8941100000048', stock: '7' },
  { name: 'T-shirt', category: 'Clothes', variant: 'Large', price: '380', cost: '240', barcodes: '8941100000055', stock: '3' },
  { name: 'Salt 1 kg', category: 'Grocery', price: '38', barcodes: '8941100000109' }, // nothing on the shelf yet
];
const WORTH = 1_953_500;
const run1 = randomUUID();

describe('setup', () => {
  it('a shop, another shop, a stock keeper and a clerk who may only edit products', async () => {
    owner.token = (await call('post', '/auth/sign-up', {}, { name: 'Stock Owner', email: 'opening-owner@e2e.test', password: 'password-1' })).body.data.token;
    owner.shopId = (await call('post', '/shops', owner, { code: 'OPN1', name: 'Opening Shop' })).body.data.id;
    other.token = (await call('post', '/auth/sign-up', {}, { name: 'Other', email: 'opening-other@e2e.test', password: 'password-1' })).body.data.token;
    other.shopId = (await call('post', '/shops', other, { code: 'OPN2', name: 'Other Shop' })).body.data.id;
    const roles = (await call('get', '/roles', owner)).body.data;
    const products = (await call('post', '/roles', owner, { name: 'Catalogue clerk', permissions: ['WEB_PRODUCTS_EDIT'], itemDiscountPercent: 0, itemDiscountAmount: 0, orderDiscountPercent: 0, orderDiscountAmount: 0 })).body.data;
    for (const [who, name, pin, roleId, email] of [[keeper, 'Keeper', '4444', roles.find((r: any) => r.key === 'stock_keeper').id, 'opening-keeper@e2e.test'], [clerk, 'Clerk', '5555', products.id, 'opening-clerk@e2e.test']] as const) {
      expect((await call('post', '/employees', owner, { name, pin, roleIds: [roleId], login: { email, password: 'password-2' } })).status).toBe(201);
      who.token = (await call('post', '/auth/sign-in', {}, { login: email, password: 'password-2' })).body.data.token;
      who.shopId = owner.shopId;
    }
  });
});

describe('checking a list with stock', () => {
  it('says how many rows bring stock and what it is worth, and keeps nothing', async () => {
    const r = await check(LIST, { openingDate: '2026-11-01' });
    expect(counts(r)).toEqual({ created: 5, updated: 0, unchanged: 0, failed: 0, stockLines: 4, stockValue: WORTH });
    expect(await total()).toBe(0);
    expect(await stockValue()).toBe(0);
    expect((await db.query('select count(*)::int as n from stock_documents where shop_id = $1', [owner.shopId])).rows[0].n).toBe(0);
    expect((await call('get', '/products/imports', owner)).body.data).toEqual([]);
  });

  it('needs the right to bring stock in, as a stock document does; without stock it does not', async () => {
    expect((await check(LIST, {}, clerk)).body).toMatchObject({ error: 'NO_PERMISSION', details: { permission: 'WEB_STOCK_DOCUMENTS' } });
    expect((await load(LIST, {}, clerk)).body.error).toBe('NO_PERMISSION');
    const withoutStock = LIST.map((row) => Object.fromEntries(Object.entries(row).filter(([cell]) => cell !== 'stock')));
    expect(counts(await check(withoutStock, {}, clerk))).toMatchObject({ created: 5, stockLines: 0 });
    expect((await check(LIST, {}, keeper)).body).toMatchObject({ error: 'NO_PERMISSION', details: { permission: 'WEB_PRODUCTS_EDIT' } });
    expect(await total()).toBe(0);
  });

  it('refuses an opening day that has not come yet', async () => {
    const tomorrow = new Date(Date.now() + 36 * 60 * 60 * 1000).toISOString().slice(0, 10);
    expect((await load(LIST, { openingDate: tomorrow })).body.error).toBe('VALIDATION');
    expect((await load(LIST, { openingDate: 'the first' })).body.error).toBe('VALIDATION');
    expect(await total()).toBe(0);
  });
});

describe('the import with opening stock', () => {
  it('posts it once, on one dated document, at the cost of each row', async () => {
    // in two parts, as the back office sends a file: both carry the id of the run
    const first = await load(LIST.slice(0, 2), { importId: run1, fileName: 'shop.xlsx', openingDate: '2026-11-01' });
    expect(counts(first)).toEqual({ created: 2, updated: 0, unchanged: 0, failed: 0, stockLines: 2, stockValue: 1_727_500 });
    const second = await call('post', '/products/import', owner, { rows: numbered(LIST).slice(2), importId: run1, fileName: 'shop.xlsx', openingDate: '2026-11-01' });
    expect(counts(second)).toEqual({ created: 3, updated: 0, unchanged: 0, failed: 0, stockLines: 2, stockValue: 226_000 });

    const doc = (await call('get', `/stock-documents/${run1}`, owner)).body.data;
    expect(doc).toMatchObject({ id: run1, type: 'opening', status: 'submitted', reason: 'Opening stock', lines: 4, value: WORTH });
    expect(new Date(doc.submittedAt).toISOString()).toBe('2026-10-31T18:00:00.000Z'); // midnight in Dhaka on 1 November
    expect(doc.items.map((l: any) => [l.lineNo, l.name, l.variantName, l.unit, l.quantity, l.unitCost, l.batchNo, l.expiry])).toEqual([
      [1, 'Miniket Rice 5 kg', '', 'pc', 40000, 41000, 'LOT-7', '2027-06-30'],
      [2, 'Onion (loose)', '', 'kg', 12500, 7000, null, null],
      [3, 'T-shirt', 'Small', 'pc', 7000, 22000, null, null],
      [4, 'T-shirt', 'Large', 'pc', 3000, 24000, null, null],
    ]);
    expect((await call('get', '/stock-documents?type=opening', owner)).body.data.items).toHaveLength(1);

    expect(await stockValue()).toBe(WORTH);
    const [rice] = await find('Miniket');
    expect(rice.variants[0].stock).toBe(40000);
    const riceId = rice.variants[0].id;
    expect((await call('get', `/stock/${riceId}`, owner)).body.data).toMatchObject({ name: 'Miniket Rice 5 kg', unit: 'pc', quantity: 40000, avgCost: 41000, value: 1_640_000 });
    const ledger = (await call('get', `/stock/${riceId}/movements`, owner)).body.data;
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ type: 'stock_in', quantity: 40000, balanceAfter: 40000, unitCost: 41000, documentId: run1, note: 'Opening stock' });
    expect(new Date(ledger[0].at).toISOString()).toBe('2026-10-31T18:00:00.000Z');
    expect((await call('get', `/stock/${riceId}/batches`, owner)).body.data).toEqual([expect.objectContaining({ batchNo: 'LOT-7', expiry: '2027-06-30', remaining: 40000 })]);
    expect((await find('Salt'))[0].variants[0].stock).toBe(0);
  });

  it('is remembered as one run, and its products carry the run', async () => {
    const runs = (await call('get', '/products/imports', owner)).body.data;
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ id: run1, fileName: 'shop.xlsx', rows: 5, created: 5, updated: 0, unchanged: 0, failed: 0, openingDate: '2026-11-01', stockLines: 4, stockValue: WORTH, wipedAt: null });
    expect((await db.query('select count(*)::int as n from products where import_id = $1', [run1])).rows[0].n).toBe(4);
    expect((await call('get', '/products/imports', other)).body.data).toEqual([]);
    const { rows } = await db.query("select after from audit_log where shop_id = $1 and action = 'catalogue.import' order by at", [owner.shopId]);
    expect(rows.map((r) => [r.after.created, r.after.stockLines])).toEqual([[2, 2], [3, 2]]);
  });

  it('the same file a second time posts no stock twice: the same products and the same stock value (AC-23)', async () => {
    const again = await load(LIST, { importId: randomUUID(), openingDate: '2026-11-01' });
    expect(counts(again)).toEqual({ created: 0, updated: 0, unchanged: 5, failed: 0, stockLines: 0, stockValue: 0 });
    expect(await total()).toBe(4);
    expect(await stockValue()).toBe(WORTH);
    expect((await db.query('select count(*)::int as n from stock_movements where shop_id = $1', [owner.shopId])).rows[0].n).toBe(4);
    expect((await db.query('select count(*)::int as n from stock_documents where shop_id = $1', [owner.shopId])).rows[0].n).toBe(1);
  });

  it('a part sent twice under one key is answered once and posted once', async () => {
    const key = randomUUID(), run = randomUUID();
    const rows = [{ name: 'Sugar 1 kg', category: 'Grocery', price: '120', cost: '100', stock: '10' }];
    const first = await load(rows, { importId: run }, owner, key);
    const second = await load(rows, { importId: run }, owner, key);
    expect(second.body.data).toEqual(first.body.data);
    expect((await find('Sugar'))[0].variants[0].stock).toBe(10000);
    expect((await call('get', '/products/imports', owner)).body.data.find((r: any) => r.id === run)).toMatchObject({ rows: 1, stockLines: 1, stockValue: 100_000 });
  });

  it('gives a product that was there and never moved its opening stock', async () => {
    const r = await load([{ name: 'Salt 1 kg', cost: '30', stock: '24' }], { importId: randomUUID() });
    expect(counts(r)).toEqual({ created: 0, updated: 1, unchanged: 0, failed: 0, stockLines: 1, stockValue: 72_000 });
    const [salt] = await find('Salt');
    expect(salt.variants[0]).toMatchObject({ stock: 24000, cost: 3000 });
  });

  it('keeps shops apart', async () => {
    expect(await stockValue(other)).toBe(0);
    expect((await call('get', `/stock-documents/${run1}`, other)).body.error).toBe('NOT_FOUND');
    expect((await load(LIST, { importId: run1 }, other)).body.error).toBe('NOT_FOUND'); // the id of someone else's run
    expect((await call('delete', `/products/imports/${run1}`, other)).body.error).toBe('NOT_FOUND');
    expect(await total(other)).toBe(0);
  });
});

describe('rows whose stock cannot be taken', () => {
  const ok = { name: 'New thing', category: 'Rice', price: '10', cost: '8', stock: '5' };
  it('each reason, with its cell', async () => {
    expect(await faultOf({ ...ok, cost: '' })).toBe('cost: stock_cost_missing');
    expect(await faultOf({ ...ok, stock: 'plenty' })).toBe('stock: quantity_bad');
    expect(await faultOf({ ...ok, stock: '2.5' })).toBe('stock: quantity_whole'); // pieces are counted
    expect(counts(await check([{ ...ok, stock: '2.5', unit: 'kg' }]))).toMatchObject({ failed: 0, stockLines: 1, stockValue: 2000 });
    expect(await faultOf({ ...ok, expiry: '30/06/2027' })).toBe('expiry: date_bad');
    expect(await faultOf({ ...ok, expiry: '2027-13-45' })).toBe('expiry: date_bad');
    // a zero is nothing on the shelf, not a mistake; and without stock a row needs no cost
    expect(counts(await check([{ ...ok, cost: '', stock: '0' }]))).toMatchObject({ failed: 0, stockLines: 0 });
  });

  it('a product whose stock has moved is not opened again: another figure, or after a count', async () => {
    expect(await faultOf({ name: 'Miniket Rice 5 kg', stock: '41' })).toBe('stock: stock_already_there'); // it was opened with 40
    expect(await faultOf({ name: 'Miniket Rice 5 kg', cost: '400', stock: '40' })).toBe('stock: stock_already_there'); // at 410
    // the same figure and cost: found as the row says
    expect(counts(await check([{ name: 'Miniket Rice 5 kg', stock: '40' }]))).toMatchObject({ unchanged: 1, failed: 0, stockLines: 0 });
    // a stocktake that changes nothing writes no movement; one that corrects does
    const [onion] = await find('Onion');
    await call('put', `/stock-documents/${randomUUID()}`, owner, { type: 'stocktake', lines: [{ variantId: onion.variants[0].id, quantity: 12000 }] });
    expect(await faultOf({ name: 'Onion (loose)', stock: '12.5' })).toBe('stock: stock_already_there');
    // the rest of such a row is not taken either: a row is whole or left out
    const r = await load([{ name: 'Onion (loose)', price: '90', stock: '12.5' }]);
    expect(counts(r)).toMatchObject({ updated: 0, failed: 1 });
    expect((await find('Onion'))[0].variants[0].price).toBe(8550);
  });
});

describe('wiping a trial import', () => {
  it('is refused once anything else has moved one of its products', async () => {
    // run1's onion was counted in the test above
    expect((await call('delete', `/products/imports/${run1}`, owner)).body.error).toBe('IMPORT_IN_USE');
    expect(await total()).toBe(5);
    expect((await call('get', '/products/imports', owner)).body.data.find((r: any) => r.id === run1).wipedAt).toBeNull();
    expect((await call('get', `/stock-documents/${run1}`, owner)).body.data.lines).toBe(4);
  });

  const trial = randomUUID();
  const TRIAL: Row[] = [
    { name: 'Tea 200 g', category: 'Drinks', price: '150', cost: '120', barcodes: '8941100000208', stock: '20', batch: 'T1', expiry: '2027-01-31' },
    { name: 'Biscuit', category: 'Snacks', price: '25', cost: '18', barcodes: '8941100000215', stock: '100' },
    { name: 'Salt 1 kg', price: '40' }, // was there before: its price changes
    { name: 'Soap', category: 'Soap', price: '45', cost: '30', stock: '' },
  ];
  let before: { products: number; value: number };

  it('takes back the products it made and the stock it posted, and tells the terminals', async () => {
    before = { products: await total(), value: await stockValue() };
    // "Pepper" was made by hand before; the trial opens its stock
    const cats = (await call('get', '/categories', owner)).body.data;
    const units = (await call('get', '/units', owner)).body.data;
    const pepper = (await call('post', '/products', owner, { name: 'Pepper', categoryId: cats[0].id, unitId: units.find((u: any) => u.symbol === 'pc').id, variants: [{ price: 9000, cost: 6000, isDefault: true }] })).body.data;
    const r = await load([...TRIAL, { name: 'Pepper', stock: '4' }], { importId: trial, fileName: 'trial.csv' });
    expect(counts(r)).toEqual({ created: 3, updated: 2, unchanged: 0, failed: 0, stockLines: 3, stockValue: 240_000 + 180_000 + 24_000 });
    expect(await total()).toBe(before.products + 4);
    expect(await stockValue()).toBe(before.value + 444_000);
    const rev = (await call('get', '/shops/current', owner)).body.data.catalogueRev;
    const cursor = (await call('get', '/catalogue/changes?limit=5000', owner)).body.data.cursor;

    // who may: someone who may edit products
    expect((await call('delete', `/products/imports/${trial}`, keeper)).body.error).toBe('NO_PERMISSION');
    expect((await call('delete', `/products/imports/${randomUUID()}`, owner)).body.error).toBe('NOT_FOUND');
    const wiped = await call('delete', `/products/imports/${trial}`, owner);
    expect(wiped.status).toBe(200);
    expect(wiped.body.data.wipedAt).toBeTruthy();

    expect(await total()).toBe(before.products + 1); // Pepper stays: the trial did not make it
    expect(await stockValue()).toBe(before.value);
    expect(await find('Tea 200')).toEqual([]);
    expect((await call('get', '/catalogue/lookup/8941100000208', owner)).body.error).toBe('NOT_FOUND');
    // Pepper is as before the trial opened its stock; Salt keeps the price the trial gave it
    expect((await find('Pepper'))[0].variants[0].stock).toBe(0);
    expect((await call('get', `/stock/${pepper.variants[0].id}/movements`, owner)).body.data).toEqual([]);
    expect((await call('get', `/stock/${pepper.variants[0].id}`, owner)).body.data).toMatchObject({ quantity: 0, avgCost: 0 });
    expect((await find('Salt'))[0].variants[0].price).toBe(4000);
    // nothing of it is left in the ledger; the document says what happened to it
    expect((await db.query('select (select count(*)::int from stock_movements where document_id = $1) as movements, (select count(*)::int from stock_batches where document_id = $1) as batches, (select count(*)::int from stock_document_lines where document_id = $1) as lines', [trial])).rows[0]).toEqual({ movements: 0, batches: 0, lines: 0 });
    expect((await call('get', `/stock-documents/${trial}`, owner)).body.data).toMatchObject({ type: 'opening', status: 'wiped', lines: 0, value: 0 });
    // terminals: the three products arrive as deleted, with their variants and barcodes, in a new revision
    expect((await call('get', '/shops/current', owner)).body.data.catalogueRev).toBe(rev + 1);
    const changes = (await call('get', `/catalogue/changes?limit=5000&cursor=${cursor}`, owner)).body.data;
    expect(changes.products.map((p: any) => [p.name, Boolean(p.deletedAt)]).sort()).toEqual([['Biscuit', true], ['Soap', true], ['Tea 200 g', true]]);
    expect(changes.variants).toHaveLength(3);
    expect(changes.barcodes.map((b: any) => Boolean(b.deletedAt))).toEqual([true, true]);
    expect((await db.query("select after from audit_log where shop_id = $1 and action = 'catalogue.import_wiped'", [owner.shopId])).rows[0].after).toEqual({ products: 3, stockLines: 3, stockValue: 444_000 });
  });

  it('asked again it answers the same and changes nothing; the run is over', async () => {
    const rev = (await call('get', '/shops/current', owner)).body.data.catalogueRev;
    const again = await call('delete', `/products/imports/${trial}`, owner);
    expect(again.status).toBe(200);
    expect(again.body.data.wipedAt).toBeTruthy();
    expect((await call('get', '/shops/current', owner)).body.data.catalogueRev).toBe(rev + 1); // the revision moved, nothing else did
    expect((await load(TRIAL, { importId: trial })).body.error).toBe('IMPORT_WIPED');
    expect(await total()).toBe(before.products + 1);
  });

  it('imported again it gives the same products, barcodes and stock value (AC-23)', async () => {
    const r = await load([...TRIAL, { name: 'Pepper', stock: '4' }], { importId: randomUUID(), fileName: 'trial.csv' });
    expect(counts(r)).toEqual({ created: 3, updated: 1, unchanged: 1, failed: 0, stockLines: 3, stockValue: 444_000 }); // Salt already has the trial's price
    expect(await total()).toBe(before.products + 4);
    expect(await stockValue()).toBe(before.value + 444_000);
    expect((await call('get', '/catalogue/lookup/8941100000208', owner)).body.data.product.name).toBe('Tea 200 g');
    expect((await find('Tea 200'))[0].variants[0].stock).toBe(20000);
  });
});

describe('after many rows at once', () => {
  it('the database is told to look at its tables again, as the run doubles; not for a few rows', async () => {
    const looked = async () => (await db.query("select last_analyze from pg_stat_user_tables where relname = 'stock_levels'")).rows[0].last_analyze as Date | null;
    // the database reports "last looked" a moment after the fact
    const since = async (before: Date | null) => { for (let i = 0; i < 30; i++) { const now = await looked(); if (now && (!before || now > before)) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };
    const rows = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ name: `Many ${from + i}`, category: 'Rice', price: '10', cost: '8', stock: '1' }));
    const run = randomUUID();
    const start = await looked();
    await load(rows(0, 60), { importId: run }); // 120 made (60 rows and their stock): below 200
    expect(await since(start)).toBe(false);
    await load(rows(60, 60), { importId: run }); // 240: the run passed 200
    expect(await since(start)).toBe(true);
    const second = await looked();
    await load(rows(120, 30), { importId: run }); // 300: not doubled yet
    expect(await since(second)).toBe(false);
    await load(rows(150, 60), { importId: run }); // 420: passed 400
    expect(await since(second)).toBe(true);
  }, 30_000);
});

describe('what the stock pages read', () => {
  it('the stock list says what each quantity is counted in', async () => {
    const list = (await call('get', '/stock?search=Onion', owner)).body.data;
    expect(list.items).toEqual([expect.objectContaining({ name: 'Onion (loose)', unit: 'kg', quantity: 12000, avgCost: 7000, value: 84_000 })]);
    expect((await call('get', `/stock/${randomUUID()}`, owner)).body.error).toBe('NOT_FOUND');
    const [onion] = await find('Onion');
    expect((await call('get', `/stock/${onion.variants[0].id}`, other)).body.error).toBe('NOT_FOUND');
  });

  it('a document is read with the names of its lines, also of a product deleted since', async () => {
    const made = (await call('post', '/products', owner, { name: 'Short-lived', categoryId: (await call('get', '/categories', owner)).body.data[0].id, unitId: (await call('get', '/units', owner)).body.data.find((u: any) => u.symbol === 'pc').id, variants: [{ price: 100, isDefault: true }] })).body.data;
    const id = randomUUID();
    await call('put', `/stock-documents/${id}`, owner, { type: 'in', lines: [{ variantId: made.variants[0].id, quantity: 2000, unitCost: 50 }] });
    await call('delete', `/products/${made.id}`, owner);
    expect((await call('get', `/stock-documents/${id}`, owner)).body.data.items).toEqual([expect.objectContaining({ name: 'Short-lived', variantName: '', unit: 'pc', quantity: 2000 })]);
  });
});

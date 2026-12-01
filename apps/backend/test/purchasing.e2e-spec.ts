import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Aedes } from 'aedes';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:net';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';

// Chapter 30: suppliers, purchase orders, and goods received against an order (WS-055 to
// WS-057). An order moves no stock; a receipt is a stock-in document and moves it once.
let app: INestApplication;
let broker: Server;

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
});
afterAll(async () => { await app.close(); broker.close(); });

const owner: Caller = { device: 'web' };
const other: Caller = { device: 'web' };
const cashier: Caller = { device: 'web' }; // signs in to the back office and may not write stock documents
let rice: string, lentil: string, theirs: string;
let acme: any, order: any;
const level = async (variantId: string) => (await call('get', `/stock/${variantId}`, owner)).body.data as { quantity: number; avgCost: number; value: number };
const get = async (id: string, who: Caller = owner) => (await call('get', `/purchase-orders/${id}`, who)).body.data;
const lineOf = (o: any, variantId: string) => o.lines.find((l: any) => l.variantId === variantId);

describe('setup', () => {
  it('a shop with two products and a cashier who can sign in; another shop', async () => {
    owner.token = (await call('post', '/auth/sign-up', {}, { name: 'Buying Owner', email: 'buying-owner@e2e.test', password: 'password-1' })).body.data.token;
    owner.shopId = (await call('post', '/shops', owner, { code: 'BUY1', name: 'Buying Shop' })).body.data.id;
    other.token = (await call('post', '/auth/sign-up', {}, { name: 'Other', email: 'buying-other@e2e.test', password: 'password-1' })).body.data.token;
    other.shopId = (await call('post', '/shops', other, { code: 'BUY2', name: 'Other Shop' })).body.data.id;
    const rows = [{ row: 2, name: 'Miniket Rice 5 kg', category: 'Rice', price: '450', barcodes: '8941100000017' }, { row: 3, name: 'Lentil 1 kg', category: 'Pulses', price: '120', barcodes: '8941100000024' }];
    expect((await call('post', '/products/import', owner, { rows })).body.data.created).toBe(2);
    expect((await call('post', '/products/import', other, { rows: [rows[0]] })).body.data.created).toBe(1);
    const variant = async (search: string, who: Caller) => (await call('get', `/products?search=${search}`, who)).body.data.items[0].variants[0].id as string;
    rice = await variant('Miniket', owner);
    lentil = await variant('Lentil', owner);
    theirs = await variant('Miniket', other);
    const roles = (await call('get', '/roles', owner)).body.data;
    await call('post', '/employees', owner, { name: 'Manager', pin: '1111', roleIds: [roles.find((r: any) => r.key === 'shop_manager').id] });
    await call('post', '/employees', owner, { name: 'Cashier', pin: '2222', roleIds: [roles.find((r: any) => r.key === 'cashier').id], login: { email: 'buying-cashier@e2e.test', password: 'password-2' } });
    const session = (await call('post', '/auth/sign-in', {}, { login: 'buying-cashier@e2e.test', password: 'password-2' })).body.data;
    cashier.token = session.token;
    cashier.shopId = owner.shopId;
  });
});

describe('suppliers', () => {
  it('are made, listed by name, changed with a version; a name is taken once, whatever its capitals', async () => {
    acme = (await call('post', '/suppliers', owner, { name: 'Acme Traders', phone: '01711000000', address: 'Karwan Bazar' })).body.data;
    expect(acme).toMatchObject({ name: 'Acme Traders', phone: '01711000000', version: 1 });
    await call('post', '/suppliers', owner, { name: 'abul and sons' });
    expect((await call('post', '/suppliers', owner, { name: 'ACME traders' })).body.error).toBe('SUPPLIER_NAME_TAKEN');
    expect((await call('post', '/suppliers', owner, { name: '' })).body.error).toBe('VALIDATION');
    expect((await call('get', '/suppliers', owner)).body.data.map((s: any) => s.name)).toEqual(['abul and sons', 'Acme Traders']);
    const changed = await call('patch', `/suppliers/${acme.id}`, owner, { version: 1, phone: null, note: 'Pays on delivery' });
    expect(changed.body.data).toMatchObject({ name: 'Acme Traders', phone: null, address: 'Karwan Bazar', note: 'Pays on delivery', version: 2 });
    expect((await call('patch', `/suppliers/${acme.id}`, owner, { version: 1, name: 'Late' })).body.error).toBe('VERSION_CONFLICT');
    expect((await call('patch', `/suppliers/${acme.id}`, owner, { version: 2, name: 'Abul and Sons' })).body.error).toBe('SUPPLIER_NAME_TAKEN');
    acme = (await call('get', '/suppliers', owner)).body.data.find((s: any) => s.id === acme.id);
  });

  it('belong to their shop, and need the right to write stock documents', async () => {
    expect((await call('get', '/suppliers', other)).body.data).toEqual([]);
    expect((await call('patch', `/suppliers/${acme.id}`, other, { version: acme.version, name: 'Mine' })).body.error).toBe('NOT_FOUND');
    expect((await call('post', '/suppliers', cashier, { name: 'Sneaked in' })).body.error).toBe('NO_PERMISSION');
    expect((await call('get', '/suppliers', cashier)).body.data).toHaveLength(2); // reading needs no right
  });

  it('a deleted supplier leaves the list and frees its name', async () => {
    const gone = (await call('get', '/suppliers', owner)).body.data.find((s: any) => s.name === 'abul and sons');
    expect((await call('delete', `/suppliers/${gone.id}`, owner)).body.data).toEqual({ deleted: true });
    expect((await call('get', '/suppliers', owner)).body.data.map((s: any) => s.name)).toEqual(['Acme Traders']);
    expect((await call('post', '/suppliers', owner, { name: 'Abul and Sons' })).status).toBe(201);
    expect((await call('delete', `/suppliers/${gone.id}`, owner)).body.error).toBe('NOT_FOUND');
  });
});

describe('a purchase order', () => {
  const lines = () => [{ variantId: rice, quantity: 10_000, unitCost: 41000 }, { variantId: lentil, quantity: 24_000, unitCost: 9550 }];

  it('is written as a draft with a number of the shop, and is worth its lines at their costs', async () => {
    const made = await call('post', '/purchase-orders', owner, { supplierId: acme.id, note: 'For Friday', lines: lines() });
    expect(made.status).toBe(201);
    order = made.body.data;
    // 10 x 410.00 + 24 x 95.50
    expect(order).toMatchObject({ number: 'PO-000001', status: 'draft', supplierName: 'Acme Traders', note: 'For Friday', value: 4_100_00 + 2_292_00, version: 1, receipts: [] });
    expect(order.lines.map((l: any) => [l.lineNo, l.name, l.unit, l.quantity, l.unitCost, l.received])).toEqual([[1, 'Miniket Rice 5 kg', 'pc', 10_000, 41000, 0], [2, 'Lentil 1 kg', 'pc', 24_000, 9550, 0]]);
    expect((await level(rice)).quantity).toBe(0); // an order moves no stock
  });

  it('two written at the same moment get two numbers', async () => {
    const [a, b] = await Promise.all([1, 2].map(() => call('post', '/purchase-orders', owner, { supplierId: acme.id, lines: [{ variantId: rice, quantity: 1000, unitCost: 100 }] })));
    expect([a.status, b.status]).toEqual([201, 201]);
    expect([a.body.data.number as string, b.body.data.number as string].sort((x, y) => x.localeCompare(y))).toEqual(['PO-000002', 'PO-000003']);
  });

  it('is refused when it names what the shop does not have, a product twice, or nothing', async () => {
    const bad = async (body: object) => (await call('post', '/purchase-orders', owner, { supplierId: acme.id, lines: lines(), ...body })).body.error;
    expect(await bad({ supplierId: randomUUID() })).toBe('VALIDATION');
    expect(await bad({ lines: [{ variantId: theirs, quantity: 1000, unitCost: 1 }] })).toBe('VALIDATION');
    expect(await bad({ lines: [...lines(), { variantId: rice, quantity: 1000, unitCost: 1 }] })).toBe('VALIDATION');
    expect(await bad({ lines: [{ variantId: rice, quantity: 0, unitCost: 1 }] })).toBe('VALIDATION');
    expect(await bad({ lines: [] })).toBe('VALIDATION');
    expect((await call('post', '/purchase-orders', cashier, { supplierId: acme.id, lines: lines() })).body.error).toBe('NO_PERMISSION');
    expect((await call('get', '/purchase-orders', owner)).body.data.total).toBe(3);
  });

  it('a draft is changed whole, with its version; then sent, and from then on it stays as it is', async () => {
    const changed = await call('patch', `/purchase-orders/${order.id}`, owner, { version: 1, supplierId: acme.id, note: null, lines: [{ variantId: rice, quantity: 12_000, unitCost: 40000 }, { variantId: lentil, quantity: 24_000, unitCost: 9550 }] });
    expect(changed.body.data).toMatchObject({ version: 2, note: null, value: 4_800_00 + 2_292_00 });
    expect(lineOf(changed.body.data, rice)).toMatchObject({ quantity: 12_000, unitCost: 40000 });
    expect((await call('patch', `/purchase-orders/${order.id}`, owner, { version: 1, supplierId: acme.id, lines: lines() })).body.error).toBe('VERSION_CONFLICT');
    expect((await call('post', `/purchase-orders/${order.id}/send`, owner, { version: 1 })).body.error).toBe('VERSION_CONFLICT');
    const sent = await call('post', `/purchase-orders/${order.id}/send`, owner, { version: 2 });
    expect(sent.status).toBe(200);
    expect(sent.body.data).toMatchObject({ status: 'sent', version: 3 });
    expect(sent.body.data.sentAt).not.toBeNull();
    expect((await call('patch', `/purchase-orders/${order.id}`, owner, { version: 3, supplierId: acme.id, lines: lines() })).body.error).toBe('PURCHASE_ORDER_STATE');
    expect((await call('delete', `/purchase-orders/${order.id}`, owner)).body.error).toBe('PURCHASE_ORDER_STATE');
    expect((await call('post', `/purchase-orders/${order.id}/send`, owner, { version: 3 })).body.error).toBe('PURCHASE_ORDER_STATE');
    order = await get(order.id);
  });

  it('a draft can be deleted, a sent order cancelled; a supplier with an open order is not deleted', async () => {
    const list = (await call('get', '/purchase-orders', owner)).body.data.items;
    const [two, three] = [list.find((o: any) => o.number === 'PO-000002'), list.find((o: any) => o.number === 'PO-000003')];
    expect((await call('delete', `/suppliers/${acme.id}`, owner)).body.error).toBe('SUPPLIER_IN_USE');
    expect((await call('delete', `/purchase-orders/${two.id}`, owner)).body.data).toEqual({ deleted: true });
    expect((await get(two.id))).toBeUndefined();
    await call('post', `/purchase-orders/${three.id}/send`, owner, { version: 1 });
    const cancelled = await call('post', `/purchase-orders/${three.id}/cancel`, owner, { version: 2 });
    expect(cancelled.body.data.status).toBe('cancelled');
    expect((await call('post', `/purchase-orders/${three.id}/send`, owner, { version: 3 })).body.error).toBe('PURCHASE_ORDER_STATE');
    expect((await call('put', `/purchase-orders/${three.id}/receipts/${randomUUID()}`, owner, { lines: [{ lineId: (await get(three.id)).lines[0].id, quantity: 1000, unitCost: 100 }] })).body.error).toBe('PURCHASE_ORDER_STATE');
    expect((await call('get', '/purchase-orders?status=cancelled', owner)).body.data.items.map((o: any) => o.number)).toEqual(['PO-000003']);
    expect((await call('get', `/purchase-orders/${order.id}`, other)).body.error).toBe('NOT_FOUND');
  });
});

describe('goods received against an order', () => {
  const first = randomUUID();
  const body = () => ({ lines: [
    { lineId: lineOf(order, rice).id, quantity: 12_000, unitCost: 40500, batchNo: 'LOT-7', expiry: '2027-06-30' }, // all the rice, 5.00 dearer than ordered
    { lineId: lineOf(order, lentil).id, quantity: 10_000, unitCost: 9550 }, // 10 of the 24
  ] });

  it('nothing arrives against a draft, or for a line of another order', async () => {
    const draft = (await call('post', '/purchase-orders', owner, { supplierId: acme.id, lines: [{ variantId: rice, quantity: 1000, unitCost: 100 }] })).body.data;
    expect((await call('put', `/purchase-orders/${draft.id}/receipts/${randomUUID()}`, owner, { lines: [{ lineId: draft.lines[0].id, quantity: 1000, unitCost: 100 }] })).body.error).toBe('PURCHASE_ORDER_STATE');
    expect((await call('put', `/purchase-orders/${order.id}/receipts/${randomUUID()}`, owner, { lines: [{ lineId: draft.lines[0].id, quantity: 1000, unitCost: 100 }] })).body.error).toBe('VALIDATION');
    expect((await call('put', `/purchase-orders/${order.id}/receipts/${randomUUID()}`, cashier, body())).body.error).toBe('NO_PERMISSION');
    expect((await level(rice)).quantity).toBe(0);
    await call('delete', `/purchase-orders/${draft.id}`, owner);
  });

  it('part of it arrives: the stock comes in at what it really cost, and the order knows what is still to come', async () => {
    const r = await call('put', `/purchase-orders/${order.id}/receipts/${first}`, owner, body());
    expect(r.status).toBe(200);
    expect(r.body.data.status).toBe('sent'); // 14 lentils are still to come
    expect(lineOf(r.body.data, rice)).toMatchObject({ quantity: 12_000, received: 12_000 });
    expect(lineOf(r.body.data, lentil)).toMatchObject({ quantity: 24_000, received: 10_000 });
    // 12 x 405.00 + 10 x 95.50
    expect(r.body.data.receipts).toEqual([expect.objectContaining({ id: first, lines: 2, value: 4_860_00 + 955_00 })]);
    expect(await level(rice)).toMatchObject({ quantity: 12_000, avgCost: 40500, value: 4_860_00 });
    expect(await level(lentil)).toMatchObject({ quantity: 10_000, avgCost: 9550 });
    // the receipt is a stock-in document like any other, and says which order it belongs to
    const doc = (await call('get', `/stock-documents/${first}`, owner)).body.data;
    expect(doc).toMatchObject({ type: 'in', status: 'submitted', reason: 'PO-000001', lines: 2 });
    expect(doc.items.find((l: any) => l.variantId === rice)).toMatchObject({ quantity: 12_000, unitCost: 40500, batchNo: 'LOT-7', expiry: '2027-06-30' });
  });

  it('the same receipt sent again changes nothing; under the same id something else is refused', async () => {
    const again = await call('put', `/purchase-orders/${order.id}/receipts/${first}`, owner, body());
    expect(again.status).toBe(200);
    expect(lineOf(again.body.data, lentil).received).toBe(10_000);
    expect(again.body.data.receipts).toHaveLength(1);
    expect((await level(rice)).quantity).toBe(12_000);
    const other = await call('put', `/purchase-orders/${order.id}/receipts/${first}`, owner, { lines: [{ lineId: lineOf(order, lentil).id, quantity: 1000, unitCost: 9550 }] });
    expect(other.body.error).toBe('STOCK_DOCUMENT_SUBMITTED');
    expect((await level(lentil)).quantity).toBe(10_000);
  });

  it('an order of which something has arrived is not cancelled', async () => {
    const now = await get(order.id);
    expect((await call('post', `/purchase-orders/${order.id}/cancel`, owner, { version: now.version })).body.error).toBe('PURCHASE_ORDER_STATE');
  });

  it('the rest arrives, and one more than was ordered: the order is received, and takes nothing more', async () => {
    const r = await call('put', `/purchase-orders/${order.id}/receipts/${randomUUID()}`, owner, { lines: [{ lineId: lineOf(order, lentil).id, quantity: 15_000, unitCost: 10000 }] });
    expect(r.body.data.status).toBe('received');
    expect(lineOf(r.body.data, lentil)).toMatchObject({ quantity: 24_000, received: 25_000 });
    expect(r.body.data.receipts).toHaveLength(2);
    // the moving average of chapter 8: 10 at 95.50 and 15 at 100.00 are 25 at 98.20
    expect(await level(lentil)).toMatchObject({ quantity: 25_000, avgCost: 9820 });
    expect((await call('put', `/purchase-orders/${order.id}/receipts/${randomUUID()}`, owner, { lines: [{ lineId: lineOf(order, rice).id, quantity: 1000, unitCost: 40000 }] })).body.error).toBe('PURCHASE_ORDER_STATE');
    expect((await level(rice)).quantity).toBe(12_000);
    const listed = (await call('get', '/purchase-orders?status=received', owner)).body.data.items;
    expect(listed.map((o: any) => [o.number, o.supplierName, o.lines, o.arrived])).toEqual([['PO-000001', 'Acme Traders', 2, 2]]);
  });

  it('a supplier whose orders are all closed can be deleted; the orders keep the name', async () => {
    expect((await call('delete', `/suppliers/${acme.id}`, owner)).body.data).toEqual({ deleted: true });
    expect((await get(order.id)).supplierName).toBe('Acme Traders');
  });
});

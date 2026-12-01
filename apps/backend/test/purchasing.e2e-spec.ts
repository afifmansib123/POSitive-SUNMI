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
// Chapter 31, from "goods going back" on: supplier returns (WS-058), the supplier of a product
// (WS-015) and what to order (WS-060). They go on where chapter 30's tests leave the shop:
// 12 rice at 405.00 (batch LOT-7), 25 lentils at 98.20.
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

describe('goods going back to a supplier', () => {
  let delta: any, delivery: string, theirDelivery: string;
  const sent = randomUUID();
  const body = () => ({ supplierId: delta.id, receiptId: delivery, note: 'Torn bags', lines: [{ variantId: lentil, quantity: 4000 }, { variantId: rice, quantity: 2000 }] });
  const returned = async (id: string, who: Caller = owner) => (await call('get', `/supplier-returns/${id}`, who)).body.data;

  it('a delivery first: 5 lentils at 100.00 from a new supplier make 30 at 98.50', async () => {
    theirDelivery = (await get(order.id)).receipts[0].id; // a delivery of the supplier of chapter 30's tests
    delta = (await call('post', '/suppliers', owner, { name: 'Delta Foods', phone: '01700000002', address: '9 River Road' })).body.data;
    let o = (await call('post', '/purchase-orders', owner, { supplierId: delta.id, lines: [{ variantId: lentil, quantity: 5000, unitCost: 10000 }] })).body.data;
    expect(o.number).toBe('PO-000004');
    o = (await call('post', `/purchase-orders/${o.id}/send`, owner, { version: o.version })).body.data;
    delivery = randomUUID();
    await call('put', `/purchase-orders/${o.id}/receipts/${delivery}`, owner, { lines: [{ lineId: o.lines[0].id, quantity: 5000, unitCost: 10000 }] });
    // (25 x 98.20 + 5 x 100.00) / 30
    expect(await level(lentil)).toMatchObject({ quantity: 30_000, avgCost: 9850 });
  });

  it('is refused for a supplier the shop does not have, a delivery of someone else, a product twice, or without the right', async () => {
    expect((await call('put', `/supplier-returns/${randomUUID()}`, owner, { ...body(), supplierId: randomUUID() })).body.error).toBe('VALIDATION');
    expect((await call('put', `/supplier-returns/${randomUUID()}`, owner, { ...body(), receiptId: theirDelivery })).body.error).toBe('VALIDATION');
    expect((await call('put', `/supplier-returns/${randomUUID()}`, owner, { ...body(), lines: [{ variantId: rice, quantity: 1000 }, { variantId: rice, quantity: 1000 }] })).body.error).toBe('VALIDATION');
    expect((await call('put', `/supplier-returns/${randomUUID()}`, owner, { ...body(), lines: [{ variantId: theirs, quantity: 1000 }] })).body.error).toBe('VALIDATION');
    expect((await call('put', `/supplier-returns/${randomUUID()}`, cashier, body())).body.error).toBe('NO_PERMISSION');
    expect((await level(rice)).quantity).toBe(12_000);
    expect((await call('get', '/supplier-returns', owner)).body.data).toMatchObject({ total: 0, amount: 0, items: [] });
  });

  it('stock and its value fall at the moving average, the batch is reduced, and the supplier owes what left', async () => {
    const r = await call('put', `/supplier-returns/${sent}`, owner, body());
    expect(r.status).toBe(200);
    // 4 x 98.50 + 2 x 405.00
    expect(r.body.data).toMatchObject({ number: 'SR-000001', supplierName: 'Delta Foods', supplierPhone: '01700000002', amount: 394_00 + 810_00, note: 'Torn bags', receiptId: delivery, orderNumber: 'PO-000004' });
    expect(r.body.data.lines.map((l: any) => [l.name, l.unit, l.quantity, l.unitCost, l.value])).toEqual([['Lentil 1 kg', 'pc', 4000, 9850, 394_00], ['Miniket Rice 5 kg', 'pc', 2000, 40500, 810_00]]);
    // the cost of what stays does not move: only stock coming in changes it
    expect(await level(lentil)).toMatchObject({ quantity: 26_000, avgCost: 9850, value: 2_561_00 });
    expect(await level(rice)).toMatchObject({ quantity: 10_000, avgCost: 40500, value: 4_050_00 });
    const batches = (await call('get', `/stock/${rice}/batches`, owner)).body.data;
    expect(batches).toEqual([expect.objectContaining({ batchNo: 'LOT-7', remaining: 10_000 })]);
    // it is a stock-out document like any other, and says where the goods went
    expect((await call('get', `/stock-documents/${sent}`, owner)).body.data).toMatchObject({ type: 'out', status: 'submitted', reason: 'Returned to Delta Foods: Torn bags', lines: 2, value: -(394_00 + 810_00) });
  });

  it('the same return sent again changes nothing; under the same id something else is refused', async () => {
    const again = await call('put', `/supplier-returns/${sent}`, owner, body());
    expect(again.body.data).toMatchObject({ number: 'SR-000001', amount: 1_204_00 });
    expect((await level(lentil)).quantity).toBe(26_000);
    expect((await call('put', `/supplier-returns/${sent}`, owner, { ...body(), lines: [{ variantId: lentil, quantity: 1000 }] })).body.error).toBe('STOCK_DOCUMENT_SUBMITTED');
    expect((await call('get', '/supplier-returns', owner)).body.data.total).toBe(1);
  });

  it('two written at the same moment get two numbers; the list adds up what the suppliers owe', async () => {
    const one = { supplierId: delta.id, lines: [{ variantId: lentil, quantity: 1000 }] };
    const [a, b] = await Promise.all([call('put', `/supplier-returns/${randomUUID()}`, owner, one), call('put', `/supplier-returns/${randomUUID()}`, owner, one)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.data.number as string, b.body.data.number as string].sort((x, y) => x.localeCompare(y))).toEqual(['SR-000002', 'SR-000003']);
    expect(a.body.data).toMatchObject({ amount: 98_50, receiptId: null, orderNumber: null, note: null });
    expect((await level(lentil)).quantity).toBe(24_000);
    const list = (await call('get', '/supplier-returns', owner)).body.data;
    expect(list).toMatchObject({ total: 3, amount: 1_204_00 + 2 * 98_50 });
    expect(list.items.at(-1)).toMatchObject({ number: 'SR-000001', supplierName: 'Delta Foods', lines: 2, amount: 1_204_00 });
    expect((await call('get', `/supplier-returns?supplierId=${randomUUID()}`, owner)).body.data.total).toBe(0);
    expect(await returned(sent, other)).toBeUndefined();
    expect((await call('get', '/supplier-returns', other)).body.data.total).toBe(0);
  });
});

describe('what to order', () => {
  let delta: any, riceProduct: string, lentilProduct: string;
  const list = async (who: Caller = owner) => (await call('get', '/purchasing/reorder', who)).body.data;
  const item = (l: any, variantId: string) => l.groups.flatMap((g: any) => g.items).find((i: any) => i.variantId === variantId);

  it('nothing, while no product has a minimum', async () => {
    const l = await list();
    expect(l).toMatchObject({ days: 30, groups: [] });
    expect(l.from <= l.to).toBe(true);
  });

  it('a minimum and how much to order at a time are kept on the level; what is not sent stays', async () => {
    expect((await call('patch', `/stock/${lentil}`, owner, { minStock: 30_000, reorderQuantity: 0 })).body.error).toBe('VALIDATION');
    expect((await call('patch', `/stock/${lentil}`, owner, { minStock: 30_000, reorderQuantity: 48_000 })).body.data).toMatchObject({ minStock: 30_000, reorderQuantity: 48_000 });
    expect((await call('patch', `/stock/${lentil}`, owner, { minStock: 30_000 })).body.data.reorderQuantity).toBe(48_000);
    expect((await call('patch', `/stock/${rice}`, owner, { minStock: 10_000 })).body.data).toMatchObject({ minStock: 10_000, reorderQuantity: null });
    expect((await call('patch', `/stock/${rice}`, cashier, { reorderQuantity: 5000 })).body.error).toBe('NO_PERMISSION');
  });

  it('what is at or below its minimum is listed; without a supplier it stands apart, and at its minimum without a quantity nothing is suggested', async () => {
    const l = await list();
    expect(l.groups.map((g: any) => [g.supplierName, g.items.map((i: any) => i.name)])).toEqual([[null, ['Lentil 1 kg', 'Miniket Rice 5 kg']]]);
    expect(item(l, lentil)).toMatchObject({ unit: 'pc', quantity: 24_000, minStock: 30_000, reorderQuantity: 48_000, avgCost: 9850, soldLast30: 0, dailySales: 0, onOrder: 0, suggested: 48_000 });
    expect(item(l, rice)).toMatchObject({ quantity: 10_000, minStock: 10_000, reorderQuantity: null, suggested: null });
    riceProduct = item(l, rice).productId;
    lentilProduct = item(l, lentil).productId;
    // below its minimum without a quantity: what is missing up to the minimum
    await call('patch', `/stock/${rice}`, owner, { minStock: 15_000 });
    expect(item(await list(), rice).suggested).toBe(5000);
  });

  it('a product is given its supplier by someone who may edit products, and the list groups by it', async () => {
    delta = (await call('get', '/suppliers', owner)).body.data.find((s: any) => s.name === 'Delta Foods');
    expect((await call('get', `/products/${lentilProduct}/supplier`, owner)).body.data).toEqual({ productId: lentilProduct, supplierId: null, supplierName: null });
    expect((await call('put', `/products/${lentilProduct}/supplier`, owner, { supplierId: randomUUID() })).body.error).toBe('VALIDATION');
    expect((await call('put', `/products/${lentilProduct}/supplier`, cashier, { supplierId: delta.id })).body.error).toBe('NO_PERMISSION');
    expect((await call('put', `/products/${lentilProduct}/supplier`, other, { supplierId: delta.id })).body.error).toBe('NOT_FOUND');
    expect((await call('put', `/products/${lentilProduct}/supplier`, owner, { supplierId: delta.id })).body.data).toEqual({ productId: lentilProduct, supplierId: delta.id, supplierName: 'Delta Foods' });
    // said twice, it is the same; the product itself is not touched (no new revision for a terminal)
    const before = (await call('get', `/products/${lentilProduct}`, owner)).body.data;
    await call('put', `/products/${lentilProduct}/supplier`, owner, { supplierId: delta.id });
    const after = (await call('get', `/products/${lentilProduct}`, owner)).body.data;
    expect([after.version, after.rev]).toEqual([before.version, before.rev]);
    expect((await list()).groups.map((g: any) => [g.supplierName, g.items.map((i: any) => i.name)])).toEqual([['Delta Foods', ['Lentil 1 kg']], [null, ['Miniket Rice 5 kg']]]);
  });

  it('a supplier\'s list becomes a draft order in one step, at what the stock cost; then it is on order and not suggested again', async () => {
    expect((await call('post', `/purchasing/reorder/${delta.id}/order`, cashier)).body.error).toBe('NO_PERMISSION');
    const made = await call('post', `/purchasing/reorder/${delta.id}/order`, owner);
    expect(made.status).toBe(201);
    // 48 x 98.50
    expect(made.body.data).toMatchObject({ number: 'PO-000005', status: 'draft', supplierName: 'Delta Foods', value: 4_728_00 });
    expect(made.body.data.lines.map((l: any) => [l.variantId, l.quantity, l.unitCost])).toEqual([[lentil, 48_000, 9850]]);
    expect(item(await list(), lentil)).toMatchObject({ onOrder: 48_000, suggested: null });
    const again = await call('post', `/purchasing/reorder/${delta.id}/order`, owner);
    expect([again.status, again.body.error]).toEqual([409, 'NOTHING_TO_ORDER']);
    expect((await call('post', `/purchasing/reorder/${randomUUID()}/order`, owner)).body.error).toBe('NOTHING_TO_ORDER');
    expect((await call('get', '/purchase-orders?status=draft', owner)).body.data.total).toBe(1);
  });

  it('part of it arrives: the rest is still on order; a product taken from its supplier stands apart again', async () => {
    let o = (await call('get', '/purchase-orders?status=draft', owner)).body.data.items[0];
    o = (await call('post', `/purchase-orders/${o.id}/send`, owner, { version: 1 })).body.data;
    await call('put', `/purchase-orders/${o.id}/receipts/${randomUUID()}`, owner, { lines: [{ lineId: o.lines[0].id, quantity: 4000, unitCost: 9850 }] });
    // 28 lentils now: still below 30, and 44 are still to come
    expect(item(await list(), lentil)).toMatchObject({ quantity: 28_000, onOrder: 44_000, suggested: null });
    expect((await call('put', `/products/${lentilProduct}/supplier`, owner, { supplierId: null })).body.data.supplierId).toBeNull();
    expect((await list()).groups.map((g: any) => g.supplierName)).toEqual([null]);
    // not low any more, not on the list
    await call('patch', `/stock/${rice}`, owner, { minStock: null });
    expect((await list()).groups.flatMap((g: any) => g.items).map((i: any) => i.name)).toEqual(['Lentil 1 kg']);
    expect((await list(other)).groups).toEqual([]);
    expect(riceProduct).not.toBe(lentilProduct);
  });
});

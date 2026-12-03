import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Aedes } from 'aedes';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:net';
import pg from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';

// Chapter 39: goods between the shops of one owner (WS-061, HQ-019, AC-29).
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
type Shop = { id: string; code: string; who: Caller; till: Caller; hand: Caller; piece: string };
let one: Shop, two: Shop, three: Shop, theirs: Shop;
// The variants, as shop one (the list) has them.
let soap: string, milk: string, tea: string, salt: string, biscuit: string;
let sweets: string; // shop two's own
let cashier: Caller, keeper: Caller;

const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const shop = async (who: Caller, code: string, name: string): Promise<Shop> => {
  const id = (await call('post', '/shops', who, { code, name })).body.data.id;
  const mine = { ...who, shopId: id };
  await call('post', '/terminals', mine, { serial: `${code}-D3-0001`, name: 'Counter', deviceType: 'counter' });
  await call('post', '/terminals', mine, { serial: `${code}-V3-0001`, name: 'Handheld', deviceType: 'handheld' });
  const units = (await call('get', '/units', mine)).body.data;
  return { id, code, who: mine, till: { token: who.token, shopId: id, device: 'counter', serial: `${code}-D3-0001` }, hand: { token: who.token, shopId: id, device: 'handheld', serial: `${code}-V3-0001` }, piece: units.find((u: any) => u.symbol === 'pc').id };
};
const make = async (s: Shop, categoryId: string, name: string, price: number) => (await call('post', '/products', s.who, { name, categoryId, unitId: s.piece, variants: [{ price, isDefault: true }] })).body.data.variants[0].id as string;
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
const stockIn = async (s: Shop, variantId: string, quantity: number, unitCost: number, batch: object = {}) =>
  expect((await call('put', `/stock-documents/${randomUUID()}`, s.who, { type: 'in', lines: [{ variantId, quantity, unitCost, ...batch }] })).status).toBe(200);
// [quantity, average cost] as the database has it; null when the shop never held it.
const level = async (s: Shop, variantId: string) => {
  const [r] = (await db.query('select quantity::int, avg_cost::int from stock_levels where shop_id = $1 and variant_id = $2', [s.id, variantId])).rows;
  return r ? [r.quantity, r.avg_cost] : null;
};
const moves = async (s: Shop, documentId: string) => (await db.query('select type, quantity::int, balance_after::int as balance, unit_cost::int as cost, note from stock_movements where shop_id = $1 and document_id = $2 order by quantity', [s.id, documentId])).rows.map((m) => [m.type, m.quantity, m.balance, m.cost, m.note]);
const batches = async (s: Shop, variantId: string) => (await db.query(`select batch_no, to_char(expiry, 'YYYY-MM-DD') as expiry, sum(remaining)::int as remaining from stock_batches where shop_id = $1 and variant_id = $2 group by 1, 2 order by 2`, [s.id, variantId])).rows.map((b) => [b.batch_no, b.expiry, b.remaining]);
const send = (from: Shop, to: Shop, lines: { variantId: string; quantity: number }[], id: string = randomUUID(), who: Caller = from.who) => call('put', `/stock-transfers/${id}`, who, { toShopId: to.id, lines });
const receive = (at: Shop, id: string, lines: [number, number][], who: Caller = at.who) => call('put', `/stock-transfers/${id}/receive`, who, { lines: lines.map(([lineNo, received]) => ({ lineNo, received })) });
const across = async (search: string, who: Caller = owner) => (await call('get', `/owner/stock?search=${search}`, who)).body.data;

describe('setup', () => {
  it('an owner with three shops and a list, pushed into the second; somebody else', async () => {
    owner.token = (await call('post', '/auth/sign-up', {}, { name: 'Transfer Owner', email: 'transfer-owner@e2e.test', password: 'password-1' })).body.data.token;
    stranger.token = (await call('post', '/auth/sign-up', {}, { name: 'Somebody', email: 'transfer-stranger@e2e.test', password: 'password-1' })).body.data.token;
    one = await shop(owner, 'TRF1', 'Shop one');
    two = await shop(owner, 'TRF2', 'Shop two');
    three = await shop(owner, 'TRF3', 'Shop three');
    theirs = await shop(stranger, 'TRF9', 'Somebody else');
    const grocery = (await call('post', '/categories', one.who, { name: 'Grocery' })).body.data.id;
    soap = await make(one, grocery, 'Soap', 4000);
    milk = await make(one, grocery, 'Milk', 9000);
    tea = await make(one, grocery, 'Tea', 25000);
    salt = await make(one, grocery, 'Salt', 3000);
    expect((await push(two)).status).toBe('done');
    sweets = await make(two, (await call('post', '/categories', two.who, { name: 'Own' })).body.data.id, 'Local sweets', 15000);
    biscuit = await make(one, grocery, 'Biscuit', 2000); // on the list, pushed to nobody yet

    // Shop one's stock. Soap: 50 at 30.00, then 50 at 40.00: the average is 35.00.
    await stockIn(one, soap, 50000, 3000);
    await stockIn(one, soap, 50000, 4000);
    expect(await level(one, soap)).toEqual([100000, 3500]);
    await stockIn(one, milk, 12000, 8000, { batchNo: 'A', expiry: '2027-01-10' });
    await stockIn(one, milk, 30000, 8000, { batchNo: 'B', expiry: '2027-03-01' });
    await stockIn(one, tea, 10000, 20000);
    await stockIn(one, biscuit, 10000, 1000);
    await stockIn(two, await there(two, tea), 10000, 26000);
    await stockIn(two, sweets, 5000, 9000);

    const roles = (await call('get', '/roles', one.who)).body.data;
    await call('post', '/employees', one.who, { name: 'Cashier', pin: '2222', roleIds: [roles.find((r: any) => r.key === 'cashier').id] });
    cashier = { ...one.till, employeeToken: (await call('post', '/pin/check', one.till, { pin: '2222' })).body.data.employeeToken };
    const roles2 = (await call('get', '/roles', two.who)).body.data;
    await call('post', '/employees', two.who, { name: 'Keeper', pin: '3333', roleIds: [roles2.find((r: any) => r.key === 'stock_keeper').id] });
    keeper = { ...two.hand, employeeToken: (await call('post', '/pin/check', two.hand, { pin: '3333' })).body.data.employeeToken };
    expect([cashier.employeeToken, keeper.employeeToken].every(Boolean)).toBe(true);
  });

  it('a shop can send to the other shops of its owner, and to nobody else', async () => {
    expect((await call('get', '/stock-transfers/shops', one.who)).body.data.map((s: any) => s.code)).toEqual(['TRF2', 'TRF3']);
    expect((await call('get', '/stock-transfers/shops', two.who)).body.data.map((s: any) => s.code)).toEqual(['TRF1', 'TRF3']);
    expect((await call('get', '/stock-transfers/shops', theirs.who)).body.data).toEqual([]);
  });
});

describe('send 20, receive 18 (AC-29)', () => {
  const id = randomUUID();
  it('sending: the stock leaves shop one at its average cost, and is in neither shop', async () => {
    const sent = await send(one, two, [{ variantId: soap, quantity: 20000 }], id);
    expect(sent.status).toBe(200);
    // 20 x 35.00 = 700.00
    expect(sent.body.data).toMatchObject({ id, number: 'TR-000001', status: 'in_transit', side: 'from', lines: 1, value: 70000, receivedValue: 0, differenceValue: 0, from: { code: 'TRF1' }, to: { code: 'TRF2' } });
    expect(sent.body.data.requestHash).toBeUndefined();
    expect(sent.body.data.items).toMatchObject([{ lineNo: 1, variantId: soap, name: 'Soap', quantity: 20000, unitCost: 3500, received: null, difference: null }]);
    expect(await level(one, soap)).toEqual([80000, 3500]);
    expect(await level(two, await there(two, soap))).toBe(null);
    expect(await moves(one, id)).toEqual([['transfer_out', -20000, 80000, 3500, 'TR-000001 to TRF2']]);
  });

  it('the owner sees 20 on the way', async () => {
    const view = (await call('get', '/owner/view', owner)).body.data;
    expect(view.transit).toMatchObject({ count: 1, value: 70000, items: [{ id, number: 'TR-000001', fromCode: 'TRF1', toCode: 'TRF2', lines: 1, value: 70000 }] });
    const row = await across('soap');
    expect(row.shops.map((s: any) => s.code)).toEqual(['TRF1', 'TRF2', 'TRF3']);
    // 80 in shop one, none yet in shop two, shop three does not have the product, 20 on the way: still 100
    expect(row.items).toEqual([{ key: soap, name: 'Soap', variantName: '', unit: 'pc', byShop: { [one.id]: 80000, [two.id]: 0, [three.id]: null }, inTransit: 20000, total: 100000 }]);
  });

  it('the receiving shop reads it under its own product, and both find it in their lists', async () => {
    const got = (await call('get', `/stock-transfers/${id}`, two.who)).body.data;
    expect(got).toMatchObject({ side: 'to', status: 'in_transit' });
    expect(got.items[0].variantId).toBe(await there(two, soap));
    expect((await call('get', '/stock-transfers?direction=in&status=in_transit', two.who)).body.data).toMatchObject({ total: 1, items: [{ id, side: 'to', fromCode: 'TRF1' }] });
    expect((await call('get', '/stock-transfers?direction=out', two.who)).body.data.total).toBe(0);
    expect((await call('get', '/stock-transfers', one.who)).body.data).toMatchObject({ total: 1, items: [{ id, side: 'from', toCode: 'TRF2' }] });
  });

  it('receiving 18: shop two gains 18, the 2 are written down as the difference', async () => {
    const got = await receive(two, id, [[1, 18000]], keeper); // the stock keeper, on the handheld
    expect(got.status).toBe(200);
    // 18 x 35.00 = 630.00 arrived; 70.00 did not
    expect(got.body.data).toMatchObject({ status: 'received', side: 'to', value: 70000, receivedValue: 63000, differenceValue: 7000, receivedByName: 'Keeper' });
    expect(got.body.data.items).toMatchObject([{ quantity: 20000, received: 18000, difference: 2000 }]);
    const mine = await there(two, soap);
    expect(await level(two, mine)).toEqual([18000, 3500]);
    expect(await level(one, soap)).toEqual([80000, 3500]); // nothing more happens to the sender
    expect(await moves(two, id)).toEqual([['transfer_in', 18000, 18000, 3500, 'TR-000001']]);
    const row = await across('soap');
    expect(row.items[0]).toMatchObject({ byShop: { [one.id]: 80000, [two.id]: 18000 }, inTransit: 0, total: 98000 });
    expect((await call('get', '/owner/view', owner)).body.data.transit).toEqual({ count: 0, value: 0, items: [] });
  });

  it('the ledger of each shop says where the goods went', async () => {
    expect((await call('get', `/stock/${soap}/movements`, one.who)).body.data[0]).toMatchObject({ type: 'transfer_out', quantity: -20000, balanceAfter: 80000 });
    expect((await call('get', `/stock/${await there(two, soap)}/movements`, two.who)).body.data[0]).toMatchObject({ type: 'transfer_in', quantity: 18000, balanceAfter: 18000 });
  });
});

describe('cost, batch and expiry travel with the goods', () => {
  it('the receiver takes the goods in at the sender\'s cost: its own average moves', async () => {
    const id = randomUUID();
    expect((await send(one, two, [{ variantId: tea, quantity: 10000 }], id)).body.data).toMatchObject({ value: 200000 });
    expect((await receive(two, id, [[1, 10000]])).body.data).toMatchObject({ receivedValue: 200000, differenceValue: 0 });
    // shop two had 10 at 260.00 and takes in 10 at 200.00: (10 x 260 + 10 x 200) / 20 = 230.00
    expect(await level(two, await there(two, tea))).toEqual([20000, 23000]);
    expect(await level(one, tea)).toEqual([0, 20000]);
  });

  it('dated goods leave earliest expiry first and arrive with their batch and date', async () => {
    const id = randomUUID();
    const sent = await send(one, two, [{ variantId: milk, quantity: 20000 }], id);
    // all 12 of batch A (January), then 8 of batch B (March)
    expect(sent.body.data.items[0].batches).toEqual([{ batchNo: 'A', expiry: '2027-01-10', quantity: 12000 }, { batchNo: 'B', expiry: '2027-03-01', quantity: 8000 }]);
    expect(await batches(one, milk)).toEqual([['A', '2027-01-10', 0], ['B', '2027-03-01', 22000]]);
    // 18 arrive: the 2 that are missing are taken from the latest date
    expect((await receive(two, id, [[1, 18000]])).status).toBe(200);
    const mine = await there(two, milk);
    expect(await batches(two, mine)).toEqual([['A', '2027-01-10', 12000], ['B', '2027-03-01', 6000]]);
    expect(await level(two, mine)).toEqual([18000, 8000]);
    expect((await call('get', `/stock/${mine}/batches`, two.who)).body.data).toHaveLength(2);
  });
});

describe('what cannot be sent', () => {
  it('a product the other shop does not have from the list: named, and nothing moves', async () => {
    const r = await send(one, two, [{ variantId: soap, quantity: 1000 }, { variantId: biscuit, quantity: 1000 }]);
    expect([r.status, r.body.error]).toEqual([422, 'TRANSFER_NOT_TIED']);
    expect(r.body.details).toEqual([{ path: 'lines.1', message: 'Biscuit' }]);
    expect(await level(one, soap)).toEqual([80000, 3500]);
    // shop two's own product has no row in shop one
    expect((await send(two, one, [{ variantId: sweets, quantity: 1000 }])).body.error).toBe('TRANSFER_NOT_TIED');
    // shop three was never pushed anything
    expect((await send(one, three, [{ variantId: soap, quantity: 1000 }])).body.error).toBe('TRANSFER_NOT_TIED');
  });

  it('after a push it can', async () => {
    expect((await push(two)).status).toBe('done');
    const id = randomUUID();
    expect((await send(one, two, [{ variantId: biscuit, quantity: 4000 }], id)).status).toBe(200);
    expect((await receive(two, id, [[1, 4000]])).status).toBe(200);
    expect(await level(two, await there(two, biscuit))).toEqual([4000, 1000]);
    // and back again, from the copy to the list's own row
    const back = randomUUID();
    expect((await send(two, one, [{ variantId: await there(two, biscuit), quantity: 1000 }], back)).body.data.items[0]).toMatchObject({ variantId: await there(two, biscuit), unitCost: 1000 });
    expect((await call('get', `/stock-transfers/${back}`, one.who)).body.data.items[0].variantId).toBe(biscuit);
    expect((await receive(one, back, [[1, 1000]])).status).toBe(200);
    expect(await level(one, biscuit)).toEqual([7000, 1000]);
  });

  it('a request that says too little or the wrong thing', async () => {
    const bad = async (body: object) => (await call('put', `/stock-transfers/${randomUUID()}`, one.who, body)).body.error;
    expect(await bad({ toShopId: one.id, lines: [{ variantId: soap, quantity: 1000 }] })).toBe('VALIDATION'); // to itself
    expect(await bad({ toShopId: theirs.id, lines: [{ variantId: soap, quantity: 1000 }] })).toBe('VALIDATION'); // somebody else's shop
    expect(await bad({ toShopId: two.id, lines: [] })).toBe('VALIDATION');
    expect(await bad({ toShopId: two.id, lines: [{ variantId: soap, quantity: 0 }] })).toBe('VALIDATION');
    expect(await bad({ toShopId: two.id, lines: [{ variantId: randomUUID(), quantity: 1000 }] })).toBe('VALIDATION');
    expect(await bad({ toShopId: two.id, lines: [{ variantId: soap, quantity: 1000 }, { variantId: soap, quantity: 2000 }] })).toBe('VALIDATION');
    expect(await level(one, soap)).toEqual([80000, 3500]);
  });

  it('whoever may not', async () => {
    expect((await send(one, two, [{ variantId: soap, quantity: 1000 }], randomUUID(), cashier)).body.error).toBe('NO_PERMISSION');
    expect((await call('get', '/stock-transfers', { ...stranger, shopId: one.id })).body.error).toBe('NO_SHOP_ACCESS');
  });
});

describe('receiving', () => {
  const id = randomUUID();
  it('every line must be answered, with no more than was sent', async () => {
    expect((await send(one, two, [{ variantId: soap, quantity: 10000 }, { variantId: milk, quantity: 2000 }], id)).status).toBe(200);
    const bad = async (lines: [number, number][]) => (await receive(two, id, lines)).body;
    expect((await bad([[1, 10000]])).details).toEqual([{ path: 'lines.2', message: 'say how much arrived' }]);
    expect((await bad([[1, 10001], [2, 2000]])).details).toEqual([{ path: 'lines.1', message: 'more than was sent' }]);
    expect((await bad([[1, 10000], [2, 2000], [3, 1]])).details).toEqual([{ path: 'lines.3', message: 'no such line' }]);
    expect((await bad([[1, 10000], [1, 10000], [2, 2000]])).error).toBe('VALIDATION');
    expect((await call('get', `/stock-transfers/${id}`, two.who)).body.data.status).toBe('in_transit');
  });

  it('only the shop it was sent to receives it, and somebody who may', async () => {
    expect((await receive(one, id, [[1, 10000], [2, 2000]])).body.error).toBe('NOT_FOUND'); // the sender
    expect((await receive(three, id, [[1, 10000], [2, 2000]])).body.error).toBe('NOT_FOUND'); // another shop of the owner
    expect((await call('get', `/stock-transfers/${id}`, three.who)).body.error).toBe('NOT_FOUND');
    expect((await call('get', `/stock-transfers/${id}`, theirs.who)).body.error).toBe('NOT_FOUND');
    expect((await call('put', `/stock-transfers/${id}/cancel`, two.who)).body.error).toBe('NOT_FOUND'); // only the sender takes back
  });

  it('said three times at once it is received once; nothing arrived is an answer too', async () => {
    const mine = await there(two, soap);
    const before = (await level(two, mine))![0];
    const all = await Promise.all([1, 2, 3].map(() => receive(two, id, [[1, 10000], [2, 0]])));
    expect(all.map((r) => r.status)).toEqual([200, 200, 200]);
    expect((await level(two, mine))![0]).toBe(before + 10000);
    expect(await moves(two, id)).toHaveLength(1); // no movement for the milk: none arrived
    expect(all[0]!.body.data.items.map((i: any) => [i.received, i.difference])).toEqual([[10000, 0], [0, 2000]]);
    // 10 x 35.00 + 2 x 80.00 = 510.00 sent; the milk, 160.00, is the difference
    expect(all[0]!.body.data).toMatchObject({ value: 51000, receivedValue: 35000, differenceValue: 16000 });
    expect((await receive(two, id, [[1, 10000], [2, 0]])).status).toBe(200); // the same again, later
    expect((await receive(two, id, [[1, 9000], [2, 0]])).body.error).toBe('TRANSFER_NOT_IN_TRANSIT'); // other figures: too late
    expect((await call('put', `/stock-transfers/${id}/cancel`, one.who)).body.error).toBe('TRANSFER_NOT_IN_TRANSIT');
    expect((await level(two, mine))![0]).toBe(before + 10000);
  });
});

describe('sending twice, taking back', () => {
  it('a transfer sent three times at once is sent once', async () => {
    const id = randomUUID();
    const lines = [{ variantId: soap, quantity: 5000 }];
    const before = (await level(one, soap))![0];
    const all = await Promise.all([1, 2, 3].map(() => send(one, two, lines, id)));
    expect(all.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(new Set(all.map((r) => r.body.data.number)).size).toBe(1);
    expect((await level(one, soap))![0]).toBe(before - 5000);
    expect((await send(one, two, [{ variantId: soap, quantity: 6000 }], id)).body.error).toBe('STOCK_DOCUMENT_SUBMITTED');
    expect((await send(two, one, lines, id)).body.error).toBe('NOT_FOUND');

    // the sender takes it back: the stock is its own again, and nobody can receive it
    const back = await call('put', `/stock-transfers/${id}/cancel`, one.who);
    expect(back.body.data).toMatchObject({ status: 'cancelled' });
    expect((await level(one, soap))![0]).toBe(before);
    expect((await moves(one, id)).map((m) => [m[0], m[1], m[4]])).toEqual([['transfer_out', -5000, 'TR-000007 to TRF2'], ['transfer_out', 5000, 'TR-000007 taken back']]);
    expect((await call('put', `/stock-transfers/${id}/cancel`, one.who)).status).toBe(200);
    expect((await level(one, soap))![0]).toBe(before);
    expect((await receive(two, id, [[1, 5000]])).body.error).toBe('TRANSFER_NOT_IN_TRANSIT');
    expect((await call('get', '/stock-transfers?status=cancelled', two.who)).body.data.total).toBe(1);
  });

  it('dated goods taken back have their dates again', async () => {
    const id = randomUUID();
    const before = await batches(one, milk);
    expect((await send(one, two, [{ variantId: milk, quantity: 5000 }], id)).status).toBe(200);
    expect((await batches(one, milk))[1]![2]).toBe(before[1]![2] - 5000);
    expect((await call('put', `/stock-transfers/${id}/cancel`, one.who)).status).toBe(200);
    expect(await batches(one, milk)).toEqual(before);
  });

  it('five transfers sent together get five numbers, one after another', async () => {
    const all = await Promise.all([1, 2, 3, 4, 5].map(() => send(one, two, [{ variantId: soap, quantity: 1000 }])));
    expect(all.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    const serials = all.map((r) => r.body.data.serial).sort((a, b) => a - b);
    expect(serials).toEqual([0, 1, 2, 3, 4].map((i) => serials[0] + i));
    for (const r of all) expect((await call('put', `/stock-transfers/${r.body.data.id}/cancel`, one.who)).status).toBe(200);
  });

  it('more than the books say can be sent, like any stock going out: the level says so', async () => {
    const id = randomUUID();
    const sent = await send(one, two, [{ variantId: salt, quantity: 2000 }], id);
    expect(sent.body.data).toMatchObject({ status: 'in_transit', value: 0 });
    expect(await level(one, salt)).toEqual([-2000, 0]);
    expect((await call('put', `/stock-transfers/${id}/cancel`, one.who)).status).toBe(200);
    expect(await level(one, salt)).toEqual([0, 0]);
  });
});

describe('the owner, across the shops', () => {
  it('each thing with what every shop has; a shop\'s own product only in that shop', async () => {
    const all = (await call('get', '/owner/stock', owner)).body.data;
    expect(all.items.map((i: any) => i.name)).toEqual(['Biscuit', 'Local sweets', 'Milk', 'Salt', 'Soap', 'Tea']);
    expect(all.total).toBe(6);
    expect(all.items[1]).toMatchObject({ key: sweets, byShop: { [one.id]: null, [two.id]: 5000, [three.id]: null }, inTransit: 0, total: 5000 });
    expect((await call('get', '/owner/stock?pageSize=2&page=2', owner)).body.data.items.map((i: any) => i.name)).toEqual(['Milk', 'Salt']);
    for (const i of all.items) expect([i.name, (await level(one, i.key))?.[0] ?? null]).toEqual([i.name, i.byShop[one.id]]);
  });

  it('somebody else sees their own shops only', async () => {
    const other = (await call('get', '/owner/stock', stranger)).body.data;
    expect(other.shops.map((s: any) => s.code)).toEqual(['TRF9']);
    expect(other.items).toEqual([]);
    expect((await call('get', '/owner/view', stranger)).body.data.transit).toEqual({ count: 0, value: 0, items: [] });
  });

  it('the stock report of a shop counts what left and what arrived', async () => {
    const report = (await call('get', '/reports/stock', one.who)).body.data;
    expect(JSON.stringify(report)).toContain('transfer_out');
  });
});

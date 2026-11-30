import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Aedes } from 'aedes';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:net';
import pg from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';

// Chapter 21: a basket parked at one terminal and brought back at another (POS-059), and the
// two settings that describe a label scale's barcodes.
let app: INestApplication;
let broker: Server;
let db: pg.Pool;

type Caller = { token?: string; shopId?: string; device?: 'counter' | 'handheld' | 'web'; serial?: string; employeeToken?: string };
function call(method: 'get' | 'post' | 'patch' | 'put', path: string, who: Caller = {}, body?: unknown) {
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
const other: Caller = { device: 'web' };
let counter: Caller, handheld: Caller, otherTill: Caller;
let cashierId: string;
const now = () => new Date().toISOString();
const variant = randomUUID(); // a parked basket is not checked against the catalogue: it is not a sale
const basket = (name = 'Blue shirt') => ({
  employeeId: cashierId, name, heldAt: now(), total: 2074,
  cart: { at: now(), lines: [{ id: 'L1', variantId: variant, quantity: 2000 }, { id: 'L2', quantity: 1000, open: { name: 'Gift wrap', price: 2000 } }], discount: { type: 'percent', value: 5 } },
});
const hold = (who: Caller, id: string, body: object = basket()) => call('put', `/held-sales/${id}`, who, body);
const take = (who: Caller, id: string) => call('put', `/held-sales/${id}/take`, who, { employeeId: cashierId, takenAt: now() });
const waiting = async (who: Caller) => (await call('get', '/held-sales', who)).body.data as { id: string; name: string; terminalCode: string; lines: number; total: number }[];

describe('setup', () => {
  it('a shop with a counter and a handheld; a second shop', async () => {
    owner.token = (await call('post', '/auth/sign-up', {}, { name: 'Held Owner', email: 'held-owner@e2e.test', password: 'password-1' })).body.data.token;
    owner.shopId = (await call('post', '/shops', owner, { code: 'HLD1', name: 'Held Shop' })).body.data.id;
    other.token = (await call('post', '/auth/sign-up', {}, { name: 'Other', email: 'held-other@e2e.test', password: 'password-1' })).body.data.token;
    other.shopId = (await call('post', '/shops', other, { code: 'HLD2', name: 'Other Shop' })).body.data.id;
    await call('post', '/terminals', owner, { serial: 'HLD-D3-0001', name: 'Counter', deviceType: 'counter' });
    await call('post', '/terminals', owner, { serial: 'HLD-V3-0001', name: 'Handheld', deviceType: 'handheld' });
    await call('post', '/terminals', other, { serial: 'HLD-D3-0002', name: 'Counter', deviceType: 'counter' });
    counter = { token: owner.token, shopId: owner.shopId, device: 'counter', serial: 'HLD-D3-0001' };
    handheld = { token: owner.token, shopId: owner.shopId, device: 'handheld', serial: 'HLD-V3-0001' };
    otherTill = { token: other.token, shopId: other.shopId, device: 'counter', serial: 'HLD-D3-0002' };
    const roles = (await call('get', '/roles', owner)).body.data;
    cashierId = (await call('post', '/employees', owner, { name: 'Kabir', pin: '4822', roleIds: [roles.find((r: any) => r.key === 'cashier').id] })).body.data.id;
    expect(cashierId).toBeTruthy();
  });
});

describe('parking a basket', () => {
  const id = randomUUID();
  it('is stored as it was put, and seen by both terminals of the shop', async () => {
    const res = await hold(counter, id);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id, name: 'Blue shirt', lines: 2, total: 2074, heldBy: cashierId, takenAt: null });
    expect(res.body.data.basket.cart.lines[1].open.name).toBe('Gift wrap');
    for (const who of [counter, handheld]) {
      expect(await waiting(who)).toEqual([expect.objectContaining({ id, name: 'Blue shirt', lines: 2, total: 2074, terminalCode: 'T1' })]);
    }
  });

  it('said twice, the first telling stands', async () => {
    const again = await hold(counter, id, basket('Another name'));
    expect(again.status).toBe(200);
    expect(again.body.data.name).toBe('Blue shirt');
    expect(await waiting(counter)).toHaveLength(1);
  });

  it('is no sale: no number, nothing in the list of sales', async () => {
    expect((await call('get', '/sales', owner)).body.data.items ?? (await call('get', '/sales', owner)).body.data).toHaveLength(0);
  });

  it('another shop neither sees it nor can take it', async () => {
    expect(await waiting(otherTill)).toEqual([]);
    expect((await take(otherTill, id)).body.error).toBe('HELD_SALE_NOT_FOUND');
    expect((await hold(otherTill, id)).body.error).toBe('NOT_FOUND');
  });

  it('needs a bound terminal, a name and at least one line', async () => {
    expect((await hold({ ...owner }, randomUUID())).body.error).toBe('TERMINAL_NOT_BOUND');
    expect((await hold(counter, randomUUID(), { ...basket(), name: ' ' })).body.error).toBe('VALIDATION');
    expect((await hold(counter, randomUUID(), { ...basket(), cart: { at: now(), lines: [] } })).body.error).toBe('VALIDATION');
    expect(await waiting(counter)).toHaveLength(1);
  });

  it('parked by someone the shop does not know: kept, with nobody named', async () => {
    const stray = randomUUID();
    const res = await hold(handheld, stray, { ...basket('Stray'), employeeId: randomUUID() });
    expect(res.body.data).toMatchObject({ name: 'Stray', heldBy: null });
    expect((await take(handheld, stray)).status).toBe(200);
  });

  it('the other terminal takes it and gets the basket; it no longer waits anywhere', async () => {
    const res = await take(handheld, id);
    expect(res.status).toBe(200);
    expect(res.body.data.basket.cart.lines).toHaveLength(2);
    expect(res.body.data.basket.cart.discount).toEqual({ type: 'percent', value: 5 });
    expect(res.body.data.takenBy).toBe(cashierId);
    expect(await waiting(counter)).toEqual([]);
    expect(await waiting(handheld)).toEqual([]);
  });

  it('the same terminal saying "take" again gets the same answer', async () => {
    const res = await take(handheld, id);
    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(id);
  });

  it('the terminal that parked it is told it is gone, and where', async () => {
    const res = await take(counter, id);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('HELD_SALE_TAKEN');
    expect(res.body.detail?.terminal ?? res.body.details?.terminal).toBe('T2');
  });

  it('taking what was never parked', async () => {
    expect((await take(counter, randomUUID())).body.error).toBe('HELD_SALE_NOT_FOUND');
  });

  it('two terminals take at the same instant: exactly one gets it', async () => {
    for (let round = 0; round < 5; round++) {
      const raced = randomUUID();
      await hold(counter, raced, basket(`Race ${round}`));
      const results = await Promise.all([take(counter, raced), take(handheld, raced)]);
      expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 409]);
      expect(results.find((r) => r.status === 409)!.body.error).toBe('HELD_SALE_TAKEN');
    }
    expect(await waiting(counter)).toEqual([]);
  });

  it('who parked and who took is in the audit log', async () => {
    const actions = (await db.query("select action from audit_log where shop_id = $1 and entity_id = $2 order by at", [owner.shopId, id])).rows.map((r) => r.action);
    expect(actions).toEqual(['sale.held', 'sale.held_taken']);
  });
});

describe('a label scale is described by two settings', () => {
  const set = (key: string, value: unknown, version = 0) => call('put', `/settings/${key}`, owner, { value, version });
  it('off by default; a prefix from 20 to 28; 5 or 6 item digits', async () => {
    const all = (await call('get', '/settings', owner)).body.data as { key: string; value: unknown }[];
    expect(all.find((s) => s.key === 'scale.weight_label_prefix')!.value).toBe('');
    expect(all.find((s) => s.key === 'scale.weight_label_item_digits')!.value).toBe(5);
    expect((await set('scale.weight_label_prefix', '29')).body.error).toBe('VALIDATION'); // 29 is the shop's own barcodes (chapter 3)
    expect((await set('scale.weight_label_prefix', '2')).body.error).toBe('VALIDATION');
    expect((await set('scale.weight_label_item_digits', 4)).body.error).toBe('VALIDATION');
    expect((await set('scale.weight_label_prefix', '21')).status).toBe(200);
    expect((await call('get', '/settings', counter)).body.data.find((s: any) => s.key === 'scale.weight_label_prefix').value).toBe('21');
  });
});

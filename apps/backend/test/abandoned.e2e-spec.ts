import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Aedes } from 'aedes';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:net';
import pg from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';

// Chapter 22: a sale that was being paid in parts and was cancelled after money had been taken.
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
let till: Caller, otherTill: Caller;
let may: string, mayNot: string, cardId: string;
const now = () => new Date().toISOString();
const report = (who: Caller, id: string, body: object) => call('put', `/sales/abandoned/${id}`, who, body);
const given = (employeeId: string, more: object = {}) => ({
  employeeId, offline: true, at: now(), reason: 'Customer changed her mind after the card went through', total: 151037,
  payments: [{ methodId: cardId, amount: 100000, approvalCode: 'A1B2C3', last4: '4821' }], ...more,
});
const logged = async (id: string) => (await db.query("select after from audit_log where shop_id = $1 and action = 'sale.payment_abandoned' and entity_id = $2", [owner.shopId, id])).rows;

describe('setup', () => {
  it('a shop with a card method, someone who may void and someone who may not', async () => {
    owner.token = (await call('post', '/auth/sign-up', {}, { name: 'Abandon Owner', email: 'abandon-owner@e2e.test', password: 'password-1' })).body.data.token;
    owner.shopId = (await call('post', '/shops', owner, { code: 'ABN1', name: 'Abandon Shop' })).body.data.id;
    other.token = (await call('post', '/auth/sign-up', {}, { name: 'Other', email: 'abandon-other@e2e.test', password: 'password-1' })).body.data.token;
    other.shopId = (await call('post', '/shops', other, { code: 'ABN2', name: 'Other Shop' })).body.data.id;
    await call('post', '/terminals', owner, { serial: 'ABN-D3-0001', name: 'Counter', deviceType: 'counter' });
    await call('post', '/terminals', other, { serial: 'ABN-D3-0002', name: 'Counter', deviceType: 'counter' });
    till = { token: owner.token, shopId: owner.shopId, device: 'counter', serial: 'ABN-D3-0001' };
    otherTill = { token: other.token, shopId: other.shopId, device: 'counter', serial: 'ABN-D3-0002' };
    cardId = (await call('post', '/payment-methods', owner, { name: 'Bank card', type: 'card_manual', feeRate: 180 })).body.data.id;
    const roles = (await call('get', '/roles', owner)).body.data as { id: string; key: string; permissions: string[] }[];
    const withVoid = roles.find((r) => r.permissions.includes('POS_VOID'))!;
    const without = roles.find((r) => !r.permissions.includes('POS_VOID'))!;
    may = (await call('post', '/employees', owner, { name: 'Mina', pin: '4911', roleIds: [withVoid.id] })).body.data.id;
    mayNot = (await call('post', '/employees', owner, { name: 'Farid', pin: '4922', roleIds: [without.id] })).body.data.id;
    expect(cardId && may && mayNot).toBeTruthy();
  });
});

describe('a payment that was started and given up', () => {
  const id = randomUUID();
  it('is written once, with what was taken, why, and by whom', async () => {
    const res = await report(till, id, given(may));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id, total: 151037, taken: 100000, problems: [] });
    const rows = await logged(id);
    expect(rows).toHaveLength(1);
    expect(rows[0].after.payments[0]).toMatchObject({ methodId: cardId, amount: 100000, approvalCode: 'A1B2C3', last4: '4821' });
  });

  it('said twice: still one record, and the first one', async () => {
    const res = await report(till, id, given(may, { reason: 'Another story' }));
    expect(res.status).toBe(200);
    expect(res.body.data.reason).toBe('Customer changed her mind after the card went through');
    expect(await logged(id)).toHaveLength(1);
  });

  it('by someone who may not void: recorded with the problem, or clean with a manager\'s go-ahead', async () => {
    const alone = await report(till, randomUUID(), given(mayNot));
    expect(alone.body.data.problems).toEqual(['approval_missing']);
    const allowed = await report(till, randomUUID(), given(mayNot, { approvals: [{ permission: 'VOID', approvedBy: may }] }));
    expect(allowed.body.data.problems).toEqual([]);
    const badly = await report(till, randomUUID(), given(mayNot, { approvals: [{ permission: 'VOID', approvedBy: mayNot }] }));
    expect(badly.body.data.problems).toEqual(['approval_missing']);
  });

  it('needs a reason, at least one payment and a bound terminal', async () => {
    expect((await report(till, randomUUID(), given(may, { reason: ' ' }))).body.error).toBe('VALIDATION');
    expect((await report(till, randomUUID(), given(may, { payments: [] }))).body.error).toBe('VALIDATION');
    expect((await report({ ...owner }, randomUUID(), given(may))).body.error).toBe('TERMINAL_NOT_BOUND');
  });

  it('is no sale and no void: neither list has it, and another shop cannot read it back', async () => {
    const sales = (await call('get', '/sales', owner)).body.data;
    expect(sales.items ?? sales).toHaveLength(0);
    expect((await call('get', '/voids', owner)).body.data).toHaveLength(0);
    const elsewhere = await report(otherTill, id, given(may));
    expect(elsewhere.body.data.reason).toBe('Customer changed her mind after the card went through'); // its own record, in its own shop
    expect(await logged(id)).toHaveLength(1);
  });
});

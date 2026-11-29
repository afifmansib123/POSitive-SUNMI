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

let app: INestApplication;
let broker: Server;
let db: pg.Pool;
const pushed: any[] = [];

// Small helper: call the API as a given caller.
type Caller = { token?: string; shopId?: string; device?: 'counter' | 'handheld' | 'web'; serial?: string; employeeToken?: string; pinAuth?: string; key?: string };
function call(method: 'get' | 'post' | 'patch' | 'put' | 'delete', path: string, who: Caller = {}, body?: unknown) {
  const r = request(app.getHttpServer())[method](`/v1${path}`);
  if (who.token) r.set('Authorization', `Bearer ${who.token}`);
  if (who.shopId) r.set('X-Shop-Id', who.shopId);
  if (who.device) r.set('X-Device-Type', who.device);
  if (who.serial) r.set('X-Terminal-Serial', who.serial);
  if (who.employeeToken) r.set('X-Employee-Token', who.employeeToken);
  if (who.pinAuth) r.set('X-Pin-Authorisation', who.pinAuth);
  if (method === 'post') r.set('Idempotency-Key', who.key ?? randomUUID());
  return body === undefined ? r : r.send(body as object);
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

// Shared state, filled as the story goes on.
const owner: Caller = { device: 'web' };
const stranger: Caller = { device: 'web' };
let shop: any;
let roles: any[];
let manager: any;
let cashier: any;
const counter = () => ({ token: owner.token, shopId: shop.id, device: 'counter' as const, serial: 'E2E-D3-0001' });

describe('sign-in', () => {
  it('signs up and signs in', async () => {
    const up = await call('post', '/auth/sign-up', {}, { name: 'Owner', email: 'Owner@E2E.test', password: 'password-1' });
    expect(up.status).toBe(201);
    const inn = await call('post', '/auth/sign-in', {}, { login: 'owner@e2e.test', password: 'password-1' });
    expect(inn.body.data.shops).toEqual([]);
    owner.token = inn.body.data.token;
    const s = await call('post', '/auth/sign-up', {}, { name: 'Stranger', phone: '01712345678', password: 'password-2' });
    stranger.token = s.body.data.token;
  });
  it('refuses a registered e-mail, a wrong password and an unknown login with the right codes', async () => {
    expect((await call('post', '/auth/sign-up', {}, { name: 'X', email: 'owner@e2e.test', password: 'password-9' })).body.error).toBe('ACCOUNT_TAKEN');
    expect((await call('post', '/auth/sign-in', {}, { login: 'owner@e2e.test', password: 'nope-nope' })).body.error).toBe('BAD_CREDENTIALS');
    expect((await call('post', '/auth/sign-in', {}, { login: 'nobody@e2e.test', password: 'password-1' })).body.error).toBe('BAD_CREDENTIALS');
  });
  it('refuses a request with no token or a broken token', async () => {
    expect((await call('get', '/auth/me')).body.error).toBe('UNAUTHENTICATED');
    expect((await call('get', '/auth/me', { token: 'abc' })).body.error).toBe('UNAUTHENTICATED');
  });
  it('answers validation errors in Bangla when asked', async () => {
    const r = await call('post', '/auth/sign-up', {}, { name: 'X', password: 'short' }).set('Accept-Language', 'bn');
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/[ঀ-৿]/);
  });
});

describe('shops and duplicate protection', () => {
  it('creates a shop once, even when the request is sent twice', async () => {
    const key = randomUUID();
    const body = { code: 'E2E1', name: 'E2E Shop', bin: '1234567890123' };
    const [a, b] = await Promise.all([call('post', '/shops', { ...owner, key }, body), call('post', '/shops', { ...owner, key }, body)]);
    const ok = [a, b].filter((r) => r.status === 201);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    // The loser of the race either got the stored answer or "in progress"; a later repeat always gets the stored answer.
    const again = await call('post', '/shops', { ...owner, key }, body);
    expect(again.body.data.id).toBe(ok[0]!.body.data.id);
    shop = again.body.data;
    const { rows } = await db.query("select count(*)::int as n from shops where code = 'E2E1'");
    expect(rows[0].n).toBe(1);
    expect((await call('post', '/shops', { ...owner, key }, { code: 'E2E2', name: 'Other' })).body.error).toBe('IDEMPOTENCY_KEY_REUSED');
  });
  it('needs an Idempotency-Key and a free shop code', async () => {
    const noKey = await request(app.getHttpServer()).post('/v1/shops').set('Authorization', `Bearer ${owner.token}`).send({ code: 'E2E3', name: 'N' });
    expect(noKey.body.error).toBe('VALIDATION');
    expect((await call('post', '/shops', owner, { code: 'E2E1', name: 'Dup' })).body.error).toBe('SHOP_CODE_TAKEN');
    // A failed request frees its key: the same key works after the body is corrected... with a new key per body.
  });
  it('starts the shop with four roles and lists it for the owner only', async () => {
    owner.shopId = shop.id;
    roles = (await call('get', '/roles', owner)).body.data;
    expect(roles.map((r: any) => r.key).sort()).toEqual(['cashier', 'floor_staff', 'shop_manager', 'stock_keeper']);
    expect((await call('get', '/auth/me', owner)).body.data.shops[0]).toMatchObject({ code: 'E2E1', isOwner: true });
    expect((await call('get', '/shops/current', { ...stranger, shopId: shop.id })).body.error).toBe('NO_SHOP_ACCESS');
  });
  it('rejects an edit made on an old version', async () => {
    const first = await call('patch', '/shops/current', owner, { version: 1, name: 'E2E Shop A' });
    expect(first.body.data.version).toBe(2);
    expect((await call('patch', '/shops/current', owner, { version: 1, name: 'E2E Shop B' })).body.error).toBe('VERSION_CONFLICT');
    expect((await call('get', '/shops/current', owner)).body.data.name).toBe('E2E Shop A');
  });
});

describe('terminals', () => {
  it('binds devices and gives each its own code, also when two are bound at once', async () => {
    const [a, b] = await Promise.all([
      call('post', '/terminals', owner, { serial: 'E2E-D3-0001', name: 'Counter 1', deviceType: 'counter' }),
      call('post', '/terminals', owner, { serial: 'E2E-V3-0001', name: 'Handheld 1', deviceType: 'handheld' }),
    ]);
    expect([a.body.data.code, b.body.data.code].sort()).toEqual(['T1', 'T2']);
    expect((await call('post', '/terminals', owner, { serial: 'E2E-D3-0001', name: 'Again', deviceType: 'counter' })).body.error).toBe('SERIAL_TAKEN');
  });
  it('tells a signed-in device which shop it belongs to', async () => {
    expect((await call('get', '/terminals/by-serial/E2E-D3-0001', { token: owner.token })).body.data.shop.code).toBe('E2E1');
    expect((await call('get', '/terminals/by-serial/UNKNOWN', { token: owner.token })).body.error).toBe('TERMINAL_NOT_BOUND');
    expect((await call('get', '/terminals/by-serial/E2E-D3-0001', { token: stranger.token })).body.error).toBe('TERMINAL_NOT_BOUND');
  });
});

describe('employees', () => {
  const role = (key: string) => roles.find((r: any) => r.key === key).id;
  it('numbers staff from 00001, also when two are created at once', async () => {
    manager = (await call('post', '/employees', owner, { name: 'Manager', pin: '1111', roleIds: [role('shop_manager')] })).body.data;
    expect(manager.staffNo).toBe('00001');
    expect(manager.pinHmac).toBeUndefined();
    const [a, b] = await Promise.all([
      call('post', '/employees', owner, { name: 'Cashier', pin: '2222', roleIds: [role('cashier')] }),
      call('post', '/employees', owner, { name: 'Temp', pin: '4444', roleIds: [role('cashier')] }),
    ]);
    expect([a.body.data.staffNo, b.body.data.staffNo].sort()).toEqual(['00002', '00003']);
    cashier = a.body.data;
  });
  it('keeps PINs unique in the shop', async () => {
    expect((await call('post', '/employees', owner, { name: 'Dup', pin: '1111', roleIds: [role('cashier')] })).body.error).toBe('PIN_TAKEN');
    expect((await call('patch', `/employees/${cashier.id}`, owner, { version: cashier.version, pin: '1111' })).body.error).toBe('PIN_TAKEN');
    expect((await call('post', '/employees', owner, { name: 'Bad', pin: '12', roleIds: [role('cashier')] })).body.error).toBe('VALIDATION');
  });
  it('protects the manager and only deletes disabled staff', async () => {
    expect((await call('patch', `/employees/${manager.id}`, owner, { version: 1, status: 'disabled' })).body.error).toBe('MANAGER_PROTECTED');
    expect((await call('delete', `/employees/${manager.id}`, owner)).body.error).toBe('MANAGER_PROTECTED');
    const list = (await call('get', '/employees', owner)).body.data;
    const temp = list.find((e: any) => e.name === 'Temp');
    expect((await call('delete', `/employees/${temp.id}`, owner)).body.error).toBe('EMPLOYEE_NOT_DISABLED');
    await call('patch', `/employees/${temp.id}`, owner, { version: temp.version, status: 'disabled' });
    expect((await call('delete', `/employees/${temp.id}`, owner)).body.data.deleted).toBe(true);
  });
  it('gives an employee with a login access to the shop, with their role only', async () => {
    const r = await call('post', '/employees', owner, { name: 'Stock', pin: '5555', roleIds: [role('stock_keeper')], login: { email: 'stock@e2e.test', password: 'password-3' } });
    expect(r.status).toBe(201);
    const s = (await call('post', '/auth/sign-in', {}, { login: 'stock@e2e.test', password: 'password-3' })).body.data;
    const stock: Caller = { token: s.token, shopId: shop.id, device: 'web' };
    expect((await call('get', '/shops/current', stock)).status).toBe(200);
    expect((await call('get', '/employees', stock)).body.error).toBe('NO_PERMISSION');
  });
});

describe('PIN', () => {
  it('identifies the employee and returns what they may do', async () => {
    const r = await call('post', '/pin/check', counter(), { pin: '2222' });
    expect(r.body.data.employee.staffNo).toBe(cashier.staffNo);
    expect(r.body.data.permissions).toContain('POS_SELL');
    expect(r.body.data.discountLimits).toEqual({ itemPercent: 10, itemAmount: 10000, orderPercent: 5, orderAmount: 20000 });
    cashier.token = r.body.data.employeeToken;
    const m = await call('post', '/pin/check', counter(), { pin: '1111' });
    expect(m.body.data.discountLimits.itemPercent).toBeNull();
  });
  it('needs a bound terminal', async () => {
    expect((await call('post', '/pin/check', { ...counter(), serial: undefined }, { pin: '2222' })).body.error).toBe('TERMINAL_NOT_BOUND');
    expect((await call('post', '/pin/check', { ...counter(), serial: 'NOPE' }, { pin: '2222' })).body.error).toBe('TERMINAL_NOT_BOUND');
  });
  it('refuses a disabled employee', async () => {
    const list = (await call('get', '/employees', owner)).body.data;
    const stock = list.find((e: any) => e.name === 'Stock');
    await call('patch', `/employees/${stock.id}`, owner, { version: stock.version, status: 'disabled' });
    expect((await call('post', '/pin/check', counter(), { pin: '5555' })).body.error).toBe('EMPLOYEE_DISABLED');
  });
  it('locks the terminal after five wrong PINs, then opens again', async () => {
    for (let i = 1; i <= 4; i++) {
      const r = await call('post', '/pin/check', counter(), { pin: '9999' });
      expect(r.body.error).toBe('PIN_WRONG');
      expect(r.body.details.triesLeft).toBe(5 - i);
    }
    expect((await call('post', '/pin/check', counter(), { pin: '9999' })).body.error).toBe('PIN_LOCKED');
    expect((await call('post', '/pin/check', counter(), { pin: '2222' })).body.error).toBe('PIN_LOCKED');
    // The other terminal is not locked.
    expect((await call('post', '/pin/check', { ...counter(), device: 'handheld', serial: 'E2E-V3-0001' }, { pin: '2222' })).status).toBe(201);
    await db.query("update terminals set pin_locked_until = now() - interval '1 second'");
    expect((await call('post', '/pin/check', counter(), { pin: '2222' })).status).toBe(201);
  });
});

describe('permissions and PIN authorisation', () => {
  const asCashier = () => ({ ...counter(), employeeToken: cashier.token });
  const change = (who: Caller, version: number) => call('put', '/settings/selling.auto_print_receipt', who, { value: false, version });

  it('blocks the cashier on the POS even though the terminal is signed in as the owner', async () => {
    const r = await change(asCashier(), 0);
    expect(r.body.error).toBe('NO_PERMISSION');
    expect(r.body.details.permission).toBe('POS_SETTINGS_EDIT');
    expect((await change(counter(), 0)).body.error).toBe('NO_PERMISSION'); // nobody typed a PIN
  });
  it('lets a manager authorise one action, once', async () => {
    expect((await call('post', '/pin/authorise', asCashier(), { pin: '2222', permission: 'SETTINGS_EDIT' })).body.error).toBe('NO_PERMISSION');
    expect((await call('post', '/pin/authorise', asCashier(), { pin: '0000', permission: 'SETTINGS_EDIT' })).body.error).toBe('PIN_WRONG');
    const auth = (await call('post', '/pin/authorise', asCashier(), { pin: '1111', permission: 'SETTINGS_EDIT' })).body.data;
    expect(auth.authorisedBy.staffNo).toBe('00001');
    const ok = await change({ ...asCashier(), pinAuth: auth.authorisationId }, 0);
    expect(ok.body.data).toMatchObject({ value: false, version: 1 });
    expect((await change({ ...asCashier(), pinAuth: auth.authorisationId }, 1)).body.error).toBe('PIN_AUTH_INVALID');
    expect((await change({ ...asCashier(), pinAuth: 'not-an-id' }, 1)).body.error).toBe('PIN_AUTH_INVALID');
  });
  it('never lets one authorisation be used twice at the same moment', async () => {
    const auth = (await call('post', '/pin/authorise', asCashier(), { pin: '1111', permission: 'SETTINGS_EDIT' })).body.data;
    const who = { ...asCashier(), pinAuth: auth.authorisationId };
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => call('put', '/settings/receipt.language', who, { value: 'bn', version: 0 })));
    expect(results.filter((r) => r.status === 200).length).toBe(1);
  });
  it('refuses an authorisation for a different permission or an expired one', async () => {
    const other = (await call('post', '/pin/authorise', asCashier(), { pin: '1111', permission: 'REFUND' })).body.data;
    expect((await change({ ...asCashier(), pinAuth: other.authorisationId }, 1)).body.error).toBe('PIN_AUTH_INVALID');
    const late = (await call('post', '/pin/authorise', asCashier(), { pin: '1111', permission: 'SETTINGS_EDIT' })).body.data;
    await db.query("update pin_authorisations set expires_at = now() - interval '1 second' where id = $1", [late.authorisationId]);
    expect((await change({ ...asCashier(), pinAuth: late.authorisationId }, 1)).body.error).toBe('PIN_AUTH_INVALID');
  });
});

describe('settings and push', () => {
  it('returns defaults, saves changes with a version check, and validates values', async () => {
    const all = (await call('get', '/settings', owner)).body.data;
    expect(all.find((s: any) => s.key === 'tax.regime')).toEqual({ key: 'tax.regime', value: 'standard', version: 0 });
    const set = (v: unknown, version: number, key = 'tax.regime') => call('put', `/settings/${key}`, owner, { value: v, version });
    expect((await set('trading_stage', 0)).body.data.version).toBe(1);
    expect((await set('standard', 0)).body.error).toBe('VERSION_CONFLICT');
    expect((await set('standard', 1)).body.data.version).toBe(2);
    expect((await set('flat', 2)).body.error).toBe('VALIDATION');
    expect((await set(true, 0, 'no.such.key')).body.error).toBe('SETTING_UNKNOWN');
  });
  it('pushes the change to the devices of the shop', async () => {
    await new Promise((r) => setTimeout(r, 300));
    const msg = pushed.find((m) => m.action === 'settings.changed' && m.payload.key === 'tax.regime');
    expect(msg.topic).toBe(`shop/${shop.id}`);
    expect(pushed.some((m) => m.action === 'employees.changed')).toBe(true);
  });
});

describe('roles and audit trail', () => {
  it('creates, edits and deletes a custom role, but not a built-in or used one', async () => {
    const dto = { name: 'Supervisor', permissions: ['POS_REFUND', 'POS_VOID'], itemDiscountPercent: 20, itemDiscountAmount: null, orderDiscountPercent: 10, orderDiscountAmount: null };
    const role = (await call('post', '/roles', owner, dto)).body.data;
    expect((await call('post', '/roles', owner, { ...dto, permissions: ['POS_FLY'] })).body.error).toBe('VALIDATION');
    expect((await call('patch', `/roles/${role.id}`, owner, { version: 1, permissions: ['POS_REFUND'] })).body.data.version).toBe(2);
    expect((await call('patch', `/roles/${role.id}`, owner, { version: 1, name: 'Old' })).body.error).toBe('VERSION_CONFLICT');
    await call('patch', `/employees/${cashier.id}`, owner, { version: cashier.version, roleIds: [role.id] });
    expect((await call('delete', `/roles/${role.id}`, owner)).body.error).toBe('ROLE_IN_USE');
    expect((await call('delete', `/roles/${roles[0].id}`, owner)).body.error).toBe('ROLE_SYSTEM');
    // The cashier's rights changed with the role, without a new PIN check.
    const r = await call('post', '/pin/check', counter(), { pin: '2222' });
    expect(r.body.data.permissions).toEqual(['POS_REFUND']);
  });
  it('records who did what, without ever storing a PIN', async () => {
    const log = (await call('get', '/audit?limit=200', owner)).body.data;
    const actions = log.map((l: any) => l.action);
    for (const a of ['shop.create', 'shop.update', 'terminal.bind', 'employee.create', 'employee.update', 'employee.delete', 'pin.authorise', 'pin.locked', 'setting.set', 'role.create', 'role.update'])
      expect(actions).toContain(a);
    expect(JSON.stringify(log)).not.toMatch(/pinHmac|pin_hmac|"pin":/);
  });
});

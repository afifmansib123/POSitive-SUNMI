import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Aedes } from 'aedes';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:net';
import pg from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';

// Chapter 25: what the pages for staff and for the shop's own details needed from the backend
// and did not find there. An employee's login: shown, given later, its password set again; an
// employee who was disabled or deleted shut out of the back office; an employee whose name is
// on records kept; details of a shop taken away again.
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
let shop: any;
let role: (key: string) => string;
const staff = async (who: Caller = owner) => (await call('get', '/employees', who)).body.data as any[];
const one = async (name: string) => (await staff()).find((e) => e.name === name);
const signIn = async (login: string, password: string) => (await call('post', '/auth/sign-in', {}, { login, password })).body;
const hire = async (name: string, pin: string, roleKey: string, login?: object) => {
  const r = await call('post', '/employees', owner, { name, pin, roleIds: [role(roleKey)], ...(login ? { login } : {}) });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.data;
};

describe('setup', () => {
  it('a shop with a manager, and another shop', async () => {
    owner.token = (await call('post', '/auth/sign-up', {}, { name: 'Setup Owner', email: 'setup-owner@e2e.test', password: 'password-1' })).body.data.token;
    shop = (await call('post', '/shops', owner, { code: 'SET1', name: 'Setup Shop', nameBn: 'সেটআপ শপ', address: '12 Lake Road', phone: '01711000000', bin: '0012345678901' })).body.data;
    owner.shopId = shop.id;
    other.token = (await call('post', '/auth/sign-up', {}, { name: 'Other', email: 'setup-other@e2e.test', password: 'password-1' })).body.data.token;
    other.shopId = (await call('post', '/shops', other, { code: 'SET2', name: 'Other Shop' })).body.data.id;
    const roles = (await call('get', '/roles', owner)).body.data;
    role = (key) => roles.find((r: any) => r.key === key).id;
    await hire('Manager', '1111', 'shop_manager');
  });
});

describe("an employee's login", () => {
  it('is shown with the employee: the phone or e-mail, never a password or its hash', async () => {
    const made = await hire('Keeper', '2222', 'stock_keeper', { email: 'Setup-Keeper@e2e.test', password: 'password-2' });
    expect(made.login).toEqual({ phone: null, email: 'setup-keeper@e2e.test' });
    await hire('Floor', '3333', 'floor_staff', { phone: '01811000001', password: 'password-3' });
    const list = await staff();
    expect(list.map((e) => [e.name, e.login])).toEqual([
      ['Manager', null],
      ['Keeper', { phone: null, email: 'setup-keeper@e2e.test' }],
      ['Floor', { phone: '01811000001', email: null }],
    ]);
    expect(JSON.stringify(list)).not.toMatch(/password|pinHmac|pinSalt|pinVerifier/i);
  });

  it('can be given later to an employee who has none, once', async () => {
    const manager = await one('Manager');
    const r = await call('patch', `/employees/${manager.id}`, owner, { version: manager.version, login: { email: 'setup-manager@e2e.test', password: 'password-4' } });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ version: manager.version + 1, login: { phone: null, email: 'setup-manager@e2e.test' } });
    const session = await signIn('setup-manager@e2e.test', 'password-4');
    expect(session.data.shops).toEqual([expect.objectContaining({ id: shop.id, isOwner: false })]);
    const asManager: Caller = { token: session.data.token, shopId: shop.id, device: 'web' };
    expect((await call('get', '/auth/access', asManager)).body.data).toMatchObject({ employee: { name: 'Manager' }, isOwner: false });
    // the manager's role lets them read the staff
    expect((await call('get', '/employees', asManager)).status).toBe(200);

    const again = await one('Manager');
    expect((await call('patch', `/employees/${again.id}`, owner, { version: again.version, login: { email: 'setup-manager-2@e2e.test', password: 'password-4' } })).body.error).toBe('EMPLOYEE_HAS_LOGIN');
    expect((await one('Manager')).version).toBe(again.version);
    expect((await signIn('setup-manager-2@e2e.test', 'password-4')).error).toBe('BAD_CREDENTIALS');
  });

  it('is refused when the phone or e-mail is someone else\'s, and nothing about the employee changes', async () => {
    const cashier = await hire('Cashier', '4444', 'cashier');
    for (const login of [{ email: 'setup-keeper@e2e.test', password: 'password-5' }, { phone: '01811000001', password: 'password-5' }, { email: 'setup-owner@e2e.test', password: 'password-5' }]) {
      const r = await call('patch', `/employees/${cashier.id}`, owner, { version: cashier.version, name: 'Renamed', login });
      expect(r.body.error).toBe('ACCOUNT_TAKEN');
    }
    expect(await one('Cashier')).toMatchObject({ version: cashier.version, login: null });
    // a login needs a phone or an e-mail, and a password of eight characters
    expect((await call('patch', `/employees/${cashier.id}`, owner, { version: cashier.version, login: { password: 'password-5' } })).body.error).toBe('VALIDATION');
    expect((await call('patch', `/employees/${cashier.id}`, owner, { version: cashier.version, login: { email: 'c@e2e.test', password: 'short' } })).body.error).toBe('VALIDATION');
    expect((await call('patch', `/employees/${cashier.id}`, owner, { version: cashier.version, login: { phone: '12345', password: 'password-5' } })).body.error).toBe('VALIDATION');
  });

  it('has its password set again by whoever may edit staff; the old one stops working', async () => {
    const keeper = await one('Keeper');
    const r = await call('patch', `/employees/${keeper.id}`, owner, { version: keeper.version, password: 'password-new' });
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.body)).not.toMatch(/password/i);
    expect((await signIn('setup-keeper@e2e.test', 'password-2')).error).toBe('BAD_CREDENTIALS');
    expect((await signIn('setup-keeper@e2e.test', 'password-new')).ok).toBe(true);
    // on an old version nothing is set
    expect((await call('patch', `/employees/${keeper.id}`, owner, { version: keeper.version, password: 'password-other' })).body.error).toBe('VERSION_CONFLICT');
    expect((await signIn('setup-keeper@e2e.test', 'password-new')).ok).toBe(true);
    expect((await signIn('setup-keeper@e2e.test', 'password-other')).error).toBe('BAD_CREDENTIALS');
  });

  it('a password for an employee without a login is refused; so is anything from another shop or without the right', async () => {
    const cashier = await one('Cashier');
    expect((await call('patch', `/employees/${cashier.id}`, owner, { version: cashier.version, password: 'password-6' })).body.error).toBe('EMPLOYEE_NO_LOGIN');
    const keeper = await one('Keeper');
    expect((await call('patch', `/employees/${keeper.id}`, other, { version: keeper.version, password: 'password-7' })).body.error).toBe('NOT_FOUND');
    const session = (await signIn('setup-keeper@e2e.test', 'password-new')).data;
    const asKeeper: Caller = { token: session.token, shopId: shop.id, device: 'web' };
    expect((await call('patch', `/employees/${keeper.id}`, asKeeper, { version: keeper.version, password: 'password-8' })).body.error).toBe('NO_PERMISSION');
    expect((await signIn('setup-keeper@e2e.test', 'password-new')).ok).toBe(true);
  });

  it('the audit trail says that a login was given and a password changed, never the password', async () => {
    const log = (await call('get', '/audit?limit=200', owner)).body.data as any[];
    const updates = log.filter((l) => l.action === 'employee.update').map((l) => l.after);
    expect(updates.some((a) => a.loginGiven === true)).toBe(true);
    expect(updates.some((a) => a.passwordChanged === true)).toBe(true);
    expect(JSON.stringify(log)).not.toMatch(/password-|passwordHash|password_hash/);
  });
});

describe('an employee who is disabled or gone', () => {
  let asFloor: Caller;
  // everything the back office asks before it draws a page, and a list
  const reads = ['/auth/access', '/settings', '/products', '/stock', '/shops/current', '/roles'];

  it('while enabled, reads the shop with the session they have', async () => {
    const session = (await signIn('01811000001', 'password-3')).data;
    asFloor = { token: session.token, shopId: shop.id, device: 'web' };
    for (const path of reads) expect((await call('get', path, asFloor)).status, path).toBe(200);
  });

  it('disabled: the session they still hold opens nothing in this shop, and signing in again offers no shop', async () => {
    const floor = await one('Floor');
    await call('patch', `/employees/${floor.id}`, owner, { version: floor.version, status: 'disabled' });
    for (const path of reads) expect((await call('get', path, asFloor)).body.error, path).toBe('NO_SHOP_ACCESS');
    const session = await signIn('01811000001', 'password-3');
    expect(session.ok).toBe(true);
    expect(session.data.shops).toEqual([]);
    // asked without naming a shop, as the shop picker asks
    expect((await call('get', '/auth/me', { token: asFloor.token, device: 'web' })).body.data.shops).toEqual([]);
  });

  it('enabled again: back in', async () => {
    const floor = await one('Floor');
    await call('patch', `/employees/${floor.id}`, owner, { version: floor.version, status: 'enabled' });
    for (const path of reads) expect((await call('get', path, asFloor)).status, path).toBe(200);
    expect((await signIn('01811000001', 'password-3')).data.shops).toHaveLength(1);
  });

  it('deleted: shut out for good, and the phone is not free for another employee', async () => {
    const floor = await one('Floor');
    await call('patch', `/employees/${floor.id}`, owner, { version: floor.version, status: 'disabled' });
    expect((await call('delete', `/employees/${floor.id}`, owner)).body.data).toEqual({ deleted: true });
    for (const path of reads) expect((await call('get', path, asFloor)).body.error, path).toBe('NO_SHOP_ACCESS');
    expect((await signIn('01811000001', 'password-3')).data.shops).toEqual([]);
    const { rows } = await db.query('select count(*)::int as n from account_shops where shop_id = $1 and is_owner = false', [shop.id]);
    expect(rows[0].n).toBe(2); // the manager and the keeper
    const cashier = await one('Cashier');
    expect((await call('patch', `/employees/${cashier.id}`, owner, { version: cashier.version, login: { phone: '01811000001', password: 'password-9' } })).body.error).toBe('ACCOUNT_TAKEN');
  });

  it('the owner, and a terminal signed in as the owner, are not touched by any of this', async () => {
    for (const path of reads) expect((await call('get', path, owner)).status, path).toBe(200);
    await call('post', '/terminals', owner, { serial: 'SET-D3-0001', name: 'Counter', deviceType: 'counter' });
    const till: Caller = { token: owner.token, shopId: shop.id, device: 'counter', serial: 'SET-D3-0001' };
    expect((await call('post', '/pin/check', till, { pin: '4444' })).body.data.employee.name).toBe('Cashier');
  });

  it('whose name is on a record cannot be deleted: disabled, they stay', async () => {
    const till: Caller = { token: owner.token, shopId: shop.id, device: 'counter', serial: 'SET-D3-0001' };
    const cashier = await one('Cashier');
    const token = (await call('post', '/pin/check', till, { pin: '4444' })).body.data.employeeToken;
    const shift = await call('put', `/shifts/${randomUUID()}`, { ...till, employeeToken: token }, { employeeId: cashier.id, openedAt: new Date().toISOString(), openingFloat: 0 });
    expect(shift.status, JSON.stringify(shift.body)).toBe(200);
    await call('patch', `/employees/${cashier.id}`, owner, { version: cashier.version, status: 'disabled' });
    const r = await call('delete', `/employees/${cashier.id}`, owner);
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('EMPLOYEE_HAS_RECORDS');
    expect(await one('Cashier')).toMatchObject({ status: 'disabled' });
    expect((await call('post', '/pin/check', till, { pin: '4444' })).body.error).toBe('EMPLOYEE_DISABLED');
  });
});

describe("a shop's details", () => {
  const current = async () => (await call('get', '/shops/current', owner)).body.data;

  it('a detail can be taken away again; an empty text is not a detail', async () => {
    const before = await current();
    expect(before).toMatchObject({ nameBn: 'সেটআপ শপ', address: '12 Lake Road', phone: '01711000000', bin: '0012345678901' });
    const r = await call('patch', '/shops/current', owner, { version: before.version, nameBn: null, address: null, phone: null, bin: null });
    expect(r.status).toBe(200);
    expect(await current()).toMatchObject({ name: 'Setup Shop', code: 'SET1', nameBn: null, address: null, phone: null, bin: null, version: before.version + 1 });
    for (const patch of [{ bin: '' }, { bin: '123' }, { address: '' }, { name: '' }, { phone: '0'.repeat(21) }]) {
      expect((await call('patch', '/shops/current', owner, { version: before.version + 1, ...patch })).body.error, JSON.stringify(patch)).toBe('VALIDATION');
    }
  });

  it('a detail that is not sent stays; the code never changes', async () => {
    const before = await current();
    await call('patch', '/shops/current', owner, { version: before.version, bin: '0098765432109', address: 'House 4, Road 9' });
    const mid = await current();
    const r = await call('patch', '/shops/current', owner, { version: mid.version, name: 'Setup Shop Ltd', code: 'HACK' });
    expect(r.status).toBe(200);
    expect(await current()).toMatchObject({ code: 'SET1', name: 'Setup Shop Ltd', bin: '0098765432109', address: 'House 4, Road 9' });
  });

  it('only someone with the right edits them', async () => {
    const session = (await signIn('setup-keeper@e2e.test', 'password-new')).data;
    const asKeeper: Caller = { token: session.token, shopId: shop.id, device: 'web' };
    const before = await current();
    expect((await call('patch', '/shops/current', asKeeper, { version: before.version, name: 'Mine now' })).body.error).toBe('NO_PERMISSION');
    expect((await current()).name).toBe('Setup Shop Ltd');
  });
});

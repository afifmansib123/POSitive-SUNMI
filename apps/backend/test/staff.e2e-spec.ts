import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Aedes } from 'aedes';
import { pbkdf2Sync, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:net';
import pg from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';

// Chapter 17: what a terminal must hold to let its staff sign in with no connection, and a
// manager's go-ahead for the drawer and for closing a shift.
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
type Employee = { id: string; version: number; token: string };
let manager: Employee, cashier: Employee, floor: Employee;
let shiftId: string;
const now = () => new Date().toISOString();
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
// What a terminal does with a typed PIN: the same slow hash, compared with what it was sent.
const proves = (pin: string, p: { salt: string; verifier: string; iterations: number }) =>
  pbkdf2Sync(pin, Buffer.from(p.salt, 'hex'), p.iterations, 32, 'sha256').toString('hex') === p.verifier;
const lastProblems = async (action: string) =>
  (await db.query("select after from audit_log where shop_id = $1 and action = $2 order by at desc limit 1", [owner.shopId, action])).rows[0]?.after.problems as string[];

describe('setup', () => {
  it('a shop with a counter and three employees; a second shop', async () => {
    owner.token = (await call('post', '/auth/sign-up', {}, { name: 'Staff Owner', email: 'staff-owner@e2e.test', password: 'password-1' })).body.data.token;
    owner.shopId = (await call('post', '/shops', owner, { code: 'STF1', name: 'Staff Shop' })).body.data.id;
    other.token = (await call('post', '/auth/sign-up', {}, { name: 'Other', email: 'staff-other@e2e.test', password: 'password-1' })).body.data.token;
    other.shopId = (await call('post', '/shops', other, { code: 'STF2', name: 'Other Shop' })).body.data.id;
    await call('post', '/terminals', owner, { serial: 'STF-D3-0001', name: 'Counter', deviceType: 'counter' });
    await call('post', '/terminals', other, { serial: 'STF-D3-0002', name: 'Counter', deviceType: 'counter' });
    till = { token: owner.token, shopId: owner.shopId, device: 'counter', serial: 'STF-D3-0001' };
    otherTill = { token: other.token, shopId: other.shopId, device: 'counter', serial: 'STF-D3-0002' };

    const roles = (await call('get', '/roles', owner)).body.data;
    const hire = async (name: string, pin: string, role: string): Promise<Employee> => {
      const e = (await call('post', '/employees', owner, { name, pin, roleIds: [roles.find((r: any) => r.key === role).id] })).body.data;
      return { id: e.id, version: e.version, token: (await call('post', '/pin/check', till, { pin })).body.data.employeeToken };
    };
    manager = await hire('Mina', '4711', 'shop_manager');
    cashier = await hire('Kabir', '4722', 'cashier');
    floor = await hire('Farid', '4733', 'floor_staff');
    expect(manager.token && cashier.token && floor.token).toBeTruthy();
  });
});

describe('GET /pin/staff, what a terminal holds about its staff', () => {
  it('needs a terminal: a browser gets nothing', async () => {
    const r = await call('get', '/pin/staff', owner);
    expect(r.body.error).toBe('TERMINAL_NOT_BOUND');
    expect((await call('get', '/pin/staff', {})).body.ok).toBe(false);
  });

  it('lists everyone with what they may do, before anyone has typed a PIN', async () => {
    const staff = (await call('get', '/pin/staff', till)).body.data as any[];
    const kabir = staff.find((e) => e.id === cashier.id);
    expect(kabir).toMatchObject({ name: 'Kabir', status: 'enabled', discountLimits: { itemPercent: 10, itemAmount: 10000, orderPercent: 5, orderAmount: 20000 } });
    expect(kabir.staffNo).toMatch(/^\d{5}$/);
    expect(kabir.permissions).toEqual(expect.arrayContaining(['POS_SELL', 'POS_OPEN_DRAWER', 'POS_SHIFT_CLOSE']));
    expect(kabir.permissions).not.toContain('POS_REFUND');
    const mina = staff.find((e) => e.id === manager.id);
    expect(mina.permissions).toContain('POS_REFUND');
    expect(mina.discountLimits.itemPercent).toBeNull(); // no limit
    expect(staff.find((e) => e.id === floor.id).permissions).not.toContain('POS_OPEN_DRAWER');
  });

  it('carries a proof of each PIN that checks the right PIN and no other', async () => {
    const staff = (await call('get', '/pin/staff', till)).body.data as any[];
    const kabir = staff.find((e) => e.id === cashier.id);
    expect(kabir.pin.iterations).toBeGreaterThanOrEqual(10_000);
    expect(proves('4722', kabir.pin)).toBe(true);
    expect(proves('4711', kabir.pin)).toBe(false);
    expect(proves('4723', kabir.pin)).toBe(false);
    // Two employees never share a salt, so one table of tries does not serve for both.
    expect(new Set(staff.filter((e) => e.pin).map((e) => e.pin.salt)).size).toBe(staff.filter((e) => e.pin).length);
  });

  it('never carries the PIN, or the keyed hash the backend finds employees by', async () => {
    const staff = (await call('get', '/pin/staff', till)).body.data as any[];
    const text = JSON.stringify(staff);
    expect(text).not.toMatch(/pinHmac|pin_hmac|pinSalt|pinVerifier/);
    // The PINs themselves are looked for in everything except the random hex (ids, salts,
    // verifiers): among some 400 random hex digits "4711" or "4722" turns up by chance about
    // once in fifty runs, and it did, in chapter 25's last run. That was this test failing, not a PIN leaking.
    expect(JSON.stringify(staff, (key, value) => (['id', 'salt', 'verifier'].includes(key) ? undefined : value))).not.toMatch(/4711|4722|4733/);
    const stored = (await db.query('select pin_hmac from employees where id = $1', [cashier.id])).rows[0].pin_hmac as string;
    expect(text).not.toContain(stored);
  });

  it('follows a changed PIN and a disabled employee', async () => {
    const before = ((await call('get', '/pin/staff', till)).body.data as any[]).find((e) => e.id === floor.id).pin;
    const changed = await call('patch', `/employees/${floor.id}`, owner, { pin: '4744', version: floor.version });
    expect(changed.status).toBe(200);
    const after = ((await call('get', '/pin/staff', till)).body.data as any[]).find((e) => e.id === floor.id).pin;
    expect(after.salt).not.toBe(before.salt);
    expect([proves('4744', after), proves('4733', after)]).toEqual([true, false]);

    const disabled = await call('patch', `/employees/${floor.id}`, owner, { status: 'disabled', version: changed.body.data.version });
    expect(((await call('get', '/pin/staff', till)).body.data as any[]).find((e) => e.id === floor.id).status).toBe('disabled');
    const enabled = await call('patch', `/employees/${floor.id}`, owner, { status: 'enabled', version: disabled.body.data.version });
    floor.version = enabled.body.data.version;
    floor.token = (await call('post', '/pin/check', till, { pin: '4744' })).body.data.employeeToken;
  });

  it("shows a shop's staff to that shop's terminals only", async () => {
    const theirs = (await call('get', '/pin/staff', otherTill)).body.data as any[];
    expect(theirs.some((e) => [manager.id, cashier.id, floor.id].includes(e.id))).toBe(false);
    // Our account, their shop: no access at all.
    expect((await call('get', '/pin/staff', { ...till, shopId: other.shopId })).body.ok).toBe(false);
  });

  it('gives no offline proof for a PIN set before the proof existed, and one again once the PIN is set', async () => {
    await db.query('update employees set pin_salt = null, pin_verifier = null where id = $1', [cashier.id]); // as after the migration
    expect(((await call('get', '/pin/staff', till)).body.data as any[]).find((e) => e.id === cashier.id).pin).toBeNull();
    expect((await call('post', '/pin/check', till, { pin: '4722' })).status).toBe(201); // online it still works
    const again = await call('patch', `/employees/${cashier.id}`, owner, { pin: '4722', version: cashier.version });
    expect(again.status).toBe(200);
    expect(proves('4722', ((await call('get', '/pin/staff', till)).body.data as any[]).find((e) => e.id === cashier.id).pin)).toBe(true);
  });
});

describe("a manager's go-ahead for the drawer and for closing a shift", () => {
  const move = (who: Caller, body: object, id = randomUUID()) => call('put', `/shifts/${shiftId}/movements/${id}`, who, { at: now(), type: 'drawer', amount: 0, reason: 'No sale', ...body });
  const as = (e: Employee): Caller => ({ ...till, employeeToken: e.token });

  it('setup: the floor employee opens a shift at the counter', async () => {
    shiftId = randomUUID();
    const r = await call('put', `/shifts/${shiftId}`, as(floor), { employeeId: floor.id, openedAt: now(), openingFloat: 10000 });
    expect(r.status).toBe(200);
  });

  it('online: without the permission the drawer needs an approval, and takes one from a manager', async () => {
    expect((await move(as(floor), { employeeId: floor.id })).body.error).toBe('APPROVAL_REQUIRED');
    // Someone who does not hold the permission cannot lend it.
    expect((await call('post', '/pin/authorise', as(floor), { pin: '4744', permission: 'OPEN_DRAWER' })).body.error).toBe('NO_PERMISSION');
    const authorisationId = (await call('post', '/pin/authorise', as(floor), { pin: '4711', permission: 'OPEN_DRAWER' })).body.data.authorisationId;
    const ok = await move(as(floor), { employeeId: floor.id, approvals: [{ permission: 'OPEN_DRAWER', authorisationId }] });
    expect(ok.status).toBe(200);
    // An approval is for one opening.
    expect((await move(as(floor), { employeeId: floor.id, approvals: [{ permission: 'OPEN_DRAWER', authorisationId }] })).body.error).toBe('APPROVAL_REQUIRED');
    // And an approval for something else is no approval for this.
    expect((await move(as(floor), { employeeId: floor.id, approvals: [{ permission: 'SHIFT_CLOSE', authorisationId }] })).status).toBe(400);
  });

  it('online: whoever holds the permission needs no approval', async () => {
    expect((await move(as(cashier), { employeeId: cashier.id })).status).toBe(200);
  });

  it('offline: stored either way; the record says whether a manager had agreed', async () => {
    const alone = await move(till, { employeeId: floor.id, offline: true, at: ago(30) });
    expect(alone.status).toBe(200);
    expect(await lastProblems('shift.cash_drawer')).toEqual(['approval_missing']);

    const withManager = await move(till, { employeeId: floor.id, offline: true, at: ago(20), approvals: [{ permission: 'OPEN_DRAWER', approvedBy: manager.id }] });
    expect(withManager.status).toBe(200);
    expect(await lastProblems('shift.cash_drawer')).toEqual([]);

    // "Approved" by someone who may not open the drawer either is not an approval.
    const withNobody = await move(till, { employeeId: floor.id, offline: true, at: ago(10), approvals: [{ permission: 'OPEN_DRAWER', approvedBy: floor.id }] });
    expect(withNobody.status).toBe(200);
    expect(await lastProblems('shift.cash_drawer')).toEqual(['approval_missing']);
  });

  it('closing a shift: the same, online and offline', async () => {
    const close = (who: Caller, body: object) => call('put', `/shifts/${shiftId}/close`, who, { employeeId: floor.id, closedAt: now(), countedCash: 10000, ...body });
    expect((await close(as(floor), {})).body.error).toBe('APPROVAL_REQUIRED');
    const closed = await close(till, { offline: true, approvals: [{ permission: 'SHIFT_CLOSE', approvedBy: manager.id }] });
    expect(closed.status).toBe(200);
    expect(closed.body.data.state).toBe('closed');
    expect(await lastProblems('shift.close')).toEqual([]);
  });
});

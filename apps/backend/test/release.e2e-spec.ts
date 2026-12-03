import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Aedes } from 'aedes';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:net';
import pg from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';
import { fiscalYearOf, formatInvoiceNo } from '../src/v1/sales/sale/invoice-number.js';

// Chapter 41: a terminal's own sign-in, what it says about itself, and what the shop is told
// (REL-03, REL-04, REL-09, AC-19), and where a device listens (PL-002).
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

const COUNTER = 'REL1-D3-0001', HANDHELD = 'REL1-V2-0001';
const owner: Caller = { device: 'web' };
const stranger: Caller = { device: 'web' };
let shopId: string, theirShop: string;
let counter: { id: string; code: string; version: number }, handheld: { id: string };
let managerId: string;
let token: string; // the counter's own
// The counter, speaking for itself. `device` is sent on purpose as the app sends it.
const till = (t = token): Caller => ({ token: t, shopId, device: 'counter', serial: COUNTER });
const health = async (serial = COUNTER) => (await call('get', '/terminals/health', owner)).body.data.terminals.find((t: any) => t.serial === serial);
const hello = (body: object = {}, who: Caller = till()) => call('put', '/terminals/current/state', who, { appVersion: '0.1.0', waiting: 0, ...body });
const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

describe('setup', () => {
  it('a shop with a counter and a handheld, a manager and a cashier; somebody else', async () => {
    owner.token = (await call('post', '/auth/sign-up', {}, { name: 'Release Owner', email: 'release-owner@e2e.test', password: 'password-1' })).body.data.token;
    stranger.token = (await call('post', '/auth/sign-up', {}, { name: 'Somebody', email: 'release-stranger@e2e.test', password: 'password-1' })).body.data.token;
    shopId = (await call('post', '/shops', owner, { code: 'REL1', name: 'Release shop' })).body.data.id;
    owner.shopId = shopId;
    theirShop = (await call('post', '/shops', stranger, { code: 'REL9', name: 'Somebody else' })).body.data.id;
    stranger.shopId = theirShop;
    counter = (await call('post', '/terminals', owner, { serial: COUNTER, name: 'Counter', deviceType: 'counter' })).body.data;
    handheld = (await call('post', '/terminals', owner, { serial: HANDHELD, name: 'Handheld', deviceType: 'handheld' })).body.data;
    const roles = (await call('get', '/roles', owner)).body.data;
    managerId = (await call('post', '/employees', owner, { name: 'Manager', pin: '1111', roleIds: [roles.find((r: any) => r.key === 'shop_manager').id] })).body.data.id;
    await call('post', '/employees', owner, { name: 'Cashier', pin: '2222', roleIds: [roles.find((r: any) => r.key === 'cashier').id] });
    expect(counter.code).toBe('T1');
  });
});

describe('a terminal signs in as itself', () => {
  it('is made a terminal by someone who may: the answer holds a token, the audit trail does not', async () => {
    expect(await health()).toMatchObject({ activated: false, appVersion: null, lastSeenAt: null, waiting: 0, alerts: [], errors: [] });
    const r = await call('put', `/terminals/${counter.id}/activation`, owner);
    expect(r.status).toBe(200);
    expect(r.body.data.terminal).toEqual({ id: counter.id, serial: COUNTER, code: 'T1', name: 'Counter', deviceType: 'counter' });
    token = r.body.data.token;
    expect(token.split('.')).toHaveLength(3);
    expect((await health()).activated).toBe(true);
    const audit = (await db.query("select after from audit_log where shop_id = $1 and action = 'terminal.activate'", [shopId])).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0].after).toEqual({ serial: COUNTER, signIn: 1 });
    // The account behind the token: of this shop only, not its owner, and nobody can sign in as it.
    const [account] = (await db.query('select a.name, a.email, a.phone, a.password_hash, s.is_owner, s.shop_id from terminals t join accounts a on a.id = t.device_account_id join account_shops s on s.account_id = a.id where t.id = $1', [counter.id])).rows;
    expect(account).toEqual({ name: `Terminal ${COUNTER}`, email: null, phone: null, password_hash: '-', is_owner: false, shop_id: shopId });
  });

  it('not by a cashier, not by another shop, not for a terminal that is not there', async () => {
    const cashier = { ...owner, device: 'counter' as const, serial: COUNTER, employeeToken: (await call('post', '/pin/check', { ...owner, device: 'counter', serial: COUNTER }, { pin: '2222' })).body.data.employeeToken };
    expect((await call('put', `/terminals/${counter.id}/activation`, cashier)).body.error).toBe('NO_PERMISSION');
    expect((await call('put', `/terminals/${counter.id}/activation`, stranger)).body.error).toBe('NOT_FOUND');
    expect((await call('put', `/terminals/${randomUUID()}/activation`, owner)).body.error).toBe('NOT_FOUND');
    expect((await call('delete', `/terminals/${counter.id}/activation`, stranger)).body.error).toBe('NOT_FOUND');
    expect((await health()).activated).toBe(true);
  });

  it('with its token it is that terminal: it can ask who is at the till and take a PIN', async () => {
    expect((await call('get', '/shifts/current', till())).status).toBe(200);
    const pin = await call('post', '/pin/check', till(), { pin: '1111' });
    expect(pin.body.data.employee.id).toBe(managerId);
    expect((await call('get', '/push/access', till())).status).toBe(200);
  });

  it('and nothing else: not without its shop and serial, not as another terminal, not in another shop', async () => {
    for (const who of [{ token }, { token, shopId }, { token, serial: COUNTER }] as Caller[]) {
      const r = await call('get', '/terminals', who);
      expect([r.status, r.body.error]).toEqual([401, 'TERMINAL_SIGNED_OUT']);
    }
    expect((await call('get', '/shifts/current', { token, shopId, device: 'handheld', serial: HANDHELD })).body.error).toBe('TERMINAL_SIGNED_OUT');
    expect((await call('get', '/shifts/current', { token, shopId: theirShop, device: 'counter', serial: 'REL9-D3-0001' })).body.error).toBe('NO_SHOP_ACCESS');
    expect((await call('get', '/shifts/current', { token, shopId, device: 'counter', serial: 'REL1-NOPE' })).body.error).toBe('TERMINAL_NOT_BOUND');
  });

  it('saying it is the back office does not make it one: no employee, so no permission; and it owns nothing', async () => {
    const asWeb: Caller = { token, shopId, device: 'web', serial: COUNTER };
    expect((await call('post', '/categories', asWeb, { name: 'By a terminal' })).body.error).toBe('NO_PERMISSION');
    expect((await call('put', `/terminals/${handheld.id}/activation`, asWeb)).body.error).toBe('NO_PERMISSION');
    expect((await call('patch', `/terminals/${counter.id}`, asWeb, { name: 'Mine', version: counter.version })).body.error).toBe('NO_PERMISSION');
    expect((await call('get', '/owner/shops', asWeb)).body.data).toEqual([]);
  });

  it('activated again, the old token is dead and the same account is used', async () => {
    const before = token;
    const r = await call('put', `/terminals/${counter.id}/activation`, owner);
    token = r.body.data.token;
    expect(token).not.toBe(before);
    const old = await call('get', '/shifts/current', till(before));
    expect([old.status, old.body.error]).toEqual([401, 'TERMINAL_SIGNED_OUT']);
    expect((await call('get', '/shifts/current', till())).status).toBe(200);
    expect((await db.query("select count(*)::int as n from accounts where name = $1", [`Terminal ${COUNTER}`])).rows[0].n).toBe(1);
    expect((await db.query('select token_version from terminals where id = $1', [counter.id])).rows[0].token_version).toBe(2);
  });

  it('signed out from the back office: refused at once, and it can be set up again', async () => {
    const r = await call('delete', `/terminals/${counter.id}/activation`, owner);
    expect(r.body.data).toEqual({ id: counter.id, activated: false });
    expect((await call('get', '/shifts/current', till())).body.error).toBe('TERMINAL_SIGNED_OUT');
    expect((await health()).activated).toBe(false);
    expect((await db.query("select after from audit_log where shop_id = $1 and action = 'terminal.sign_out'", [shopId])).rows[0].after).toEqual({ serial: COUNTER });
    token = (await call('put', `/terminals/${counter.id}/activation`, owner)).body.data.token;
    expect((await call('get', '/shifts/current', till())).status).toBe(200);
    // The other terminal was never signed in or out by any of this.
    expect((await health(HANDHELD)).activated).toBe(false);
  });
});

describe('what a terminal says about itself', () => {
  it('its hello is stored, and answered with the oldest app that may sell', async () => {
    const r = await hello({ appVersion: '0.1.0', waiting: 3, waitingSince: ago(2) });
    expect(r.status).toBe(200);
    expect(r.body.data).toEqual({ minAppVersion: '0.1.0', received: [] });
    const now = await health();
    expect(now).toMatchObject({ appVersion: '0.1.0', waiting: 3, alerts: [] });
    expect(Date.now() - new Date(now.lastSeenAt).getTime()).toBeLessThan(60_000);
    expect(Math.round((Date.now() - new Date(now.waitingSince).getTime()) / 3_600_000)).toBe(2);
    // Nobody edited the terminal: its version did not move, so a rename loaded before still saves.
    expect((await call('get', '/terminals', owner)).body.data.find((t: any) => t.id === counter.id).version).toBe(counter.version);
  });

  it('refuses what is not a version, a count below nothing, more than five errors, and whoever is no terminal', async () => {
    expect((await hello({ appVersion: 'latest' })).body.error).toBe('VALIDATION');
    expect((await hello({ waiting: -1 })).body.error).toBe('VALIDATION');
    const error = () => ({ id: randomUUID(), at: new Date().toISOString(), message: 'x' });
    expect((await hello({ errors: [1, 2, 3, 4, 5, 6].map(error) })).body.error).toBe('VALIDATION');
    expect((await hello({}, owner)).body.error).toBe('TERMINAL_NOT_BOUND');
    expect((await db.query('select count(*)::int as n from terminal_errors where shop_id = $1', [shopId])).rows[0].n).toBe(0);
  });

  it('errors it caught are kept once, however often they are sent, newest first', async () => {
    const first = { id: randomUUID(), at: ago(3), fatal: false, message: 'TypeError: undefined is not a function', stack: 'at till.ts:10' };
    const second = { id: randomUUID(), at: ago(1), fatal: true, message: 'The app stopped' };
    expect((await hello({ errors: [first] })).body.data.received).toEqual([first.id]);
    expect((await hello({ errors: [first, second] })).body.data.received).toEqual([first.id, second.id]);
    expect((await db.query('select count(*)::int as n from terminal_errors where terminal_id = $1', [counter.id])).rows[0].n).toBe(2);
    const { errors } = await health();
    expect(errors.map((e: any) => [e.message, e.fatal, e.appVersion, e.stack])).toEqual([
      ['The app stopped', true, '0.1.0', null],
      ['TypeError: undefined is not a function', false, '0.1.0', 'at till.ts:10'],
    ]);
    expect((await health(HANDHELD)).errors).toEqual([]);
    // Another shop sees none of it.
    expect((await call('get', '/terminals/health', stranger)).body.data.terminals).toEqual([]);
  });
});

describe('what the shop is told', () => {
  it('old: an app older than the oldest that may sell', async () => {
    await hello({ appVersion: '0.0.9' });
    expect((await health()).alerts).toEqual(['old']);
    await hello({ appVersion: '0.1.0' });
    expect((await health()).alerts).toEqual([]);
    await hello({ appVersion: '0.10.0' }); // ten is more than one: versions are numbers, not text
    expect((await health()).alerts).toEqual([]);
  });

  it('unsent: it holds something made more than a day ago; not something of an hour ago, and not once it is sent', async () => {
    await hello({ waiting: 2, waitingSince: ago(1) });
    expect((await health()).alerts).toEqual([]);
    await hello({ waiting: 2, waitingSince: ago(25) });
    expect((await health()).alerts).toEqual(['unsent']);
    await hello({ waiting: 0, waitingSince: ago(25) });
    expect(await health()).toMatchObject({ waiting: 0, waitingSince: null, alerts: [] });
  });

  it('silent: a shift is open on it and it was not heard for a day', async () => {
    await db.query("update terminals set last_seen_at = now() - interval '25 hours' where id = $1", [counter.id]);
    expect(await health()).toMatchObject({ shiftOpen: false, alerts: [] }); // closed and quiet is a shop that is shut
    const manager = { ...till(), employeeToken: (await call('post', '/pin/check', till(), { pin: '1111' })).body.data.employeeToken };
    expect((await call('put', `/shifts/${randomUUID()}`, manager, { employeeId: managerId, openedAt: new Date().toISOString(), openingFloat: 0 })).status).toBe(200);
    expect(await health()).toMatchObject({ shiftOpen: true, alerts: ['silent'] });
    await hello();
    expect((await health()).alerts).toEqual([]);
    // A handheld that never said anything has no shift: nothing to say about it.
    expect((await health(HANDHELD)).alerts).toEqual([]);
  });

  it('gap: numbers 1 and 3 arrived from it and 2 did not', async () => {
    const manager = { ...till(), employeeToken: (await call('post', '/pin/check', till(), { pin: '1111' })).body.data.employeeToken };
    const used = (serial: number) => call('put', `/voids/${randomUUID()}`, manager, { employeeId: managerId, invoiceNo: formatInvoiceNo('REL1', 'T1', fiscalYearOf(new Date()), serial), voidedAt: new Date().toISOString(), reason: 'Card declined' });
    expect((await used(1)).status).toBe(200);
    expect((await health()).alerts).toEqual([]);
    expect((await used(3)).status).toBe(200);
    expect((await health()).alerts).toEqual(['gap']);
    expect((await used(2)).status).toBe(200);
    expect((await health()).alerts).toEqual([]);
  });
});

describe('where a device listens', () => {
  it('whoever may enter the shop is told the address and the one topic; with an open broker, no name', async () => {
    const r = await call('get', '/push/access', owner);
    expect(r.body.data).toEqual({ url: 'ws://localhost:9001', topic: `shop/${shopId}`, username: null, password: null });
    expect((await call('get', '/push/access', stranger)).body.data.topic).toBe(`shop/${theirShop}`);
    expect((await call('get', '/push/access', { ...owner, shopId: theirShop })).body.error).toBe('NO_SHOP_ACCESS');
    expect((await call('get', '/push/access', { token: owner.token, device: 'web' })).body.error).toBe('NO_SHOP_ACCESS');
    expect((await call('get', '/push/access', {})).status).toBe(401);
  });

  it('health says which version answers, without a sign-in', async () => {
    const r = await call('get', '/health');
    expect(r.body.data.status).toBe('up');
    expect(r.body.data.version).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

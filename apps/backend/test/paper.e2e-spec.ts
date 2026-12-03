import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { SYSTEM_TEMPLATE, TEMPLATE_FIELDS } from '@positive/documents';
import { Aedes } from 'aedes';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { crc32, deflateSync } from 'node:zlib';
import pg from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';
import { PICTURE_STORE, type PictureStore } from '../src/v1/organization/paper/picture-store.js';

// Chapter 29: a shop's pictures, its receipt templates and its stations (WS-101 to WS-104,
// POS-205, POS-213), and what a terminal fetches of them.
let app: INestApplication;
let broker: Server;
let db: pg.Pool;
const heard: { topic: string; action: string }[] = []; // what the broker was given to tell the devices
const DIR = '.pictures-test';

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
// A picture is sent as its own bytes.
const upload = (who: Caller, id: string, use: string, bytes: Buffer, name = 'picture.png', type = 'image/png') =>
  call('put', `/pictures/${id}?use=${use}&name=${encodeURIComponent(name)}`, who).set('Content-Type', type).send(bytes);

// A real PNG of one colour, made here: signature, IHDR, IDAT, IEND.
function png(width: number, height: number, grey = 128): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 0; // 8 bits, greyscale
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width, grey)]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))), chunk('IEND', Buffer.alloc(0))]);
}
// The head of a JPEG of 1920 x 1080: what the backend reads of a picture.
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, ...Array.from({ length: 14 }, () => 0), 0xff, 0xc0, 0, 17, 8, 0x04, 0x38, 0x07, 0x80, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
// A PNG's head with `bytes` of anything after it: large, and still a PNG to whoever reads only the head.
const heavy = (bytes: number) => Buffer.concat([png(8, 8), Buffer.alloc(bytes - png(8, 8).length, 7)]);

beforeAll(async () => {
  rmSync(DIR, { recursive: true, force: true });
  const aedes = await Aedes.createBroker();
  aedes.on('publish', (packet) => { if (packet.topic.startsWith('shop/')) heard.push({ topic: packet.topic, action: JSON.parse(packet.payload.toString()).action }); });
  broker = createServer(aedes.handle).listen(1884);
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = setupApp(mod.createNestApplication());
  await app.init();
  db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
});
afterAll(async () => { await app.close(); await db.end(); broker.close(); rmSync(DIR, { recursive: true, force: true }); });

const COUNTER = 'PAP1-D3-0001', HANDHELD = 'PAP1-V2-0001';
const owner: Caller = { device: 'web' };
const stranger: Caller = { device: 'web' };
let shopId: string, theirShop: string;
let counter: { id: string; version: number; name: string }, handheld: { id: string };
let cashier: Caller, manager: Caller;
const till = (): Caller => ({ ...owner, device: 'counter', serial: COUNTER });
const file = (id: string, ext = 'png', code = 'PAP1') => `${DIR}/positive/${code}/${id}.${ext}`;
const pictures = async (who: Caller = owner) => (await call('get', '/pictures', who)).body.data as any[];
const audit = async (action: string) => (await db.query('select entity_id, before, after from audit_log where shop_id = $1 and action = $2 order by at', [shopId, action])).rows;
// How many times the shop's devices were told that paper changed, since the last look.
let told = 0;
// A message is on its way for a moment after the request was answered: the count is taken
// when nothing more has arrived for 200 ms.
async function toldAgain() {
  const count = () => heard.filter((h) => h.topic === `shop/${shopId}` && h.action === 'paper.changed').length;
  for (let last = -1, quiet = 0; quiet < 8; quiet = count() === last ? quiet + 1 : 0) { last = count(); await new Promise((ok) => setTimeout(ok, 25)); }
  const more = count() - told;
  told = count();
  return more;
}

describe('setup', () => {
  it('a shop with a counter and a handheld, a manager and a cashier; somebody else with a shop', async () => {
    owner.token = (await call('post', '/auth/sign-up', {}, { name: 'Paper Owner', email: 'paper-owner@e2e.test', password: 'password-1' })).body.data.token;
    stranger.token = (await call('post', '/auth/sign-up', {}, { name: 'Somebody', email: 'paper-stranger@e2e.test', password: 'password-1' })).body.data.token;
    shopId = (await call('post', '/shops', owner, { code: 'PAP1', name: 'Paper shop' })).body.data.id;
    owner.shopId = shopId;
    theirShop = (await call('post', '/shops', stranger, { code: 'PAP9', name: 'Somebody else' })).body.data.id;
    stranger.shopId = theirShop;
    counter = (await call('post', '/terminals', owner, { serial: COUNTER, name: 'Counter', deviceType: 'counter' })).body.data;
    handheld = (await call('post', '/terminals', owner, { serial: HANDHELD, name: 'Handheld', deviceType: 'handheld' })).body.data;
    const roles = (await call('get', '/roles', owner)).body.data;
    await call('post', '/employees', owner, { name: 'Manager', pin: '1111', roleIds: [roles.find((r: any) => r.key === 'shop_manager').id] });
    await call('post', '/employees', owner, { name: 'Cashier', pin: '2222', roleIds: [roles.find((r: any) => r.key === 'cashier').id] });
    manager = { ...till(), employeeToken: (await call('post', '/pin/check', till(), { pin: '1111' })).body.data.employeeToken };
    cashier = { ...till(), employeeToken: (await call('post', '/pin/check', till(), { pin: '2222' })).body.data.employeeToken };
    expect(manager.employeeToken && cashier.employeeToken).toBeTruthy();
    await toldAgain();
  });
});

describe('pictures', () => {
  const logo = randomUUID();
  const bytes = png(384, 96);

  it('a logo is kept: read from its bytes, stored under the shop\'s folder, written down, the devices told', async () => {
    expect(await pictures()).toEqual([]);
    const r = await upload(owner, logo, 'logo', bytes, 'our logo.png');
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ id: logo, use: 'logo', name: 'our logo.png', contentType: 'image/png', bytes: bytes.length, width: 384, height: 96, sortOrder: 1, version: 1 });
    // where the bytes are kept is not in an answer
    expect(Object.keys(r.body.data).sort()).toEqual(['bytes', 'contentType', 'createdAt', 'height', 'id', 'name', 'sortOrder', 'updatedAt', 'use', 'version', 'width']);
    expect(readFileSync(file(logo)).equals(bytes)).toBe(true);
    expect(await pictures()).toEqual([r.body.data]);
    expect((await audit('picture.add')).map((a) => a.entity_id)).toEqual([logo]);
    expect(await toldAgain()).toBe(1);
  });

  it('what a file is called and what its sender says it is do not matter: a JPEG named .png is kept as a JPEG', async () => {
    const id = randomUUID();
    const r = await upload(owner, id, 'receipt', jpeg, 'offer.png', 'image/png');
    expect(r.body.data).toMatchObject({ contentType: 'image/jpeg', width: 1920, height: 1080 });
    expect(existsSync(file(id, 'jpg'))).toBe(true);
    expect((await call('delete', `/pictures/${id}`, owner)).body.data).toEqual({ deleted: true });
    await toldAgain();
  });

  it('said twice under the same id: the second changes nothing, whatever it carries', async () => {
    const again = await upload(owner, logo, 'display_idle', png(10, 10), 'another.png');
    expect(again.status).toBe(200);
    expect(again.body.data).toMatchObject({ id: logo, use: 'logo', name: 'our logo.png', width: 384, version: 1 });
    expect(readFileSync(file(logo)).equals(bytes)).toBe(true);
    expect(await pictures()).toHaveLength(1);
    expect(await audit('picture.add')).toHaveLength(2); // the logo and the JPEG, not this
    expect(await toldAgain()).toBe(0);
  });

  it('is read by the shop\'s people and its terminals, as a picture and as text; by nobody else', async () => {
    const r = await call('get', `/pictures/${logo}/content`, owner).buffer(true).parse((res, done) => { const parts: Buffer[] = []; res.on('data', (c: Buffer) => parts.push(c)); res.on('end', () => done(null, Buffer.concat(parts))); });
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toBe('image/png');
    expect(r.headers['cache-control']).toContain('private');
    expect((r.body as Buffer).equals(bytes)).toBe(true);
    const asText = await call('get', `/pictures/${logo}/data`, cashier);
    expect(asText.body.data).toEqual({ id: logo, contentType: 'image/png', base64: bytes.toString('base64') });
    for (const path of ['content', 'data']) {
      expect((await call('get', `/pictures/${logo}/${path}`, stranger)).body).toMatchObject({ ok: false, error: 'NOT_FOUND' });
      expect((await call('get', `/pictures/${logo}/${path}`, {})).status).toBe(401);
    }
    expect((await call('get', `/pictures/${randomUUID()}/content`, owner)).body.error).toBe('NOT_FOUND');
    // an id that is another shop's cannot be taken, and nothing of theirs is written
    expect((await upload(stranger, logo, 'logo', png(5, 5))).body.error).toBe('NOT_FOUND');
    expect(await pictures(stranger)).toEqual([]);
    expect(existsSync(file(logo, 'png', 'PAP9'))).toBe(false);
  });

  it('refuses what is not a PNG or a JPEG, and what was not said to be for something we know', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const gif = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0, 0, 0]);
    for (const [body, type] of [[svg, 'image/svg+xml'], [gif, 'image/gif'], [svg, 'image/png'], [Buffer.from('{"a":1}'), 'application/json'], [Buffer.alloc(0), 'image/png']] as const) {
      const id = randomUUID();
      const r = await upload(owner, id, 'receipt', body, 'x.png', type);
      expect([r.status, r.body.error]).toEqual([422, 'PICTURE_NOT_A_PICTURE']);
      expect(existsSync(file(id)) || existsSync(file(id, 'jpg'))).toBe(false);
    }
    expect((await upload(owner, randomUUID(), 'banner', bytes)).body.error).toBe('VALIDATION');
    expect((await call('put', `/pictures/${randomUUID()}?use=logo`, owner).set('Content-Type', 'image/png').send(bytes)).body.error).toBe('VALIDATION');
    expect((await upload(owner, 'not-an-id', 'logo', bytes)).body.error).toBe('VALIDATION');
    expect(await pictures()).toHaveLength(1);
    expect(await toldAgain()).toBe(0);
  });

  it('refuses a picture too large for what it is for; the same bytes are fine where more is allowed', async () => {
    const big = heavy(600 * 1024);
    const id = randomUUID();
    const r = await upload(owner, id, 'receipt', big);
    expect([r.status, r.body.error]).toEqual([422, 'PICTURE_TOO_LARGE']);
    expect(existsSync(file(id))).toBe(false);
    const ok = await upload(owner, id, 'display_payment', big, 'background.png');
    expect(ok.body.data).toMatchObject({ use: 'display_payment', bytes: 600 * 1024 });
    // far too large for anything: cut off before it is read, and said in the same words
    const huge = await upload(owner, randomUUID(), 'display_idle', heavy(3 * 1024 * 1024 + 10));
    expect([huge.status, huge.body.error]).toEqual([422, 'PICTURE_TOO_LARGE']);
    await toldAgain();
  });

  it('there is one logo: a new one takes the old one\'s place, in the list and in the store', async () => {
    const next = randomUUID();
    const r = await upload(owner, next, 'logo', png(200, 200), 'new logo.png');
    expect(r.body.data).toMatchObject({ id: next, sortOrder: 1 });
    expect((await pictures()).filter((p) => p.use === 'logo').map((p) => p.id)).toEqual([next]);
    expect(existsSync(file(logo))).toBe(false);
    expect(existsSync(file(next))).toBe(true);
    expect((await call('get', `/pictures/${logo}/content`, owner)).body.error).toBe('NOT_FOUND');
    const replaced = (await audit('picture.add')).at(-1)!;
    expect([replaced.entity_id, replaced.before.map((b: any) => b.id)]).toEqual([next, [logo]]);
    expect(await toldAgain()).toBe(1);
  });

  const idle: string[] = [];
  it('the display\'s pictures are several, in the order they came; the eleventh is refused and nothing of it stays', async () => {
    for (let i = 0; i < 9; i++) { idle.push(randomUUID()); expect((await upload(owner, idle[i]!, 'display_idle', png(64, 36, i * 20), `idle ${i + 1}.png`)).body.data.sortOrder).toBe(i + 1); }
    // two arrive at the same moment for the one place left: one is kept
    const [a, b] = [randomUUID(), randomUUID()];
    const both = await Promise.all([upload(owner, a, 'display_idle', png(64, 36)), upload(owner, b, 'display_idle', png(64, 36))]);
    expect(both.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 409]);
    const lost = both[0]!.status === 409 ? a : b;
    idle.push(lost === a ? b : a);
    expect(both.find((r) => r.status === 409)!.body.error).toBe('PICTURE_LIMIT');
    expect(existsSync(file(lost))).toBe(false);
    const list = (await pictures()).filter((p) => p.use === 'display_idle');
    expect(list.map((p) => p.id)).toEqual(idle);
    expect(list.map((p) => p.sortOrder)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    await toldAgain();
  });

  it('their order is changed one at a time, by whoever saw the newest state', async () => {
    const r = await call('patch', `/pictures/${idle[9]}`, owner, { sortOrder: 0, version: 1 });
    expect(r.body.data).toMatchObject({ id: idle[9], sortOrder: 0, version: 2 });
    expect((await pictures()).filter((p) => p.use === 'display_idle')[0].id).toBe(idle[9]);
    expect((await call('patch', `/pictures/${idle[9]}`, owner, { sortOrder: 5, version: 1 })).body.error).toBe('VERSION_CONFLICT');
    expect((await call('patch', `/pictures/${idle[9]}`, stranger, { sortOrder: 5, version: 2 })).body.error).toBe('NOT_FOUND');
    expect((await call('patch', `/pictures/${idle[9]}`, owner, { sortOrder: -1, version: 2 })).body.error).toBe('VALIDATION');
    expect((await call('patch', `/pictures/${idle[9]}`, owner, { sortOrder: 5, version: 2, use: 'logo' })).body.error).toBe('VALIDATION');
    expect(await toldAgain()).toBe(1);
  });

  it('removed: the row and the bytes; a second time there is nothing to remove', async () => {
    const r = await call('delete', `/pictures/${idle[0]}`, owner);
    expect(r.body.data).toEqual({ deleted: true });
    expect(existsSync(file(idle[0]!))).toBe(false);
    expect((await call('delete', `/pictures/${idle[0]}`, owner)).body.error).toBe('NOT_FOUND');
    expect((await call('delete', `/pictures/${idle[1]}`, stranger)).body.error).toBe('NOT_FOUND');
    expect((await audit('picture.remove')).at(-1)!.entity_id).toBe(idle[0]);
    expect(await toldAgain()).toBe(1);
  });

  it('a cashier may look and may change nothing; a manager at the till may', async () => {
    expect(await pictures(cashier)).toHaveLength(11); // the logo, the background, nine for the display
    expect((await upload(cashier, randomUUID(), 'receipt', bytes)).body.error).toBe('NO_PERMISSION');
    expect((await call('patch', `/pictures/${idle[1]}`, cashier, { sortOrder: 3, version: 1 })).body.error).toBe('NO_PERMISSION');
    expect((await call('delete', `/pictures/${idle[1]}`, cashier)).body.error).toBe('NO_PERMISSION');
    const id = randomUUID();
    expect((await upload(manager, id, 'receipt', bytes)).status).toBe(200);
    expect((await call('delete', `/pictures/${id}`, manager)).status).toBe(200);
    await toldAgain();
  });
});

describe('receipt templates', () => {
  const footPicture = randomUUID(), theirPicture = randomUUID();
  const mine = { logo: false, header: 'Open 9 to 9', footer: 'See you again', hidden: ['cashier', 'thanks'], footPictureId: null, footQr: 'https://example.test/shop' };
  const template = async (document: string, paper: number, who: Caller = owner) => ((await call('get', '/receipt-templates', who)).body.data as any[]).find((t) => t.document === document && t.paper === paper);

  it('until the shop saves one, every document on both papers has the system\'s template', async () => {
    const list = (await call('get', '/receipt-templates', owner)).body.data as any[];
    expect(list.map((t) => `${t.document} ${t.paper}`)).toEqual(['sale 58', 'sale 80', 'credit_note 58', 'credit_note 80', 'shift 58', 'shift 80']);
    for (const t of list) expect(t).toEqual({ document: t.document, paper: t.paper, own: false, version: 0, ...SYSTEM_TEMPLATE, fields: [...TEMPLATE_FIELDS[t.document as 'sale']] });
  });

  it('the shop saves its own copy of one; the others stay the system\'s; the devices are told', async () => {
    const r = await call('put', '/receipt-templates/sale/58', owner, { ...mine, version: 0 });
    expect(r.status).toBe(200);
    expect(r.body.data).toEqual({ document: 'sale', paper: 58, own: true, version: 1, ...mine, fields: [...TEMPLATE_FIELDS.sale] });
    expect(await template('sale', 58)).toEqual(r.body.data);
    expect(await template('sale', 80)).toMatchObject({ own: false, version: 0 });
    const [a] = await audit('receipt_template.save');
    expect([a.before.own, a.after.own, a.after.header]).toEqual([false, true, 'Open 9 to 9']);
    expect(await toldAgain()).toBe(1);
  });

  it('a second copy cannot be made beside it, and an edit needs the version it saw', async () => {
    expect((await call('put', '/receipt-templates/sale/58', owner, { ...mine, header: 'Other', version: 0 })).body.error).toBe('VERSION_CONFLICT');
    const r = await call('put', '/receipt-templates/sale/58', owner, { ...mine, header: null, hidden: [], version: 1 });
    expect(r.body.data).toMatchObject({ version: 2, header: null, hidden: [], footer: 'See you again' });
    expect((await call('put', '/receipt-templates/sale/58', owner, { ...mine, version: 1 })).body.error).toBe('VERSION_CONFLICT');
    expect(await template('sale', 58)).toMatchObject({ version: 2, header: null });
    await toldAgain();
  });

  it('refuses what is not a template: a line that must stay, an empty text, a missing or unknown part, a paper we do not have', async () => {
    const bad = (body: object, path = 'sale/58') => call('put', `/receipt-templates/${path}`, owner, body).then((r) => [r.status, r.body.error, r.body.details?.[0]?.path]);
    const base = { ...mine, version: 2 };
    expect(await bad({ ...base, hidden: ['bin'] })).toEqual([400, 'VALIDATION', 'hidden']);
    expect(await bad({ ...base, hidden: ['signature'] })).toEqual([400, 'VALIDATION', 'hidden']); // a line of the credit note, not of the receipt
    expect(await bad({ ...base, header: '   ' })).toEqual([400, 'VALIDATION', 'header']);
    expect(await bad({ ...base, footer: 'x'.repeat(301) })).toEqual([400, 'VALIDATION', 'footer']);
    expect(await bad({ ...base, footQr: '' })).toEqual([400, 'VALIDATION', 'footQr']);
    const { logo: _, ...noLogo } = base;
    expect(await bad(noLogo)).toEqual([400, 'VALIDATION', 'logo']);
    expect((await bad({ ...base, font: 'large' }))[1]).toBe('VALIDATION');
    expect((await bad(base, 'label/58'))[1]).toBe('VALIDATION');
    expect((await bad(base, 'sale/70'))[1]).toBe('VALIDATION');
    expect(await template('sale', 58)).toMatchObject({ version: 2, header: null });
    expect(await toldAgain()).toBe(0);
  });

  it('the picture at the foot is one of the shop\'s own pictures for receipts, nothing else', async () => {
    await upload(owner, footPicture, 'receipt', png(300, 120), 'offer.png');
    await upload(stranger, theirPicture, 'receipt', png(300, 120), 'theirs.png');
    const logoId = (await pictures()).find((p) => p.use === 'logo').id;
    for (const id of [logoId, theirPicture, randomUUID()]) {
      const r = await call('put', '/receipt-templates/sale/80', owner, { ...SYSTEM_TEMPLATE, footPictureId: id, version: 0 });
      expect([r.body.error, r.body.details[0].path]).toEqual(['VALIDATION', 'footPictureId']);
    }
    const r = await call('put', '/receipt-templates/sale/80', owner, { ...SYSTEM_TEMPLATE, footPictureId: footPicture, version: 0 });
    expect(r.body.data).toMatchObject({ own: true, version: 1, footPictureId: footPicture, logo: true });
    await toldAgain();
  });

  it('a picture a template prints cannot be removed until it is taken off the template', async () => {
    const r = await call('delete', `/pictures/${footPicture}`, owner);
    expect([r.status, r.body.error, r.body.details[0].message]).toEqual([409, 'PICTURE_IN_USE', 'sale 80']);
    expect(existsSync(file(footPicture))).toBe(true);
    expect(await toldAgain()).toBe(0);
  });

  it('back to the system\'s: the copy is gone; said twice, the answer is the same', async () => {
    const r = await call('delete', '/receipt-templates/sale/80', owner);
    expect(r.body.data).toEqual({ document: 'sale', paper: 80, own: false, version: 0, ...SYSTEM_TEMPLATE, fields: [...TEMPLATE_FIELDS.sale] });
    expect(await toldAgain()).toBe(1);
    expect((await call('delete', '/receipt-templates/sale/80', owner)).body.data).toEqual(r.body.data);
    expect((await call('delete', '/receipt-templates/shift/58', owner)).body.data).toMatchObject({ own: false });
    expect(await audit('receipt_template.restore')).toHaveLength(1);
    expect(await toldAgain()).toBe(0);
    // and now the picture can go
    expect((await call('delete', `/pictures/${footPicture}`, owner)).body.data).toEqual({ deleted: true });
    // after a restore the next save starts from 0 again
    expect((await call('put', '/receipt-templates/sale/80', owner, { ...SYSTEM_TEMPLATE, footer: 'Again', version: 0 })).body.data).toMatchObject({ own: true, version: 1, footer: 'Again' });
    await toldAgain();
  });

  it('a shop\'s templates are its own, and a cashier changes none', async () => {
    for (const t of (await call('get', '/receipt-templates', stranger)).body.data) expect(t.own).toBe(false);
    expect((await call('put', '/receipt-templates/shift/58', cashier, { ...SYSTEM_TEMPLATE, version: 0 })).body.error).toBe('NO_PERMISSION');
    expect((await call('delete', '/receipt-templates/sale/58', cashier)).body.error).toBe('NO_PERMISSION');
    // a manager, with their PIN at the till, does (POS-205)
    const r = await call('put', '/receipt-templates/shift/58', manager, { ...SYSTEM_TEMPLATE, hidden: ['signature'], version: 0 });
    expect(r.body.data).toMatchObject({ own: true, hidden: ['signature'] });
    expect(await template('sale', 58, cashier)).toMatchObject({ own: true, version: 2 }); // read by anyone of the shop
    await toldAgain();
  });
});

describe('receipt stations', () => {
  const front = randomUUID(), theirs = randomUUID();
  const rules = { sale: { auto: false, copies: 2 }, credit_note: { copies: 2 }, shift: { copies: 0 } };
  const system = { sale: { auto: true, copies: 1 }, credit_note: { copies: 1 }, shift: { copies: 1 } };
  const current = async (who: Caller) => (await call('get', '/paper/current', who)).body.data;
  const stations = async (who: Caller = owner) => (await call('get', '/receipt-stations', who)).body.data as any[];

  it('a terminal with no station prints by the system\'s rules, which follow the shop\'s switch for the receipt', async () => {
    expect(await stations()).toEqual([]);
    expect((await current(till())).station).toEqual({ id: null, name: null, rules: system });
    await call('put', '/settings/selling.auto_print_receipt', owner, { value: false, version: 0 });
    expect((await current(till())).station.rules).toEqual({ ...system, sale: { auto: false, copies: 1 } });
    await call('put', '/settings/selling.auto_print_receipt', owner, { value: true, version: 1 });
    expect((await current(till())).station.rules).toEqual(system);
  });

  it('a station is made under an id of the page\'s; said twice it is made once', async () => {
    const r = await call('put', `/receipt-stations/${front}`, owner, { name: 'Front counter', rules, version: 0 });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ id: front, name: 'Front counter', rules, version: 1, terminals: [] });
    expect(r.body.data.shopId).toBeUndefined();
    const again = await call('put', `/receipt-stations/${front}`, owner, { name: 'Something else', rules: system, version: 0 });
    expect(again.body.data).toMatchObject({ name: 'Front counter', rules, version: 1 });
    expect(await stations()).toHaveLength(1);
    expect(await audit('receipt_station.create')).toHaveLength(1);
    expect(await toldAgain()).toBe(1);
  });

  it('changed with the version it was read at; a name is used once in a shop, and may be used in another', async () => {
    const r = await call('put', `/receipt-stations/${front}`, owner, { name: 'Front', rules, version: 1 });
    expect(r.body.data).toMatchObject({ name: 'Front', version: 2 });
    expect((await call('put', `/receipt-stations/${front}`, owner, { name: 'Late', rules, version: 1 })).body.error).toBe('VERSION_CONFLICT');
    expect((await call('put', `/receipt-stations/${randomUUID()}`, owner, { name: 'Front', rules, version: 0 })).body.error).toBe('STATION_NAME_TAKEN');
    expect((await call('put', `/receipt-stations/${theirs}`, stranger, { name: 'Front', rules: system, version: 0 })).status).toBe(200);
    expect((await call('put', `/receipt-stations/${theirs}`, owner, { name: 'Mine now', rules, version: 1 })).body.error).toBe('NOT_FOUND');
    expect((await call('put', `/receipt-stations/${randomUUID()}`, owner, { name: 'Never made', rules, version: 3 })).body.error).toBe('NOT_FOUND');
    expect((await stations()).map((s) => s.name)).toEqual(['Front']);
    await toldAgain();
  });

  it('refuses rules that are not rules: no receipt at all, a fourth copy, a document we do not print by station', async () => {
    const bad = (r: object) => call('put', `/receipt-stations/${randomUUID()}`, owner, { name: `Bad ${randomUUID().slice(0, 8)}`, rules: r, version: 0 }).then((x) => x.body.error);
    expect(await bad({ ...rules, sale: { auto: true, copies: 0 } })).toBe('VALIDATION');
    expect(await bad({ ...rules, credit_note: { copies: 0 } })).toBe('VALIDATION'); // a credit note is always printed
    expect(await bad({ ...rules, shift: { copies: 4 } })).toBe('VALIDATION');
    expect(await bad({ ...rules, sale: { copies: 1 } })).toBe('VALIDATION');
    expect(await bad({ ...rules, label: { copies: 1 } })).toBe('VALIDATION');
    expect((await call('put', `/receipt-stations/${randomUUID()}`, owner, { name: ' ', rules, version: 0 })).body.error).toBe('VALIDATION');
    expect(await stations()).toHaveLength(1);
    expect(await toldAgain()).toBe(0);
  });

  it('a terminal is given a station: it then fetches that station\'s rules; the other terminal does not', async () => {
    const r = await call('patch', `/terminals/${counter.id}`, owner, { stationId: front, version: counter.version });
    expect(r.body.data).toMatchObject({ stationId: front, name: 'Counter', version: counter.version + 1 }); // the name was not sent and stays
    counter.version++;
    expect((await stations())[0].terminals).toEqual(['T1']);
    expect((await current(till())).station).toEqual({ id: front, name: 'Front', rules });
    expect((await current({ ...owner, device: 'handheld', serial: HANDHELD })).station).toEqual({ id: null, name: null, rules: system });
    expect((await audit('terminal.station')).at(-1)!.after).toEqual({ stationId: front });
    expect(await toldAgain()).toBe(1);
    // not a station of this shop
    for (const id of [theirs, randomUUID()]) {
      const bad = await call('patch', `/terminals/${handheld.id}`, owner, { stationId: id, version: 1 });
      expect([bad.body.error, bad.body.details[0].path]).toEqual(['VALIDATION', 'stationId']);
    }
    // renaming still works as it did, and leaves the station alone
    const renamed = await call('patch', `/terminals/${counter.id}`, owner, { name: 'Counter one', version: counter.version });
    expect(renamed.body.data).toMatchObject({ name: 'Counter one', stationId: front });
    counter.version++;
    expect((await call('patch', `/terminals/${counter.id}`, cashier, { stationId: null, version: counter.version })).body.error).toBe('NO_PERMISSION');
  });

  it('a station a terminal belongs to is not removed; taken off the terminal, it is, and the terminal is back on the system\'s rules', async () => {
    const no = await call('delete', `/receipt-stations/${front}`, owner);
    expect([no.status, no.body.error, no.body.details[0].message]).toEqual([409, 'STATION_IN_USE', 'T1']);
    expect((await call('delete', `/receipt-stations/${front}`, stranger)).body.error).toBe('NOT_FOUND');
    expect((await call('delete', `/receipt-stations/${front}`, cashier)).body.error).toBe('NO_PERMISSION');
    await toldAgain();
    expect((await call('patch', `/terminals/${counter.id}`, owner, { stationId: null, version: counter.version })).body.data.stationId).toBeNull();
    expect((await call('delete', `/receipt-stations/${front}`, owner)).body.data).toEqual({ deleted: true });
    expect((await call('delete', `/receipt-stations/${front}`, owner)).body.error).toBe('NOT_FOUND');
    expect(await stations()).toEqual([]);
    expect((await current(till())).station).toEqual({ id: null, name: null, rules: system });
    expect(await toldAgain()).toBe(2); // the terminal's station, then the station itself
  });
});

describe('what a terminal fetches', () => {
  it('its rules, every template as it applies now, and the pictures to hold, with the logo named', async () => {
    const c = (await call('get', '/paper/current', till())).body.data;
    const list = await pictures();
    expect(Object.keys(c).sort()).toEqual(['logoId', 'pictures', 'station', 'templates']);
    expect(c.logoId).toBe(list.find((p) => p.use === 'logo').id);
    expect(c.templates).toHaveLength(6);
    expect(c.templates.find((t: any) => t.document === 'sale' && t.paper === 58)).toEqual({ document: 'sale', paper: 58, own: true, version: 2, logo: false, header: null, footer: 'See you again', hidden: [], footPictureId: null, footQr: 'https://example.test/shop' });
    expect(c.templates.find((t: any) => t.document === 'shift' && t.paper === 58).hidden).toEqual(['signature']);
    expect(c.templates.find((t: any) => t.document === 'credit_note' && t.paper === 80)).toEqual({ document: 'credit_note', paper: 80, own: false, version: 0, ...SYSTEM_TEMPLATE });
    expect(c.pictures.map((p: any) => p.id)).toEqual(list.map((p) => p.id));
    expect(Object.keys(c.pictures[0]).sort()).toEqual(['bytes', 'contentType', 'height', 'id', 'sortOrder', 'use', 'width']);
    // every picture it names can be fetched
    for (const p of c.pictures) expect((await call('get', `/pictures/${p.id}/data`, till())).body.data.base64.length).toBeGreaterThan(0);
  });
  it('nobody without a shop is told anything, and the other shop is told its own', async () => {
    expect((await call('get', '/paper/current', { token: owner.token, device: 'web' })).body.error).toBe('NO_SHOP_ACCESS');
    const theirs = (await call('get', '/paper/current', stranger)).body.data;
    expect(theirs.logoId).toBeNull();
    expect(theirs.pictures).toHaveLength(1); // the one picture they uploaded for a receipt
    expect(theirs.templates.every((t: any) => !t.own)).toBe(true);
  });
});

describe('when the store cannot be reached', () => {
  // The bucket is away, or the key was taken back. Staged: the store this backend runs with
  // (a folder, in tests) is made to fail for one request, as the bucket's client would.
  const failing = async (verb: 'put' | 'get', ask: () => Promise<{ status: number; body: any }>) => {
    const store = app.get<PictureStore>(PICTURE_STORE);
    const real = store[verb];
    (store as any)[verb] = async () => { throw new Error('staged: no answer from the store'); };
    try { return await ask(); } finally { (store as any)[verb] = real; }
  };
  it('a picture is not taken: said in words, nothing written down, and the same id works afterwards', async () => {
    const id = randomUUID();
    const before = (await pictures()).length;
    const r = await failing('put', () => upload(owner, id, 'receipt', png(60, 30), 'later.png'));
    expect([r.status, r.body.error]).toEqual([503, 'PICTURES_UNAVAILABLE']);
    expect(await pictures()).toHaveLength(before);
    expect(JSON.stringify(r.body)).not.toContain('staged'); // what went wrong inside is for the log
    const again = await upload(owner, id, 'receipt', png(60, 30), 'later.png');
    expect([again.status, again.body.data.id]).toEqual([200, id]);
    expect(await pictures()).toHaveLength(before + 1);
  });
  it('a picture that is written down cannot be shown: the same words, to a page and to a terminal', async () => {
    const logo = (await pictures()).find((p) => p.use === 'logo');
    const page = await failing('get', () => call('get', `/pictures/${logo.id}/content`, owner));
    expect([page.status, page.body.error]).toEqual([503, 'PICTURES_UNAVAILABLE']);
    const terminal = await failing('get', () => call('get', `/pictures/${logo.id}/data`, till()));
    expect([terminal.status, terminal.body.error]).toEqual([503, 'PICTURES_UNAVAILABLE']);
    expect((await call('get', `/pictures/${logo.id}/content`, owner)).status).toBe(200);
  });
});

// Chapter 41: the production services, started on this Mac behind their door (port 8088), asked as a
// shop's owner and as a terminal would ask them. It makes an owner and two shops: for a trial of
// the services, never for the real ones.
//   pnpm -w build:packages && node infra/production/check.mjs [http://localhost:8088]
import { randomUUID } from 'node:crypto';
import { listen } from '../../packages/push/dist/index.js';
const SITE = process.argv[2] ?? 'http://localhost:8088';
const call = async (method, path, headers = {}, body) => {
  const r = await fetch(`${SITE}/v1${path}`, { method, headers: { 'content-type': 'application/json', ...(method === 'POST' ? { 'idempotency-key': randomUUID() } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (!j.ok) throw new Error(`${method} ${path}: ${j.error}`);
  return j.data;
};
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const stamp = Date.now().toString(36).slice(-5).toUpperCase();
const health = await call('GET', '/health');
console.log('backend through the door:', health.status, health.version);
const page = await fetch(`${SITE}/sign-in`);
console.log('back office through the door:', page.status, (await page.text()).match(/<title>([^<]*)/)?.[1]);
const owner = await call('POST', '/auth/sign-up', {}, { name: 'Check Owner', email: `check-${stamp.toLowerCase()}@prod.test`, password: 'password-1' });
const web = { authorization: `Bearer ${owner.token}`, 'x-device-type': 'web' };
const shop = await call('POST', '/shops', web, { code: `P${stamp}`, name: 'Production check' });
const other = await call('POST', '/shops', web, { code: `Q${stamp}`, name: 'Another shop' });
const inShop = { ...web, 'x-shop-id': shop.id };
const serial = `CHECK-${stamp}`;
const terminal = await call('POST', '/terminals', inShop, { serial, name: 'Counter', deviceType: 'counter' });
const { token } = await call('PUT', `/terminals/${terminal.id}/activation`, inShop);
const till = { authorization: `Bearer ${token}`, 'x-shop-id': shop.id, 'x-device-type': 'counter', 'x-terminal-serial': serial };
console.log('the terminal says hello:', JSON.stringify(await call('PUT', '/terminals/current/state', till, { appVersion: '0.1.0', waiting: 0 })));
const access = await call('GET', '/push/access', till);
console.log('where it listens:', JSON.stringify({ ...access, password: access.password ? `(${access.password.length} characters)` : null }));
const heard = [], states = [];
const ear = listen({ access: async () => access, clientId: `check-${stamp}`, onMessage: (t, m) => heard.push(`${t === access.topic ? 'its shop' : t}: ${JSON.parse(m).action}`), onState: (on, why) => states.push(on ? 'listening' : `lost: ${why}`) });
const others = [];
const wrong = listen({ access: async () => ({ ...access, topic: `shop/${other.id}` }), clientId: `check2-${stamp}`, onMessage: () => {}, onState: (on, why) => others.push(on ? 'listening' : `lost: ${why}`), retryMs: 60_000 });
const nobody = [];
const none = listen({ access: async () => ({ url: access.url, topic: access.topic }), clientId: `check3-${stamp}`, onMessage: () => {}, onState: (on, why) => nobody.push(on ? 'listening' : `lost: ${why}`), retryMs: 60_000 });
await sleep(1500);
const started = Date.now();
await call('POST', '/categories', inShop, { name: 'Grocery' });
await call('POST', '/categories', { ...web, 'x-shop-id': other.id }, { name: 'In the other shop' });
for (let i = 0; i < 50 && !heard.length; i++) await sleep(20);
console.log('with its account, through the door:', states.join(', '), '| heard', JSON.stringify(heard), `after ${Date.now() - started} ms`);
await sleep(500);
console.log('heard of the other shop:', heard.filter((h) => !h.startsWith('its shop')).length, '| asking for the other shop\'s topic:', others[0], '| with no name:', nobody[0]);
ear.close(); wrong.close(); none.close();
console.log('devices page:', JSON.stringify((await call('GET', '/terminals/health', inShop)).terminals.map((t) => ({ code: t.code, appVersion: t.appVersion, activated: t.activated, alerts: t.alerts }))));
console.log(JSON.stringify({ shopId: shop.id, email: `check-${stamp.toLowerCase()}@prod.test` }));

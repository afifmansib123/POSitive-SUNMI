import mqtt, { type MqttClient } from 'mqtt';
import { randomUUID } from 'node:crypto';
import { BrokerAccounts } from '../src/v1/platform/push/broker-accounts.js';

// Chapter 41: at a broker with accounts, a shop's terminal hears its own shop and no other.
// This talks to a real Mosquitto set up as production's is: the service `mqtt-accounts` of
// docker-compose.yml (1885 for the backend, 9002 as a WebSocket for devices).
const URL = 'mqtt://localhost:1885', DEVICE_URL = 'ws://localhost:9002';
const admin = { url: URL, username: 'backend', password: 'local-broker-password', secret: 'a-secret-for-this-test-of-32-chars!!' };
const one = randomUUID(), two = randomUUID();
let accounts: BrokerAccounts;
let backend: MqttClient;
const open: MqttClient[] = [];

const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
// Connect, or say why not.
const connect = (url: string, username?: string, password?: string) => new Promise<MqttClient | string>((done) => {
  const c = mqtt.connect(url, { username, password, reconnectPeriod: 0, connectTimeout: 4000 });
  c.on('connect', () => { open.push(c); done(c); });
  c.on('error', (e) => { c.end(true); done(e.message); });
});
// Subscribe and collect what arrives. `granted` is the broker's answer to the subscription:
// 128 means refused (the library says that by throwing).
const listen = async (c: MqttClient, topic: string) => {
  const heard: string[] = [];
  c.on('message', (t, payload) => heard.push(`${t} ${payload.toString()}`));
  const granted = await c.subscribeAsync(topic, { qos: 1 }).then((g) => g.map((x) => x.qos as number), (e) => [...(e.packet?.granted ?? [128])] as number[]);
  return { heard, granted };
};

beforeAll(async () => {
  accounts = new BrokerAccounts(admin);
});
afterAll(async () => { for (const c of open) await c.endAsync(true); await accounts.close(); });

describe('accounts at the broker', () => {
  it('nobody enters without a name, or with a wrong password', async () => {
    expect(await connect(DEVICE_URL)).toMatch(/Not authorized/i);
    expect(await connect(DEVICE_URL, `shop-${one}`, 'guess')).toMatch(/Not authorized|Bad username/i);
  });

  it('a shop is given an account: the same name and password every time, another for another shop', async () => {
    const a = await accounts.ensure(one);
    expect(a.username).toBe(`shop-${one}`);
    expect(a.password).toMatch(/^[0-9a-f]{64}$/);
    expect(await accounts.ensure(one)).toEqual(a);
    // A backend that was restarted makes sure again, and the broker says "already there".
    const restarted = new BrokerAccounts(admin);
    expect(await restarted.ensure(one)).toEqual(a);
    await restarted.close();
    const b = await accounts.ensure(two);
    expect(b.password).not.toBe(a.password);
    // Another secret, another password: nothing about it can be worked out from the shop's id.
    expect(new BrokerAccounts({ ...admin, secret: 'x'.repeat(32) }).passwordOf(one)).not.toBe(a.password);
  });

  it('a terminal hears its own shop, over the WebSocket, and not the other shop', async () => {
    const a = await accounts.ensure(one);
    const device = await connect(DEVICE_URL, a.username, a.password) as MqttClient;
    expect(typeof device).toBe('object');
    const own = await listen(device, `shop/${one}`);
    expect(own.granted).toEqual([1]);
    backend = await connect(URL, admin.username, admin.password) as MqttClient;
    await backend.publishAsync(`shop/${one}`, 'for one', { qos: 1 });
    await backend.publishAsync(`shop/${two}`, 'for two', { qos: 1 });
    await sleep(300);
    expect(own.heard).toEqual([`shop/${one} for one`]);
  });

  it('it is refused the other shop, every shop, and the commands that make accounts', async () => {
    const a = await accounts.ensure(one);
    for (const topic of [`shop/${two}`, 'shop/#', '#', '$CONTROL/dynamic-security/v1/response']) {
      const device = await connect(DEVICE_URL, a.username, a.password) as MqttClient;
      const other = await listen(device, topic);
      expect([topic, other.granted]).toEqual([topic, [128]]);
      await backend.publishAsync(`shop/${two}`, 'for two again', { qos: 1 });
      await sleep(200);
      expect(other.heard).toEqual([]);
    }
  });

  it('it cannot say anything: what it publishes reaches nobody', async () => {
    const a = await accounts.ensure(one), b = await accounts.ensure(two);
    const listener = await connect(DEVICE_URL, a.username, a.password) as MqttClient;
    const own = await listen(listener, `shop/${one}`);
    const liar = await connect(DEVICE_URL, b.username, b.password) as MqttClient;
    liar.publish(`shop/${one}`, 'a price changed, says a stranger', { qos: 0 });
    const same = await connect(DEVICE_URL, a.username, a.password) as MqttClient;
    same.publish(`shop/${one}`, 'says a terminal of the shop', { qos: 0 });
    await sleep(300);
    expect(own.heard).toEqual([]);
  });

  it('with a wrong password of its own the backend is told "not now", not left waiting', async () => {
    const wrong = new BrokerAccounts({ ...admin, password: 'not-the-password' });
    const started = Date.now();
    await expect(wrong.ensure(randomUUID())).rejects.toThrow(/did not answer/);
    expect(Date.now() - started).toBeLessThan(6000);
    await wrong.close();
  });
});

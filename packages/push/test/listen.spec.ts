import mqtt, { type MqttClient } from 'mqtt';
import { randomUUID } from 'node:crypto';
import { createConnection, createServer, type Server, type Socket } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONNECT, fromUtf8, listen, type Listener, packet, publish, SUBSCRIBE, take, utf8 } from '../src/index.js';

// The terminal's listener against the real brokers of docker-compose.yml: `mqtt` (no
// passwords; 1883, and 9001 as a WebSocket) and `mqtt-accounts` (accounts; 1885 and 9002).
// The backend's part is played by the same library the backend uses.
const OPEN = 'ws://localhost:9001', ACCOUNTS = 'ws://localhost:9002';
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const until = async (what: () => boolean, ms = 4000) => { const end = Date.now() + ms; while (!what()) { if (Date.now() > end) throw new Error('waited in vain'); await sleep(10); } };
let backend: MqttClient, admin: MqttClient;
const open: Listener[] = [];
// One listener and everything it was told.
function ear(access: () => Promise<{ url: string; topic: string; username?: string | null; password?: string | null }>, more: object = {}) {
  const heard: string[] = [], states: string[] = [];
  const l = listen({ access, clientId: `test-${randomUUID().slice(0, 8)}`, onMessage: (t, m) => heard.push(`${t} ${m}`), onState: (on, why) => states.push(on ? 'listening' : `lost: ${why}`), retryMs: 50, retryMaxMs: 200, ...more });
  open.push(l);
  return { heard, states, close: l.close };
}

beforeAll(async () => {
  backend = await mqtt.connectAsync('mqtt://localhost:1883');
  admin = await mqtt.connectAsync('mqtt://localhost:1885', { username: 'backend', password: 'local-broker-password' });
});
afterAll(async () => { for (const l of open) l.close(); await backend.endAsync(true); await admin.endAsync(true); });

describe('bytes', () => {
  it('text to UTF-8 and back: Latin, Bangla, the taka sign, an emoji', () => {
    for (const s of ['catalogue.changed', 'দাম বদলেছে', '৳ 1,250.00', 'ok 👍 done', '']) {
      expect(utf8(s)).toEqual([...new TextEncoder().encode(s)]);
      expect(fromUtf8(new Uint8Array(utf8(s)))).toBe(s);
    }
  });

  it('the length of a packet: one byte up to 127, two up to 16,383, three beyond', () => {
    expect([...packet(0xc0, [])]).toEqual([0xc0, 0]);
    expect([...packet(0x30, new Array(127).fill(7))].slice(0, 2)).toEqual([0x30, 127]);
    expect([...packet(0x30, new Array(128).fill(7))].slice(0, 3)).toEqual([0x30, 0x80, 1]);
    expect([...packet(0x30, new Array(16_384).fill(7))].slice(0, 4)).toEqual([0x30, 0x80, 0x80, 1]);
  });

  it('CONNECT and SUBSCRIBE, byte for byte as the standard writes them', () => {
    // MQTT 3.1.1, section 3.1: the name "MQTT", level 4, clean session, keep alive 60, client "a"
    expect([...CONNECT('a', 60)]).toEqual([0x10, 13, 0, 4, 77, 81, 84, 84, 4, 2, 0, 60, 0, 1, 97]);
    // with a name and a password: flags 0x80 + 0x40 + 2
    expect([...CONNECT('a', 60, 'u', 'p')]).toEqual([0x10, 19, 0, 4, 77, 81, 84, 84, 4, 0xc2, 0, 60, 0, 1, 97, 0, 1, 117, 0, 1, 112]);
    expect([...SUBSCRIBE(1, 'a/b')]).toEqual([0x82, 8, 0, 1, 0, 3, 97, 47, 98, 1]);
  });

  it('packets are taken whole: two in one piece, one in three pieces, and a message read', () => {
    const one = packet(0x32, [0, 3, 97, 47, 98, 0, 9, ...utf8('hello')]); // topic a/b, quality 1, number 9
    const two = packet(0xd0, []);
    const both = take(new Uint8Array([...one, ...two]));
    expect(both.packets.map((p) => p.kind)).toEqual([3, 13]);
    expect(both.rest.length).toBe(0);
    expect(publish(both.packets[0]!)).toEqual({ topic: 'a/b', text: 'hello', id: 9 });
    expect(publish(take(packet(0x30, [0, 3, 97, 47, 98, ...utf8('hi')])).packets[0]!)).toEqual({ topic: 'a/b', text: 'hi', id: null });
    let waiting: Uint8Array = new Uint8Array(0);
    const got: number[] = [];
    for (const piece of [one.subarray(0, 1), one.subarray(1, 6), one.subarray(6)]) {
      const r = take(new Uint8Array([...waiting, ...piece]));
      got.push(r.packets.length);
      waiting = r.rest;
    }
    expect(got).toEqual([0, 0, 1]);
    expect(() => take(new Uint8Array([0x30, 0x80, 0x80, 0x80, 0x80, 1]))).toThrow('not MQTT');
  });
});

describe('listening at a broker without passwords', () => {
  it('hears its topic and not another; quality 1; Bangla; a message of 70,000 bytes', async () => {
    const topic = `shop/${randomUUID()}`;
    const e = ear(async () => ({ url: OPEN, topic }));
    await until(() => e.states.length > 0);
    expect(e.states).toEqual(['listening']);
    const started = Date.now();
    await backend.publishAsync(topic, '{"action":"catalogue.changed"}', { qos: 1 });
    await until(() => e.heard.length === 1);
    expect(Date.now() - started).toBeLessThan(500);
    await backend.publishAsync(`shop/${randomUUID()}`, 'for another shop', { qos: 1 });
    await backend.publishAsync(topic, 'দাম বদলেছে ৳', { qos: 1 });
    const large = 'x'.repeat(70_000);
    await backend.publishAsync(topic, large, { qos: 1 });
    await backend.publishAsync(topic, 'quality 0', { qos: 0 });
    await until(() => e.heard.length === 4);
    await sleep(200);
    expect(e.heard).toEqual([`${topic} {"action":"catalogue.changed"}`, `${topic} দাম বদলেছে ৳`, `${topic} ${large}`, `${topic} quality 0`]);
  });

  it('a hundred messages at once all arrive, in order, each once', async () => {
    const topic = `shop/${randomUUID()}`;
    const e = ear(async () => ({ url: OPEN, topic }));
    await until(() => e.states.length > 0);
    await Promise.all(Array.from({ length: 100 }, (_, i) => backend.publishAsync(topic, String(i), { qos: 1 })));
    await until(() => e.heard.length >= 100);
    await sleep(200);
    expect(e.heard).toEqual(Array.from({ length: 100 }, (_, i) => `${topic} ${i}`));
  });

  it('closed, it hears nothing more and does not come back', async () => {
    const topic = `shop/${randomUUID()}`;
    const e = ear(async () => ({ url: OPEN, topic }));
    await until(() => e.states.length > 0);
    e.close();
    await backend.publishAsync(topic, 'after closing', { qos: 1 });
    await sleep(400);
    expect(e.heard).toEqual([]);
    expect(e.states).toEqual(['listening', 'lost: closed by us']);
  });
});

describe('when the connection is not there', () => {
  // A door in front of the broker that the test can shut: what a cable pulled out, or a broker
  // stopped, looks like to the listener. Staged.
  let door: Server;
  const through: Socket[] = [];
  let shut = false, mute = false;
  beforeAll(async () => {
    door = createServer((from) => {
      if (shut) return from.destroy();
      const to = createConnection(9001, 'localhost');
      through.push(from, to);
      from.on('data', (d) => { if (!mute) to.write(d); });
      to.on('data', (d) => { if (!mute) from.write(d); });
      from.on('error', () => {}); to.on('error', () => {});
      from.on('close', () => to.destroy()); to.on('close', () => from.destroy());
    });
    await new Promise<void>((ok) => door.listen(9011, ok));
  });
  afterAll(() => { for (const s of through) s.destroy(); door.close(); });

  it('the broker goes away: it says so, keeps trying, and hears again when the broker is back', async () => {
    const topic = `shop/${randomUUID()}`;
    const e = ear(async () => ({ url: 'ws://localhost:9011', topic }));
    await until(() => e.states.length === 1);
    shut = true;
    for (const s of through) s.destroy();
    await until(() => e.states.length === 2);
    expect(e.states).toEqual(['listening', 'lost: closed']);
    await backend.publishAsync(topic, 'while away', { qos: 1 });
    await sleep(600); // several tries, all refused: said once, not at every try
    expect(e.states).toHaveLength(2);
    shut = false;
    await until(() => e.states.length === 3);
    await backend.publishAsync(topic, 'back', { qos: 1 });
    await until(() => e.heard.length === 1);
    // What was said while it was away is not kept for it (a clean session): the listener's
    // owner fetches everything when it hears "listening" again.
    expect(e.heard).toEqual([`${topic} back`]);
    expect(e.states).toEqual(['listening', 'lost: closed', 'listening']);
  });

  it('a connection that is open and dead (nothing comes back) is noticed by the ping and replaced', async () => {
    const topic = `shop/${randomUUID()}`;
    const e = ear(async () => ({ url: 'ws://localhost:9011', topic }), { keepAliveSec: 1 });
    await until(() => e.states.length === 1);
    mute = true;
    await until(() => e.states.length === 2, 3000);
    expect(e.states[1]).toBe('lost: silent');
    mute = false;
    await until(() => e.states.length === 3);
    await backend.publishAsync(topic, 'alive again', { qos: 1 });
    await until(() => e.heard.length === 1);
  });

  it('nobody to ask where the broker is (no connection to the backend): it asks again, and listens when told', async () => {
    const topic = `shop/${randomUUID()}`;
    let asked = 0;
    const e = ear(async () => { if (++asked < 4) throw new Error('no connection'); return { url: OPEN, topic }; });
    await until(() => e.states.includes('listening'));
    expect(asked).toBe(4);
    expect(e.states).toEqual(['lost: no access', 'listening']);
  });

  it('an address where nothing listens: said once, and no error escapes', async () => {
    const e = ear(async () => ({ url: 'ws://localhost:9019', topic: 'shop/x' }));
    await sleep(700);
    expect(e.states).toEqual(['lost: closed']);
  });
});

describe('listening at a broker with accounts', () => {
  const mine = randomUUID(), other = randomUUID();
  const password = 'a-password-made-for-this-test';
  beforeAll(async () => {
    // What BrokerAccounts does in the backend, in short.
    await admin.publishAsync('$CONTROL/dynamic-security/v1', JSON.stringify({ commands: [
      { command: 'createRole', rolename: `shop-${mine}`, acls: [{ acltype: 'subscribePattern', topic: `shop/${mine}`, priority: 0, allow: true }] },
      { command: 'createClient', username: `shop-${mine}`, password, roles: [{ rolename: `shop-${mine}` }] },
      { command: 'addRoleACL', rolename: 'admin', acltype: 'publishClientSend', topic: 'shop/#', priority: 0, allow: true },
    ] }), { qos: 1 });
    await sleep(500);
    if (!admin.connected) await new Promise((ok) => admin.once('connect', ok)); // changing its own rights cut it off
  });

  it('with the shop\'s name and password it hears its shop', async () => {
    const e = ear(async () => ({ url: ACCOUNTS, topic: `shop/${mine}`, username: `shop-${mine}`, password }));
    await until(() => e.states.length > 0);
    expect(e.states).toEqual(['listening']);
    await admin.publishAsync(`shop/${mine}`, 'a price changed', { qos: 1 });
    await until(() => e.heard.length === 1);
    expect(e.heard).toEqual([`shop/${mine} a price changed`]);
  });

  it('without a name, or with a wrong password: refused, and said', async () => {
    const none = ear(async () => ({ url: ACCOUNTS, topic: `shop/${mine}` }));
    const wrong = ear(async () => ({ url: ACCOUNTS, topic: `shop/${mine}`, username: `shop-${mine}`, password: 'guess' }));
    await until(() => none.states.length > 0 && wrong.states.length > 0);
    expect([none.states[0], wrong.states[0]]).toEqual(['lost: refused', 'lost: refused']);
  });

  it('another shop\'s topic: not allowed, and nothing of it is heard', async () => {
    const e = ear(async () => ({ url: ACCOUNTS, topic: `shop/${other}`, username: `shop-${mine}`, password }));
    await until(() => e.states.length > 0);
    expect(e.states[0]).toBe('lost: not allowed');
    await admin.publishAsync(`shop/${other}`, 'not for you', { qos: 1 });
    await sleep(300);
    expect(e.heard).toEqual([]);
  });
});

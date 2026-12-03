import { createHmac, randomUUID } from 'node:crypto';
import mqtt, { type MqttClient } from 'mqtt';

// Who may listen at the broker (chapter 41).
//
// The backend publishes "something changed in shop X" on the topic shop/<id>. A terminal
// listens to its own shop's topic. On a broker anyone can reach, "its own shop's topic" must be
// enforced by the broker, or one shop's terminal could listen to another's.
//
// Mosquitto's dynamic security plugin keeps accounts and what each may do, and is told about
// them over MQTT itself, on the topic $CONTROL/dynamic-security/v1. This class sends those
// commands: one role and one account per shop, allowed to subscribe to that shop's topic and
// to nothing else. A shop's password is an HMAC of its id with a secret only the backend
// holds: nothing is stored, and the same shop is always given the same password.
const CONTROL = '$CONTROL/dynamic-security/v1';
const ANSWER_MS = 4000;
interface Answer { command: string; correlationData?: string; error?: string; data?: { client?: { roles?: { rolename: string }[] } } }
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

export class BrokerAccounts {
  private client?: MqttClient;
  private readonly ready = new Set<string>(); // shops whose account this process has made sure of
  private readonly waiting = new Map<string, (answers: Answer[]) => void>();
  private own?: Promise<void>;
  private listening = false; // the broker has confirmed that answers come to us

  constructor(private readonly o: { url: string; username: string; password: string; secret: string }) {}

  usernameOf = (shopId: string) => `shop-${shopId}`;
  passwordOf = (shopId: string) => createHmac('sha256', this.o.secret).update(`mqtt:${shopId}`).digest('hex');

  private connect() {
    if (this.client) return this.client;
    const client = mqtt.connect(this.o.url, { username: this.o.username, password: this.o.password, reconnectPeriod: 2000 });
    client.on('error', () => {}); // a broker that is away is the caller's "not now"
    // At every connection, not once: the broker ends our connection when our own rights
    // change (see ownRole), and the answers come only to who has asked for them again.
    client.on('connect', () => client.subscribe(`${CONTROL}/response`, (e) => { this.listening = !e; }));
    client.on('close', () => { this.listening = false; });
    client.on('message', (_topic, payload) => {
      const answer = JSON.parse(payload.toString()) as { responses?: Answer[] };
      const by = new Map<string, Answer[]>();
      for (const r of answer.responses ?? []) if (r.correlationData) by.set(r.correlationData, [...(by.get(r.correlationData) ?? []), r]);
      for (const [id, answers] of by) { this.waiting.get(id)?.(answers); this.waiting.delete(id); }
    });
    return (this.client = client);
  }

  // Send commands and wait for the broker's word on them. "Already exists" is success here:
  // every command below is "make sure there is".
  // Found on the real broker: a command sent before the broker confirmed our subscription is
  // carried out and its answer goes to nobody. So a command waits until we are listening.
  private async command(commands: Record<string, unknown>[]) {
    const id = randomUUID();
    const client = this.connect();
    for (let waited = 0; !this.listening; waited += 50) {
      if (waited >= ANSWER_MS) throw new Error('the broker did not answer');
      await sleep(50);
    }
    return new Promise<Answer[]>((ok, no) => {
      const timer = setTimeout(() => { this.waiting.delete(id); no(new Error('the broker did not answer')); }, ANSWER_MS);
      this.waiting.set(id, (answers) => {
        clearTimeout(timer);
        const real = answers.filter((a) => a.error && !/already exists/i.test(a.error)).map((a) => `${a.command}: ${a.error}`);
        if (real.length) no(new Error(real.join('; '))); else ok(answers);
      });
      client.publish(CONTROL, JSON.stringify({ commands: commands.map((c) => ({ ...c, correlationData: id })) }), { qos: 1 }, (e) => { if (e) { clearTimeout(timer); this.waiting.delete(id); no(e); } });
    });
  }

  private async hasOwnRole() {
    const [answer] = await this.command([{ command: 'getClient', username: this.o.username }]);
    return answer?.data?.client?.roles?.some((r) => r.rolename === 'backend') ?? false;
  }

  // The backend's own account is the plugin's administrator: it may give commands, and
  // nothing else. So once, on a new broker, it gives itself the right to publish to the
  // shops' topics.
  // Found on the real broker: when an account's rights change, Mosquitto ends that account's
  // connections ("disconnected: administrative action"), ours included, and the answer to that
  // very command is lost with the connection. So it is asked first whether the role is there
  // (giving it twice is answered "Internal error"); the one command that cuts us off is sent
  // without waiting for its answer, and then we ask again until we are back and have it.
  private ownRole() {
    return (this.own ??= (async () => {
      if (await this.hasOwnRole()) return;
      await this.command([{ command: 'createRole', rolename: 'backend', acls: [{ acltype: 'publishClientSend', topic: 'shop/#', priority: 0, allow: true }] }]);
      this.connect().publish(CONTROL, JSON.stringify({ commands: [{ command: 'addClientRole', username: this.o.username, rolename: 'backend' }] }), { qos: 1 });
      for (let i = 0; i < 20; i++) {
        await sleep(250);
        if (await this.hasOwnRole().catch(() => false)) return;
      }
      throw new Error('the broker did not give the backend its role');
    })().catch((e) => { this.own = undefined; throw e; }));
  }

  // Make sure the shop has its account, and say what a device signs in with.
  async ensure(shopId: string) {
    const username = this.usernameOf(shopId), password = this.passwordOf(shopId);
    if (!this.ready.has(shopId)) {
      await this.ownRole();
      await this.command([
        { command: 'createRole', rolename: username, acls: [{ acltype: 'subscribePattern', topic: `shop/${shopId}`, priority: 0, allow: true }] },
        { command: 'createClient', username, password, roles: [{ rolename: username }] },
      ]);
      this.ready.add(shopId);
    }
    return { username, password };
  }

  async close() { await this.client?.endAsync(true); this.client = undefined; }
}

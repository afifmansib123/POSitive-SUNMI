# Chapter 41: Push to the terminal, and the way to production

Until now a terminal learned of a new price by asking every five minutes, could only be started by a development build that borrowed the owner's sign-in, and the whole system ran on one Mac. This chapter makes the terminal hear a change within a second, makes a device a terminal of a shop by a manager's hand, builds the app that goes on real devices, and prepares the one server production runs on, up to the point where an account, a secret or money is needed. Those are the owner's, and are listed at the end.

Tag `ch41`. One migration (`0017_release`), four routes, one new shared package (`packages/push`), one page changed, a set-up screen and an update screen on the terminal, a release build, `infra/production/`, two workflows.

**How to read this chapter.** Docker, Google Chrome, and for steps 41.12 and 41.13 a Sunmi on the cable (here the V2s: model V2sNC_GL, Android 11, the development shop's handheld T4).

```bash
git diff --stat ch40 ch41
git show ch41:packages/push/src/index.ts
```

Paths in steps 41.2 to 41.5 are inside `apps/backend/`, in 41.6 inside `apps/web/`, in 41.8 to 41.11 inside `apps/pos/`, unless they start with another top folder.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| PL-002, PL-003: push to every device, with polling as the safety net | 41.4 (who may listen), 41.7 (the listener), 41.8 (the terminal), 41.12 (on a device) |
| REL-01: one repository; a release is a tag | 41.15 |
| REL-02: development, test and production, each with its own backend and data | 41.14 (one server is prepared; a second is the same files again, see "Left open") |
| REL-03: each of the three carries a version; a terminal reports its own; the back office lists it | 41.1, 41.2, 41.6 |
| REL-04: a minimum supported version makes an outdated terminal update before selling | 41.2, 41.8, 41.13 |
| REL-05, REL-06: the APK in the Sunmi partner portal; a push task by serial number | 41.11 builds the file; the portal is the owner's (hand tests 57 and 58) |
| REL-07: the same APK serves test and production; binding by the device's serial number | 41.3, 41.10 (and a question for the customer about "remote parameters") |
| REL-08: unsent sales and the number sequence survive an update | 41.13 |
| REL-09: error reports per terminal and version; an alert for unsent sales older than a day or a break in the numbers | 41.2, 41.6, 41.9 |
| AC-19: a new version pushed to the pilot terminals: unsent sales intact, version shown in the back office | 41.13, staged over the cable; the portal's push is hand test 57 |

**The decisions**

1. **A message only wakes the terminal.** The backend already publishes `{ id, action, at, payload }` to the topic `shop/<shop id>` whenever something changes (chapter 9 onwards). The terminal takes one word from it, the `action`, and fetches from the backend as it always did. Nothing is ever read out of a message into the database. So a broker that is away, slow, or lying costs time and nothing else: the five-minute clock of chapter 19 stays exactly as it was.
2. **`sender.ts` still decides when.** `push.ts` hears and calls `sender.wake(action)`; the sender notes it, waits 300 ms for more of the same, and runs one round. Never two rounds at once (chapter 19's rule) is kept without a new line of locking.
3. **The listener is ours, 182 lines, in a package of its own.** A terminal subscribes to one topic and never publishes. That is six kinds of MQTT packet over a WebSocket, which React Native and Node both have without a library. See "Alternatives rejected" for the library.
4. **On a broker anyone can reach, the broker enforces "its own shop".** Development's broker lets anyone in, as before. Production's has accounts (Mosquitto's dynamic security plugin): the backend makes one per shop, allowed to subscribe to that shop's topic and to nothing else, and hands name and password to a terminal of that shop when it asks (`GET /push/access`).
5. **A terminal signs in as itself.** Until now the app signed in with the owner's e-mail and password, written in its source. Now a manager signs in on the device once; the device is given a token of its own, bound to its row in `terminals`, that does not expire and stops working the moment someone signs the terminal out or sets it up again. The manager's password is kept nowhere.
6. **What kind of terminal it is comes from its row**, not from a header the device sends: a handheld's token cannot ask as a counter.
7. **One APK for every backend.** The backend's address is typed at set-up and kept. A release build talks only over TLS, except to the device itself (which is how a release build is tried over the cable).
8. **The version is in each `package.json` and nowhere else**: the Android version name and code, the app's own `APP_VERSION`, the backend's `/health`, the back office's foot of the devices page all read it.
9. **An app older than `MIN_APP_VERSION` does not sell.** It says which version it is and which the shop needs, and goes on sending what it holds. It remembers being told, so it stays stopped without a connection.
10. **Errors go to our own backend** with the terminal's hello, at most five kept on the device. No third service, no account.
11. **Production is one server and one compose file**: Postgres, the broker, the backend, the back office, Caddy as the one door with HTTPS, and a container that dumps the database every night (the owner chose one AWS server, 2026-12-03).

Not in this chapter, and why:

- **Anything that needs an account, a secret or money**: the server, the domain's DNS record, the release key, the GitHub secrets, the Sunmi partner portal. Prepared; listed under "Only the owner can do these".
- **A message that an arriving transfer is on its way** (left by chapter 40): the handheld's stock is fetched within a second when the goods are received; announcing the transfer itself is a new kind of message and a new screen, and nobody asked. Left open.
- **Push to the back office.** A page shows what the backend answered when it was opened (chapter 23); nothing asked for more.
- **Native crashes** (the app dying outside JavaScript): not caught by decision 10. Asked of the customer.

| Step | What it does | The file to understand |
| --- | --- | --- |
| 41.1 | One rule for versions | `packages/documents/src/version.ts` |
| 41.2 | What a terminal says about itself, and what the shop is told | `src/v1/organization/terminal/terminal.service.ts` (two methods) |
| 41.3 | The terminal's own sign-in | the same file (two methods), `context.guard.ts` |
| 41.4 | Who may listen at the broker | `src/v1/platform/push/broker-accounts.ts` |
| 41.5 | Every outcome, as a test | `test/release.e2e-spec.ts`, `test/broker-accounts.e2e-spec.ts` |
| 41.6 | The devices page | `src/app/(office)/shop/devices/Devices.tsx` |
| 41.7 | The listener | `packages/push/src/index.ts` |
| 41.8 | The terminal hears, and the sender decides | `src/push.ts`, `src/sender.ts` |
| 41.9 | Errors nobody caught | `src/errors.ts` |
| 41.10 | Setting a device up | `src/setup.ts` |
| 41.11 | The release build | `scripts/release.sh`, `android/app/build.gradle` |
| 41.12 | On the device: a price in seconds, and the broker away | the check script's output |
| 41.13 | On the device: errors, an old app, set-up, signing out, the update | the check scripts' output |
| 41.14 | Production on one server | `infra/production/docker-compose.yml` |
| 41.15 | CI and the release tag | `.github/workflows/ci.yml` |

---

## 41.1 One rule for versions

**Why.** Three programs say their version, two of them compare versions (the backend for the alert, the terminal to know whether it may sell), and Android wants the same version as one whole number. One function for each question, in the package both sides already share.

```bash
pnpm --filter @positive/documents test
```

**The file to understand:** `packages/documents/src/version.ts`.

```ts
// Versions of the three apps (REL-03): "1.4.2", three whole numbers. Shared because the
// terminal decides with it whether it is too old to sell (REL-04) and the backend says with it
// which terminals are behind.
export const VERSION_PATTERN = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

const parts = (v: string) => (VERSION_PATTERN.test(v) ? v.split('.').map(Number) : null);

// Below zero: a is older. Zero: the same. Above: a is newer. A text that is not a version is
// older than every version: a terminal that cannot say what it runs is treated as behind.
export function compareVersions(a: string, b: string): number {
  const x = parts(a), y = parts(b);
  if (!x || !y) return x ? 1 : y ? -1 : 0;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return 0;
}
export const isOlder = (version: string | null | undefined, than: string) => compareVersions(version ?? '', than) < 0;

// What Android calls versionCode: one whole number that grows with the version.
export function versionCode(v: string): number {
  const p = parts(v);
  if (!p) throw new Error(`not a version: ${v}`);
  return p[0]! * 1_000_000 + p[1]! * 1000 + p[2]!;
}
```

**What to notice.**

- **Numbers, compared as numbers.** `0.10.0` is newer than `0.9.0`; compared as text it would be older.
- **`versionCode` is what Android compares** when it decides whether an APK is an update: 0.1.0 is 1000, 1.2.3 is 1002003. `android/app/build.gradle` computes the same figure in Groovy; the comment there names this function.
- **No pre-release tags.** `VERSION_PATTERN` refuses `0.1.0-beta`. A release is a tag of three numbers.

**Written the same way.**

| File | What to notice |
| --- | --- |
| `apps/backend/src/config/version.ts` | reads the backend's `package.json` once; `/v1/health` answers `{ status, version, time }` |
| `apps/web/src/lib/version.ts` | the back office's own |
| `apps/pos/src/version.ts` | the app's; the bundle is built from it (step 41.11 has the mistake this caused) |
| `packages/documents/test/version.spec.ts` | the cases: equal, each of the three places, 0.10 against 0.9, what is not a version |

**Check.**

```text
 Test Files  4 passed (4)
      Tests  53 passed (53)
```

---

## 41.2 What a terminal says about itself, and what the shop is told

**Why.** The back office must list each terminal's version (REL-03) and raise a hand when a terminal holds sales older than a day or its numbers have a break (REL-09). The backend cannot see into a terminal: the terminal has to say. It says so in one small request, after every fetch.

```bash
cd apps/backend
# src/v1/organization/terminal/schemas/terminal.schema.ts: six columns and the table terminal_errors
pnpm db:generate --name release && pnpm db:migrate
```

**The part to understand:** in `src/v1/organization/terminal/terminal.service.ts`.

```ts
  // ---------- what a terminal says about itself, and what the shop is told (REL-03, REL-04, REL-09) ----------

  // The terminal's hello: the app it runs, what it still holds, the errors it caught. Stored
  // on its row without raising `version` (nobody edited the terminal). The answer tells it
  // the oldest app that may still sell.
  async hello(ctx: RequestContext, dto: Hello) {
    if (!ctx.shopId || !ctx.terminalId) throw new AppError('TERMINAL_NOT_BOUND');
    await this.db.update(terminals)
      .set({ appVersion: dto.appVersion, lastSeenAt: new Date(), waiting: dto.waiting, waitingSince: dto.waiting && dto.waitingSince ? new Date(dto.waitingSince) : null })
      .where(eq(terminals.id, ctx.terminalId));
    if (dto.errors.length) {
      await this.db.insert(terminalErrors)
        .values(dto.errors.map((e) => ({ id: e.id, shopId: ctx.shopId!, terminalId: ctx.terminalId!, appVersion: dto.appVersion, at: new Date(e.at), fatal: e.fatal, message: e.message.slice(0, 500), stack: e.stack?.slice(0, 4000) })))
        .onConflictDoNothing({ target: terminalErrors.id });
    }
    return { minAppVersion: env.MIN_APP_VERSION, received: dto.errors.map((e) => e.id) };
  }

  // Each terminal of the shop as the back office shows it, with what somebody should look at:
  //   old      its app is older than the oldest that may sell
  //   unsent   it said it holds documents made more than a day ago
  //   silent   a shift is open on it and it has not been heard for a day (it cannot tell us
  //            what it holds, so this is the only sign of a terminal selling with no connection)
  //   gap      numbers are missing or repeated in its invoices or credit notes (TAX-05, TAX-06)
  // It only reads.
  async health(shopId: string) {
    const list = await this.list(shopId);
    const open = new Set(((await this.db.execute(sql`select terminal_id from shifts where shop_id = ${shopId} and closed_at is null`)).rows as { terminal_id: string }[]).map((r) => r.terminal_id));
    const broken = new Set<string>();
    for (const kind of ['invoices', 'creditNotes'] as const) {
      for (const s of await sequenceReport(this.db, shopId, kind)) if (s.gaps.length || s.repeats.length) broken.add(s.terminalId);
    }
    const errors = await this.db.select().from(terminalErrors).where(eq(terminalErrors.shopId, shopId)).orderBy(desc(terminalErrors.at)).limit(50);
    const now = Date.now();
    return {
      minAppVersion: env.MIN_APP_VERSION,
      terminals: list.map((t) => {
        const alerts: ('old' | 'unsent' | 'silent' | 'gap')[] = [];
        if (env.MIN_APP_VERSION !== '0.0.0' && t.appVersion && isOlder(t.appVersion, env.MIN_APP_VERSION)) alerts.push('old');
        if (t.waiting > 0 && t.waitingSince && now - t.waitingSince.getTime() > DAY_MS) alerts.push('unsent');
        if (open.has(t.id) && (!t.lastSeenAt || now - t.lastSeenAt.getTime() > DAY_MS)) alerts.push('silent');
        if (broken.has(t.id)) alerts.push('gap');
        return {
          id: t.id, version: t.version, code: t.code, name: t.name, serial: t.serial, deviceType: t.deviceType,
          appVersion: t.appVersion, lastSeenAt: t.lastSeenAt, waiting: t.waiting, waitingSince: t.waitingSince,
          activated: t.activatedAt !== null, shiftOpen: open.has(t.id), alerts,
          errors: errors.filter((e) => e.terminalId === t.id).slice(0, 5).map((e) => ({ id: e.id, at: e.at, appVersion: e.appVersion, fatal: e.fatal, message: e.message, stack: e.stack })),
        };
      }),
    };
  }
}
```

**What to notice.**

- **`hello` does not raise `version`.** Nobody edited the terminal; a page that loaded it must still be able to save it.
- **The answer carries `minAppVersion`.** The terminal is told at every hello; it needs no second request and no push for it.
- **An error has an id the terminal made.** The same hello sent twice stores it once (`onConflictDoNothing`), and `received` tells the terminal which it may forget.
- **`health` only reads.** `gap` is chapter 7's `sequenceReport`, the same function the VAT pages use; nothing about numbers is worked out a second time.
- **`silent` exists because `unsent` cannot be trusted alone.** A terminal that is selling with no connection cannot say what it holds. A shift open and no word for a day is the only sign the backend has of it.
- **`old` is not raised while the minimum is `0.0.0`**: no minimum was set.

**Written around it.**

| File | What to notice |
| --- | --- |
| `drizzle/0017_release.sql` | generated; nothing written by hand: every new column has a default or may be empty |
| `terminal.controller.ts` | `PUT terminals/current/state` (the terminal, no permission: it speaks of itself) and `GET terminals/health` (whoever is in the shop, like the list of terminals beside it; declared before the routes with a parameter, because a route is matched in the order it is written). The hello's schema is here: three numbers for a version, at most five errors, a message of at most 2,000 characters (500 are stored) |
| `src/config/env.ts` | `MIN_APP_VERSION`, three numbers, default `0.0.0` |
| `apps/backend/scripts/dev.py` | `terminals` prints this answer for the development shop; `price`, `signout`, `closeshift` are for the checks on the device |

**Check.** Part of step 41.5.

---

## 41.3 The terminal's own sign-in

**Why.** The development app signed in with the owner's e-mail and password, written into its source. A release build cannot carry anyone's password, and a terminal that is lost must be shut out without changing the owner's. So a terminal gets a sign-in of its own, which one click ends.

**The part to understand:** in the same file.

```ts
  // ---------- the terminal's own sign-in (chapter 41) ----------

  // A manager, signed in on the device as themselves, makes it a terminal of the shop: the
  // answer is a token the device keeps. It does not expire; it stops working when someone
  // activates the device again or signs it out, because both raise `tokenVersion`.
  //
  // The token is of an account made for this one device: it can enter this shop only, owns
  // nothing, and has no phone, e-mail or usable password, so nobody can sign in as it. That
  // keeps the rule of the whole backend (a request comes from an account that may enter the
  // shop) without a second kind of caller.
  // The token is in this answer and nowhere else: not in the audit trail, not in a log.
  async activate(ctx: RequestContext, id: string) {
    const shopId = ctx.shopId!;
    const issued = await this.db.transaction(async (tx) => {
      const [terminal] = await tx.select().from(terminals).where(and(eq(terminals.id, id), eq(terminals.shopId, shopId))).for('update');
      if (!terminal) throw new AppError('NOT_FOUND');
      let deviceAccountId = terminal.deviceAccountId;
      if (!deviceAccountId) {
        const [account] = await tx.insert(accounts).values({ name: `Terminal ${terminal.serial}`, passwordHash: '-' }).returning({ id: accounts.id });
        deviceAccountId = account!.id;
        await tx.insert(accountShops).values({ accountId: deviceAccountId, shopId, isOwner: false });
      }
      const [after] = await tx.update(terminals)
        .set({ deviceAccountId, tokenVersion: terminal.tokenVersion + 1, activatedAt: new Date(), updatedAt: new Date() })
        .where(eq(terminals.id, id)).returning();
      await this.audit.record(ctx, { action: 'terminal.activate', entity: 'terminal', entityId: id, after: { serial: terminal.serial, signIn: after!.tokenVersion } }, tx);
      return after!;
    });
    // A device that held the sign-in before this one hears it and finds itself refused.
    this.push.publish(shopId, 'terminals.changed', { terminalId: id });
    const token = await this.jwt.signAsync({ sub: issued.deviceAccountId, typ: 'acc', term: issued.id, tv: issued.tokenVersion });
    return { token, terminal: { id: issued.id, serial: issued.serial, code: issued.code, name: issued.name, deviceType: issued.deviceType } };
  }

  // The device's token stops working at once. What the device still holds is not lost: it
  // waits there until a manager sets the device up again.
  async signOut(ctx: RequestContext, id: string) {
    const [after] = await this.db.update(terminals)
      .set({ tokenVersion: sql`${terminals.tokenVersion} + 1`, activatedAt: null, updatedAt: new Date() })
      .where(and(eq(terminals.id, id), eq(terminals.shopId, ctx.shopId!))).returning();
    if (!after) throw new AppError('NOT_FOUND');
    await this.audit.record(ctx, { action: 'terminal.sign_out', entity: 'terminal', entityId: id, after: { serial: after.serial } });
    // Said at once, so that the terminal asks, is refused, and shows that it was signed out.
    this.push.publish(ctx.shopId!, 'terminals.changed', { terminalId: id });
    return { id: after.id, activated: false };
  }
```

**What to notice.**

- **An account per device, not a new kind of caller.** Every route of the backend already asks "is this an account that may enter this shop". The device's account may enter one shop, owns nothing, and has the password hash `-`, which no password matches. Nothing else in the backend had to learn what a terminal is.
- **`tokenVersion` is the off switch.** The token says which sign-in it is (`tv`). Activating again and signing out both add 1; the guard compares. No list of revoked tokens.
- **The row is locked first** (`for('update')`), so two managers setting up the same device get two different numbers and the second one's token is the one that works.
- **The token is in the answer and nowhere else.** The audit trail records that it happened and which number.
- **Both say `terminals.changed`.** A device that held the old sign-in hears it, asks, is refused, and shows that it was signed out: two seconds on the V2s (step 41.13).

**Written around it.** `src/v1/identity/auth/context.guard.ts`:

```ts
    const ownTerminal: string | undefined = typeof account.term === 'string' ? account.term : undefined;
    if (ownTerminal && !(header('x-shop-id') && header('x-terminal-serial'))) throw new AppError('TERMINAL_SIGNED_OUT');

    // 2. The shop: the account must be allowed in
    const shopId = header('x-shop-id');
    if (shopId) {
      if (!UUID.test(shopId)) throw new AppError('NO_SHOP_ACCESS');
      const [access] = await this.db
        .select()
        .from(accountShops)
        .where(and(eq(accountShops.accountId, ctx.accountId), eq(accountShops.shopId, shopId)));
      if (!access) throw new AppError('NO_SHOP_ACCESS');
      ctx.shopId = shopId;
      ctx.isOwner = access.isOwner;

      // 3. The terminal: must be bound to this shop
      const serial = header('x-terminal-serial');
      if (serial) {
        const [terminal] = await this.db
          .select({ id: terminals.id, deviceType: terminals.deviceType, tokenVersion: terminals.tokenVersion })
          .from(terminals)
          .where(and(eq(terminals.serial, serial), eq(terminals.shopId, shopId)));
        if (!terminal) throw new AppError('TERMINAL_NOT_BOUND');
        ctx.terminalId = terminal.id;
        if (ownTerminal) {
          if (terminal.id !== ownTerminal || terminal.tokenVersion !== account.tv) throw new AppError('TERMINAL_SIGNED_OUT');
          ctx.client = CLIENTS[terminal.deviceType] ?? 'POS';
        }
      }

      // 4. The employee: on the POS from the PIN token, on the web from the account
```

- A terminal's token is good only **with** its shop and its serial in the headers, and only for **its** terminal at **this** sign-in number. Anything else is `TERMINAL_SIGNED_OUT`, a new error with English and Bangla words.
- **`ctx.client` is the terminal's kind from its row** when the token is a terminal's. The header `x-device-type` is still read for the owner's sign-in in development.
- The employee at the terminal is still who typed the PIN (chapter 17): the terminal's token says which device, never which person.

**Check.** Part of step 41.5.

---

## 41.4 Who may listen at the broker

**Why.** The topic `shop/<id>` says only "something changed", but on a broker with no accounts any device that knows a shop's id can listen to it, and can publish to it. Development's broker is on the Mac; production's is on the internet.

```bash
docker compose up -d        # now three: postgres, mqtt (1883 and 9001), mqtt-accounts (1885 and 9002)
```

**The file to understand:** `src/v1/platform/push/broker-accounts.ts`.

```ts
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
```

**What to notice.**

- **Nothing is stored.** A shop's password is an HMAC of its id under `MQTT_DEVICE_SECRET`. The same shop is always given the same one, a backend that restarts knows them all, and the database holds no broker passwords.
- **`subscribePattern`, one topic, no wildcard.** The shop's account can listen to `shop/<its id>`. It cannot publish anywhere.
- **Every command is "make sure there is".** "Already exists" is success, so a second backend, or the same one after a restart, does no harm.
- **Three things the real broker taught**, each in a comment where it bit: a command sent before the broker confirmed our subscription is carried out and answered to nobody; giving a role twice is answered "Internal error"; and changing an account's own rights ends that account's connection, with the answer to that very command. The first version of this class passed against my idea of the broker and failed against Mosquitto.
- **A terminal that is signed out still knows its shop's broker password.** It could go on hearing "something changed in this shop", and nothing else: no data travels there. Changing `MQTT_DEVICE_SECRET` changes every shop's password. See "Left open".

**Written around it.**

| File | What to notice |
| --- | --- |
| `push.service.ts` | `access(shopId)`: `{ url, topic, username, password }`; with an open broker the last two are null. A broker that will not make the account is `PUSH_UNAVAILABLE` (503), and the terminal goes on polling |
| `push.controller.ts` | `GET /push/access`, for whoever is in the shop |
| `src/config/env.ts` | `MQTT_DEVICE_URL` (where a DEVICE finds the broker: not the backend's own address for it), `MQTT_ACCOUNTS` (`open` or `dynsec`), and `dynsec` refuses to start without its three values |
| `infra/mosquitto.conf` | development: a second listener, 9001, as a WebSocket |
| `infra/mosquitto-accounts.conf` | the broker with accounts; `docker-compose.yml` starts it on 1885 and 9002 so the test below talks to a real one |

**Check.** Part of step 41.5.

---

## 41.5 Every outcome, as a test

**Why.** The rule of every chapter. The broker's accounts are tested against the real broker with accounts, not a stand-in: the three faults of step 41.4 exist only there.

```bash
cd apps/backend
pnpm test:e2e test/release.e2e-spec.ts test/broker-accounts.e2e-spec.ts
```

**The file to understand:** `test/broker-accounts.e2e-spec.ts`.

```ts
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
```

**What to notice.**

- **A second backend object on the same broker** is the restart: it must find what the first made and change nothing.
- **"May not" is read as the broker says it**: a subscription that is refused comes back as code 128, which the client library throws.
- **The shop's account publishes and nobody hears**: the test listens with the backend's own account to see that nothing arrived.

**Written the same way.** `test/release.e2e-spec.ts`, 17 tests: activation gives a token and the audit trail does not hold it; a cashier, another shop and a terminal that is not there are refused; with its token the device is that terminal (it can ask who is at the till and take a PIN) and nothing else: not without its shop and serial, not as another terminal, not in another shop; saying it is the back office does not make it one; activated again, the old token is dead and the same account is used; signed out, it is refused at once and can be set up again; the hello is stored and answered with the minimum; what is not a version, a count below nothing, a sixth error and whoever is no terminal are refused; an error is kept once, however often it is sent; `old`, `unsent` (not for something an hour old, and not once it is sent), `silent` and `gap` (numbers 1 and 3 arrived, 2 did not), each from data the test made; `/push/access` for an open broker; `/health` says which version answers.

**Check.**

```text
 Test Files  2 passed (2)
      Tests  23 passed (23)
```

---

## 41.6 The devices page

**Why.** REL-03: "the back office lists the version per terminal". And what `health` found must be in front of somebody.

**The file to understand:** `src/app/(office)/shop/devices/Devices.tsx`.

```tsx
'use client';

import { type ReactNode, useState } from 'react';
import { api } from '@/lib/api';
import type { DevicesHealth, TerminalHealth } from '@/lib/types';
import { Button, Field, Notice, Remove } from '@/ui/bits';
import { Tabs, useActs } from '@/ui/rows';
import { useWords } from '@/ui/Words';
import { SHOP_TABS } from '../tabs';

// The terminals of the shop (WS-100). A terminal binds itself, at its first sign-in; here it is
// given a name people know it by. Its code is in its invoice numbers and is never edited.
//
// Chapter 41: each terminal with what it last said about itself (its app, when, what it still
// holds, the errors it caught) and what the backend says needs a look. The page decides none
// of that: `alerts` is the backend's list and each is shown with its words.
export function Devices(props: { health: DevicesHealth; web: string; backend: string }) {
  const { t, can } = useWords();
  const edit = can('DEVICES_EDIT');
  const [health, setHealth] = useState(props.health);
  const { busy, act, saidAt } = useActs(async () => setHealth(await api<DevicesHealth>('GET', '/terminals/health')));
  const min = health.minAppVersion;
  return (
    <>
      <Tabs tabs={SHOP_TABS} here="devices" />
      {edit ? null : <Notice id="read-only" bad={false}>{t('notAllowedHere')}</Notice>}
      <section className="card">
        <p className="muted">{t('devicesIntro')}</p>
        {health.terminals.length === 0 ? <p data-testid="no-devices">{t('noDevices')}</p> : null}
        {health.terminals.map((d) => (
          <DeviceRow
            key={`${d.id}:${d.version}`} d={d} min={min} edit={edit} busy={busy} said={saidAt(d.id)}
            onSave={(name) => act(d.id, () => api('PATCH', `/terminals/${d.id}`, { name, version: d.version }))}
            onSignOut={() => act(d.id, () => api('DELETE', `/terminals/${d.id}/activation`))}
          />
        ))}
        <p className="muted" data-testid="versions">{t('versionsLine', { web: props.web, backend: props.backend, min: min === '0.0.0' ? t('versionsAny') : min })}</p>
      </section>
    </>
  );
}

function DeviceRow({ d, min, edit, busy, said, onSave, onSignOut }: { d: TerminalHealth; min: string; edit: boolean; busy: boolean; said: ReactNode; onSave: (name: string) => void; onSignOut: () => void }) {
  const { t, when } = useWords();
  const [name, setName] = useState(d.name);
  const [problem, setProblem] = useState(false);
  const id = `device-${d.code}`;
  const save = () => {
    setProblem(!name.trim());
    if (name.trim()) onSave(name.trim());
  };
  return (
    <div className="variant" data-testid="device" data-code={d.code}>
      {d.alerts.map((a) => <Notice key={a} id={`${id}-alert-${a}`} bad>{t(`alert_${a}`, { v: min })}</Notice>)}
      <div className="grid">
        <div className="field"><span>{t('deviceCode')}</span><output data-testid={`${id}-code`}>{d.code}</output></div>
        <Field id={`${id}-name`} label={t('deviceName')} value={name} onChange={setName} error={problem ? t('needAName') : null} disabled={!edit || busy} />
        <div className="field"><span>{t('deviceType')}</span><output data-testid={`${id}-type`}>{t(d.deviceType === 'handheld' ? 'device_handheld' : 'device_counter')}</output></div>
        <div className="field"><span>{t('serial')}</span><output data-testid={`${id}-serial`}>{d.serial}</output></div>
        <div className="field"><span>{t('appVersion')}</span><output data-testid={`${id}-version`}>{d.appVersion ?? '-'}</output></div>
        <div className="field"><span>{t('deviceSeen')}</span><output data-testid={`${id}-seen`}>{d.lastSeenAt ? when(d.lastSeenAt) : t('deviceNever')}</output></div>
        <div className="field"><span>{t('deviceWaiting')}</span><output data-testid={`${id}-waiting`}>{d.waiting && d.waitingSince ? t('deviceWaitingSince', { n: d.waiting, when: when(d.waitingSince) }) : String(d.waiting)}</output></div>
        <div className="field"><span>{t('deviceSignedIn')}</span><output data-testid={`${id}-activated`}>{t(d.activated ? 'yes' : 'no')}</output></div>
        {edit ? (
          <div className="field actions">
            <Button id={`${id}-save`} disabled={busy} onClick={save}>{t('save')}</Button>
            {d.activated ? <Remove id={`${id}-sign-out`} label={t('deviceSignOut')} sure={t('deviceSignOutSure')} disabled={busy} onConfirm={onSignOut} /> : null}
          </div>
        ) : null}
      </div>
      {d.errors.length ? (
        <details data-testid={`${id}-errors`}>
          <summary>{t('deviceErrors', { n: d.errors.length })}</summary>
          {d.errors.map((e) => (
            <div key={e.id} className="field" data-testid={`${id}-error`}>
              <span>{when(e.at)} · {e.appVersion ?? '-'}{e.fatal ? ` · ${t('deviceErrorFatal')}` : ''}</span>
              <output>{e.message}</output>
              {e.stack ? <pre className="muted">{e.stack}</pre> : null}
            </div>
          ))}
        </details>
      ) : null}
      {said}
    </div>
  );
}
```

**What to notice.**

- **The page draws `GET /terminals/health` and decides nothing**: an alert is on the page because the backend put it in `alerts`.
- **"Sign out" asks on the button itself** (`Remove`, chapter 23's rule): it ends a terminal's sign-in at once.
- **The versions line** at the foot: the back office's own, the backend's (from the same answer's health request), and the minimum.
- **Words with a blank in them** go through `t(word, { fill })`. My first version filled the blanks by hand and the check failed on text with `{n}` still in it.

**Written around it.** `page.tsx` (the server side: `load('/terminals/health')`), `src/lib/types.ts` (`TerminalHealth`), `src/lib/words.ts` (the alerts' words, English and Bangla).

**Check.** `e2e/17-devices.spec.ts`, three checks: a terminal that never spoke, then one that said what it runs and holds, with what needs a look said in words; a terminal is signed out, asked once more on the button, its token stops working at the backend and the other terminal goes on; who may not change devices sees them and is offered neither a name to change nor a sign-out.

```text
  ✓  38 e2e/17-devices.spec.ts:19:1 › devices: a terminal that never spoke, then one that said what it runs and holds; what needs a look is said in words (840ms)
  ✓  39 e2e/17-devices.spec.ts:72:1 › devices: a terminal is signed out, asked once more on the button; its token stops working and the other terminal goes on (771ms)
  ✓  40 e2e/17-devices.spec.ts:102:1 › devices: who may not change devices sees them, and is offered neither a name to change nor a sign-out (635ms)
  88 passed (5.2m)
```

---

## 41.7 The listener

**Why.** Decision 3. The app needs to hear one topic. It must run inside React Native (no Node, no native module), and the same code must be testable on the Mac against the real broker.

```bash
mkdir packages/push        # package.json, tsconfig.json, src/index.ts, test/listen.spec.ts
pnpm install
pnpm -w build:packages     # the script picks a new package up by itself
```

**The file to understand:** `packages/push/src/index.ts`.

```ts
// A terminal's ear at the broker (PL-002, chapter 41).
//
// The backend publishes "something changed in shop X" to an MQTT broker. A terminal wants to
// hear that for its own shop, and nothing more: it never publishes, and a message only tells it
// to go and fetch. So this is the listening tenth of an MQTT client, written out: six kinds of
// packet of MQTT 3.1.1, carried inside a WebSocket, which is the one kind of socket a React
// Native app and Node both have without a library.
//
// No runtime dependencies and nothing of Node: it runs inside the Android app. The tests run
// the same code on the Mac against the real broker.

export interface Access { url: string; topic: string; username?: string | null; password?: string | null }
export interface Options {
  // Asked before every connection: where the broker is and what to sign in with. It may fail
  // (no connection, not signed in); then the next try asks again.
  access: () => Promise<Access>;
  clientId: string;
  onMessage: (topic: string, text: string) => void;
  // true: connected and subscribed, messages will arrive. false: not any more, and why.
  onState: (listening: boolean, why?: string) => void;
  keepAliveSec?: number; // the broker ends a connection it has not heard from for 1.5 times this
  retryMs?: number; // the first wait before trying again; doubled each time
  retryMaxMs?: number; // up to this
}
export interface Listener { close: () => void }

// ---------- bytes ----------
export function utf8(text: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    let c = text.charCodeAt(i);
    // two halves of one character beyond U+FFFF
    if (c >= 0xd800 && c < 0xdc00 && i + 1 < text.length) c = 0x10000 + ((c - 0xd800) << 10) + (text.charCodeAt(++i) - 0xdc00);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return out;
}
export function fromUtf8(b: Uint8Array, from = 0, to = b.length): string {
  let out = '';
  for (let i = from; i < to;) {
    const a = b[i++]!;
    let c: number;
    if (a < 0x80) c = a;
    else if (a < 0xe0) c = ((a & 31) << 6) | (b[i++]! & 63);
    else if (a < 0xf0) c = ((a & 15) << 12) | ((b[i++]! & 63) << 6) | (b[i++]! & 63);
    else c = ((a & 7) << 18) | ((b[i++]! & 63) << 12) | ((b[i++]! & 63) << 6) | (b[i++]! & 63);
    out += c < 0x10000 ? String.fromCharCode(c) : String.fromCharCode(0xd800 + ((c - 0x10000) >> 10), 0xdc00 + ((c - 0x10000) & 1023));
  }
  return out;
}
// A text in a packet: its length in two bytes, then the text.
const text = (s: string) => { const b = utf8(s); return [b.length >> 8, b.length & 255, ...b]; };
// A packet: its kind, the length of the rest (seven bits a byte, the eighth says "more"), the rest.
export function packet(kind: number, rest: number[]): Uint8Array<ArrayBuffer> {
  const length: number[] = [];
  let n = rest.length;
  do { const seven = n % 128; n = Math.floor(n / 128); length.push(n > 0 ? seven | 128 : seven); } while (n > 0);
  return new Uint8Array([kind, ...length, ...rest]);
}
export const CONNECT = (clientId: string, keepAliveSec: number, username?: string | null, password?: string | null) =>
  // "MQTT", level 4 (3.1.1); flags: a clean session, and whether a name and a password follow
  packet(0x10, [...text('MQTT'), 4, 2 | (username ? 0x80 : 0) | (username && password ? 0x40 : 0), keepAliveSec >> 8, keepAliveSec & 255,
    ...text(clientId), ...(username ? text(username) : []), ...(username && password ? text(password) : [])]);
// Quality 1: the broker sends a message again until we say we have it.
export const SUBSCRIBE = (id: number, topic: string) => packet(0x82, [id >> 8, id & 255, ...text(topic), 1]);
export const PUBACK = (id: number) => packet(0x40, [id >> 8, id & 255]);
export const PINGREQ = () => packet(0xc0, []);

export interface Packet { kind: number; flags: number; body: Uint8Array }
// Take whole packets off the front of what has arrived. A WebSocket frame may hold several
// packets, or part of one: what is not yet whole is given back to wait for the rest.
export function take(buffer: Uint8Array): { packets: Packet[]; rest: Uint8Array } {
  const packets: Packet[] = [];
  let at = 0;
  for (;;) {
    if (buffer.length - at < 2) break;
    let length = 0, used = 0, more = true;
    while (more && at + 1 + used < buffer.length && used < 4) {
      const byte = buffer[at + 1 + used]!;
      length += (byte & 127) * 128 ** used++;
      more = (byte & 128) !== 0;
    }
    if (more && used === 4) throw new Error('not MQTT');
    if (more || buffer.length - at < 1 + used + length) break;
    const start = at + 1 + used;
    packets.push({ kind: buffer[at]! >> 4, flags: buffer[at]! & 15, body: buffer.subarray(start, start + length) });
    at = start + length;
  }
  return { packets, rest: buffer.subarray(at) };
}
// A message for us: its topic, its text, and (quality 1) the number to answer with.
export function publish(p: Packet): { topic: string; text: string; id: number | null } {
  const n = (p.body[0]! << 8) | p.body[1]!;
  const acked = ((p.flags >> 1) & 3) > 0;
  const id = acked ? (p.body[2 + n]! << 8) | p.body[3 + n]! : null;
  return { topic: fromUtf8(p.body, 2, 2 + n), text: fromUtf8(p.body, 2 + n + (acked ? 2 : 0)), id };
}

const MAX_WAITING = 1_000_000; // bytes of an unfinished packet we are willing to hold

// ---------- the listener ----------
// Connects, subscribes to the one topic, and stays: when the connection ends, for any reason,
// it says so and tries again, waiting longer each time. It never gives up and never throws:
// a terminal without it still has its clock (sender.ts).
export function listen(o: Options): Listener {
  const keepAlive = o.keepAliveSec ?? 60;
  const retry = o.retryMs ?? 2000, retryMax = o.retryMaxMs ?? 60_000;
  let socket: WebSocket | null = null;
  let closed = false, listening = false, tries = 0;
  let again: ReturnType<typeof setTimeout> | null = null;
  let ping: ReturnType<typeof setInterval> | null = null;
  let heard = 0;

  const lost = (why: string) => {
    if (ping) clearInterval(ping);
    ping = null;
    const was = socket;
    socket = null; // before close(): its `onclose` must find that this socket is no longer ours
    try { was?.close(); } catch { /* it was not open */ }
    if (listening || tries === 0) o.onState(false, why);
    listening = false;
    if (closed) return;
    again = setTimeout(open, Math.min(retryMax, retry * 2 ** tries++));
  };

  const open = async () => {
    again = null;
    let access: Access;
    try { access = await o.access(); } catch { return lost('no access'); }
    if (closed) return;
    let ws: WebSocket;
    try { ws = new WebSocket(access.url, ['mqtt']); } catch { return lost('bad address'); }
    socket = ws;
    ws.binaryType = 'arraybuffer';
    let waiting: Uint8Array = new Uint8Array(0);
    const send = (bytes: Uint8Array<ArrayBuffer>) => { try { ws.send(bytes); } catch { /* closing: onclose follows */ } };
    ws.onopen = () => { heard = Date.now(); send(CONNECT(o.clientId, keepAlive, access.username, access.password)); };
    ws.onerror = () => {}; // `onclose` follows, and is where we act
    ws.onclose = () => { if (socket === ws) lost('closed'); };
    ws.onmessage = (e: MessageEvent) => {
      if (socket !== ws || !(e.data instanceof ArrayBuffer)) return;
      heard = Date.now();
      const joined = new Uint8Array(waiting.length + e.data.byteLength);
      joined.set(waiting);
      joined.set(new Uint8Array(e.data), waiting.length);
      let packets: Packet[];
      try { ({ packets, rest: waiting } = take(joined)); } catch { return lost('not MQTT'); }
      if (waiting.length > MAX_WAITING) return lost('too large');
      for (const p of packets) {
        if (socket !== ws) return;
        if (p.kind === 2) { // CONNACK: the second byte says whether we are in
          if (p.body[1] !== 0) return lost('refused');
          send(SUBSCRIBE(1, access.topic));
        } else if (p.kind === 9) { // SUBACK: 128 means "you may not hear that"
          if (p.body[2] === 128) return lost('not allowed');
          listening = true;
          tries = 0;
          // Half the time the broker allows: one lost ping does not cost the connection.
          ping = setInterval(() => { if (Date.now() - heard > keepAlive * 1000) lost('silent'); else send(PINGREQ()); }, keepAlive * 500);
          o.onState(true);
        } else if (p.kind === 3) {
          const m = publish(p);
          if (m.id !== null) send(PUBACK(m.id));
          try { o.onMessage(m.topic, m.text); } catch { /* the listener's own trouble */ }
        }
        // 13, PINGRESP: being heard is all it is for
      }
    };
  };

  open();
  return {
    close: () => {
      closed = true;
      if (again) clearTimeout(again);
      if (socket) lost('closed by us'); else if (ping) clearInterval(ping);
    },
  };
}
```

**What to notice.**

- **Six packets.** CONNECT, SUBSCRIBE, PUBACK and PINGREQ go out; CONNACK, SUBACK, PUBLISH and PINGRESP come in. `packet()` writes MQTT's length (seven bits a byte) and `take()` reads it back.
- **`take` gives back what is not yet whole.** A WebSocket frame may hold three packets or half of one. The test feeds one packet in three pieces.
- **`access` is asked before every connection**, not once: a shop's password can change, a terminal can be signed out, and the backend may be the thing that is away.
- **Quality 1, a clean session.** A message is acknowledged; what was said while we were away is not kept for us. That is on purpose: the terminal fetches everything when it hears the broker again (step 41.8), which answers every message it missed at once.
- **`socket = null` before `close()`**: the socket's own `onclose` must find that it is no longer ours, or one loss is counted twice and two connections are opened.
- **Silence is a loss.** A ping goes out at half the keep-alive; if nothing at all was heard for a whole keep-alive, the connection is given up and made again. A cable pulled out does not close a socket.
- **It never throws and never stops trying**: 2 s, 4 s, 8 s, up to a minute.
- **`utf8` is written out** because the package may use nothing of Node, and `TextEncoder` is not in every React Native.

**Check.** `test/listen.spec.ts` runs it on the Mac against both brokers of `docker compose`: 14 tests. Among them: CONNECT and SUBSCRIBE byte for byte as the standard writes them; two packets in one piece and one packet in three pieces; a message of 70,000 bytes with Bangla in it; a hundred messages at once, all arriving in order, each once; the broker going away and coming back (through a door the test owns, a small TCP relay); a connection that is open and dead, noticed by the ping; nobody to ask where the broker is; a wrong password is "refused", another shop's topic is "not allowed".

```text
 Test Files  1 passed (1)
      Tests  14 passed (14)
```

---

## 41.8 The terminal hears, and the sender decides

**Why.** Decisions 1 and 2.

**The file to understand:** `src/push.ts`.

```ts
import { listen, type Listener } from '@positive/push';
import { api, terminalSerial } from './api';
import { uuid } from './id';
import * as sender from './sender';

// The terminal's ear at the broker (PL-002, chapter 41). The backend says "something changed
// in this shop"; this file hears it and tells the sender, which decides what to fetch and
// when. Nothing is ever taken from a message but its `action`: what changed is fetched from
// the backend, as it always was. So a broker that is away, slow or wrong costs nothing but
// time: the sender's clock still looks every few minutes.
let listener: Listener | null = null;
// Counted, because Android's log joins lines that are the same ("identical 2 lines"): five
// changes heard were three lines, and a check that counted them said two were lost.
let heard = 0;
const say = (value: unknown) => console.log(`POSITIVE_PUSH ${JSON.stringify(value)}`);

export function start() {
  listener?.close();
  listener = listen({
    // Asked of the backend before every connection: the broker's address for a device, this
    // shop's topic, and the shop's name and password where the broker has accounts.
    access: () => api('/push/access', { timeoutMs: 8000 }),
    // Two connections under one name end each other: the serial says whose it is, the rest makes it one.
    clientId: `pos-${terminalSerial()}-${uuid().slice(0, 8)}`,
    onMessage: (_topic, text) => {
      let action = '';
      try { action = String((JSON.parse(text) as { action?: unknown }).action ?? ''); } catch { /* not ours */ }
      say({ heard: action, n: ++heard });
      sender.wake(action);
    },
    onState: (listening, why) => {
      say(listening ? { listening: true } : { listening: false, why });
      sender.live(listening);
    },
  });
}
export const stop = () => { listener?.close(); listener = null; sender.live(false); };
```

**What to notice.**

- **Only `action` is taken**, and a text that is not JSON wakes the sender with an empty word, which fetches everything.
- **The client id has the terminal's serial and a random tail.** A broker ends an older connection of the same name; a terminal that reconnects while its old socket is half dead would cut itself off, again and again.
- **The log line is numbered.** See "Mistakes".

**Written around it:** in `src/sender.ts`.

```ts
type Part = 'catalogue' | 'stock' | 'settings' | 'staff';
const PARTS: Record<string, Part[]> = {
  'catalogue.changed': ['catalogue'], 'stock.changed': ['stock'], 'settings.changed': ['settings'],
  'employees.changed': ['staff'], 'permissions.changed': ['staff'],
  'payment.updated': [], // a payment at a provider: the sale that waits for it asks by itself
};
const wanted = new Set<string>(); // what was heard and not yet answered by a fetch
let wakeTimer: ReturnType<typeof setTimeout> | null = null;
const ALL = 'all';

// Heard from the broker: `action` changed. It is noted and a round is asked for; the round
// decides. Many messages in a moment (a list of prices saved) are answered by one fetch.
export function wake(action: string) {
  wanted.add(action in PARTS ? action : ALL);
  if (wakeTimer) return;
  wakeTimer = setTimeout(() => { wakeTimer = null; round(true).catch(() => {}); }, WAKE_MS);
}
// The broker is heard, or no longer. Heard again after a silence: whatever was said meanwhile
// was not said to us, so everything is fetched.
export function live(on: boolean) {
  if (on === status.live) return;
  set({ live: on });
  // (Not when everything was fetched a moment ago, as at the start of the app.)
  if (on && Date.now() - lastSync > FRESH_MS) wake(ALL);
}
```

- **`PARTS` says which fetch answers which word.** `catalogue.changed` fetches the catalogue feed from the cursor (one row, 130 ms on the V2s). A word the app does not know fetches everything: an old app with a new backend is slow, never wrong.
- **300 ms** is how long the first message waits for others. Five price changes in two and a half seconds were five messages and two fetches (step 41.12).
- **`live(true)` after a silence fetches everything**: whatever was said meanwhile was not said to us.
- In `round()`: what was noted is cleared **before** the fetch. A message that arrives during the fetch is about something newer and must stay noted; `finally` starts one more round for it.
- `round()` does nothing on a device that is not a terminal (`needsSetup()`).
- After every fetch of everything, `hello()` (step 41.9); its answer's `minAppVersion` is kept in `meta`, and `Status.mustUpdate` is read from there.

| File | What to notice |
| --- | --- |
| `src/boot.ts` | what the app does when it starts, now outside the development screen: a release build has none |
| `App.tsx` | the development screen exists only when `__DEV__`; an app that must update shows `UpdateNeeded` and nothing of the till |
| `src/ui/Till.tsx` | the status sheet has two more rows: "Live updates: on" or "off. Changes are fetched every few minutes", and the app's version |
| `src/ui/words.ts` | every new word, English and Bangla |
| `scripts/ui.sh` | `fix` forwards 9001 too: the broker, through the cable |

**Check.** Step 41.12.

---

## 41.9 Errors nobody caught

**Why.** REL-09: "crash and error reports per terminal and version". A terminal in a shop has no cable and no log anyone reads.

**The file to understand:** `src/errors.ts`.

```ts
import { db, meta } from './db';
import { uuid } from './id';
import { APP_VERSION } from './version';

// REL-09: errors the app did not expect, kept until the backend has them.
//
// React Native hands every error nobody caught to one function. Ours writes it down first (to
// the local database, at once: a fatal error ends the app right after) and then lets the
// handler that was there do what it did. The next hello to the backend carries what is
// written here (sender.ts), and what the backend says it has is removed.
//
// At most five are kept, the newest: an app in a loop of errors must not fill the device, and
// the backend takes five a hello. What is kept is the error's message and where it was thrown;
// nothing a person typed is in either.
export interface Kept { id: string; at: string; fatal: boolean; message: string; stack?: string; appVersion: string }
const KEEP = 5;

export const waiting = (): Kept[] => { try { return JSON.parse(meta('errors') ?? '[]') as Kept[]; } catch { return []; } };
const write = (list: Kept[]) => db.executeSync('insert or replace into meta (key, value) values (?, ?)', ['errors', JSON.stringify(list.slice(-KEEP))]);

export function record(e: unknown, fatal: boolean) {
  const error = e instanceof Error ? e : new Error(String(e));
  write([...waiting(), { id: uuid(), at: new Date().toISOString(), fatal, message: (error.message || error.name || 'error').slice(0, 2000), stack: error.stack?.slice(0, 4000), appVersion: APP_VERSION }]);
  console.log(`POSITIVE_ERROR_KEPT ${JSON.stringify({ fatal, message: error.message })}`);
}
export const sent = (ids: string[]) => { if (ids.length) write(waiting().filter((k) => !ids.includes(k.id))); };

type Handler = (error: unknown, isFatal?: boolean) => void;
declare const ErrorUtils: { getGlobalHandler: () => Handler; setGlobalHandler: (h: Handler) => void };
let watching = false;
export function watch() {
  if (watching) return;
  watching = true;
  const before = ErrorUtils.getGlobalHandler();
  ErrorUtils.setGlobalHandler((error, isFatal) => {
    try { record(error, !!isFatal); } catch { /* writing it down must not be a second error */ }
    before(error, isFatal);
  });
}
```

**What to notice.**

- **Written down first, synchronously.** After a fatal error the app is gone; an `await` here would lose the error it is for.
- **The handler that was there still runs**: in development the red screen, in a release build the app's end. This file adds a note; it changes no behaviour.
- **Five, the newest.** An app in a loop of errors must not fill the device.
- **Removed only when the backend says it has them** (`received`).

**Written around it.** `src/sender.ts`:

```ts
// The terminal's hello (REL-03, REL-04, REL-09): which app it runs, what it still holds and
// since when, and the errors it caught. The answer is the oldest app that may sell.
export async function hello() {
  const held = one<{ n: number; since: string | null }>("select count(*) as n, min(made_at) as since from documents where state = 'pending'") ?? { n: 0, since: null };
  const caught = errors.waiting();
  const answer = await api<{ minAppVersion: string; received: string[] }>('/terminals/current/state', {
    method: 'PUT', timeoutMs: 8000,
    body: { appVersion: APP_VERSION, waiting: held.n, waitingSince: held.since, errors: caught.map(({ id, at, fatal, message, stack }) => ({ id, at, fatal, message, ...(stack ? { stack } : {}) })) },
  });
  db.executeSync('insert or replace into meta (key, value) values (?, ?)', ['minAppVersion', answer.minAppVersion]);
  errors.sent(answer.received);
  return { appVersion: APP_VERSION, waiting: held.n, errors: answer.received.length, minAppVersion: answer.minAppVersion };
}
```

`App.tsx` calls `errors.watch()` before anything else. `src/id.ts` is the `uuid` that `terminal.ts` had, moved so that this file does not import the whole terminal.

**Check.** Step 41.13, first part.

---

## 41.10 Setting a device up

**Why.** Decisions 5 and 7. REL-07: the same APK serves test and production, and the binding comes from the device's serial number.

**The file to understand:** `src/setup.ts`.

```ts
import { api, ApiError, terminalSerial } from './api';
import { uuid } from './id';
import { db, meta, one } from './db';

// Making this device a terminal of a shop (chapter 41, REL-07).
//
// A manager does it once, on the device, signed in as themselves: the device asks the backend
// for a sign-in of its own (PUT /terminals/:id/activation) and keeps the answer. The manager's
// password is used for these few requests and kept nowhere; their token is thrown away at the
// end. From then on the terminal speaks for itself, for as long as nobody signs it out.
//
// The same APK serves any backend: its address is typed here, and kept.
export interface SetupInput { address: string; login: string; password: string; shopCode: string; serial: string; name: string; kind: 'counter' | 'handheld' | null }
export type SetupAnswer =
  | { ok: true; shop: string; code: string; name: string; bound: boolean }
  | { ok: false; why: 'address' | 'noAnswer' | 'whichShop' | 'whichKind' | 'another' | 'refused'; error?: string; message?: string; shops?: string[] };

// "pos.example.com" is https://pos.example.com/v1. What was typed in full is taken as typed.
export function addressOf(typed: string) {
  let a = typed.trim().replace(/\/+$/, '');
  if (!a || /\s/.test(a)) return null;
  if (!/^https?:\/\//i.test(a)) a = `https://${a}`;
  return /\/v\d+$/.test(a) ? a : `${a}/v1`;
}

export async function setUp(input: SetupInput): Promise<SetupAnswer> {
  const base = addressOf(input.address);
  const serial = input.serial.trim();
  if (!base) return { ok: false, why: 'address' };
  try {
    const signIn = await api<{ token: string; shops: { id: string; code: string }[] }>('/auth/sign-in', { method: 'POST', body: { login: input.login.trim(), password: input.password }, web: { base }, timeoutMs: 15_000 });
    const web = { base, token: signIn.token };
    const wanted = input.shopCode.trim().toUpperCase();
    const shop = wanted ? signIn.shops.find((s) => s.code === wanted) : signIn.shops.length === 1 ? signIn.shops[0] : undefined;
    if (!shop) return { ok: false, why: 'whichShop', shops: signIn.shops.map((s) => s.code) };

    // A device that has made documents as one terminal does not become another: its numbers
    // and what it made belong to that terminal. The same terminal again is always possible
    // (it was signed out, or its token was lost), whatever still waits on it.
    const was = { shopId: meta('shopId'), serial: terminalSerial() };
    const same = was.shopId === shop.id && was.serial === serial;
    const made = one<{ n: number }>('select count(*) as n from documents')!.n;
    if (made && was.shopId && !same) return { ok: false, why: 'another' };

    const inShop = { ...web, shopId: shop.id };
    const terminals = await api<{ id: string; serial: string; code: string; name: string; deviceType: 'counter' | 'handheld' }[]>('/terminals', { web: inShop, timeoutMs: 15_000 });
    let terminal = terminals.find((t) => t.serial === serial);
    const bound = !terminal;
    // Not known to the shop yet: bound here, with the name and kind the manager gave it. The
    // kind is asked for, never assumed: it decides what the people at the terminal may do, and
    // it cannot be changed afterwards. (Found on the V2s: with "Counter" as the first choice and
    // the choice below the keyboard, a handheld was bound as a counter.)
    if (!terminal && !input.kind) return { ok: false, why: 'whichKind' };
    if (!terminal) terminal = await api('/terminals', { method: 'POST', key: uuid(), body: { serial, name: input.name.trim() || serial, deviceType: input.kind }, web: inShop, timeoutMs: 15_000 });
    const activation = await api<{ token: string }>(`/terminals/${terminal!.id}/activation`, { method: 'PUT', web: inShop, timeoutMs: 15_000 });

    await db.executeBatch([
      // Another shop's copies are of no use here: they go, with the cursors that say how far they were fetched.
      ...(same ? [] : [...COPIES.map((table): [string, string[]] => [`delete from ${table}`, []]), ['delete from counters', []] as [string, string[]], ["delete from meta where key not in ('lang', 'errors')", []] as [string, string[]]]),
      ...Object.entries({ api: base, deviceToken: activation.token, token: activation.token, shopId: shop.id, shopCode: shop.code, terminalSerial: serial, terminalCode: terminal!.code, deviceType: terminal!.deviceType })
        .map(([key, value]): [string, string[]] => ['insert or replace into meta (key, value) values (?, ?)', [key, value]]),
      ["delete from meta where key = 'signedOut'", []],
    ]);
    return { ok: true, shop: shop.code, code: terminal!.code, name: terminal!.name, bound };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, why: 'refused', error: e.error, message: e.message };
    return { ok: false, why: 'noAnswer', message: (e as Error).message };
  }
}
// The tables that are copies of one shop's data (db.ts).
const COPIES = ['settings', 'vat_items', 'units', 'categories', 'products', 'variants', 'barcodes', 'promotions', 'promotion_items', 'payment_methods', 'stock_levels', 'staff', 'held'];

// Development: forget the set-up and borrow the seeded shop again (posdev://run/forget-setup).
// Only the sign-in is forgotten. Which terminal this is (`terminalSerial`) stays: the first
// version of this function deleted it too, the device then signed in as the borrowed COUNTER,
// and its number counters were raised to that terminal's. Who a terminal is, is never forgotten
// while it holds counters and documents.
export function forget() {
  db.executeSync("delete from meta where key in ('api', 'deviceToken', 'token', 'signedOut', 'minAppVersion')");
}
```

**What to notice.**

- **The manager's sign-in lives for this one function.** `web: { base, token }` sends these few requests with it; nothing writes it down. The check in 41.13 looks for the password in the app's whole data folder afterwards.
- **Everything is stored in one batch**: the address, the device's token, the shop, the serial, the terminal's code and kind, and, when the shop is another one, the removal of the old shop's copies and cursors. Half a set-up does not exist.
- **A device that made documents as one terminal does not become another.** Its numbers and what it holds belong to that terminal. The same terminal again is always possible.
- **The kind is asked for, never assumed** (the comment has what happened when it was assumed).
- **`forget()` keeps `terminalSerial`.** Its first version did not, and that is the worst mistake of this chapter: see "Mistakes".
- Every answer that is not `ok` has a `why`; the screen has words for each. A refusal by the backend is said in the backend's own words, from `packages/error-codes`.

**Written around it.**

| File | What to notice |
| --- | --- |
| `src/api.ts` | `apiBase()` reads the address from `meta`; `needsSetup()`; a `TERMINAL_SIGNED_OUT` answer writes `signedOut` so the till says it even after a restart; the borrowed owner's sign-in exists only under `__DEV__` |
| `src/outbox.ts` | `TERMINAL_SIGNED_OUT` and `UNAUTHENTICATED` are in `WAIT`: a signed-out terminal's documents wait, they are never set aside as refused |
| `src/ui/Setup.tsx` | the screen: every field keeps its label; the button stands in a foot above the keyboard (the screen makes that room itself, see "Mistakes"); nothing is offered from the device's own accounts |
| `src/native/NativeHardware.ts`, `android/.../HardwareModule.kt` | `deviceInfo()`: `{ serial, from, model, brand, android }`. On the V2s the serial is read from `ro.sunmi.serial`; a device that will not say gives an empty serial and the manager types it |
| `src/hardware.ts` | the only file that calls it |
| `src/ui/Dev.tsx` | steps `setup`, `forget-setup`, `serial`, `hello`, `throw`, `errors`, `push-stop`, `push-start` |

**Check.** Step 41.13.

---

## 41.11 The release build

**Why.** A debug build loads its JavaScript from a Mac, is signed with a key every React Native project carries, and can be read with `adb`. What goes into a shop is none of these.

```bash
# once, for trying: a key that is thrown away afterwards (the real one is the owner's)
keytool -genkeypair -v -keystore ~/.positive-dev/ch41/test-release.jks -alias positive-test -keyalg RSA -keysize 2048 -validity 30 \
  -storepass throwaway-test -keypass throwaway-test -dname "CN=GPOS Feature and Drivers Test (throwaway)"
export POSITIVE_RELEASE_STORE_FILE=~/.positive-dev/ch41/test-release.jks POSITIVE_RELEASE_STORE_PASSWORD=throwaway-test \
       POSITIVE_RELEASE_KEY_ALIAS=positive-test POSITIVE_RELEASE_KEY_PASSWORD=throwaway-test
apps/pos/scripts/release.sh -PreactNativeArchitectures=arm64-v8a
```

**The file to understand:** `scripts/release.sh`.

```bash
#!/bin/zsh
# Build the release APK on this Mac (chapter 41).
#   apps/pos/scripts/release.sh
# The signing key is named in the environment or in ~/.gradle/gradle.properties (see
# android/app/build.gradle); it is never in the repository. The APK is the one file to upload
# to the Sunmi partner portal. It serves every backend: where the backend is, is typed when a
# terminal is set up.
set -e
cd "$(dirname "$0")/.."
version=$(node -p "require('./package.json').version")
[ -n "$(git status --porcelain -- . ../../packages)" ] && echo "WARNING: there are changes that are not committed; this APK is not what the tag holds."
pnpm -w build:packages > /dev/null
(cd android && ./gradlew assembleRelease "$@")
apk=android/app/build/outputs/apk/release/app-release.apk
out=android/app/build/outputs/apk/release/positive-pos-$version.apk
cp $apk $out
echo "version   $version"
echo "file      $(pwd)/$out"
echo "size      $(stat -f %z $out) bytes"
echo "sha256    $(shasum -a 256 $out | cut -d' ' -f1)"
```

and what it runs into, in `android/app/build.gradle`:

```groovy
// REL-03: the app's version is the one in its package.json, and nowhere else. The name is that
// text ("0.1.0"); the code, which Android compares to decide what is newer, is worked out from
// it exactly as `versionCode` in packages/documents/src/version.ts does: 0.1.0 is 1000, 1.2.3 is 1002003.
def appVersion = new groovy.json.JsonSlurper().parse(file('../../package.json')).version
def (vMajor, vMinor, vPatch) = appVersion.tokenize('.').collect { it as int }

// The key a release is signed with is never in the repository (chapter 41). It is named from
// outside: in ~/.gradle/gradle.properties, with -P on the command line, or in the environment.
//   POSITIVE_RELEASE_STORE_FILE      the keystore file, with its whole path
//   POSITIVE_RELEASE_STORE_PASSWORD  its password
//   POSITIVE_RELEASE_KEY_ALIAS       the key's name in it
//   POSITIVE_RELEASE_KEY_PASSWORD    the key's password
// Android installs an update only if it is signed with the key of the app already there:
// whoever loses this key can never update the terminals again.
def signing = { String name -> (findProperty(name) ?: System.getenv(name)) as String }
def releaseStore = signing('POSITIVE_RELEASE_STORE_FILE')
if (!releaseStore && gradle.startParameter.taskNames.any { it.toLowerCase().contains('release') }) {
    throw new GradleException('A release build needs its signing key: set POSITIVE_RELEASE_STORE_FILE, POSITIVE_RELEASE_STORE_PASSWORD, POSITIVE_RELEASE_KEY_ALIAS and POSITIVE_RELEASE_KEY_PASSWORD (see docs/chapters/chapter-41-push-and-release.md).')
}
```

**What to notice.**

- **The key is named from outside**: the environment, or `~/.gradle/gradle.properties`. A release build without it stops with a sentence, instead of quietly signing with the debug key.
- **Whoever loses the key can never update the terminals again**: Android installs an update only when it is signed by the same key. That is why keeping a copy is in the owner's list.
- **The script warns when the tree is not committed.** A release is a tag (REL-01).
- **The checksum is printed**: what was uploaded to the portal can be compared with what was built.

**Written around it.**

| File | What to notice |
| --- | --- |
| `android/app/build.gradle`, further down | the bundle task is told that `package.json` is one of its inputs (see "Mistakes": Android said 0.1.2, the app said 0.1.1) |
| `android/app/src/main/res/xml/network_security_config.xml` | no traffic without TLS, except to `localhost` and `127.0.0.1`: the device itself |
| `android/app/src/debug/res/xml/network_security_config.xml` | the debug build may talk to anything: Metro |
| `AndroidManifest.xml` | names the file above |
| `package.json` | `hermes-compiler` as a development dependency at React Native's version: the release build looks for it beside the app, and pnpm gives a package only what it names ("Couldn't determine Hermesc location") |

**Check.**

```text
WARNING: there are changes that are not committed; this APK is not what the tag holds.
WARNING: API 'libraryVariants' is obsolete and has been replaced with 'AndroidComponentsExtension'.
BUILD SUCCESSFUL in 25s
version   0.1.0
file      ~/Desktop/POSitive-SUNMI/apps/pos/android/app/build/outputs/apk/release/positive-pos-0.1.0.apk
size      21288529 bytes
sha256    24b7bfe75a14abb1ee3ac9c35bdb8651782594f961d705fbb1caa0a15061a74a
```

Without the key:

```text
* What went wrong:
> A release build needs its signing key: set POSITIVE_RELEASE_STORE_FILE, POSITIVE_RELEASE_STORE_PASSWORD, POSITIVE_RELEASE_KEY_ALIAS and POSITIVE_RELEASE_KEY_PASSWORD (see docs/chapters/chapter-41-push-and-release.md).
BUILD FAILED in 3s
```

---

## 41.12 On the device: a price in seconds, and the broker away

**Why.** The chapter's first claim: a price changed in the back office is on the terminal within seconds, and nothing breaks with the broker down.

The debug build on the V2s, the backend and both brokers on the Mac, reached through the cable (`ui.sh fix`). The price is changed by `dev.py price`, which sends the same `PATCH /variants/:id` the product's page sends, as the owner. "On the terminal after" is measured on the Mac's clock from the request's answer to the terminal's line `fetched` in its log; then the rice is scanned (the scan is sent from the computer) and the basket's total is read.

```bash
zsh ~/.positive-dev/ch41/a.sh
```

```text
the device: V2sNC_GL; the till: Connected
forwarding: UsbFfs tcp:8081 tcp:8081 UsbFfs tcp:3000 tcp:3000 UsbFfs tcp:9001 tcp:9001  
== at the start
POSITIVE_PUSH {"listening":true}
POSITIVE_SERIAL {"serial":"V319225720476","from":"ro.sunmi.serial","model":"V2sNC_GL","brand":"SUNMI","android":"11"}
POSITIVE_HELLO {"appVersion":"0.1.0","waiting":0,"errors":0,"minAppVersion":"0.0.0"}
backend: {"code": "T4", "serial": "TEST-V2S-0003", "deviceType": "handheld", "appVersion": "0.1.0", "lastSeenAt": "2026-12-03T15:35:40.015Z", "waiting": 0, "activated": false, "alerts": [], "errors": ["Staged: an error nobody caught"]}
== a price changed, three times
the terminal prices rice at: "total":1000
price {"was": 1000, "now": 1100} | request took 330 ms | then on the terminal after: 873 ms | POSITIVE_PUSH {"fetched":["catalogue"],"ms":146,"rev":111,"rows":1}
the terminal prices rice at: "total":1100
price {"was": 1100, "now": 1250} | request took 259 ms | then on the terminal after: 848 ms | POSITIVE_PUSH {"fetched":["catalogue"],"ms":133,"rev":112,"rows":1}
the terminal prices rice at: "total":1250
price {"was": 1250, "now": 1000} | request took 257 ms | then on the terminal after: 847 ms | POSITIVE_PUSH {"fetched":["catalogue"],"ms":114,"rev":113,"rows":1}
the terminal prices rice at: "total":1000
== five changes one after another, without waiting for the terminal
heard 5 messages, fetched 2 times
the terminal prices rice at: "total":1050
price {"was": 1050, "now": 1000} | request took 255 ms | then on the terminal after: 859 ms | POSITIVE_PUSH {"fetched":["catalogue"],"ms":146,"rev":119,"rows":1}
== the status sheet
Connected | Live updates: on | App: 0.1.0
== the broker is stopped (staged: docker compose stop mqtt)
stopping took 466 ms; the terminal had noticed 626 ms after the command was given | POSITIVE_PUSH {"listening":false,"why":"closed"}
prices from: "syncedAt":"2026-12-03T15:35:10.791Z"
price {"was": 1000, "now": 1300} | the backend answered in 351 ms with no broker
heard since: 0
the terminal prices rice at: "total":1000
the till: Connected
Connected | Live updates: off. Changes are fetched every few minutes.
-- now the clock: waiting for its next fetch (every five minutes)
fetched by the clock after 190 s: "syncedAt":"2026-12-03T15:40:12.538Z"
the terminal prices rice at: "total":1300
== the broker is started again
the terminal listens again after: 14932 ms
price {"was": 1300, "now": 1000} | request took 374 ms | then on the terminal after: 991 ms | POSITIVE_PUSH {"fetched":["catalogue"],"ms":130,"rev":121,"rows":1}
the terminal prices rice at: "total":1000
== finished
```

**What to notice.**

- **Under a second, each time**: 300 ms of that is the sender waiting for more messages, about 130 ms is the fetch of one row.
- **Five changes: five messages, two fetches**, and the terminal ends on the last price.
- **With the broker stopped** (staged: `docker compose stop mqtt`) the terminal noticed in under a second and said so; the backend took a price change in 351 ms as if nothing were wrong (it never waits for the broker); the till stayed "Connected", because connected means the backend answered; the price was on the terminal when the clock next fetched, 190 s later. Nothing was refused, nothing waited, no error was written.
- **With the broker back**, the terminal was listening again after 15 s (its waits had grown to 16 s by then) and fetched everything.

---

## 41.13 On the device: errors, an old app, set-up, signing out, the update

Three scripts. The first on the debug build; the other two on a **release build signed with the throwaway key** of step 41.11, installed fresh (`adb install`), with no Metro: the backend and the broker through the cable.

### Errors, an old app, set-up and signing out (debug build)

```bash
zsh ~/.positive-dev/ch41/b.sh
```

```text
the device: V2sNC_GL; the till: Connected
== an error nobody caught (staged: posdev://run/throw)
POSITIVE_ERROR_KEPT {"fatal":true,"message":"Staged: an error nobody caught"}
POSITIVE_ERRORS [{"at":"2026-12-03T14:31:32.717Z","fatal":true,"message":"Staged: an error nobody caught"}]
the till is still there: 
POSITIVE_HELLO {"appVersion":"0.1.0","waiting":0,"errors":1,"minAppVersion":"0.0.0"}
kept after the hello: POSITIVE_ERRORS []
backend: {"code": "T4", "serial": "TEST-V2S-0003", "deviceType": "handheld", "appVersion": "0.1.0", "lastSeenAt": "2026-12-03T14:31:42.181Z", "waiting": 0, "activated": false, "alerts": [], "errors": ["Staged: an error nobody caught"]}
== the shop needs a newer app (staged: the backend started with MIN_APP_VERSION=0.2.0)
POSITIVE_HELLO {"appVersion":"0.1.0","waiting":0,"errors":0,"minAppVersion":"0.2.0"}
screen: This app must be updated before it can sell | This app: 0.1.0 · The shop needs: 0.2.0 or newer
controls on the screen: 0 of the till's
backend: {"code": "T4", "serial": "TEST-V2S-0003", "deviceType": "handheld", "appVersion": "0.1.0", "lastSeenAt": "2026-12-03T14:32:04.157Z", "waiting": 0, "activated": false, "alerts": ["old"], "errors": ["Staged: an error nobody caught"]}
started again with no connection: This app must be updated before it can sell
the backend takes every version again, 'Ask again' tapped: till  | update screen: ''
== setting the device up as a terminal
screen: Set up this terminal | A manager signs in here once. After that the terminal works by itself.
filled in already: address 'http://localhost:3000' shop 'DH01' serial 'TEST-V2S-0003' | App: 0.1.0
nothing typed: Fill in the address, the sign-in, the password and the serial number.
a wrong password: Wrong phone, e-mail or password. | POSITIVE_SETUP {"ok":false,"why":"refused","error":"BAD_CREDENTIALS"}
POSITIVE_SETUP {"ok":true,"shop":"DH01","code":"T4","name":"Handheld","bound":false}
the till: Connected | password still on the device: 0
backend: {"code": "T4", "serial": "TEST-V2S-0003", "deviceType": "handheld", "appVersion": "0.1.0", "lastSeenAt": "2026-12-03T14:34:41.785Z", "waiting": 0, "activated": true, "alerts": [], "errors": ["Staged: an error nobody caught"]}
POSITIVE_WHOAMI {"serial":"TEST-V2S-0003","type":"handheld","code":"T4","person":"Rahim (manager)","sell":true,"stockDocuments":true,"drawer":false,"token":true}
a price, as the terminal itself: {"was": 1000, "now": 1150} | on the terminal after 953 ms
== signed out from the back office while it holds something (staged: the cable's forwarding taken away)
on the terminal: "waiting":1 | at the backend: 0 parked and waiting
signed out: {"id": "2939202e-8158-4fe8-bbbe-1b9ff6dcf71a", "activated": false}
the terminal says after 2 s: This terminal was signed out from the back office. A manager must set it up again. What it holds is kept, and will be sent then. | Records kept on this device: 1
its queue: "waiting":1,"waitingSince":"2026-12-03T14:35:17.364Z","refused":[]
POSITIVE_SETUP {"ok":true,"shop":"DH01","code":"T4","name":"Handheld","bound":false}
after setting it up again: "waiting":0 | at the backend: 1 parked and waiting
backend: {"code": "T4", "serial": "TEST-V2S-0003", "deviceType": "handheld", "appVersion": "0.1.0", "lastSeenAt": "2026-12-03T14:36:15.641Z", "waiting": 0, "activated": true, "alerts": [], "errors": ["Staged: an error nobody caught"]}
== back to the borrowed shop (development)
POSITIVE_SETUP "forgotten: this build borrows the seeded shop again"
POSITIVE_SIGNED_IN "DH01" | backend: {"code": "T4", "serial": "TEST-V2S-0003", "deviceType": "handheld", "appVersion": "0.1.0", "lastSeenAt": "2026-12-03T14:36:15.641Z", "waiting": 0, "activated": false, "alerts": [], "errors": ["Staged: an error nobody caught"]}
== finished
```

- **The error** is staged (`posdev://run/throw` throws inside a timer). It was written down, sent with the next hello, forgotten on the device and shown at the backend. In a debug build React Native then draws its red screen, which is why "the till is still there" reads empty; the script restarts the app. What a FATAL error does in a release build was not staged: see "What was not run".
- **The old app** is staged by starting the backend with `MIN_APP_VERSION=0.2.0`. The terminal showed the update screen and none of the till's controls, stayed so when started again with no connection, and returned to the till when the backend took every version again and "Ask again" was tapped.
- **Set-up**: the fields the device knew were filled in; a wrong password was said in the backend's words; then the device was the shop's T4 with its own token (`"activated": true`), the manager's password was nowhere in the app's data, and a price change reached it as itself.
- **Signed out while it held a parked sale** (the forwarding taken away to make it wait, then given back): two seconds after the click the terminal said so, with "Records kept on this device: 1"; its queue still held the record and had refused nothing; set up again, the record was at the backend.

### The release build, and an update over what it holds

```bash
zsh ~/.positive-dev/ch41/c.sh      # then c2.sh
```

```text
installed: versionName=0.1.0 | signed by: V2 Signer: certificate DN: CN=GPOS Feature and Drivers Test (throwaway)
debuggable: run-as: package not debuggable: com.positivepos
backend: {"code": "T5", "serial": "V319225720476", "deviceType": "handheld", "appVersion": "0.1.0", "lastSeenAt": "2026-12-03T14:46:20.118Z", "waiting": 0, "activated": true, "alerts": [], "errors": []}
== no connection (staged: the cable's forwarding taken away); a shift is opened and a sale parked
the till: Connected | Dev button: 0
NOT FOUND: result-9fd3d0d3-91c5-440c-8e34-862aedadf334
in the basket: 
NOT FOUND: hold-confirm
the till: No connection 0 min
No connection · since 03-12 20:48 | Everything has been sent | App: 0.1.0
at the backend: shifts of T5 1 | parked and waiting 0
== the update: 0.1.1 installed over it (adb install -r, the same key)
install: Success | installed: versionName=0.1.1
first screen: Who is at the till?|Rahim (manager)|00001|Karim (cashier)|00
the till: No connection 0 min
No connection · since 03-12 20:49 | Everything has been sent | App: 0.1.1
held on this terminal: 
== the connection comes back
after 10 s the till: Connected
at the backend: shifts of T5 1 | parked and waiting 0
Connected | Everything has been sent | Live updates: on | App: 0.1.1
backend: {"code": "T5", "serial": "V319225720476", "deviceType": "handheld", "appVersion": "0.1.1", "lastSeenAt": "2026-12-03T14:51:25.513Z", "waiting": 0, "activated": true, "alerts": [], "errors": []}
== live updates in a release build
price {"was": 1000, "now": 1175} | on the terminal after 523 ms | POSITIVE_PUSH {"fetched":["catalogue"],"ms":139,"rev":39,"rows":1}
the search shows: 
== signed out from the back office; it may be set up again as itself, not as a terminal of another shop
signed out: {"id": "6a321eeb-1fae-4502-84a7-eea7bbdbb945", "activated": false}
screen: This terminal was signed out from the back office. A manager must set it up again. What it holds is kept, and will be sent then.
filled in: address 'http://localhost:3000' shop 'DH01' serial 'V319225720476'
as a terminal of DH02: This device holds the records of another terminal. It cannot become a different one. | POSITIVE_SETUP {"ok":false,"why":"another"}
as itself:  | then: GPOS Feature and Drivers Test|Rahim (man
backend: {"code": "T5", "serial": "V319225720476", "deviceType": "handheld", "appVersion": "0.1.1", "lastSeenAt": "2026-12-03T14:53:52.786Z", "waiting": 0, "activated": true, "alerts": [], "errors": []}
== finished
```

The middle of this run is wrong and is left in: the script took the forwarding away and went on at once, but `adb reverse --remove-all` does not end a connection that is open, so the till was still "Connected", the shift it opened went straight to the backend, and the sheet it wanted was not there ("NOT FOUND"). Nothing was held when the update was installed, so that part proved only that an update keeps the terminal's identity and its sign-in. What stands from this run: the build is not debuggable and has no development button; the fresh install showed the set-up screen with the device's own serial, was bound as a new terminal (T5) and fetched 83,372 rows in 23 s; a price change reached the release build in 523 ms; signed out, it refused to become a terminal of DH02 and was set up again as itself.

The second script waits until the till itself says "No connection" before it makes anything:

```text
installed: versionName=0.1.1 | backend: {"code": "T5", "serial": "V319225720476", "deviceType": "handheld", "appVersion": "0.1.1", "lastSeenAt": "2026-12-03T14:59:06.598Z", "waiting": 0, "activated": true, "alerts": [], "errors": []}
== no connection (staged: the cable's forwarding taken away, and waited for the till to say so)
after 14 s the till: No connection 0 min
in the basket: 294.60
in the basket: 
the till: No connection 1 min · 2 | 
No connection · since 03-12 20:59 | 2 waiting to be sent · since 03-12 21:00 | Live updates: on | App: 0.1.1
at the backend: parked and waiting 0
== the update installed over it (adb install -r, the same key)
install: Success | installed: versionName=0.1.2
first screen: Who is at the till?|Rahim (manager)|00001|Karim (cashier)|00
the till: No connection 0 min · 2 | 
No connection · since 03-12 21:01 | 2 waiting to be sent · since 03-12 21:00 | Live updates: off. Changes are fetched every few minutes. | App: 0.1.1
at the backend still: parked and waiting 0 | "appVersion": "0.1.1"
== the connection comes back
after 6 s the till: Connected
at the backend: parked and waiting 2
Connected | Everything has been sent | Live updates: on | App: 0.1.1
backend: {"code": "T5", "serial": "V319225720476", "deviceType": "handheld", "appVersion": "0.1.1", "lastSeenAt": "2026-12-03T15:02:53.090Z", "waiting": 0, "activated": true, "alerts": [], "errors": []}
== tidying: both parked sales taken back and emptied
the till: Connected |  | at the backend: parked and waiting 0
== finished
```

- **Two parked sales were made with no connection, the next version was installed over the app, and both were still waiting**, under the same terminal, with the same person list. With the connection back they were sent: the backend went from 0 to 2. REL-08 and the first half of AC-19, staged over the cable.
- **"App: 0.1.1" after installing 0.1.2 is a fault this run found**: Android had the new version, the JavaScript inside it was the old bundle. Fixed (step 41.11), built as 0.1.3, installed over 0.1.2 and read back: Android, the app's status sheet and the back office all said 0.1.3.
- The versions 0.1.1 to 0.1.3 existed only for these runs; the repository says 0.1.0.

**What was staged in this step, in one place:** scans sent from the computer; the error; the old minimum; the lost connection (the cable's forwarding); the update by `adb install -r` instead of the Sunmi portal; a throwaway signing key. Nothing was printed. T5, which the release build made on the development database, had its shift closed by the API and was signed out.

---

## 41.14 Production on one server

**Why.** The owner chose one AWS server. Everything it runs is described by files in the repository, so that "production" is a checkout, a filled-in `.env` and one command, and can be tried on a Mac.

```bash
cd infra/production
cp .env.example .env          # and fill it in (on the Mac, for trying: ~/.positive-dev/ch41/prod-test.env, with made-up secrets)
docker compose --env-file .env up -d --build
node ../../infra/production/check.mjs http://localhost:8088
```

**The file to understand:** `infra/production/docker-compose.yml`.

```yaml
# Production on one server (chapter 41): the database, the broker, the backend, the back
# office, the door with HTTPS, and a backup every night.
#   cd infra/production && cp .env.example .env    (and fill it in)
#   docker compose up -d --build
# Everything that must be kept is in named volumes: pgdata (the shop's data), mqttdata (the
# broker's accounts), caddydata (the certificate), backups.
name: positive
services:
  postgres:
    image: postgres:16
    restart: unless-stopped
    environment:
      POSTGRES_USER: positive
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?set POSTGRES_PASSWORD in .env}
      POSTGRES_DB: positive
    volumes: ["pgdata:/var/lib/postgresql/data"]
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U positive -d positive"]
      interval: 5s
      timeout: 3s
      retries: 20

  # The broker with accounts: nobody enters without a name and a password. The backend's own
  # account is made when the container first starts; the backend then makes one per shop.
  mqtt:
    image: eclipse-mosquitto:2
    restart: unless-stopped
    environment:
      MQTT_PASSWORD: ${MQTT_PASSWORD:?set MQTT_PASSWORD in .env}
    volumes:
      - ../mosquitto-accounts.conf:/mosquitto/config/mosquitto.conf:ro
      - mqttdata:/mosquitto/data
    command:
      - sh
      - -c
      - |
        f=/mosquitto/data/dynamic-security.json
        [ -f $$f ] || mosquitto_ctrl dynsec init $$f backend "$$MQTT_PASSWORD"
        chown mosquitto:mosquitto $$f
        exec mosquitto -c /mosquitto/config/mosquitto.conf

  backend:
    build: { context: ../.., dockerfile: infra/production/Dockerfile }
    image: positive
    restart: unless-stopped
    depends_on:
      postgres: { condition: service_healthy }
      mqtt: { condition: service_started }
    working_dir: /repo/apps/backend
    # Migrations first, every start: a new version brings its own, and one that is applied is skipped.
    command: sh -c "pnpm exec tsx src/db/migrate.ts && node dist/main"
    environment:
      NODE_ENV: production
      PORT: "3000"
      DATABASE_URL: postgres://positive:${POSTGRES_PASSWORD}@postgres:5432/positive
      JWT_SECRET: ${JWT_SECRET:?set JWT_SECRET in .env}
      PIN_PEPPER: ${PIN_PEPPER:?set PIN_PEPPER in .env}
      MQTT_URL: mqtt://mqtt:1883
      MQTT_ACCOUNTS: dynsec
      MQTT_USERNAME: backend
      MQTT_PASSWORD: ${MQTT_PASSWORD}
      MQTT_DEVICE_SECRET: ${MQTT_DEVICE_SECRET:?set MQTT_DEVICE_SECRET in .env}
      MQTT_DEVICE_URL: ${DEVICE_BROKER_URL:?set DEVICE_BROKER_URL in .env}
      MIN_APP_VERSION: ${MIN_APP_VERSION:-0.0.0}
      PAYMENT_PROVIDER: ${PAYMENT_PROVIDER:-none}
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://localhost:3000/v1/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
      interval: 10s
      timeout: 5s
      retries: 12

  web:
    image: positive
    restart: unless-stopped
    depends_on:
      backend: { condition: service_healthy }
    working_dir: /repo/apps/web
    command: pnpm exec next start -p 3001
    environment:
      NODE_ENV: production
      BACKEND_URL: http://backend:3000

  caddy:
    image: caddy:2
    restart: unless-stopped
    depends_on: [backend, web, mqtt]
    ports: ["${HTTP_PORT:-80}:80", "${HTTPS_PORT:-443}:443"]
    environment:
      SITE: ${SITE:?set SITE in .env}
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddydata:/data

  # The whole database, once a day, into the volume `backups` (the last fourteen are kept)
  # and, when a bucket is named, into S3.
  backup:
    build: { context: ., dockerfile: backup.Dockerfile }
    restart: unless-stopped
    depends_on:
      postgres: { condition: service_healthy }
    environment:
      DATABASE_URL: postgres://positive:${POSTGRES_PASSWORD}@postgres:5432/positive
      BACKUP_EVERY_SECONDS: ${BACKUP_EVERY_SECONDS:-86400}
      S3_BUCKET: ${S3_BUCKET:-}
      AWS_ACCESS_KEY_ID: ${AWS_ACCESS_KEY_ID:-}
      AWS_SECRET_ACCESS_KEY: ${AWS_SECRET_ACCESS_KEY:-}
      AWS_DEFAULT_REGION: ${AWS_REGION:-}
    volumes: ["backups:/backups"]

volumes:
  pgdata:
  mqttdata:
  caddydata:
  backups:
```

**What to notice.**

- **One door.** Only Caddy has ports. The database, the broker and the backend are reachable from inside only. `Caddyfile`: `/v1/*` to the backend, `/mqtt` to the broker's WebSocket, everything else to the back office; the certificate is Caddy's work.
- **`${X:?…}`**: compose refuses to start with a secret missing, and says which.
- **Migrations at every start of the backend.** A new version brings its own; an applied one is skipped (chapter 2's table).
- **The broker's file of accounts is made once**, with the backend as its administrator; after that the backend makes the shops' accounts (step 41.4).
- **`PIN_PEPPER` must never change** once staff have PINs. It is said in `.env.example`, where it will be read.
- **`PAYMENT_PROVIDER: none`** until chapter 43.
- **The backup container** dumps the whole database every night into a volume, keeps fourteen, and copies each to S3 when a bucket is named. `backup.sh` has the three lines that bring one back.

**Written around it.**

| File | What to notice |
| --- | --- |
| `Dockerfile` | one image for backend and back office; the layer of installed packages is rebuilt only when a `package.json` or the lockfile changes |
| `.dockerignore` | no `node_modules`, no `.env`, no keystore, nothing of the Android project |
| `Caddyfile` | 18 lines |
| `backup.Dockerfile`, `backup.sh` | `pg_dump` of the server's own version |
| `.env.example` | every setting with what it is for |
| `check.mjs` | the stack asked as an owner and as a terminal would ask it. It makes an owner and two shops: for a trial, never for the real server |

**Check.** The whole stack on the Mac, behind its door on port 8088, with made-up secrets:

```text
backend through the door: up 0.1.0
back office through the door: 200 POSitive back office
the terminal says hello: {"minAppVersion":"0.1.0","received":[]}
where it listens: {"url":"ws://localhost:8088/mqtt","topic":"shop/d716b3f4-7289-4274-b88e-c22541fbd226","username":"shop-d716b3f4-7289-4274-b88e-c22541fbd226","password":"(64 characters)"}
with its account, through the door: listening | heard ["its shop: catalogue.changed"] after 60 ms
heard of the other shop: 0 | asking for the other shop's topic: lost: not allowed | with no name: lost: refused
devices page: [{"code":"T1","appVersion":"0.1.0","activated":true,"alerts":[]}]
{"shopId":"d716b3f4-7289-4274-b88e-c22541fbd226","email":"check-pek0d@prod.test"}
```

Also done there, by hand: a backup was made (16,794 bytes for the trial's small database), a row was added afterwards, the backup was brought back with the three lines in `backup.sh`, and the row was gone with no error from `psql`; the backend was restarted and came up healthy with its migrations skipped.

**The image is 2.29 GB.** Three tries to make it smaller: installing only for the backend and the back office changed nothing (2.57 to 2.57 GB), because the lockfile gives React Native and the app's database library to `drizzle-orm` as a peer: one workspace holds the backend and the app. Removing the download cache in the same layer took 0.28 GB. It is built once per release, on the server; a smaller image means a second lockfile, and that is not worth a release's risk now. Left open.

---

## 41.15 CI and the release tag

**Why.** REL-01: a release is a tag. And what `finish.sh` runs on the owner's Mac should run for every push, on a machine that is not the Mac.

**The file to understand:** `.github/workflows/ci.yml`.

```yaml
# What `finish.sh` runs on the owner's Mac before a chapter is committed, run again for every
# push and pull request (chapter 41, REL-01): type-check, lint, every test, the backend's e2e
# suite three times, the back office in a real browser, and a debug build of the Android app.
#
# NOT YET RUN: this file was written on a machine with no GitHub Actions. The first push shows
# whether every step is right; see docs/chapters/chapter-41-push-and-release.md, "What was not run".
name: ci
on:
  push:
    branches: [main]
  pull_request:

jobs:
  checks:
    runs-on: ubuntu-latest
    timeout-minutes: 60
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4          # the version is package.json's "packageManager"
      - uses: actions/setup-node@v4
        with: { node-version: 26, cache: pnpm }
      - run: pnpm install --frozen-lockfile

      # Postgres and both brokers, exactly as on a developer's machine.
      - run: docker compose up -d
      - name: wait for Postgres
        run: until docker compose exec -T postgres pg_isready -U positive; do sleep 1; done
      - run: cp apps/backend/.env.example apps/backend/.env

      - run: pnpm -w build:packages
      - run: pnpm -r typecheck
      - run: pnpm -r lint
      - run: pnpm --filter @positive/documents test
      - run: pnpm --filter @positive/pricing test
      - run: pnpm --filter @positive/push test
      - run: pnpm --filter @positive/web test
      - run: pnpm --filter @positive/backend test

      # A test that fails once in many runs is a bug: the suite must pass three times in a row.
      - name: backend e2e, three times
        working-directory: apps/backend
        run: for i in 1 2 3; do pnpm test:e2e || exit 1; done

      # Never together with the backend's e2e tests: both use the database positive_test.
      - name: the back office in a browser
        run: pnpm --filter @positive/web test:browser
      - uses: actions/upload-artifact@v4
        if: failure()
        with: { name: browser-traces, path: apps/web/test-results, retention-days: 7 }

  android:
    runs-on: ubuntu-latest
    timeout-minutes: 45
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with: { node-version: 26, cache: pnpm }
      - uses: actions/setup-java@v4
        with: { distribution: temurin, java-version: 17 }
      - run: pnpm install --frozen-lockfile
      - run: pnpm -w build:packages
      - run: pnpm --filter @positive/pos typecheck
      # A debug build: it needs no key, and proves that the native module and the app compile.
      - name: build the debug app
        working-directory: apps/pos/android
        run: ./gradlew assembleDebug -PreactNativeArchitectures=arm64-v8a --no-daemon
```

**What to notice.**

- **The same commands, in the same order**, as the finishing run: nothing is tested in CI that is not tested before a chapter is committed, and the other way round. Two things `finish.sh` did not run are in: the app's own type-check and the listener's tests.
- **The e2e suite three times**, by the rule that a test which fails once in many runs is a bug.
- **The browser checks after the backend's e2e, never beside them**: both use `positive_test`.
- **`.github/workflows/release.yml`** runs on a tag `v*` (a chapter's tag `ch41` does not start it): it checks that the tag is the app's version, takes the key out of four secrets, builds the release APK, prints its checksum and keeps the file with the run.

**Check.** None: see below.

---

## What was not run

Said plainly, because a file that was never run is a draft:

- **Both workflows.** Written on a Mac with no GitHub Actions. The owner's push of this chapter starts `ci` for the first time; if a step is wrong it will say which, and the fix is a `ch41 fix:` commit. `release` first runs when the owner pushes a tag `v0.1.0` after setting the four secrets.
- **Real HTTPS and `wss://`.** On the Mac the door was plain HTTP on port 8088; Caddy getting a certificate needs the real name pointing at the real server. The app's rule "TLS or nothing" was therefore tried only from its other side: a release build talking to `localhost`.
- **The copy of a backup to S3.** The owner's AWS key can do everything in his account; I wrote nothing to it. Hand test 61.
- **The Sunmi partner portal**: the upload, "visible only to our channel", the push by serial number in a time window with "run after install" (REL-05, REL-06). The update was installed by `adb install -r`.
- **A fatal JavaScript error in a release build.** The staged error was thrown in a debug build. In a release build the same handler writes it down and the app then ends; the next start sends it. That last sentence is the design, not something seen.
- **The D3.** Everything on a device was the V2s (the owner's word: the D3 comes back in the test chapter). Hand test 56.

## Routes added

| Route | Who | What |
| --- | --- | --- |
| `PUT /v1/terminals/current/state` | the terminal itself | body `{ appVersion, waiting, waitingSince?, errors[] }`; answers `{ minAppVersion, received[] }` |
| `GET /v1/terminals/health` | whoever is in the shop | `{ minAppVersion, terminals[] }`, each with `appVersion`, `lastSeenAt`, `waiting`, `activated`, `shiftOpen`, `alerts[]`, `errors[]` |
| `PUT /v1/terminals/:id/activation` | `DEVICES_EDIT` | makes the terminal's own sign-in; answers `{ token, terminal }`. Again: a new token, the old one ends |
| `DELETE /v1/terminals/:id/activation` | `DEVICES_EDIT` | ends it; answers `{ id, activated: false }` |
| `GET /v1/push/access` | whoever is in the shop | `{ url, topic, username, password }` |

Changed: `GET /v1/health` also answers `version`. A terminal's token is refused with `TERMINAL_SIGNED_OUT` (401) when it is no longer the terminal's sign-in. New errors: `TERMINAL_SIGNED_OUT`, `PUSH_UNAVAILABLE`.

## Mistakes found while building

- **Mine, and the worst: `forget-setup` deleted which terminal the device is.** The development step that undoes a set-up removed `terminalSerial` with the rest. The app then signed in as the borrowed shop's COUNTER, T1, and "raised its counters to the backend's last number" (TAX-14), T1's: 3050 and 13 instead of T4's 11 and 4. No document was made with them. I repaired a copy of the device's database (counters, serial, code and kind), put it back, and compared its checksum on the device; `forget()` now keeps who the terminal is, and says why. The lesson is in `CLAUDE.md`: who a terminal is, is never forgotten while it holds counters and documents.
- **Mine: a handheld was bound as a counter.** On the first set-up of the release build the choice of kind was under the keyboard with "Counter" already chosen. The kind cannot be changed afterwards (it decides what staff may do), so on the development database I corrected T5's row by SQL, which nobody could do in a shop. The kind now has no default, is asked for by name when missing, and stands above the name.
- **Mine: `dev.py price` set the rice to 0.00.** My helper read the price from the wrong place in the answer, failed after it had sent the change, and the test value I had typed was 0. The audit trail had the price before (10.00); it was put back, and the helper prints `was` and `now` from the answer.
- **The broker's accounts passed against my idea of the broker and failed against Mosquitto**: three faults, in step 41.4.
- **The set-up screen closed before the first fetch had finished**, and the till drew an empty shop. The app keeps the screen until set-up says it is done.
- **Android said 0.1.2 and the app said 0.1.1.** Gradle did not know that the JavaScript bundle depends on `package.json`, and reused the old one. Found only because the update check reads the version in three places.
- **"Couldn't determine Hermesc location"** in the first release build: `hermes-compiler` was not named by the app (chapter 10's rule about pnpm, met again).
- **A burst of typed keys loses keys on the device**: the sign-in became `opositive.test`. The first field after the app starts is typed key by key (chapter 36's rule; my new script had not followed it).
- **Taking the cable's forwarding away does not end an open connection.** The first update check made its "offline" documents online. A check now waits until the till itself says "No connection".
- **A check that counted log lines said two messages of five were lost.** They were not: Android's log joins lines that are the same ("identical 2 lines"). I measured before changing anything (five of five heard on the Mac beside the standard client; eight of eight on the device with the log's own note read), then numbered the line. Nothing in the listener changed.
- **The set-up button was under the keyboard on the handheld**, and Android offered the e-mail of the Google account on the device as a suggestion for the manager's sign-in. Seen in the picture taken with the keyboard open (chapter 20's rule), on the last day. The screen now makes room by the keyboard's height, and its fields take no suggestions.
- **In the back office's check, a role that does not exist** (`accountant`; it is `stock_keeper`), and `/health` answers `up`, not `ok`. The tests were wrong, not the code.
- **A type**: `Uint8Array` as TypeScript now writes it is not what `WebSocket.send` takes; the packets are `Uint8Array<ArrayBuffer>`.

## Versions pinned in this chapter

| What | Version | Why |
| --- | --- | --- |
| `mqtt` (a development dependency of `packages/push`) | 5.16.1 | the version the backend already uses; the tests compare our bytes with its |
| `hermes-compiler` (a development dependency of the app) | 260318099.0.5 | the one React Native 0.88.1 names |
| `eclipse-mosquitto` | 2 (2.1.4 was running) | the dynamic security plugin is part of it |
| `postgres` | 16 | as in development since chapter 1; the backup image is the same, so `pg_dump` matches the server |
| `caddy` | 2 | |
| `node` in the image and in CI | 26 | as on the Mac (26.5) |
| pnpm in the image | 12.23.0 | `packageManager` in `package.json` |
| The app, the backend, the back office | 0.1.0 | the first version that is a version |

## Alternatives rejected

- **The `mqtt` library inside the app.** It needs Node's `Buffer`, `process`, streams and a URL class filled in by hand in React Native, for a client that can do a hundred things of which the terminal needs one. 182 lines we can read against 14 tests on the real broker.
- **Carrying the change in the message** ("rice is now 11.00"). Then a lost message is a wrong price, messages need an order, and the broker becomes a second source of truth. A message wakes; the backend answers.
- **Dropping the five-minute clock** once push works. The clock is why a broker that is down is not an incident.
- **Firebase or another push service.** A Sunmi terminal need not have Google's services, and the backend already publishes to MQTT.
- **A retained message or a persistent session**, so that nothing is missed while away. Fetching everything on reconnect answers the same need with what already exists.
- **One broker account for all terminals.** Any terminal could then hear every shop.
- **Storing each shop's broker password.** An HMAC needs no table and no migration.
- **An API key per terminal in a table of its own**, beside accounts. Every guard would learn a second kind of caller.
- **A token that expires**, with refresh. A terminal that was offline for a week must still be itself when the connection returns, with a queue of paid sales.
- **The backend's address built into the APK**, one APK per environment. REL-07 says one APK.
- **Guessing counter or handheld from the hardware** (a second screen, a printer's width). CLAUDE.md already forbids it, and the mistake above shows what a wrong kind costs.
- **Sentry or Crashlytics.** An account, a key in the app, and the shop's errors at a third party. Asked of the customer.
- **Kubernetes, or a managed database and broker.** One shop group, one server, a nightly dump. The compose file moves to something larger when there is something larger.
- **A second lockfile to make the image small.**
- **An e-mail from the backend when an alert is raised.** Needs a mail account; the alerts are on the devices page; asked of the customer.

## Left open

- **REL-02's test environment** is the same `infra/production` on a second server or under a second name, with `PAYMENT_PROVIDER=test`. Not made: it is a second server's money.
- **A signed-out terminal still knows its shop's broker password** (step 41.4).
- **An arriving transfer is still not announced** on the handheld.
- **The image is 2.29 GB** (step 41.14).
- **Alerts are shown, not sent.**
- **A native crash is not reported.**
- **Old rows of `terminal_errors` are never removed.**
- **`finish.sh` (outside the repository) still does not count lint warnings**; CI runs the linter and fails on an error.

## The prompt that builds this chapter

For a Claude session with a terminal on the Mac, the repository at tag `ch40`, Docker, and a Sunmi V2s on the cable:

```text
Read HANDOFF.md, CLAUDE.md and docs/chapters/chapter-40-between-shops.md. In ~/.positive-dev/prd.txt
read PL-002, PL-003, REL-01 to REL-09 and AC-19. Read apps/pos/src/sender.ts, sync.ts, api.ts and
outbox.ts, and the backend's PushService, TerminalService and context.guard.ts before designing.
Build chapter 41 as ONE commit "ch41: push to the terminal, and the way to production", tag ch41,
in the owner's name only; never push. Ask the owner one question first: which hosting.

Part one, push. The backend already publishes {id, action, at, payload} to shop/<shopId>.
1. packages/push: a listener with no runtime dependency and nothing of Node (it runs in React
   Native): MQTT 3.1.1 over a WebSocket, CONNECT, SUBSCRIBE (quality 1), PUBACK, PINGREQ; it asks
   an `access()` function for {url, topic, username, password} before EVERY connection, says
   onState(true|false, why), retries for ever with growing waits, treats silence as a loss, never
   throws. Test it on the Mac against the real broker (vitest; compare bytes with the mqtt
   library; split and joined frames; a cut connection through a TCP relay the test owns).
2. Development's broker: add a WebSocket listener (9001). Add a second broker with Mosquitto's
   dynamic security plugin (1885/9002). Backend: BrokerAccounts makes one account per shop that
   may subscribe to that shop's topic only (password = HMAC of the shop id under
   MQTT_DEVICE_SECRET, nothing stored); GET /push/access. Test against the real plugin broker;
   expect it to disconnect you when you change your own rights.
3. apps/pos/src/push.ts hears and calls sender.wake(action); sender.ts keeps deciding: note the
   action, wait 300 ms, one round; fetch only the part the action names, everything for an
   unknown action or after a silence; clear what was noted BEFORE fetching. Keep the clock.
   Show "Live updates: on/off" on the status sheet. Move what the app does at its start out of
   the development screen (boot.ts): a release build has no development screen.

Part two, release.
4. Versions: compareVersions/isOlder/versionCode in packages/documents; each package.json is the
   only place a version is written; /health answers it; Android's versionName and versionCode
   come from apps/pos/package.json, and the bundle task must name package.json as an input.
5. The terminal's hello (PUT /terminals/current/state: appVersion, waiting, waitingSince, at
   most five errors with ids the terminal made) after every full fetch; the answer carries
   MIN_APP_VERSION; an older app shows an update screen instead of the till and keeps sending.
   GET /terminals/health with the alerts old, unsent (older than a day), silent (shift open, not
   heard for a day), gap (sequenceReport). Errors nobody caught: ErrorUtils' global handler
   writes them to meta synchronously, the hello sends them.
6. The terminal's own sign-in: PUT/DELETE /terminals/:id/activation (DEVICES_EDIT); an account
   per device; a JWT with the terminal's id and a token version that both routes raise; the
   guard refuses anything else with TERMINAL_SIGNED_OUT and takes the client's kind from the
   terminal's row. TERMINAL_SIGNED_OUT belongs in the outbox's WAIT list. On the device:
   setup.ts and a set-up screen (address, manager's sign-in, shop code, serial read from the
   device, kind with NO default, name), everything stored in one batch, the manager's password
   kept nowhere; a device that made documents as one terminal never becomes another; the
   development step that undoes a set-up must keep terminalSerial.
7. The back office's devices page: version, last heard, what waits, signed in, alerts, errors,
   "Sign out" (asking on the button), the three versions. Browser checks.
8. The release build: signing named by POSITIVE_RELEASE_* from the environment or
   ~/.gradle/gradle.properties, a GradleException without them; a network security config that
   allows no cleartext except localhost; hermes-compiler as a devDependency; scripts/release.sh.
   Try it with a throwaway key.
9. infra/production: one Dockerfile for backend and web, docker-compose.yml (postgres,
   mosquitto with dynsec, backend with migrations at start, web, Caddy as the only door:
   /v1/* backend, /mqtt broker, rest web; a nightly pg_dump keeping fourteen, to S3 when a bucket
   is named), .env.example, a check script. Start it on the Mac on another port and run the check.
   Do not write to the owner's AWS account.
10. .github/workflows: ci.yml runs what the finishing run runs plus the app's type-check and the
    listener's tests; release.yml builds the signed APK on a tag v*. Say that neither was run.

Prove on the V2s, with scripts under ~/.positive-dev/ (ui.sh, dev.py, the screen held upright,
runs in the background, logs read afterwards): a price change on the terminal in under a second
after the request's answer, five quick changes, the broker stopped and started; a staged error
reaching the backend; MIN_APP_VERSION above the app; set-up, a wrong password, signing out
while a record waits. Then a release build installed fresh: set-up screen, first fetch, live
updates; documents made with NO connection (wait until the till says so: removing the adb
forwarding does not end an open connection) survive `adb install -r` of the next version and
are sent afterwards; read the version on Android, in the app and in the back office. Print
nothing. Android's log joins identical lines: number a proof line that repeats.

Finish as every chapter: type-check, lint, all unit tests, the e2e suite three times, the
browser suite; docs/chapters/chapter-41-push-and-release.md built with scripts/chapter-doc.py,
with "What was not run", the prompt, the full hand-test table and the questions for the
customer; HANDOFF.md (with exact steps under "Only the owner can do these"), CLAUDE.md, README.md.
```

## Hand tests waiting for the owner (all chapters so far)

Carried forward from chapter 40 and added to (55 to 63 are new). By the owner's word these are done together, in a chapter of their own, the last before the payment gateways; none is waited for before then.

| # | From | Do this | Should happen |
| --- | --- | --- | --- |
| 2 | ch20 | Refund one item; read the printed credit note on 58 mm (80 mm: done 2026-12-02) | Its own number and the invoice's number each on one line, minus amounts, "Paid back in cash" |
| 4 | ch21 | Give a weighed product the item number the shop's label scale prints (as a barcode), set `scale.weight_label_prefix`, scan a real label | A line with the label's weight to the gram |
| 5 | ch21 | Two real terminals: park a sale on one, open Held on the other, take it; then tap it on the first | The second gets the basket; the first says "Already taken at the other terminal" |
| 6 | ch21 | Sell a weighed item, an item not listed and a buyer in one sale; read the receipt on 58 mm (80 mm: done 2026-12-02) | Weight with its unit, the typed name, the buyer's name and BIN |
| 11 | ch22 | Close a shift that had card and transfer payments; read the printed shift report on 58 mm (again, after the fix; 80 mm: done 2026-12-02) | Under "Not in the drawer": each method on a line of its own, under it the number of payments and the amount; "Cash out 0.00" when nothing was taken out; expected cash counts cash only |
| 13 | ch22 | With a real slip from the bank's card terminal: key its approval code and last four digits (AC-22, the POS half) | The sale completes; the slip's figures are on the receipt |
| 14 | ch23 | Sign in to the back office on the Mac; pick the shop; search a product by name and by scanning a barcode into the search box with the gun; switch to Bangla and read a few pages | The product is found both ways; the Bangla reads right (or note what does not) |
| 15 | ch23 | Make a product with a barcode in the back office; on a terminal, wait for the next sync (or sign in again) and scan it. Then change its price in the back office and sell it again | The till sells it at the first price, then at the new one |
| 16 | ch23 | Open the back office on a real phone (same Wi-Fi; start it with `pnpm exec next dev -p 3001 -H 0.0.0.0` and use the Mac's address): the list, a product, categories, the stock list, a stock document | Nothing is cut off; every button can be reached with a thumb |
| 17 | ch23, ch24 | Take the pilot shop's real product list (Excel), with its stock column if it has one, to "Import a list" in a trial shop: match its columns, give the opening day, check, read the rows left out, import, wipe, import again (REL-11, AC-23) | The reasons make sense for that list; after the second import the stock list's value is what it was after the first; note what the list has that the page could not take |
| 18 | ch24 | In the back office write a stock-in of 10 for one product (with the gun in the "Find a product" box). Sell 2 of it at a till. Open the product's line in the stock list | The ledger shows the stock-in and, above it, the sale with the till's time; the level is 8 |
| 19 | ch24 | Count one shelf: Stocktake, add five products by scanning, type what you count, "Keep the count for later"; open it again from the documents, finish, Submit | Held, nothing changes; after Submit each line shows what the books said and the difference, and the stock list shows the counted figures |
| 20 | ch24 | Mark a product "sold out" in the stock list; look at the till after its next sync | The till treats it as sold out (or note what it shows) |
| 21 | ch25 | In the back office give an employee a new PIN (Staff). On a terminal, after its next sync, sign in with the new PIN, then try the old one; the same with the terminal's Wi-Fi off | The new PIN signs in, the old one is refused, with and without a connection |
| 22 | ch25 | In Shop, Settings, change "Cash is rounded to" to 5 taka and "Selling what the books say is not there" to "Refuse". After a terminal's next sync, sell something for cash, and try to sell something with no stock | Cash is rounded to 5 taka; the sale of what is not there is refused |
| 23 | ch25 | In Shop, Payment methods, add "bKash (printed QR)" with its fee and "The cashier must type a reference". Look at the till's payment screen after its next sync; then untick "Offered at the till" and look again | The method is there at its place and asks for a reference; switched off, it is gone |
| 24 | ch25 | Open Staff, Roles (one role opened) and the five tabs of Shop on a real phone, in Bangla; read the words | Nothing wider than the screen; note every word a native reader would change |
| 25 | ch26 | In the back office make a promotion "10% off" one product, starting now. After a terminal's next sync scan that product; then "End it now" in the back office, and after the next sync scan it again | The till takes 10% off and the receipt shows it; after the end it sells at the full price |
| 26 | ch26 | Products, "Change many prices": raise one category by 5%, rounded to the nearest 1 taka; note two of the new prices shown; change them. After a terminal's next sync scan those two products | The till charges exactly the two prices the page showed |
| 27 | ch27 | On a terminal sell a few things, one of them by card, refund one item, close the shift and keep its printed report. In the back office open Reports for today: Overview, Payments, Daily close | Total, the card's total and the cash expected agree with the printed shift report; the daily close says every shift is closed |
| 28 | ch27 | Download the overview and the product list as Excel; open both in Excel or Numbers on the Mac, and one on a phone | Amounts are numbers that can be added up; Bangla names read right; nothing is cut off |
| 29 | ch28 | Open a real sale that has a buyer's name and BIN (one above BDT 25,000) in Sales, "Invoice on A4", and print it on paper from the Mac. Show it to the accountant | One page, nothing cut off, Bangla names readable; note what the accountant says a VAT invoice must also carry |
| 30 | ch28 | Take one day's real statement for bKash or the bank's card terminal (or type one from that day's slips). In Reconcile pick the method and the day and compare | Payments match by their reference; note what the file's columns are called and whether it could be used without editing |
| 31 | ch30 | In Purchasing add a real supplier, write a real order to them (find two products by scanning their barcodes with a gun into the search box), "Save and mark as sent", "On paper", print it on A4 | The scan puts the product on the order; one page with the shop, the supplier, the lines and the total; Bangla product names readable |
| 32 | ch30 | When goods of that order arrive, open the order with the supplier's bill in hand: receive a part at the bill's costs, with a batch and an expiry for one line; later the rest | The order shows what is still to come; Stock shows the new quantities; the product's ledger shows a stock-in named with the order's number; note whether the bill's costs are with or without VAT |
| 33 | ch31 | In the stock list set a minimum for ten products that really sell; on each product's page choose whom it is bought from. After a week of real sales open Purchasing, "To order" | The products at or below their minimum stand under their suppliers; "Sells a day" looks like what the shop knows; type "Order each time" for two, "Make a draft order", read the draft and send it |
| 34 | ch31 | Send real goods back: open the order they came with, "Send some back" on that delivery, type how much, why; "On paper", print it and let the supplier's man sign | Stock falls by what went back; the paper names the supplier, the goods and "Owed by the supplier"; note whether the amount is what the supplier agrees to credit |
| 35 | ch32 | On the handheld sign in, tap "Price check", pull the scanner's trigger on three things from a shelf, one of them on promotion | Each shows its name, price and stock; the promotion shows both prices; nothing appears in the sale; close the sheet, scan again, and it is added |
| 36 | ch32 | With the counter beside it: on the handheld's price check mark a thing sold out; scan it at the counter; then "Back on sale" and scan again | The counter says it is sold out within seconds, and sells it again after |
| 37 | ch33 | On the handheld as floor staff: "Floor", "Receive", pull the trigger on three real things (one of them twice), tap a line and type its cost, a batch and an expiry, "Send" | Each scan adds one; the stock list in the back office shows the new quantities and the batch |
| 38 | ch33 | Count a real shelf: "Floor", "Count", scan twenty things, "Hold"; close the app; next morning (or on a second handheld) take the count up from "Counts on hold", go on, "Send"; sell one of the counted things at the counter in between | The count is where it was left; the differences are posted; the sale made in between is not undone (AC-15) |
| 39 | ch34 | On the handheld: price check, scan a real thing, "Label"; then scan the printed bars with the gun or the handheld's scanner at the till | A slip with the name, the price and bars; the scan sells that thing |
| 40 | ch34 | Write and send a real order in the back office; when it arrives, on the handheld "Floor", "Against an order", pick it, scan what came (leave one line short), type a batch and expiry, "Send", "Print" | The sheet and the slip say what is still to come; the back office shows the order with the same figures and the stock with the batch (AC-14) |
| 41 | ch35 | In the back office, "Customers", "Customers from a file": choose the shop's real customer list (Excel or CSV with the columns Name, Phone and Note) | The notice says how many were added and which rows could not be read; they are in the list with card codes; the same file again adds nobody |
| 42 | ch36 | Print the code `C0000001` as a barcode (Code 128; any barcode maker), and scan it with the gun at the counter and with the handheld's own scanner, with nothing in the basket and again with the customer sheet open | The customer sheet opens with that customer on the sale; in the open sheet the scan names her; a product's barcode scanned in the open sheet is said not to be a card and is not added |
| 43 | ch36 | With paper in the printer, on 80 mm (D3) and 58 mm (V2s): sell to a customer, take one thing back "As store credit", then sell to her again and pay part with "Store credit" | The credit note says "Given as store credit" and "Store credit now" with the same figure as the back office's ledger; the receipt names her and says "Store credit left"; no label breaks badly on either width |
| 44 | ch36 | With a customer who holds credit on the sale, switch the Wi-Fi off, wait for "No connection", open the payment box and choose "Store credit"; then pay in cash | The box says store credit needs a connection and Confirm stays grey; the cash sale goes through and is sent when the Wi-Fi is back |
| 45 | ch36 | On the counter (D3): open "Customer", find one, write a new one down, and pay a sale partly with store credit | The sheet and the payment box are laid out for the wide screen, nothing is cut off, and the customer's display shows the total as before |
| 46 | ch37 | On your own phone: sign in to the back office with the owner's account (it must own two shops), tap "Your shops side by side", then "Yesterday", then "Open" one of the shops | Today's net sales, number of sales and stock for each shop and together, readable without zooming; the tables scroll sideways inside the page; the shop opens, and "Your shops" leads back (AC-20) |
| 47 | ch38 | With a terminal in each of the two shops: change a price in the first shop's back office, open "The shared product list" from "Your shops side by side", press Push for the second shop (prices ticked), and when it says done scan the item on the second shop's terminal | The second shop's terminal sells at the new price within seconds, without anyone touching it; the receipt shows the new price; the first shop's terminal has it too |
| 48 | ch39 | With a real delivery between the two shops: in shop one's back office, "Stock", "Transfers", "Send to another shop"; add what is loaded by scanning it with a gun; send; "On paper", print, give the sheet to the driver. In shop two, count what comes off the van, open the transfer, type what arrived on every line (leave one line short on purpose), "Receive" | Shop one's stock fell when it was sent; shop two's rose by what was typed; the transfer says "Received" with the short line and its value as the difference; "Your shops side by side" showed it under "On the way between the shops" in between and "Stock in every shop" added up before and after |
| 49 | ch39 | Look at the printed transfer sheet of test 48 | One A4 page, both shops, the number, every line with batch and expiry where the goods have them, room for two signatures; decide whether the cost of the goods belongs on a paper the driver carries |
| 50 | ch39 | With a terminal signed in at shop two showing an item at 0 in stock: receive a transfer of that item in shop two's back office | The terminal shows the new stock within seconds, without anyone touching it |
| 51 | ch40 | With a real receipt of a sale made in shop two, at a till of shop one with the printer on: "Returns", scan the code on the receipt (or type its number), take one thing back, "Refund in cash" | The sheet says "Sold at" with shop two's name; the drawer opens (at a counter); the credit note on paper has shop one's head and number, the invoice number of shop two and the line "Sold at"; in shop one's back office the return says where it was sold, in shop two's the sale says where a thing came back |
| 52 | ch40 | The same receipt, a thing shop one does not sell (a product only shop two has) | Its line has no buttons and says the shop does not have the product; nothing of it can be taken back |
| 53 | ch40 | A real delivery, with two handhelds (or one, signed in at each shop in turn): at shop two "Floor", "Send to another shop", pick shop one, scan what is loaded with the handheld's scanner, "Send", "Print"; at shop one "Floor", "Coming in", pick it, scan what comes off the van (leave one line short, type 0 on one), "Receive", "Print" | Two slips, each with both shops, the number, every line and room for two signatures; the second says what was sent, what arrived and what was short; a scan beyond what was sent is refused and the line says so |
| 54 | ch40 | After tests 51 and 53, in the back office as the owner: "Your shops side by side", "To settle between the shops", then "The returns and the credit, listed"; download the file | Shop two owes shop one what was paid out for its sale; the list names the credit note and the invoice; the file opens in Excel with the same figures; work one pair out with a calculator |
| 55 | ch41 | After the owner's steps for the server ("Only the owner can do these"): install the release APK on a V2s that has never been a terminal. On the set-up screen type the server's name (for example `pos.example.com`), sign in as a manager, choose "Handheld", "Set up" | The till appears with the shop's people. "Status" says "Connected" and "Live updates: on". In the back office, "Devices" lists it with its own serial number, version 0.1.0 and "signed in" |
| 56 | ch41 | The same on the D3, choosing "Counter". Then in the back office change a product's price while the D3 shows the till, and scan the product | The set-up screen shows the D3's own serial number without typing. The new price is on the D3 within a few seconds, with nobody touching it |
| 57 | ch41 | On a terminal with the release build: switch its Wi-Fi off, make two real sales (paper comes out), then update the app to the next version through the Sunmi partner portal: a push task to this terminal's serial number, in a time window, with "run after install". Switch the Wi-Fi on | The app starts by itself after the install and asks who is at the till. "Status" shows 2 waiting, then "Everything has been sent"; both sales are in the back office with their numbers, none missing; "Devices" shows the new version (AC-19) |
| 58 | ch41 | In the Sunmi partner portal: upload the APK that `release.sh` (or the release workflow) made to the Private App Store, visible only to our channel; compare the checksum the script printed with the file's | The portal accepts the file (signed, not debuggable); another account outside the channel cannot find the app (REL-05) |
| 59 | ch41 | On the test server set `MIN_APP_VERSION` to a version above the one on a terminal and restart the backend (`docker compose up -d backend`). Then set it back | Within five minutes the terminal shows "This app must be updated before it can sell" with both versions and no till; "Devices" shows the alert on it. Set back and "Ask again" tapped: the till returns |
| 60 | ch41 | In the back office, "Devices", "Sign out" on a terminal that is switched on and shows the till, and confirm on the button | Within a few seconds the terminal says it was signed out and that what it holds is kept. A manager sets it up again on the device and it is the same terminal (same code), with its numbers going on where they were |
| 61 | ch41 | On the server, with `S3_BUCKET` and a key that may write to it in `.env`: `docker compose logs backup` the morning after; then bring that backup back into a scratch database (the three lines in `infra/production/backup.sh`, against a copy, not the live database) | The log says `BACKUP_OK` and `BACKUP_COPIED` with the file's name; the file is in the bucket under `positive/backups/`; the scratch database has yesterday's sales |
| 62 | ch41 | On the server: `docker compose stop backend` for five minutes during a quiet hour, with a terminal selling; then `docker compose start backend` | The uptime checker sends its alarm. The terminal goes on selling ("No connection", then a count of what waits) and sends everything by itself when the backend is back |
| 63 | ch41 | In a shop with real Wi-Fi: switch the router off for ten minutes while selling on two terminals, then on | Selling is not interrupted. "Status" says "Live updates: off" at some point and "on" again within a minute of the Wi-Fi returning; a price changed meanwhile is on both terminals without anybody asking for it |

## Questions for the customer (all chapters so far)

These travel with the hand tests (the owner's word, 2026-12-03): both are the end of every chapter document, both are in `HANDOFF.md`, and both are worked through together before the payment gateways.

- **How should a terminal learn which server it belongs to?** REL-07 says "the environment and shop binding come from the device's serial number and remote parameters". Built: a manager types the server's name once on the device and signs in; the device's serial number is read from the device and names the terminal. Nothing comes from the Sunmi portal's remote parameters. Is typing a name once per device acceptable, or must a new device find its server by itself?
- **An app that is too old does not sell at all.** Built: when the backend's minimum is above the app's version the terminal shows "must be updated" and no till, also with no connection, until it is updated; it goes on sending what it holds. Should it be allowed to finish the day, or sell with a warning? And who decides the minimum: us, at each release?
- **Who is told when a terminal needs a look?** Built: the "Devices" page shows it (old app, unsent sales older than a day, a terminal with an open shift not heard for a day, a break in the numbers). Nobody is sent a message. Should the owner get an e-mail or an SMS, and for which of the four?
- **Error reports stay in our own system.** Built: an error in the app is written down on the terminal and sent to the backend with the terminal's next hello; "Devices" shows the last five per terminal. A crash outside the app's own code (the device's system ending the app) is not caught. Is that enough for the pilot, or should a crash-reporting service be used (an account, and the shop's error texts at a third party)?
- **Who may make a device a terminal?** Built: whoever may edit devices in the back office (the owner and a shop manager), signing in on the device with their own e-mail or phone and password. Should it be the owner only?
- **A test environment of its own** (REL-02): a second server with its own data and the providers' sandboxes. Prepared: the same files start it. Does the customer want it running before the pilot, at a second server's cost?
- **A lost or stolen terminal**: built: "Sign out" in the back office ends its sign-in at once; what it held and had not sent stays on the device and never arrives. Is anything more wanted (wiping the device through the Sunmi portal is the portal's tool)?
- **A credit note written in shop two for an invoice of shop one: whose VAT return is it in?** Built: it is shop two's document in every way (its number, its books, its VAT figures), and it names the invoice and the shop that sold. If the two shops have BINs of their own, NBR may want the credit note to come from the shop that issued the invoice. Then a return at the other shop needs another paper, or must be refused.
- **Should money for a sale paid by bKash or card in shop one go back the same way when the goods come back in shop two?** Built: in cash, as store credit or into an exchange only. The other shop's wallet and bank account are not shop two's to pay from.
- **Do the shops record that they settled?** Built: "To settle" is a figure for the days asked, like a report; nothing is ticked off and nothing carries over. If the owner wants "settled up to this day" with a balance carried forward, that is a record still to build.
- **At what figure do the shops settle a return?** Built: the selling shop owes the returning shop what the customer was given (the credit note's total, VAT inside). The goods enter the returning shop's stock at what they cost the selling shop. Should the goods be settled too (they are now on the other shop's shelf), or sent back by a transfer?
- **A product the returning shop does not sell**: built: it cannot be taken back there. Should it be accepted and sent back to the shop that sells it?
- **Who may take back another shop's sale?** Built: whoever may refund, with the same manager's go-ahead as for the shop's own sales. Should it always need a manager?
- **Should the cost of the goods be on the handheld's transfer slip?** It shows the value at cost, like the A4 sheet of chapter 39; the driver carries it.
- **Goods that arrive short: whose loss is it?** Today what did not arrive is written on the transfer as the difference, at cost. It left the sending shop's stock and enters nobody's, and it is in no shop's loss report. Should it be booked as a loss of the shop that sent, or of the shop that received, or decided each time?
- **May a shop send more than its books say it has?** It can today, as with every stock document: the level goes below zero and says so. Or should sending be refused when the books hold less?
- **When dated goods arrive short, which batch is short?** The page assumes the latest expiry is missing (the earliest is taken as arrived, so it is sold first). Should the receiving shop say which batch was short?
- **Who may send and who may receive between the shops?** Whoever may write stock documents does both, in the back office (and on the handheld once it has the screen). Should receiving, or taking a transfer back, be a manager's? Should the owner have to approve a transfer?
- **Should a shop be able to ask for goods?** Today the shop that has the goods sends them. A request from the other shop, approved by the sender, is not built.
- **Should the cost of the goods be on the printed transfer?** The A4 sheet shows the cost of one and the value at cost; the driver carries it.
- **A product the other shop does not have** cannot be sent until the owner pushes the list into that shop. Is that right, or should sending it add it there?
- **Which shop keeps the product list?** The owner's first shop, by rule; the list is changed there and pushed into the other. Should the owner be able to choose, or to keep a list that is no shop's?
- **May the second shop have its own prices?** It can today: the owner pushes "without prices" and each shop keeps what it set. If prices must always be the same, the tick goes and prices are always pushed.
- **Should promotions and suppliers be shared too?** A push carries products, variants, barcodes, categories, units and (when asked) prices. Promotions and suppliers stay each shop's own.
- **Should every shop get every product?** A push carries the whole list. A shop that sells only part of it would need a list of its own or categories left out.
- **Who may see the owner's view?** Only whoever owns the shops. A manager who works in both shops signs in to one at a time. Should a role be able to see both?
- **A slip of its own for store credit?** When credit is given the credit note says what the customer holds now, and when it is spent the receipt says what is left. The requirements say 'a store credit slip': are these two papers that slip, or is a separate one wanted?
- **Store credit on a sale a manager allowed, and in an exchange.** The till does not offer store credit on a sale that carries a manager's go-ahead (a discount above the limit, a typed price) or as the payment of an exchange: such sales are not shown to the backend first. Is either needed?
- **Does store credit expire?** The requirements do not say. It does not expire.
- **Who may take a customer off the list?** Adding, changing and deleting a customer are one right, which a cashier has. Should deleting be a manager's?
- **Customer cards.** Every customer has a code (`C0000123`) that a scan will find. Does the shop hand out cards? If it already has cards with numbers of its own, those numbers have to be stored instead.
- **The pilot shop's real product list.** The import was rehearsed on made-up files. A copy of the shop's own list, as early as possible, shows which of its columns the page cannot take (hand test 17).
- **A password of one's own, and an owner's forgotten password.** Whoever may edit staff sets an employee's password; nobody can change their own, and nothing recovers an owner's. Recovery needs e-mail or SMS, which the backend does not send. Which, and when?
- **Checkout layout and shift mode** (WS-111, WS-113) are in the requirements as settings; no till reads either. What should each change at the till?
- **Which form is the pilot shop's VAT invoice?** The A4 page of chapter 28 is titled "VAT invoice" and carries seller, BIN, buyer and each line's VAT. The accountant should see one printed before a customer does (hand test 29).
- **Who reviews a flagged sale, and what must they write?** The backend can record a review; the back office shows flags and has no button yet.
- **Are costs typed with or without VAT?** A cost from a supplier's bill becomes the stock's cost and the profit in the reports. Whether the shop reclaims input VAT decides it: the accountant (hand test 32).
- **Should ordering from suppliers be a right of its own?** Today whoever may write stock documents may order and receive.
- **What a supplier owes is shown and never settled.** Returns add up; nothing takes a credit or a payment off. Does the owner want a supplier account?
- **Sales by staff and by device, and a dashboard** (WS-130 to WS-138 name them). Chapter 9's reports group by neither. Wanted for the pilot? And which three figures should the back office open with?
- **Should a batch price change move pack prices too?** A carton with its own price keeps it when its product goes up by 5%. And should rounding offer "always up" or prices ending in 9?
- **The Bangla of the back office** (`apps/web/src/lib/words.ts`) and of the reasons a row is left out (`ROW_PROBLEMS` in `packages/error-codes`).
- **Which labels does the pilot shop's scale print: weight or price?** Chapter 21 reads weight labels. A price label needs a decision: the line takes the label's total as it stands.
- **Held sales at the end of the day.** Nothing discards a parked basket. Should closing a shift refuse, warn, or clear them?
- **The Bangla wording of the till** (`apps/pos/src/ui/words.ts`), now including the returns screens, and of the credit note (`CN_WORDS` in `packages/documents/src/receipt.ts`).
- **The Bangla wording of the receipt** (`WORDS` in `packages/documents/src/receipt.ts`) is not a native speaker's: correct it. (That the printing itself is right and legible was settled by the owner's photograph in chapter 14.)
- **Hardware still to meet** (none of it blocks chapter 18): a handheld's built-in scanner (the V2s has one; nobody has pulled its trigger with the app running); a generic ESC/POS printer; a label-scale barcode. For chapter 36 the terminal, drawer and scanner are needed together again.
- **A printer that is not ready.** Open the D3's printer cover, press "Print last sale": the screen should say `cover open` and the sale must stay unprinted.
- **The 58 mm paper.** The V2s printed two receipts, a reprint and a shift report in chapter 17. Is the compact layout right and readable?
- **A shift and its cashiers.** Anyone who signs in sells into the open shift. May a second cashier, or must each open their own?
- **A keyboard beside the gun.** Every external keyboard is taken for a scanner (chapter 14, step 14.1), so a USB keyboard cannot be used for typing on a terminal. Does any pilot counter need one? If so the terminal needs a setting naming its scanner.
- **Gate G3 on real power cuts.** Five times during a run of sales: hold the power button until the device is off. Needs the owner's hand and a build that starts without the computer.

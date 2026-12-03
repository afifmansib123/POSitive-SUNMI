import { isOlder } from '@positive/documents';
import { AppState } from 'react-native';
import { api, needsSetup, signIn } from './api';
import { db, meta, one, rows } from './db';
import * as errors from './errors';
import { upload } from './outbox';
import { syncStaff } from './staff';
import { syncCatalogue, syncPaper, syncSettings, syncStock } from './sync';
import { APP_VERSION } from './version';

// What keeps the terminal and the backend in step without anyone pressing anything.
//
// Two jobs, one clock. Up: the documents this terminal made (outbox.ts sends them; this file
// decides WHEN). Down: what changed at the backend (sync.ts fetches it; this file decides when).
// And it knows the one thing a cashier needs to be told about all that: are we connected, how
// much is waiting, since when (OFF-09), and how old the prices are (OFF-15).
//
// Nothing a cashier does ever waits for anything in this file.
export interface Refusal { number: string | null; kind: string; why: string; at: string }
export interface Status {
  online: boolean | null; // null: not yet tried
  offlineSince: string | null;
  waiting: number; // documents made here that the backend does not have yet
  waitingSince: string | null; // when the oldest of them was made
  refused: Refusal[]; // documents the backend would not take: kept, for a manager
  syncedAt: string | null; // when prices, staff and settings were last fetched
  pricesOld: boolean; // older than the shop allows without a warning
  busy: boolean;
  live: boolean; // the broker is heard: a change at the backend arrives in seconds (chapter 41)
  mustUpdate: string | null; // the oldest app that may sell, when this one is older (REL-04)
  signedOut: boolean; // the backend no longer takes this terminal's sign-in: a manager must set it up again
}

const TICK_MS = 15_000; // how often the clock looks
const SYNC_EVERY_MS = 5 * 60_000; // how often changes are fetched while connected
const QUIET_MAX_MS = 60_000; // the longest wait between tries while there is no connection
const FRESH_MS = 10_000; // a fetch of everything this recent is not repeated because the broker was found
const WAKE_MS = 300; // how long a message from the broker waits for others like it before one fetch answers them all

type Live = Pick<Status, 'online' | 'offlineSince' | 'busy' | 'live'>;
let status: Status = read({ online: null, offlineSince: null, busy: false, live: false });
const listeners = new Set<() => void>();
export const get = () => status;
export const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

function read(live: Live): Status {
  const waiting = one<{ n: number; since: string | null }>("select count(*) as n, min(made_at) as since from documents where state = 'pending'") ?? { n: 0, since: null };
  const refused = rows<{ number: string | null; kind: string; answer: string; sent_at: string }>("select number, kind, answer, sent_at from documents where state = 'refused' order by seq desc limit 50")
    .map((r) => { const a = JSON.parse(r.answer ?? '{}') as { error?: string; message?: string }; return { number: r.number, kind: r.kind, why: a.message ?? a.error ?? '?', at: r.sent_at }; });
  const syncedAt = meta('syncedAt') ?? null;
  const allowed = Number(JSON.parse(one<{ value: string }>("select value from settings where key = 'offline.price_age_warning_hours'")?.value ?? '24')) * 3_600_000;
  // What the backend last said is the oldest app that may sell. It is kept, so that a terminal
  // told to update stays told with no connection.
  const oldest = meta('minAppVersion') ?? '0.0.0';
  return {
    ...live, waiting: waiting.n, waitingSince: waiting.since, refused, syncedAt, pricesOld: !syncedAt || Date.now() - new Date(syncedAt).getTime() > allowed,
    mustUpdate: isOlder(APP_VERSION, oldest) ? oldest : null, signedOut: meta('signedOut') === '1',
  };
}
function set(live: Partial<Live> = {}) {
  status = read({ online: status.online, offlineSince: status.offlineSince, busy: status.busy, live: status.live, ...live });
  listeners.forEach((l) => l());
}
const heard = (online: boolean) => set({ online, offlineSince: online ? null : status.offlineSince ?? new Date().toISOString() });

// Fetch everything that may have changed. Used on start, on the clock, and when the backend
// says this terminal's prices are old (chapter 18).
export async function syncAll() {
  const shop = await signIn();
  // Paper last, and never in the way: prices and people are what a till cannot sell without;
  // a logo it can. A failure there is null, and the next sync tries again.
  const report = { shop: shop.code, catalogue: await syncCatalogue(), settings: await syncSettings(), stock: await syncStock(), staff: await syncStaff(), paper: await syncPaper().catch(() => null) };
  db.executeSync('insert or replace into meta (key, value) values (?, ?)', ['syncedAt', new Date().toISOString()]);
  lastSync = Date.now();
  await hello().catch(() => {}); // a hello that did not arrive is said again at the next sync
  set();
  onSynced();
  return report;
}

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

// ---------- told by the broker (chapter 41) ----------
// A message says only that something changed. What each kind of message makes worth fetching:
// one part, where the part is plain; everything, where it is not (the shop itself, the
// terminals) or where the message is one this app does not know.
type Part = 'catalogue' | 'stock' | 'settings' | 'staff' | 'paper';
const PARTS: Record<string, Part[]> = {
  // (a setting can change the paper too: the system station follows the shop's switch for receipts)
  'catalogue.changed': ['catalogue'], 'stock.changed': ['stock'], 'settings.changed': ['settings', 'paper'], 'paper.changed': ['paper'],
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
async function fetchParts(parts: Part[]) {
  const started = Date.now();
  const report: Record<string, unknown> = {};
  for (const part of parts) {
    if (part === 'catalogue') report.catalogue = await syncCatalogue();
    if (part === 'stock') report.stock = await syncStock();
    if (part === 'settings') report.settings = await syncSettings();
    if (part === 'staff') report.staff = await syncStaff();
    if (part === 'paper') report.paper = await syncPaper();
  }
  set();
  onSynced();
  console.log(`POSITIVE_PUSH ${JSON.stringify({ fetched: parts, ms: Date.now() - started, rev: Number(meta('rev')), ...(report.catalogue ? { rows: (report.catalogue as { rows: number }).rows } : {}), ...(report.paper ? { paper: report.paper } : {}) })}`);
}

// ---------- the clock ----------
let running = false; // never two rounds at once: the queue is in order, and two senders would break it
let fails = 0;
let quietUntil = 0;
let lastSync = 0;
let onSynced: () => void = () => {};

// One round: send what waits; if nothing waits, ask the backend whether it is there; fetch
// changes when it is time. Returns at once if a round is running.
// `force`: do not wait out a quiet period. `fetch`: fetch changes now, whenever they were last fetched.
export async function round(force = false, fetch = false) {
  // A device that is no terminal (not set up, or signed out) has nobody to talk to.
  if (needsSetup()) { if (status.signedOut !== (meta('signedOut') === '1')) set(); return; }
  if (running || (!force && Date.now() < quietUntil)) return;
  running = true;
  set({ busy: true });
  try {
    let online: boolean;
    if (status.waiting > 0) {
      const r = await upload(200);
      online = r.stoppedBy !== 'no connection';
    } else {
      online = await api('/health', { timeoutMs: 4000 }).then(() => true).catch(() => false);
    }
    if (online) {
      fails = 0;
      // Everything: asked for, or it is time, or the broker said something only everything answers.
      // Otherwise only the parts the broker spoke of. What is noted is cleared BEFORE the
      // fetch: a message that arrives during it is about something newer, and stays noted.
      if (fetch || Date.now() - lastSync > SYNC_EVERY_MS || wanted.has(ALL)) {
        const woken = wanted.has(ALL); // by a word only everything answers: said, like a fetch of parts
        wanted.clear();
        lastSync = Date.now();
        const started = Date.now();
        await syncAll().catch(() => {});
        if (woken) console.log(`POSITIVE_PUSH ${JSON.stringify({ fetched: 'everything', ms: Date.now() - started, rev: Number(meta('rev')) })}`);
      } else if (wanted.size) {
        const parts = [...new Set([...wanted].flatMap((a) => PARTS[a] ?? []))];
        wanted.clear();
        // Failed half-way: the clock's next look fetches everything (once; then it is the clock's turn again).
        if (parts.length) await fetchParts(parts).catch(() => { lastSync = 0; });
      }
    } else {
      // No connection: try again later, and later still each time, up to a minute. A shop that is
      // offline for the afternoon should not have its terminal knocking every few seconds.
      fails++;
      quietUntil = Date.now() + Math.min(QUIET_MAX_MS, 5000 * 2 ** (fails - 1));
    }
    heard(online);
  } finally {
    running = false;
    set({ busy: false });
    // Heard while this round ran, and there is a connection: one more round, for that.
    if (wanted.size && status.online && !wakeTimer) wakeTimer = setTimeout(() => { wakeTimer = null; round(true).catch(() => {}); }, WAKE_MS);
  }
}

// Read the database again and tell the screens (after something changed it from outside this file).
export const refresh = () => set();

// A document was just made: do not wait for the clock. (And do not wait for this, either.)
export const kick = () => { set(); round(true).catch(() => {}); };

// Send what waits and come back when nothing waits any more, when there is no connection, or
// when `maxMs` have passed: whichever is first. For the one case where a paper wants a figure
// from the backend's answer (a credit note given as store credit); it never holds up a sale.
// It goes through round() like everything else, so there are never two senders.
export async function settle(maxMs: number) {
  const until = Date.now() + maxMs;
  let tried = false;
  while (Date.now() < until) {
    if (!running) {
      set();
      if (status.waiting === 0 || (tried && status.online === false)) return;
      tried = true;
      round(true).catch(() => {});
    }
    await new Promise<void>((ok) => setTimeout(ok, 150));
  }
}

// Who wants to know that a sync has finished (the screens, to draw again).
export const listen = (synced: () => void) => { onSynced = synced; };

export function start() {
  const timer = setInterval(() => { round().catch(() => {}); }, TICK_MS);
  // The app comes back to the front (the device woke, the cashier returned from another app): look now.
  const sub = AppState.addEventListener('change', (s) => { if (s === 'active') round(true).catch(() => {}); });
  round(true).catch(() => {});
  return () => { clearInterval(timer); sub.remove(); };
}

import { AppState } from 'react-native';
import { api, signIn } from './api';
import { db, meta, one, rows } from './db';
import { upload } from './outbox';
import { syncStaff } from './staff';
import { syncCatalogue, syncSettings, syncStock } from './sync';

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
}

const TICK_MS = 15_000; // how often the clock looks
const SYNC_EVERY_MS = 5 * 60_000; // how often changes are fetched while connected
const QUIET_MAX_MS = 60_000; // the longest wait between tries while there is no connection

let status: Status = read({ online: null, offlineSince: null, busy: false });
const listeners = new Set<() => void>();
export const get = () => status;
export const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

function read(live: Pick<Status, 'online' | 'offlineSince' | 'busy'>): Status {
  const waiting = one<{ n: number; since: string | null }>("select count(*) as n, min(made_at) as since from documents where state = 'pending'") ?? { n: 0, since: null };
  const refused = rows<{ number: string | null; kind: string; answer: string; sent_at: string }>("select number, kind, answer, sent_at from documents where state = 'refused' order by seq desc limit 50")
    .map((r) => { const a = JSON.parse(r.answer ?? '{}') as { error?: string; message?: string }; return { number: r.number, kind: r.kind, why: a.message ?? a.error ?? '?', at: r.sent_at }; });
  const syncedAt = meta('syncedAt') ?? null;
  const allowed = Number(JSON.parse(one<{ value: string }>("select value from settings where key = 'offline.price_age_warning_hours'")?.value ?? '24')) * 3_600_000;
  return { ...live, waiting: waiting.n, waitingSince: waiting.since, refused, syncedAt, pricesOld: !syncedAt || Date.now() - new Date(syncedAt).getTime() > allowed };
}
function set(live: Partial<Pick<Status, 'online' | 'offlineSince' | 'busy'>> = {}) {
  status = read({ online: status.online, offlineSince: status.offlineSince, busy: status.busy, ...live });
  listeners.forEach((l) => l());
}
const heard = (online: boolean) => set({ online, offlineSince: online ? null : status.offlineSince ?? new Date().toISOString() });

// Fetch everything that may have changed. Used on start, on the clock, and when the backend
// says this terminal's prices are old (chapter 18).
export async function syncAll() {
  const shop = await signIn();
  const report = { shop: shop.code, catalogue: await syncCatalogue(), settings: await syncSettings(), stock: await syncStock(), staff: await syncStaff() };
  db.executeSync('insert or replace into meta (key, value) values (?, ?)', ['syncedAt', new Date().toISOString()]);
  lastSync = Date.now();
  set();
  onSynced();
  return report;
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
      if (fetch || Date.now() - lastSync > SYNC_EVERY_MS) { lastSync = Date.now(); await syncAll().catch(() => {}); }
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

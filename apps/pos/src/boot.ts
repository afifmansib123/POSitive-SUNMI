import * as basket from './basket';
import { counts } from './catalogue';
import { meta } from './db';
import { onScan, type Scan } from './hardware';
import * as push from './push';
import * as sender from './sender';
import { showPictures } from './sync';

// What the app does when it starts, whoever is looking (chapter 41). Until this chapter the
// development screen did it, because the development screen was always there; a release
// build has no development screen, and a terminal must start the same way with or without one.
//
// Every result is one line in the device's log starting with POSITIVE_ (and, in a development
// build, a line on the development screen: it passes its own `say`).
export type Say = (tag: string, value: unknown) => void;
export const log: Say = (tag, value) => console.log(`POSITIVE_${tag} ${JSON.stringify(value)}`);

// Fetch everything and say what came.
export async function sync(say: Say = log) {
  const r = await sender.syncAll();
  say('SIGNED_IN', r.shop);
  say('SYNC', r.catalogue);
  say('SETTINGS', r.settings);
  say('STOCK', r.stock);
  say('STAFF', r.staff);
  say('PAPER', r.paper);
  say('LOCAL', { ...counts(), rev: Number(meta('rev')) });
}

// Every scan, from whichever scanner, goes into the basket, whichever screen is showing. The
// log line is what chapter 14 measured: the milliseconds from the scanner's last key to the priced line.
export function scanned(scan: Scan, say: Say = log) {
  try {
    if (!basket.scan(scan)) return say('SCAN', { code: scan.code, source: scan.source, ignored: 'the till was busy' });
    const b = basket.get();
    say('SCAN', { code: scan.code, source: scan.source, ...(b.notice?.kind === 'added' ? { found: true, name: b.notice.name, lines: b.lines.length, total: b.result?.totals.total, typedMs: scan.typedMs, ms: b.notice.ms } : { found: b.notice?.kind !== 'not_found', notice: b.notice?.kind }) });
  } catch (e) { say('ERROR', (e as Error).message); }
}

let started = false;
// Once, at the start: listen to the scanners; fetch what is new (with no connection that
// fails at once, says so, and the terminal carries on with what it has); then the clock
// (sender.ts) and the ear at the broker (push.ts) keep the terminal in step by themselves.
export async function boot(o: { say?: Say; onSynced: () => void }) {
  if (started) return;
  started = true;
  const say = o.say ?? log;
  onScan((scan) => scanned(scan, say));
  sender.listen(o.onSynced);
  // The customer's screen shows the shop's pictures from the first moment, with what this
  // device already holds; the sync below brings what is new.
  showPictures().catch(() => {});
  try { await sync(say); } catch (e) { say('ERROR', (e as Error).message); }
  sender.start();
  push.start();
}

// After a manager set the device up: fetch as the terminal it now is, and listen for its shop.
export async function afterSetup() {
  await sync().catch((e) => log('ERROR', (e as Error).message));
  push.start();
}

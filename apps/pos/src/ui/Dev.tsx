import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { runG1 } from '../bench';
import { byBarcode, priceLocally } from '../catalogue';
import { becomeTerminal, deviceType, hasEmployeeToken, terminalSerial } from '../api';
import * as floor from '../floor';
import { db, meta, one } from '../db';
import { customerClear, customerTest, drawTest, hardware, printLastSale, printTest } from '../g2';
import { endShift, moveCash, startShift } from '../drawer';
import { cashDue, payCash } from '../till';
import { clearCustomer, customerDisplay, deviceInfo, devFailPrints, drawerInfo, preview, type Scan } from '../hardware';
import * as paper from '../paper';
import { showPictures } from '../sync';
import * as templates from '../template';
import * as basket from '../basket';
import * as boot from '../boot';
import * as errors from '../errors';
import * as push from '../push';
import { forget } from '../setup';
import { makeSales, uploadAll } from '../g3';
import { runGolden } from '../golden';
import { outbox, upload } from '../outbox';
import Native from '../native/NativeHardware';
import { creditNoteOf } from '../returns';
import * as sender from '../sender';
import * as staff from '../staff';
import { receiptOf } from '../receipt';
import { expectedCash, makeCashSale, openShift, unprinted } from '../terminal';

// A development screen, not the selling screen (that is chapter 14). It runs the steps a
// terminal goes through when it starts, shows each result, and writes each to the device log
// as one line starting with POSITIVE_, so a result can be read from the computer:
//   adb logcat -d -s ReactNativeJS:V | grep POSITIVE_

export function Dev({ onTill, onSetup, onSynced, resync }: { onTill: () => void; onSetup: () => void; onSynced: () => void; resync: React.MutableRefObject<() => Promise<void>> }) {
  const [lines, setLines] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const scroller = useRef<React.ComponentRef<typeof ScrollView>>(null); // the newest line stays in view
  const say = useCallback((tag: string, value: unknown) => {
    console.log(`POSITIVE_${tag} ${JSON.stringify(value)}`);
    setLines((l) => [...l, `${tag}  ${typeof value === 'string' ? value : JSON.stringify(value)}`]);
  }, []);

  const step = useCallback(async (work: () => Promise<void> | void) => {
    setBusy(true);
    try { await work(); } catch (e) { say('ERROR', (e as Error).message); }
    setBusy(false);
  }, [say]);

  const sync = useCallback(() => step(() => boot.sync(say)), [say, step]);
  resync.current = sync;

  // No connection is used from here on: everything below reads the local database only.
  const scan = useCallback(() => step(() => {
    const code = one<{ code: string }>('select code from barcodes order by random() limit 1')?.code;
    if (!code) return say('G1', 'nothing in the local catalogue yet: sync first');
    const hit = byBarcode(code)!;
    const priced = priceLocally({ at: new Date().toISOString(), lines: [{ id: 'L1', variantId: hit.variantId, quantity: hit.quantity }] });
    say('ONE_SCAN', { code, name: hit.name, total: priced.totals.total, vat: priced.totals.vat });
    say('G1', runG1());
  }), [say, step]);

  // Scans go into the basket through boot.ts, which listens to the scanners; here only the
  // scan sent from the computer (posdev://run/scan-<code>).
  const scanned = useCallback((scan: Scan) => boot.scanned(scan, say), [say]);

  // Every step of this screen by name, so it can be started by a button or from the computer:
  //   adb shell am start -a android.intent.action.VIEW -d "posdev://run/print-test"
  // (development builds only; see android/app/src/debug/AndroidManifest.xml)
  const steps = useRef<Record<string, () => Promise<void> | void>>({});
  steps.current = {
    sync, scan,
    'g3-make': () => step(() => makeSales(1500, say)),
    'g3-upload': () => step(() => uploadAll(say)),
    hardware: () => step(() => hardware(say)),
    'draw-test': () => step(() => drawTest(say)),
    'draw-test-58': () => step(() => drawTest(say, 58)),
    'draw-test-80': () => step(() => drawTest(say, 80)),
    'draw-test-bn': () => step(() => drawTest(say, undefined, 'bn')),
    'print-test': () => step(() => printTest(say)),
    'print-one': () => step(() => printTest(say, 1)),
    'print-sale': () => step(() => printLastSale(say)),
    'draw-sale': () => step(async () => { const doc = one<{ id: string }>("select id from documents where kind = 'sale' order by seq desc limit 1"); if (doc) say('RECEIPT_DRAWN', await preview(await receiptOf(doc.id))); }),
    // Chapter 29. What this terminal holds about paper; a sample of a document drawn by its
    // template (looked at, never printed); the customer's screen told to show its pictures.
    paper: () => step(async () => say('PAPER', { station: paper.station(), own: (['sale', 'credit_note', 'shift'] as const).flatMap((d) => ([58, 80] as const).filter((w) => paper.template(d, w).own).map((w) => `${d} ${w}`)), pictures: paper.pictures().map((p) => ({ use: p.use, file: p.path.split('/').pop() })) })),
    'draw-sample-sale': () => step(async () => say('SAMPLE_DRAWN', { document: 'sale', ...(await templates.draw('sale')) })),
    'draw-sample-credit': () => step(async () => say('SAMPLE_DRAWN', { document: 'credit_note', ...(await templates.draw('credit_note')) })),
    'draw-sample-shift': () => step(async () => say('SAMPLE_DRAWN', { document: 'shift', ...(await templates.draw('shift')) })),
    'customer-idle': () => step(async () => say('CUSTOMER_IDLE', { screen: await showPictures(), display: await customerDisplay(), cleared: await clearCustomer() })),
    'one-sale': () => step(async () => { if (!meta('shiftId')) await openShift(50000); const hit = one<{ variantId: string }>("select v.id as variantId from variants v join products p on p.id = v.product_id where v.status = 'on_sale' and p.status = 'on_sale' order by random() limit 1"); say('SALE', await makeCashSale([{ variantId: hit!.variantId, quantity: 2000 }])); }),
    'customer-show': () => step(() => customerTest(say)),
    'customer-clear': () => step(() => customerClear(say)),
    // How long the device takes to prove one PIN (the slow hash of chapter 17), five times.
    'pin-time': () => step(async () => { const rounds = staff.rounds() ?? 20000; const ms: number[] = []; for (let i = 0; i < 5; i++) { const t0 = Date.now(); await Native.pinProof('0000', '00112233445566778899aabbccddeeff', rounds); ms.push(Date.now() - t0); } say('PIN_PROOF_MS', { rounds, ms }); }),
    // The case nobody can stage by hand: the backend stored a sale it was shown, and its answer
    // was lost. The terminal then holds the same sale as "made offline, not yet sent". Staged
    // here by making an asked sale and turning its row back; the upload must settle it as sent.
    'lost-answer': () => step(async () => {
      const hit = one<{ variantId: string }>("select v.id as variantId from variants v join products p on p.id = v.product_id where v.status = 'on_sale' and p.status = 'on_sale' order by random() limit 1");
      const sale = await makeCashSale([{ variantId: hit!.variantId, quantity: 1000 }], { ask: { timeoutMs: 5000 } });
      if (sale.asked !== 'stored') return say('LOST_ANSWER', { asked: sale.asked, why: 'needs a connection and someone signed in at the till with one' });
      const row = one<{ body: string }>('select body from documents where id = ?', [sale.id])!;
      db.executeSync("update documents set state = 'pending', answer = null, sent_at = null, body = ? where id = ?", [JSON.stringify({ ...JSON.parse(row.body), offline: true }), sale.id]);
      say('LOST_ANSWER', { invoiceNo: sale.invoiceNo, before: outbox(), upload: await upload(), after: outbox() });
    }),
    // The next n prints fail, as with no paper: posdev://run/fail-prints (three of them).
    'fail-prints': () => { devFailPrints(3); say('PRINTS', 'the next 3 will fail'); },
    'fail-print': () => { devFailPrints(1); say('PRINTS', 'the next 1 will fail'); },
    status: () => say('STATUS', sender.get()),
    // ----- chapter 41 -----
    // What the device says its serial number is (the set-up screen starts from it).
    serial: () => step(async () => say('SERIAL', await deviceInfo())),
    // The hello, now: what this terminal tells the backend about itself.
    hello: () => step(async () => say('HELLO', await sender.hello())),
    // An error nobody catches, as a fault in the app would be: kept, and sent with the next hello.
    'throw': () => { setTimeout(() => { throw new Error('Staged: an error nobody caught'); }, 0); },
    errors: () => say('ERRORS', errors.waiting().map((e) => ({ at: e.at, fatal: e.fatal, message: e.message }))),
    // The ear at the broker: closed, and opened again.
    'push-stop': () => { push.stop(); say('PUSH', 'stopped'); },
    'push-start': () => { push.start(); say('PUSH', 'started'); },
    // The set-up screen, as a device that was never set up shows it; and back to the borrowed shop.
    setup: () => onSetup(),
    'forget-setup': () => { forget(); sender.refresh(); say('SETUP', 'forgotten: this build borrows the seeded shop again'); },
    // Drawn, not printed, to be looked at from the computer: the label of rice, and the summary of the last stock document stored.
    'draw-label': () => step(async () => { const looked = floor.lookAt('8940110000014'); if (looked) say('LABEL_DRAWN', await preview(await floor.labelOf(looked))); }),
    'draw-summary': () => step(async () => { const sent = floor.last(); say('SUMMARY_DRAWN', sent ? await preview(await floor.summaryOf(sent)) : 'nothing was stored since the app started'); }),
    // Who this terminal is, and what the person at it may do here.
    whoami: () => say('WHOAMI', { serial: terminalSerial(), type: deviceType(), code: meta('terminalCode'), person: staff.session()?.name ?? null, sell: staff.can('SELL'), stockDocuments: staff.can('STOCK_DOCUMENTS'), drawer: staff.can('OPEN_DRAWER'), token: hasEmployeeToken() }),
    'draw-credit': () => step(async () => { const doc = one<{ id: string }>("select id from documents where kind = 'refund' order by seq desc limit 1"); if (doc) say('CREDIT_NOTE_DRAWN', await preview(await creditNoteOf(doc.id))); }),
    expected: () => say('EXPECTED', expectedCash()),
    // As if this terminal had last fetched prices two days ago (OFF-15).
    'old-prices': () => { db.executeSync('insert or replace into meta (key, value) values (?, ?)', ['syncedAt', new Date(Date.now() - 48 * 3600000).toISOString()]); sender.refresh(); say('STATUS', { pricesOld: sender.get().pricesOld, syncedAt: sender.get().syncedAt }); },
    'basket-clear': () => { basket.clear(); say('BASKET', 'cleared'); },
    till: () => onTill(),
    'drawer-info': () => step(async () => say('DRAWER', await drawerInfo())),
    'no-sale': () => step(() => moveCash(say, 'drawer', 0, 'Test: no sale')),
    'cash-in': () => step(() => moveCash(say, 'in', 200000, 'Test: change from the bank')),
    'cash-out': () => step(() => moveCash(say, 'out', 50000, 'Test: paid a supplier')),
    'shift-open': () => step(() => startShift(say, 100000)),
    'shift-close': () => step(() => endShift(say)),
    // Pay the basket in cash with the next whole hundred taka, as chapter 14's step did.
    pay: () => step(async () => { const b = basket.get(); if (!b.result) return say('PAID', 'the basket is empty: scan something first'); const due = cashDue(b.result.totals.total); say('PAID', await payCash(Math.ceil(due / 10000) * 10000)); }),
  };
  useEffect(() => {
    const run = (url: string | null) => {
      const name = url?.split('://run/')[1];
      // A scan made from the computer, for checks nobody is at the gun for: posdev://run/scan-<code>
      // Sign in from the computer, as typing a PIN at the till does: posdev://run/signin-<staff no>-<pin>
      if (name?.startsWith('signin-')) { const [, no, pin] = name.split('-'); const who = staff.staffList().find((p) => p.staffNo === no); return void (who ? staff.signIn(who.id, pin ?? '').then((a) => say('SIGNIN', a.ok ? { name: a.staff.name, permissions: a.staff.permissions.length } : a)) : say('SIGNIN', `no staff ${no}`)); }
      // This device becomes another terminal of the shop, then fetches as that terminal: posdev://run/terminal-<serial>
      if (name?.startsWith('terminal-')) return void step(async () => { staff.signOut(); const shop = await becomeTerminal(name.slice(9)); say('TERMINAL', { serial: terminalSerial(), type: deviceType(), code: meta('terminalCode'), shop: shop.code }); await sender.syncAll(); say('STAFF', staff.staffList().length); });
      if (name === 'signout') { staff.signOut(); return say('SIGNIN', 'signed out'); }
      if (name?.startsWith('scan-')) return scanned({ code: name.slice(5), source: 'the computer', at: Date.now() });
      if (name && steps.current[name]) steps.current[name]!(); else if (name) say('ERROR', `no step called ${name}`);
    };
    const sub = Linking.addEventListener('url', (e) => run(e.url));
    return () => sub.remove();
  }, [say, scanned]);

  useEffect(() => {
    const golden = runGolden();
    say('GOLDEN', golden);
    say('DB', { journal: one<{ journal_mode: string }>('pragma journal_mode')?.journal_mode, synchronous: one<{ synchronous: number }>('pragma synchronous')?.synchronous });
    // The start itself (listen to scanners, fetch, the clock, the broker) is boot.ts, the same
    // in a release build; this screen only lends its `say`, so the results are on it too.
    (async () => {
      await boot.boot({ say, onSynced });
      // A G3 run that was killed carries on by itself: its target is in the database.
      const target = Number(meta('g3Target') ?? 0);
      if (target) await step(() => makeSales(target, say));
      say('OUTBOX', outbox());
      say('UNPRINTED', unprinted()); // sales stored but not printed: what a kill between the two leaves (chapter 12)
      await step(() => hardware(say));
    })();
  }, [say, scan, sync, onSynced]);

  return (
      <View style={styles.screen}>
        <Pressable testID="dev-till" onPress={onTill}><Text style={styles.title}>Development  ·  tap here for the till</Text></Pressable>
        <ScrollView style={styles.log} ref={scroller} onContentSizeChange={() => scroller.current?.scrollToEnd({ animated: false })}>
          {lines.map((line, i) => <Text key={i} style={[styles.line, line.startsWith('ERROR') && styles.bad]}>{line}</Text>)}
          {busy && <Text style={styles.line}>working…</Text>}
        </ScrollView>
        <View style={styles.buttons}>
          {([['Sync', 'sync'], ['200 scans', 'scan'], ['G3: make 1,500', 'g3-make'], ['G3: upload', 'g3-upload'], ['Printer?', 'hardware'], ['G2: print test x3', 'print-test'], ['Make one sale', 'one-sale'], ['Print last sale', 'print-sale'], ['Customer screen', 'customer-show'], ['Clear it', 'customer-clear'], ['Pay basket (cash) + print', 'pay'], ['Empty basket', 'basket-clear'], ['Open shift (float 1,000)', 'shift-open'], ['Close shift', 'shift-close'], ['No sale (open drawer)', 'no-sale'], ['Cash in 2,000', 'cash-in'], ['Cash out 500', 'cash-out']] as const).map(([label, name]) => (
            <Pressable key={name} style={styles.button} disabled={busy} onPress={() => steps.current[name]!()}><Text style={styles.buttonText}>{label}</Text></Pressable>
          ))}
        </View>
      </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#ffffff', padding: 16 },
  title: { fontSize: 22, fontWeight: '700', color: '#111111', marginBottom: 8 },
  log: { flex: 1 },
  line: { fontSize: 13, color: '#222222', marginVertical: 3, fontFamily: 'monospace' },
  bad: { color: '#b3261e' },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -3 },
  button: { backgroundColor: '#1a56db', borderRadius: 8, padding: 10, margin: 3, flexGrow: 1, flexBasis: '30%', alignItems: 'center' },
  buttonText: { color: '#ffffff', fontSize: 16, fontWeight: '600' },
});

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Linking, Pressable, ScrollView, StatusBar, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { signIn } from './src/api';
import { runG1 } from './src/bench';
import { byBarcode, counts, priceLocally } from './src/catalogue';
import { meta, migrate, one } from './src/db';
import { customerClear, customerTest, drawTest, hardware, printLastSale, printTest } from './src/g2';
import { endShift, moveCash, startShift } from './src/drawer';
import { drawerInfo, onScan, preview } from './src/hardware';
import { clearBasket, payBasket, scanned } from './src/scanning';
import { makeSales, uploadAll } from './src/g3';
import { runGolden } from './src/golden';
import { outbox } from './src/outbox';
import { syncCatalogue, syncSettings, syncStock } from './src/sync';
import { receiptOf } from './src/receipt';
import { makeCashSale, openShift, unprinted } from './src/terminal';

// A development screen, not the selling screen (that is chapter 14). It runs the steps a
// terminal goes through when it starts, shows each result, and writes each to the device log
// as one line starting with POSITIVE_, so a result can be read from the computer:
//   adb logcat -d -s ReactNativeJS:V | grep POSITIVE_
migrate();

export default function App() {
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

  const sync = useCallback(() => step(async () => {
    const shop = await signIn();
    say('SIGNED_IN', shop.code);
    say('SYNC', await syncCatalogue());
    say('SETTINGS', await syncSettings());
    say('STOCK', await syncStock());
    say('LOCAL', { ...counts(), rev: Number(meta('rev')) });
  }), [say, step]);

  // No connection is used from here on: everything below reads the local database only.
  const scan = useCallback(() => step(() => {
    const code = one<{ code: string }>('select code from barcodes order by random() limit 1')?.code;
    if (!code) return say('G1', 'nothing in the local catalogue yet: sync first');
    const hit = byBarcode(code)!;
    const priced = priceLocally({ at: new Date().toISOString(), lines: [{ id: 'L1', variantId: hit.variantId, quantity: hit.quantity }] });
    say('ONE_SCAN', { code, name: hit.name, total: priced.totals.total, vat: priced.totals.vat });
    say('G1', runG1());
  }), [say, step]);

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
    'one-sale': () => step(async () => { if (!meta('shiftId')) await openShift(50000); const hit = one<{ variantId: string }>("select v.id as variantId from variants v join products p on p.id = v.product_id where v.status = 'on_sale' and p.status = 'on_sale' order by random() limit 1"); say('SALE', await makeCashSale([{ variantId: hit!.variantId, quantity: 2000 }])); }),
    'customer-show': () => step(() => customerTest(say)),
    'customer-clear': () => step(() => customerClear(say)),
    'basket-clear': () => step(() => clearBasket(say)),
    'drawer-info': () => step(async () => say('DRAWER', await drawerInfo())),
    'no-sale': () => step(() => moveCash(say, 'drawer', 0, 'Test: no sale')),
    'cash-in': () => step(() => moveCash(say, 'in', 200000, 'Test: change from the bank')),
    'cash-out': () => step(() => moveCash(say, 'out', 50000, 'Test: paid a supplier')),
    'shift-open': () => step(() => startShift(say, 100000)),
    'shift-close': () => step(() => endShift(say)),
    pay: () => step(() => payBasket(say)),
  };
  useEffect(() => {
    const run = (url: string | null) => { const name = url?.split('://run/')[1]; if (name && steps.current[name]) steps.current[name]!(); else if (name) say('ERROR', `no step called ${name}`); };
    const sub = Linking.addEventListener('url', (e) => run(e.url));
    return () => sub.remove();
  }, [say]);

  // Every scan, from whichever scanner, becomes a line of the basket.
  useEffect(() => {
    const sub = onScan((scan) => { scanned(scan, say).catch((e) => say('ERROR', (e as Error).message)); });
    return () => sub.remove();
  }, [say]);

  useEffect(() => {
    const golden = runGolden();
    say('GOLDEN', golden);
    say('DB', { journal: one<{ journal_mode: string }>('pragma journal_mode')?.journal_mode, synchronous: one<{ synchronous: number }>('pragma synchronous')?.synchronous });
    // On every start: fetch what is new, then work from the local copy. With no connection the
    // sync fails at once, says so, and the terminal carries on with what it has.
    // (A first version only synced when no cursor was stored. A first load that was killed
    // half-way has a cursor, so it was never finished.)
    (async () => {
      await sync();
      // A G3 run that was killed carries on by itself: its target is in the database.
      const target = Number(meta('g3Target') ?? 0);
      if (target) await step(() => makeSales(target, say));
      else await scan();
      say('OUTBOX', outbox());
      say('UNPRINTED', unprinted()); // sales stored but not printed: what a kill between the two leaves (chapter 12)
      await step(() => hardware(say));
    })();
  }, [say, scan, sync]);

  return (
    <SafeAreaProvider>
      <StatusBar barStyle="dark-content" />
      <SafeAreaView style={styles.screen}>
        <Text style={styles.title}>Development</Text>
        <ScrollView style={styles.log} ref={scroller} onContentSizeChange={() => scroller.current?.scrollToEnd({ animated: false })}>
          {lines.map((line, i) => <Text key={i} style={[styles.line, line.startsWith('ERROR') && styles.bad]}>{line}</Text>)}
          {busy && <Text style={styles.line}>working…</Text>}
        </ScrollView>
        <View style={styles.buttons}>
          {([['Sync', 'sync'], ['200 scans', 'scan'], ['G3: make 1,500', 'g3-make'], ['G3: upload', 'g3-upload'], ['Printer?', 'hardware'], ['G2: print test x3', 'print-test'], ['Make one sale', 'one-sale'], ['Print last sale', 'print-sale'], ['Customer screen', 'customer-show'], ['Clear it', 'customer-clear'], ['Pay basket (cash) + print', 'pay'], ['Empty basket', 'basket-clear'], ['Open shift (float 1,000)', 'shift-open'], ['Close shift', 'shift-close'], ['No sale (open drawer)', 'no-sale'], ['Cash in 2,000', 'cash-in'], ['Cash out 500', 'cash-out']] as const).map(([label, name]) => (
            <Pressable key={name} style={styles.button} disabled={busy} onPress={() => steps.current[name]!()}><Text style={styles.buttonText}>{label}</Text></Pressable>
          ))}
        </View>
      </SafeAreaView>
    </SafeAreaProvider>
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

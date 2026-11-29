import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StatusBar, StyleSheet, Text } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { signIn } from './src/api';
import { runG1 } from './src/bench';
import { byBarcode, counts, priceLocally } from './src/catalogue';
import { meta, migrate, one } from './src/db';
import { makeSales, uploadAll } from './src/g3';
import { runGolden } from './src/golden';
import { outbox } from './src/outbox';
import { syncCatalogue, syncSettings, syncStock } from './src/sync';

// A development screen, not the selling screen (that is chapter 14). It runs the steps a
// terminal goes through when it starts, shows each result, and writes each to the device log
// as one line starting with POSITIVE_, so a result can be read from the computer:
//   adb logcat -d -s ReactNativeJS:V | grep POSITIVE_
migrate();

export default function App() {
  const [lines, setLines] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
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
    })();
  }, [say, scan, sync]);

  return (
    <SafeAreaProvider>
      <StatusBar barStyle="dark-content" />
      <SafeAreaView style={styles.screen}>
        <Text style={styles.title}>POSitive · development</Text>
        <ScrollView style={styles.log}>
          {lines.map((line, i) => <Text key={i} style={[styles.line, line.startsWith('ERROR') && styles.bad]}>{line}</Text>)}
          {busy && <Text style={styles.line}>working…</Text>}
        </ScrollView>
        <Pressable style={styles.button} disabled={busy} onPress={sync}><Text style={styles.buttonText}>Sync with the backend</Text></Pressable>
        <Pressable style={styles.button} disabled={busy} onPress={scan}><Text style={styles.buttonText}>200 scans (works offline)</Text></Pressable>
        <Pressable style={styles.button} disabled={busy} onPress={() => step(() => makeSales(1500, say))}><Text style={styles.buttonText}>G3: make 1,500 sales</Text></Pressable>
        <Pressable style={styles.button} disabled={busy} onPress={() => step(() => uploadAll(say))}><Text style={styles.buttonText}>G3: upload everything</Text></Pressable>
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
  button: { backgroundColor: '#1a56db', borderRadius: 8, padding: 10, marginTop: 6, alignItems: 'center' },
  buttonText: { color: '#ffffff', fontSize: 16, fontWeight: '600' },
});

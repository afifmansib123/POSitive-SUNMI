import React, { useMemo } from 'react';
import { Platform, StatusBar, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { errorMessage } from '@positive/error-codes';
import { runGolden } from './src/golden';

// Chapter 10: the first screen of the app has one job - to show that the shared packages
// run on this device and give the backend's answers.
export default function App() {
  const report = useMemo(() => {
    const r = runGolden();
    // One line in the device log, so the result can be read without looking at the screen:
    //   adb logcat -s ReactNativeJS
    console.log(`POSITIVE_GOLDEN ${JSON.stringify(r)}`);
    return r;
  }, []);
  const ok = report.failed.length === 0;

  return (
    <SafeAreaProvider>
      <StatusBar barStyle="dark-content" />
      <SafeAreaView style={styles.screen}>
        <Text style={styles.title}>POSitive</Text>
        <Text style={styles.label}>Pricing engine on this device</Text>
        <Text style={[styles.result, ok ? styles.good : styles.bad]}>
          {report.passed} of {report.cases} golden cases {ok ? 'match the backend' : 'MATCH'}
        </Text>
        {report.failed.map((name) => <Text key={name} style={styles.bad}>differs: {name}</Text>)}
        <View style={styles.facts}>
          <Text style={styles.fact}>Engine version {report.engine}</Text>
          <Text style={styles.fact}>{report.runtime}</Text>
          <Text style={styles.fact}>{report.milliseconds} ms for all cases</Text>
          <Text style={styles.fact}>Android {Platform.Version}</Text>
        </View>
        {/* The error texts are shared too: the same Bangla sentence the backend would send. */}
        <Text style={styles.label}>Shared error texts</Text>
        <Text style={styles.fact}>{errorMessage('SALE_PRICES_CHANGED', 'en')}</Text>
        <Text style={styles.fact}>{errorMessage('SALE_PRICES_CHANGED', 'bn')}</Text>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#ffffff', padding: 20 },
  title: { fontSize: 28, fontWeight: '700', color: '#111111', marginBottom: 16 },
  label: { fontSize: 13, color: '#666666', marginTop: 20, marginBottom: 6 },
  result: { fontSize: 20, fontWeight: '600' },
  good: { color: '#0a7a33' },
  bad: { color: '#b3261e' },
  facts: { marginTop: 12 },
  fact: { fontSize: 15, color: '#222222', marginVertical: 2 },
});

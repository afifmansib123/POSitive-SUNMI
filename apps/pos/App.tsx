import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { LogBox, StatusBar, StyleSheet, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { migrate } from './src/db';

// The till is what a cashier uses. Before it: the set-up screen, on a device that is not a
// terminal yet (or was signed out), and "update needed", on an app too old to sell.
// In a development build the development screen is mounted underneath: chapters 10 to 15 were
// proven on it, and it takes the steps sent from the computer (posdev://run/<step>). A release
// build does not have it; what starts the app is the same in both (src/boot.ts).
migrate(); // before the screens are loaded: they read the database as they start

// A development build shows its warnings as a toast over the bottom of the screen, where the
// till has its buttons. They are read from the device's log instead.
LogBox.ignoreAllLogs();

const errors = require('./src/errors') as typeof import('./src/errors');
errors.watch(); // from the first moment: an error while starting is the one most worth knowing
const { needsSetup } = require('./src/api') as typeof import('./src/api');
const { boot, sync } = require('./src/boot') as typeof import('./src/boot');
const sender = require('./src/sender') as typeof import('./src/sender');
const { Setup, UpdateNeeded } = require('./src/ui/Setup') as typeof import('./src/ui/Setup');
const { Till } = require('./src/ui/Till') as typeof import('./src/ui/Till');
const Dev = __DEV__ ? (require('./src/ui/Dev') as typeof import('./src/ui/Dev')).Dev : null;

export default function App() {
  const [screen, setScreen] = useState<'till' | 'dev'>('till');
  // Raised when a sync has finished: the till reads the database as it draws, and must draw again
  // once there is something new to read (the shop, the staff).
  const [synced, setSynced] = useState(0);
  const onSynced = useRef(() => setSynced((n) => n + 1)).current;
  // The till can ask for a sync (when the backend says its prices are old). In a development
  // build the development screen does it, so that its result is on that screen too.
  const resync = useRef<() => Promise<void>>(() => sync().catch(() => {}));
  const link = useSyncExternalStore(sender.subscribe, sender.get);
  // The set-up screen: asked for by hand in a development build (posdev://run/setup), or by
  // the device's state. Once shown it stays until it says it is done: the device stops
  // "needing" it the moment the backend has answered, and the first fetch is still to come.
  const [asked, setAsked] = useState(false);
  const [needed, setNeeded] = useState(() => needsSetup());
  useEffect(() => { if (link.signedOut || needsSetup()) setNeeded(true); }, [link]);
  const setup = asked || needed;
  useEffect(() => { if (!Dev) boot({ onSynced }); }, [onSynced]);
  return (
    <SafeAreaProvider>
      <StatusBar hidden />
      <SafeAreaView style={styles.fill}>
        {Dev ? <View style={screen === 'dev' && !setup ? styles.fill : styles.hidden}><Dev onTill={() => setScreen('till')} onSetup={() => setAsked(true)} onSynced={onSynced} resync={resync} /></View> : null}
        {setup ? <View style={styles.fill}><Setup signedOut={link.signedOut} onDone={() => { setAsked(false); setNeeded(false); setScreen('till'); onSynced(); }} onCancel={asked ? () => setAsked(false) : undefined} /></View>
          : link.mustUpdate ? <View style={styles.fill}><UpdateNeeded need={link.mustUpdate} waiting={link.waiting} /></View>
          : screen === 'till' ? <View style={styles.fill}><Till onDev={() => setScreen('dev')} dev={!!Dev} synced={synced} onStale={() => resync.current()} /></View> : null}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 }, hidden: { display: 'none' } });

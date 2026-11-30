import React, { useRef, useState } from 'react';
import { LogBox, StatusBar, StyleSheet, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { migrate } from './src/db';

// Two screens. The till is what a cashier uses. The development screen is what chapters 10 to
// 15 were proven on; it stays mounted underneath, because it is also what syncs on start,
// listens to the scanner and takes the steps sent from the computer (posdev://run/<step>).
migrate(); // before the screens are loaded: they read the database as they start

// A development build shows its warnings as a toast over the bottom of the screen, where the
// till has its buttons. They are read from the device's log instead.
LogBox.ignoreAllLogs();

const { Dev } = require('./src/ui/Dev') as typeof import('./src/ui/Dev');
const { Till } = require('./src/ui/Till') as typeof import('./src/ui/Till');

export default function App() {
  const [screen, setScreen] = useState<'till' | 'dev'>('till');
  // Raised when a sync has finished: the till reads the database as it draws, and must draw again
  // once there is something new to read (the shop, the staff).
  const [synced, setSynced] = useState(0);
  // The till can ask for a sync (when the backend says its prices are old); the development
  // screen is what knows how to do one, and leaves the function here.
  const resync = useRef<() => Promise<void>>(async () => {});
  return (
    <SafeAreaProvider>
      <StatusBar hidden />
      <SafeAreaView style={styles.fill}>
        <View style={screen === 'dev' ? styles.fill : styles.hidden}><Dev onTill={() => setScreen('till')} onSynced={() => setSynced((n) => n + 1)} resync={resync} /></View>
        {screen === 'till' ? <View style={styles.fill}><Till onDev={() => setScreen('dev')} synced={synced} onStale={() => resync.current()} /></View> : null}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 }, hidden: { display: 'none' } });

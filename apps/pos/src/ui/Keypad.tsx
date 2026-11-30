import React from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

// A handheld held upright is narrow: things that stand side by side on a counter go one under the other.
export const useNarrow = () => useWindowDimensions().width < 700;

// A keypad for amounts and quantities. The value is TEXT while it is typed ("12.5") and is only
// turned into whole poisha or thousandths by parse(): no floating-point number ever holds it.
export function parse(text: string, decimals: 2 | 3): number {
  const [whole = '', fraction = ''] = text.split('.');
  return Number(whole || '0') * 10 ** decimals + Number(fraction.padEnd(decimals, '0').slice(0, decimals) || '0');
}

export function Keypad({ value, onChange, decimals, id }: { value: string; onChange: (next: string) => void; decimals: 0 | 2 | 3; id: string }) {
  const narrow = useNarrow(); // lower keys, so a sheet with a keypad fits a handheld's screen
  const press = (key: string) => {
    if (key === '⌫') return onChange(value.slice(0, -1));
    if (key === 'C') return onChange('');
    if (key === '.') return onChange(decimals === 0 || value.includes('.') ? value : (value || '0') + '.');
    const [whole = '', fraction] = value.split('.');
    if (fraction !== undefined && fraction.length >= decimals) return; // no more places than the unit has
    if (fraction === undefined && whole.length >= 8) return;
    onChange(value === '0' ? key : value + key);
  };
  return (
    <View style={styles.pad}>
      {['7', '8', '9', '4', '5', '6', '1', '2', '3', 'C', '0', decimals ? '.' : '⌫'].map((k) => (
        <Pressable key={k} testID={`${id}-key-${k === '.' ? 'dot' : k}`} style={({ pressed }) => [styles.key, narrow && styles.keyLow, pressed && styles.pressed]} onPress={() => press(k)}>
          <Text style={styles.keyText}>{k}</Text>
        </Pressable>
      ))}
      {decimals ? (
        <Pressable testID={`${id}-key-back`} style={({ pressed }) => [styles.key, styles.wide, narrow && styles.wideLow, pressed && styles.pressed]} onPress={() => press('⌫')}><Text style={styles.keyText}>⌫</Text></Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  pad: { flexDirection: 'row', flexWrap: 'wrap', width: 312 },
  key: { width: 96, height: 64, margin: 4, borderRadius: 10, backgroundColor: '#eef1f5', alignItems: 'center', justifyContent: 'center' },
  wide: { width: 304, height: 52 },
  keyLow: { height: 50 },
  wideLow: { height: 42 },
  pressed: { backgroundColor: '#cfd6e0' },
  keyText: { fontSize: 26, fontWeight: '600', color: '#111' },
});

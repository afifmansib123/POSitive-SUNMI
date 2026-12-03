import { ERRORS, errorMessage, type ErrorKey } from '@positive/error-codes';
import React, { useEffect, useState } from 'react';
import { Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { apiBase } from '../api';
import { afterSetup } from '../boot';
import { meta, one } from '../db';
import { deviceInfo } from '../hardware';
import * as sender from '../sender';
import { setUp, type SetupAnswer } from '../setup';
import { APP_VERSION } from '../version';
import { useWords, type Word } from './words';

// What a device shows before it is a terminal, and after it was signed out (chapter 41).
// A manager types where the backend is and signs in as themselves, once. The screen decides
// nothing: `setUp` (setup.ts) asks the backend, and what it answers is said here.
//
// Every field keeps its label when it is filled. The button stands in a footer under the part
// that scrolls: on the handheld the keyboard covers half the screen. This screen is the whole
// window, which the keyboard does not make smaller (seen on the V2s: the button was under the
// keyboard), so it makes room itself, by the height the keyboard says it has.
export function Setup({ signedOut, onDone, onCancel }: { signedOut: boolean; onDone: () => void; onCancel?: () => void }) {
  const { t, lang } = useWords();
  const [address, setAddress] = useState(() => (apiBase() || '').replace(/\/v1$/, ''));
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [shopCode, setShopCode] = useState(() => meta('shopCode') ?? '');
  const [serial, setSerial] = useState(() => meta('terminalSerial') ?? '');
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'counter' | 'handheld' | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [keys, setKeys] = useState(0);
  useEffect(() => {
    const up = Keyboard.addListener('keyboardDidShow', (e) => setKeys(e.endCoordinates.height));
    const down = Keyboard.addListener('keyboardDidHide', () => setKeys(0));
    return () => { up.remove(); down.remove(); };
  }, []);
  const kept = one<{ n: number }>("select count(*) as n from documents where state = 'pending'")?.n ?? 0;

  // The device's own serial number, where it will say; and a first guess at its kind: a
  // device with a printer and no second screen is a handheld... no: that is the manager's to say.
  useEffect(() => { if (!serial) deviceInfo().then((d) => { if (d.serial) setSerial((now) => now || d.serial); }); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const words = (a: Extract<SetupAnswer, { ok: false }>): string => {
    if (a.why === 'address') return t('setupBadAddress');
    if (a.why === 'noAnswer') return t('setupNoAnswer');
    if (a.why === 'whichShop') return `${t('setupWhichShop')}: ${(a.shops ?? []).join(', ')}`;
    if (a.why === 'whichKind') return t('setupWhichKind');
    if (a.why === 'another') return t('setupAnother');
    // The backend's own words for its refusal, in this person's language.
    return a.error && a.error in ERRORS ? errorMessage(a.error as ErrorKey, lang) : a.message ?? a.error ?? '?';
  };
  const go = async () => {
    if (!address.trim() || !login.trim() || !password || !serial.trim()) return setSaid(t('setupNeed'));
    setBusy(true);
    setSaid(null);
    const answer = await setUp({ address, login, password, shopCode, serial, name, kind });
    console.log(`POSITIVE_SETUP ${JSON.stringify(answer.ok ? answer : { ok: false, why: answer.why, error: answer.error })}`);
    if (!answer.ok) { setBusy(false); return setSaid(words(answer)); }
    setPassword('');
    await afterSetup();
    sender.refresh();
    setBusy(false);
    onDone();
  };

  const field = (id: string, label: Word, value: string, set: (v: string) => void, more: object = {}) => (
    <View style={s.field}>
      <Text style={s.label}>{t(label)}</Text>
      {/* Nothing is offered from the device's own accounts: a shop's terminal is not the phone of whoever unpacked it. */}
      <TextInput testID={id} style={s.input} value={value} onChangeText={set} editable={!busy} autoCorrect={false} autoCapitalize="none" autoComplete="off" importantForAutofill="no" {...more} />
    </View>
  );
  return (
    <View style={[s.screen, { paddingBottom: keys }]}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.body}>
        <Text style={s.title} testID="setup-title">{t('setupTitle')}</Text>
        <Text style={[s.text, signedOut && s.bad]} testID="setup-intro">{t(signedOut ? 'setupSignedOut' : 'setupIntro')}</Text>
        {kept ? <Text style={s.text} testID="setup-kept">{t('setupKept')}: {kept}</Text> : null}
        {field('setup-address', 'setupAddress', address, setAddress, { keyboardType: 'url', placeholder: 'pos.example.com', placeholderTextColor: '#8a93a0' })}
        {field('setup-login', 'setupLogin', login, setLogin, { keyboardType: 'email-address' })}
        {field('setup-password', 'setupPassword', password, setPassword, { secureTextEntry: true })}
        {field('setup-shop', 'setupShop', shopCode, (v) => setShopCode(v.toUpperCase()), { autoCapitalize: 'characters' })}
        {field('setup-serial', 'setupSerial', serial, setSerial)}
        <View style={s.field}>
          <Text style={s.label}>{t('setupKind')}</Text>
          <View style={s.row}>
            {(['counter', 'handheld'] as const).map((k) => (
              <Pressable key={k} testID={`setup-kind-${k}`} disabled={busy} onPress={() => setKind(k)} style={[s.choice, kind === k && s.chosen]}>
                <Text style={[s.choiceText, kind === k && s.chosenText]}>{t(k === 'counter' ? 'kindCounter' : 'kindHandheld')}</Text>
              </Pressable>
            ))}
          </View>
        </View>
        {field('setup-name', 'setupName', name, setName, { autoCapitalize: 'sentences', maxLength: 60 })}
        <Text style={s.small} testID="setup-version">{t('appVersion')}: {APP_VERSION}</Text>
      </ScrollView>
      <View style={s.foot}>
        {said ? <Text style={[s.text, s.bad]} testID="setup-said">{said}</Text> : null}
        <View style={s.row}>
          {onCancel ? <Pressable testID="setup-cancel" disabled={busy} onPress={onCancel} style={[s.button, s.quiet]}><Text style={[s.buttonText, s.quietText]}>{t('cancel')}</Text></Pressable> : null}
          <Pressable testID="setup-go" disabled={busy} onPress={go} style={[s.button, s.grow, busy && s.off]}><Text style={s.buttonText}>{t(busy ? 'setupWorking' : 'setupGo')}</Text></Pressable>
        </View>
      </View>
    </View>
  );
}

// REL-04: an app older than the oldest that may sell does not sell. It says which version it
// is and which the shop needs, and goes on sending what it holds; the update itself comes from
// the device's app store. "Ask again" asks the backend now (it may have been a mistake, taken back).
export function UpdateNeeded({ need, waiting }: { need: string; waiting: number }) {
  const { t } = useWords();
  return (
    <View style={[s.screen, s.center]}>
      <Text style={s.title} testID="update-title">{t('updateTitle')}</Text>
      <Text style={s.text} testID="update-versions">{t('updateHave')}: {APP_VERSION} · {t('updateNeed')}: {need} {t('updateOrNewer')}</Text>
      {waiting ? <Text style={s.text} testID="update-waiting">{t('updateWaits')} ({waiting})</Text> : null}
      <Pressable testID="update-again" onPress={() => { sender.round(true, true).catch(() => {}); }} style={[s.button, s.quiet]}><Text style={[s.buttonText, s.quietText]}>{t('updateAgain')}</Text></Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#f6f7f9' },
  center: { alignItems: 'center', justifyContent: 'center', padding: 24 },
  body: { padding: 20, paddingBottom: 12, maxWidth: 640, width: '100%', alignSelf: 'center' },
  title: { fontSize: 24, fontWeight: '700', color: '#111', marginBottom: 8, textAlign: 'center' },
  text: { fontSize: 16, color: '#4a5562', marginBottom: 8, textAlign: 'center' },
  small: { fontSize: 13, color: '#8a93a0', marginTop: 8, textAlign: 'center' },
  bad: { color: '#9a1f14' },
  field: { marginTop: 8 },
  label: { fontSize: 14, color: '#4a5562', marginBottom: 4 },
  input: { backgroundColor: '#ffffff', borderWidth: 1, borderColor: '#cfd6e0', borderRadius: 10, paddingHorizontal: 14, paddingVertical: 8, fontSize: 18, color: '#111' },
  row: { flexDirection: 'row' },
  choice: { flex: 1, borderWidth: 1, borderColor: '#cfd6e0', borderRadius: 10, paddingVertical: 10, marginRight: 8, alignItems: 'center', backgroundColor: '#ffffff' },
  chosen: { backgroundColor: '#1a56db', borderColor: '#1a56db' },
  choiceText: { fontSize: 16, color: '#1b2430', fontWeight: '600' },
  chosenText: { color: '#ffffff' },
  foot: { padding: 12, borderTopWidth: 1, borderColor: '#e1e5ea', backgroundColor: '#ffffff', maxWidth: 640, width: '100%', alignSelf: 'center' },
  button: { backgroundColor: '#1a56db', borderRadius: 10, paddingVertical: 14, paddingHorizontal: 18, margin: 4, alignItems: 'center', justifyContent: 'center' },
  grow: { flex: 1 },
  quiet: { backgroundColor: '#e6ebf2' },
  off: { opacity: 0.35 },
  buttonText: { color: '#ffffff', fontSize: 18, fontWeight: '700' },
  quietText: { color: '#1b2430' },
});

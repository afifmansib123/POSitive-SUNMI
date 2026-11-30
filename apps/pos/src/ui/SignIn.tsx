import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { PinAnswer, Staff } from '../staff';
import { Keypad, useNarrow } from './Keypad';
import { useWords } from './words';

// Pick your name, type your PIN. Used twice: to sign in at the till, and for a manager to allow
// one thing (then `title` says what for and only the people who may allow it are listed).
//
// A name is picked first because the terminal cannot find a person from a PIN alone, as the
// backend can: each PIN's proof has its own salt, so a typed PIN can only be checked against
// one person at a time.
export function PinEntry({ id, title, people, check, onDone, onCancel }: {
  id: string; title: string; people: Staff[];
  check: (employeeId: string, pin: string) => Promise<PinAnswer | { ok: false; why: 'not_allowed' }>;
  onDone: (staff: Staff) => void; onCancel?: () => void;
}) {
  const { t } = useWords();
  const narrow = useNarrow();
  const [who, setWho] = useState<Staff | null>(people.length === 1 ? people[0]! : null);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  // Four digits typed: check them at once, no button to press.
  useEffect(() => {
    if (pin.length !== 4 || !who || busy) return;
    setBusy(true);
    check(who.id, pin).then((a) => {
      setBusy(false);
      setPin('');
      if (a.ok) return onDone(a.staff);
      setMessage(a.why === 'wrong' ? `${t('pinWrong')} (${a.triesLeft})` : a.why === 'locked' ? `${t('pinLocked')} ${a.seconds}s` : a.why === 'no_proof' ? t('pinNoProof') : a.why === 'not_allowed' ? t('pinNotAllowed') : t('pinWrong'));
    }).catch((e) => { setBusy(false); setPin(''); setMessage((e as Error).message); });
  }, [pin, who, busy, check, onDone, t]);

  return (
    <View style={s.box}>
      <Text style={s.title}>{title}</Text>
      <View style={narrow ? s.column : s.row}>
        <ScrollView style={narrow ? s.peopleNarrow : s.people}>
          {people.length === 0 ? <Text style={s.hint}>{t('noStaff')}</Text> : null}
          {people.map((p) => (
            <Pressable key={p.id} testID={`${id}-staff-${p.staffNo}`} style={[s.person, who?.id === p.id && s.picked, !p.offline && s.off]} onPress={() => { setWho(p); setPin(''); setMessage(p.offline ? null : t('pinNoProof')); }}>
              <Text style={[s.personName, who?.id === p.id && s.pickedText]}>{p.name}</Text>
              <Text style={[s.personNo, who?.id === p.id && s.pickedText]}>{p.staffNo}</Text>
            </Pressable>
          ))}
        </ScrollView>
        <View style={s.pad}>
          <Text style={s.label}>{who ? who.name : t('pickName')}</Text>
          <Text style={s.dots} testID={`${id}-dots`}>{'●'.repeat(pin.length)}{'○'.repeat(4 - pin.length)}</Text>
          {message ? <Text style={s.bad} testID={`${id}-message`}>{message}</Text> : <Text style={s.label}>{who ? t('typePin') : ' '}</Text>}
          <View pointerEvents={who && who.offline && !busy ? 'auto' : 'none'} style={!(who && who.offline) && s.dim}>
            <Keypad id={id} value={pin} onChange={(v) => { setMessage(null); setPin(v.slice(0, 4)); }} decimals={0} />
          </View>
          {onCancel ? <Pressable testID={`${id}-cancel`} style={s.cancel} onPress={onCancel}><Text style={s.cancelText}>{t('cancel')}</Text></Pressable> : null}
        </View>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  box: { backgroundColor: '#ffffff', borderRadius: 16, padding: 20, maxWidth: '100%' },
  title: { fontSize: 22, fontWeight: '700', color: '#111', marginBottom: 12 },
  row: { flexDirection: 'row' },
  column: { flexDirection: 'column', alignItems: 'center' },
  peopleNarrow: { alignSelf: 'stretch', maxHeight: 210, marginBottom: 12 },
  people: { width: 320, maxHeight: 420, marginRight: 24 },
  person: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', backgroundColor: '#eef1f5', borderRadius: 10, padding: 16, marginBottom: 8 },
  picked: { backgroundColor: '#1a56db' },
  off: { opacity: 0.45 },
  personName: { fontSize: 19, color: '#111', fontWeight: '600' },
  personNo: { fontSize: 14, color: '#6b7684' },
  pickedText: { color: '#ffffff' },
  pad: { alignItems: 'center', width: 312 },
  label: { fontSize: 16, color: '#4a5562', minHeight: 22 },
  dots: { fontSize: 34, letterSpacing: 10, color: '#111', marginVertical: 8 },
  bad: { fontSize: 16, color: '#9a1f14', minHeight: 22, textAlign: 'center' },
  dim: { opacity: 0.35 },
  hint: { fontSize: 16, color: '#8a93a0' },
  cancel: { marginTop: 8, padding: 12 },
  cancelText: { fontSize: 17, color: '#1b2430', fontWeight: '600' },
});

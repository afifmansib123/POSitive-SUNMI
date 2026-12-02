# Chapter 33: Stock documents by scan, on the handheld

Chapter 32 made the handheld a handheld, which gave floor staff the right to write stock documents there. This chapter gives them the tool: a "Floor" button on the handheld's till, and behind it goods coming in, goods leaving without a sale, and a count, each written by scanning. Nothing new is asked of the backend. The four documents and what they do to the stock are chapter 8's; the back office has written them since chapter 24. The handheld writes the same request under an id it makes itself, so a press repeated or an answer lost changes the stock once.

Tag `ch33`. No table, no migration, no route. The app changes; no native code, so no new APK.

**How to read this chapter.** A Sunmi handheld on USB, Docker, the backend and Metro running.

```bash
git diff --stat ch32 ch33
git show ch33:apps/pos/src/floordoc.ts
```

Paths are inside `apps/pos/`.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| Scan to receive: stock-in by scan with quantity, cost, batch and expiry (HH-002) | 33.1, 33.2 |
| Stock-out and loss: write off by scan with a reason (HH-008) | 33.1, 33.2 |
| Scan to count: stocktake by scan, held and resumed (HH-004) | 33.1, 33.2 |
| Stock documents wait for the connection (OFF-02) | 33.1 |
| Stock documents on a handheld, by role (section 3) | 33.2, 33.3 |

Not in this chapter, and why:

- **Receiving against a purchase order, a supplier return by scan, the summary on the handheld's printer, labels** (HH-003, HH-010, HH-015, HH-007): chapter 34.
- **Transfers by scan** (HH-009): with the second shop.
- **A stocktake over two days while the shop trades** (AC-15): the count is held and resumed here; that sales made meanwhile are not overwritten is the backend's doing and its test (chapter 8). On devices, with a real shop trading, it is a hand test.
- **A floor screen of its own.** The tools are sheets of the till, as the price check is. A handheld that does only floor work and never sells would want another first screen: a question for the customer.

| Step | What it does | The file to understand |
| --- | --- | --- |
| 33.1 | The document being written | `src/floordoc.ts` |
| 33.2 | The sheet | `src/ui/Till.tsx`, `Floor` |
| 33.3 | On the device | `~/.positive-dev/ch33/c33.sh` |

---

## 33.1 The document being written

**Why.** The screen must hold no rule (chapter 16). What a scan adds, what is wrong with a document, how it is sent and what happens to it when the connection is gone are decided in one file a second layout could use.

**The file** (`src/floordoc.ts`):

```ts
import { api } from './api';
import { byVariant, type Found } from './catalogue';
import { db, meta } from './db';
import { uuid } from './terminal';

// A stock document being written on the shop floor (HH-002, HH-004, HH-008): goods coming in,
// goods leaving without a sale, or a count. One at a time.
//
// It is NOT one of the terminal's documents (terminal.ts, the queue): the requirements let stock
// documents wait for a connection (OFF-02), and the backend takes one only from a person it can
// ask about now (their PIN token). So it is written here, kept on the device while it is being
// written, and sent once, by the person, under an id made when it was started
// (PUT /stock-documents/:id): pressed twice, or sent again after a lost answer, it changes the
// stock once (chapter 8).
//
// What is being written is kept in `meta`, at every change: a count of two hundred lines must
// survive a flat battery and an app that was closed.

export type Kind = 'in' | 'out' | 'loss' | 'stocktake';
export interface Line {
  variantId: string; name: string; nameBn: string | null; unit: string; decimals: 0 | 3;
  quantity: number; // thousandths. A count: what was counted. Otherwise: how much comes or goes.
  unitCost: number | null; batchNo: string; expiry: string; // goods coming in only
}
export interface Draft { id: string; kind: Kind; reason: string; lines: Line[]; startedAt: string; held: boolean }

const KEY = 'floorDraft';
const read = (): Draft | null => { try { const v = meta(KEY); return v ? (JSON.parse(v) as Draft) : null; } catch { return null; } };
let draft: Draft | null = read();
const listeners = new Set<() => void>();
export const get = () => draft;
export const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
function set(next: Draft | null) {
  draft = next;
  if (next) db.executeSync('insert or replace into meta (key, value) values (?, ?)', [KEY, JSON.stringify(next)]);
  else db.executeSync('delete from meta where key = ?', [KEY]);
  listeners.forEach((l) => l());
}

export const start = (kind: Kind) => set({ id: uuid(), kind, reason: '', lines: [], startedAt: new Date().toISOString(), held: false });
export const discard = () => set(null);
export const setReason = (reason: string) => { if (draft) set({ ...draft, reason }); };

// One scan adds what that code sells: one piece, or a pack's quantity. The line of the thing
// moves to the top, so the person sees what the last scan did. A weighed thing is added with
// nothing: its quantity is typed.
export function add(found: Found): Line | null {
  if (!draft) return null;
  const by = found.priceMethod === 'weight' ? 0 : found.quantity;
  const old = draft.lines.find((l) => l.variantId === found.variantId);
  const line: Line = old ? { ...old, quantity: old.quantity + by }
    : { variantId: found.variantId, name: `${found.name}${found.variantName && found.variantName !== found.name ? ` · ${found.variantName}` : ''}`, nameBn: found.nameBn, unit: found.unit, decimals: found.allowsDecimal ? 3 : 0, quantity: by, unitCost: null, batchNo: '', expiry: '' };
  set({ ...draft, lines: [line, ...draft.lines.filter((l) => l.variantId !== found.variantId)] });
  return line;
}
export function change(variantId: string, patch: Partial<Pick<Line, 'quantity' | 'unitCost' | 'batchNo' | 'expiry'>>) {
  if (draft) set({ ...draft, lines: draft.lines.map((l) => (l.variantId === variantId ? { ...l, ...patch } : l)) });
}
export const remove = (variantId: string) => { if (draft) set({ ...draft, lines: draft.lines.filter((l) => l.variantId !== variantId) }); };

// What the backend will also check (stock.dto.ts), said before sending.
export type Problem = 'no_lines' | 'reason' | 'quantity' | 'cost' | 'expiry';
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export function problems(d: Draft): Problem[] {
  const p = new Set<Problem>();
  if (!d.lines.length) p.add('no_lines');
  if ((d.kind === 'out' || d.kind === 'loss') && !d.reason.trim()) p.add('reason');
  for (const l of d.lines) {
    if (d.kind !== 'stocktake' && l.quantity <= 0) p.add('quantity');
    if (d.kind === 'in' && l.unitCost === null) p.add('cost');
    if (d.kind === 'in' && l.expiry.trim() && (!DAY.test(l.expiry.trim()) || Number.isNaN(Date.parse(l.expiry.trim())))) p.add('expiry');
  }
  return [...p];
}

export interface Stored { id: string; type: string; status: 'held' | 'submitted'; lines: number; value: number; items: { variantId: string; quantity: number; difference: number | null; name: string | null; nameBn: string | null; variantName: string | null; unit: string | null }[] }
const SEND_MS = 15_000;

// Sent as it stands. `hold`: a count that is not finished; the backend keeps it and changes
// nothing yet, and it can be taken up again here or on another device.
// Stored: the draft is gone (a count on hold stays, to be gone on with). Anything else throws,
// and the draft is still there to be sent again under the same id.
export async function send(hold = false): Promise<Stored> {
  const d = draft;
  if (!d) throw new Error('nothing is being written');
  const stored = await api<Stored>(`/stock-documents/${d.id}`, {
    method: 'PUT', timeoutMs: SEND_MS,
    body: {
      type: d.kind, hold, ...(d.reason.trim() ? { reason: d.reason.trim() } : {}),
      lines: d.lines.map((l) => ({
        variantId: l.variantId, quantity: l.quantity,
        ...(d.kind === 'in' ? { unitCost: l.unitCost ?? 0, ...(l.batchNo.trim() ? { batchNo: l.batchNo.trim() } : {}), ...(l.expiry.trim() ? { expiry: l.expiry.trim() } : {}) } : {}),
      })),
    },
  });
  // only if it is still the same document: nobody started another while this one was on its way
  if (draft?.id === d.id) set(hold ? { ...draft, held: true } : null);
  return stored;
}

// Counts on hold at the backend, the newest first: started on this device or another.
export const heldCounts = async () => (await api<{ items: { id: string; lines: number; createdAt: string }[] }>('/stock-documents?type=stocktake&status=held&pageSize=20', { timeoutMs: 6000 })).items;

// A count on hold is taken up again: its lines as the backend has them.
export async function resume(id: string) {
  const doc = await api<Stored>(`/stock-documents/${id}`, { timeoutMs: 8000 });
  set({
    id, kind: 'stocktake', reason: '', startedAt: new Date().toISOString(), held: true,
    lines: doc.items.map((l) => ({ variantId: l.variantId, name: `${l.name ?? '?'}${l.variantName && l.variantName !== l.name ? ` · ${l.variantName}` : ''}`, nameBn: l.nameBn, unit: l.unit ?? '', decimals: byVariant(l.variantId)?.allowsDecimal ? 3 : 0, quantity: l.quantity, unitCost: null, batchNo: '', expiry: '' })),
  });
}

// What the thing cost last, to offer for goods coming in. Asked of the backend; no answer, no offer.
export async function offerCost(variantId: string) {
  const level = await api<{ avgCost: number }>(`/stock/${variantId}`, { timeoutMs: 4000 });
  const line = draft?.lines.find((l) => l.variantId === variantId);
  if (draft?.kind === 'in' && line && line.unitCost === null && level.avgCost > 0) change(variantId, { unitCost: level.avgCost });
}
```

What to notice:

- **It is not a row of `documents`.** The queue of chapter 12 is for what the terminal makes offline and the backend must accept later: sales, shifts, refunds. A stock document may wait for the connection (OFF-02) and is taken only from a person the backend can check now, by their PIN token. So it is sent by the person, when there is a connection, and until then it stays what it is: something being written.
- **Kept in `meta` at every change.** In the device's output below the backend is stopped, the document is not sent, the app is closed, and after starting again the document is there with its two scans. `meta` is not a copy of anything: the rule that copies are written only by `sync.ts` is not touched.
- **One id from start to stored.** `start` makes it; every `send` uses it. The backend answers a second arrival with what it stored the first time (chapter 8).
- **`send` removes the draft only if it is still the same one.** A person could discard and start another while a slow request is on its way.
- **A count on hold is at the backend and stays here.** It can be gone on with on this device, or dropped here and taken up on another: `resume` reads it back.
- **One scan adds what that code sells**: a piece, or a pack's quantity. A weighed thing is added with nothing, and its quantity is typed.
- `offerCost` asks the backend what the thing cost last and offers it; the person corrects it from the bill. No answer, no offer, and `problems` will ask for a cost.

**Written around it**

| File | What to notice |
| --- | --- |
| `src/terminal.ts` | `uuid` is exported: one way of making an id in the app |

## 33.2 The sheet

**The component** (`src/ui/Till.tsx`):

```tsx
// The shop floor (HH-002, HH-004, HH-008): a stock document written by scanning. What is being
// written, what is wrong with it and how it is sent are floordoc.ts; this arranges and asks.
// While it is open every scan comes here, and the sale in the basket is not touched.
const FLOOR_KINDS: Record<floordoc.Kind, Word> = { in: 'fIn', out: 'fOut', loss: 'fLoss', stocktake: 'fCount' };
const FLOOR_PROBLEMS: Record<floordoc.Problem, Word> = { no_lines: 'fNoLines', reason: 'fNeedReason', quantity: 'fNeedQuantity', cost: 'fNeedCost', expiry: 'fBadExpiry' };
function Floor({ onClose }: { onClose: () => void }) {
  const { t, name, lang } = useWords();
  const d = useSyncExternalStore(floordoc.subscribe, floordoc.get);
  const [query, setQuery] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null); // the line whose figures are being typed
  const [asked, setAsked] = useState<null | 'send' | 'discard'>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<floordoc.Stored | null>(null);
  const [held, setHeld] = useState<{ id: string; lines: number; createdAt: string }[] | null>(null);
  const said = (e: unknown) => (e instanceof ApiError ? (e.error in ERRORS ? errorMessage(e.error as ErrorKey, lang) : e.message) : t('fNotSent'));
  const take = (found: Found) => {
    Keyboard.dismiss(); setQuery(''); setMessage(null); setAsked(null);
    const line = floordoc.add(found);
    if (!line) return;
    if (floordoc.get()?.kind === 'in' && line.unitCost === null) floordoc.offerCost(found.variantId).catch(() => {});
    if (line.decimals === 3 && line.quantity === 0) setEditing(line.variantId); // weighed: its quantity is typed
  };
  useEffect(() => {
    basket.take((scan) => { if (!floordoc.get()) return; const found = floor.named(scan); if (found) take(found); else setMessage(`${t('notFound')}: ${scan.code}`); });
    return () => basket.take(null);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Counts on hold, asked for when nothing is being written.
  useEffect(() => { if (!d && !sent) floordoc.heldCounts().then(setHeld).catch(() => setHeld(null)); }, [d, sent]);
  const results = useMemo(() => (query.trim().length >= 2 ? search(query.trim(), 5) : []), [query]);
  const go = (hold: boolean) => {
    setBusy(true); setMessage(null); setAsked(null);
    floordoc.send(hold).then((stored) => { setBusy(false); if (hold) setMessage(t('fHeldNow')); else setSent(stored); }).catch((e) => { setBusy(false); setMessage(said(e)); });
  };

  if (sent) {
    const differ = sent.items.filter((l) => l.difference !== null && l.difference !== 0);
    return (
      <Sheet>
        <Text style={s.barTitle} testID="floor-sent">{t(FLOOR_KINDS[sent.type as floordoc.Kind] ?? 'fFloor')} · {t('fStored')}</Text>
        <Row label={t('fLines')} value={String(sent.lines)} id="floor-sent-lines" />
        <Row label={t('fValue')} value={`৳ ${money(Math.abs(sent.value))}`} id="floor-sent-value" />
        {sent.type === 'stocktake' ? <Row label={t('fDiffer')} value={String(differ.length)} id="floor-sent-differ" /> : null}
        {differ.slice(0, 6).map((l, i) => <Row key={l.variantId} label={name(l.name ?? '?', l.nameBn)} value={`${l.difference! > 0 ? '+' : '−'}${quantity(Math.abs(l.difference!))} ${l.unit ?? ''}`} id={`floor-differ-${i}`} />)}
        <Button id="floor-done" big label={t('done')} onPress={() => setSent(null)} />
      </Sheet>
    );
  }
  if (!d) {
    return (
      <Sheet footer={<View style={s.rowButtons}><Button id="floor-close" big grow label={t('close')} onPress={onClose} /></View>}>
        <Text style={s.barTitle}>{t('fFloor')}</Text>
        <View style={s.rowButtons}>
          {(['in', 'out', 'loss', 'stocktake'] as const).map((k) => <Button key={k} id={`floor-${k}`} label={t(FLOOR_KINDS[k])} onPress={() => { setMessage(null); floordoc.start(k); }} />)}
        </View>
        {held === null ? <Text style={s.lineSub} testID="floor-held-unknown">{t('fHeldUnknown')}</Text> : held.length ? <Text style={s.label}>{t('fOnHold')}</Text> : null}
        {(held ?? []).map((h, i) => (
          <Pressable key={h.id} testID={`floor-held-${i}`} style={s.result} onPress={() => { setBusy(true); floordoc.resume(h.id).then(() => setBusy(false)).catch((e) => { setBusy(false); setMessage(said(e)); }); }}>
            <Text style={[s.resultNo, s.grow]}>{t('fCount')} · {clock(h.createdAt)}</Text><Text style={s.linePrice}>{h.lines}</Text>
          </Pressable>
        ))}
        {message ? <Text style={[s.notice, s.bad]} testID="floor-message">{message}</Text> : null}
      </Sheet>
    );
  }
  const line = editing ? d.lines.find((l) => l.variantId === editing) : undefined;
  if (line) return <FloorLine key={line.variantId} kind={d.kind} line={line} onDone={() => setEditing(null)} />;
  const wrong = floordoc.problems(d);
  return (
    <Sheet footer={(
      <View style={s.rowButtons}>
        {asked === 'discard' ? (
          <><Button id="floor-discard-yes" label={t('fReallyDiscard')} disabled={busy} onPress={() => { floordoc.discard(); setAsked(null); setMessage(null); }} /><Button id="floor-ask-no" quiet label={t('cancel')} onPress={() => setAsked(null)} /></>
        ) : asked === 'send' ? (
          <><Button id="floor-send-yes" big grow label={t('fReallySend')} disabled={busy} onPress={() => go(false)} /><Button id="floor-ask-no" quiet label={t('cancel')} onPress={() => setAsked(null)} /></>
        ) : (
          <>
            <Button id="floor-back" quiet label={t('close')} disabled={busy} onPress={onClose} />
            <Button id="floor-discard" quiet label={t('fDiscard')} disabled={busy} onPress={() => setAsked('discard')} />
            {d.kind === 'stocktake' ? <Button id="floor-hold" label={t('hold')} disabled={busy || !d.lines.length} onPress={() => go(true)} /> : null}
            <Button id="floor-send" big grow label={t('fSend')} disabled={busy} onPress={() => { Keyboard.dismiss(); if (wrong.length) setMessage(t(FLOOR_PROBLEMS[wrong[0]!])); else { setMessage(null); setAsked('send'); } }} />
          </>
        )}
      </View>
    )}>
      <Text style={s.barTitle} testID="floor-title">{t(FLOOR_KINDS[d.kind])} · {d.lines.length}{d.held ? ` · ${t('fOnHoldShort')}` : ''}</Text>
      <TextInput testID="floor-search" style={s.search} value={query} onChangeText={setQuery} placeholder={t('cHint')} placeholderTextColor="#8a93a0" autoCorrect={false} autoCapitalize="none" />
      {results.map((r, i) => (
        <Pressable key={r.variantId} testID={`floor-result-${i}`} style={s.result} onPress={() => take(r)}>
          <Text style={[s.resultNo, s.grow]} numberOfLines={1}>{name(r.name, r.nameBn)}{r.variantName && r.variantName !== r.name ? ` · ${r.variantName}` : ''}</Text>
        </Pressable>
      ))}
      {d.kind === 'out' || d.kind === 'loss' ? <TextInput testID="floor-reason" style={s.search} value={d.reason} onChangeText={floordoc.setReason} placeholder={t('fWhy')} placeholderTextColor="#8a93a0" maxLength={200} /> : null}
      {message ? <Text style={[s.notice, s.bad]} testID="floor-message">{message}</Text> : null}
      {d.lines.length === 0 ? <Text style={s.hint} testID="floor-empty">{t('fScan')}</Text> : null}
      {/* the newest on top; a long count shows its last lines, and says how many there are */}
      {d.lines.slice(0, 8).map((l, i) => (
        <Pressable key={l.variantId} testID={`floor-line-${i}`} style={s.line} onPress={() => { Keyboard.dismiss(); setEditing(l.variantId); }}>
          <View style={s.grow}>
            <Text style={[s.lineName, s.flat]} numberOfLines={1} testID={`floor-line-${i}-name`}>{name(l.name, l.nameBn)}</Text>
            {d.kind === 'in' ? <Text style={s.lineSub} testID={`floor-line-${i}-cost`}>{l.unitCost === null ? t('fNoCost') : `৳ ${money(l.unitCost)}`}{l.batchNo ? ` · ${l.batchNo}` : ''}{l.expiry ? ` · ${l.expiry}` : ''}</Text> : null}
          </View>
          <View style={s.qty}><Text style={s.qtyText} testID={`floor-line-${i}-qty`}>{quantity(l.quantity)}</Text></View>
        </Pressable>
      ))}
      {d.lines.length > 8 ? <Text style={s.lineSub} testID="floor-more">+ {d.lines.length - 8}</Text> : null}
    </Sheet>
  );
}

// One line's figures: how much, and for goods coming in what one cost, the batch and the expiry.
function FloorLine({ kind, line, onDone }: { kind: floordoc.Kind; line: floordoc.Line; onDone: () => void }) {
  const { t, name } = useWords();
  const [qty, setQty] = useState('');
  const [cost, setCost] = useState(line.unitCost === null ? '' : money(line.unitCost).replace(/,/g, ''));
  const [batch, setBatch] = useState(line.batchNo);
  const [expiry, setExpiry] = useState(line.expiry);
  const done = () => {
    Keyboard.dismiss();
    floordoc.change(line.variantId, {
      ...(qty ? { quantity: parse(qty, 3) } : {}),
      ...(kind === 'in' ? { unitCost: cost.trim() ? parse(cost.trim(), 2) : null, batchNo: batch, expiry: expiry.trim() } : {}),
    });
    onDone();
  };
  return (
    <Sheet footer={(
      <View style={s.rowButtons}>
        <Button id="floor-line-remove" quiet label={t('remove')} onPress={() => { floordoc.remove(line.variantId); onDone(); }} />
        <Button id="floor-line-ok" big grow label={t('ok')} onPress={done} />
      </View>
    )}>
      <Text style={s.barTitle} testID="floor-line-title">{name(line.name, line.nameBn)}</Text>
      {kind === 'in' ? (
        <>
          <Text style={s.label}>{t('fCostOfOne')}</Text>
          <TextInput testID="floor-cost" style={s.search} value={cost} onChangeText={(v) => setCost(v.replace(/[^0-9.]/g, ''))} placeholder={t('fCostOfOne')} placeholderTextColor="#8a93a0" keyboardType="decimal-pad" />
          <TextInput testID="floor-batch" style={s.search} value={batch} onChangeText={setBatch} placeholder={t('fBatch')} placeholderTextColor="#8a93a0" maxLength={40} autoCapitalize="characters" autoCorrect={false} />
          <TextInput testID="floor-expiry" style={s.search} value={expiry} onChangeText={(v) => setExpiry(v.replace(/[^0-9-]/g, '').slice(0, 10))} placeholder={t('fExpiry')} placeholderTextColor="#8a93a0" keyboardType="numbers-and-punctuation" maxLength={10} />
        </>
      ) : null}
      <Text style={s.label}>{t(kind === 'stocktake' ? 'fCounted' : 'quantity')} ({line.unit})</Text>
      <Text style={s.huge} testID="floor-qty">{qty || quantity(line.quantity)}</Text>
      <Keypad id="floorqty" value={qty} onChange={setQty} decimals={line.decimals} />
    </Sheet>
  );
}}
```

What to notice:

- The button "Floor" is on the till only for someone who may write stock documents here (`staff.can('STOCK_DOCUMENTS')`): floor staff and managers on a handheld, nobody at a counter. While something is being written the button carries a dot.
- **It takes the scans while it is open** (`basket.take`, chapter 32) and the sale in the basket is not touched.
- **Sending asks once**, on the button, as in the back office: "Really change the stock". What is wrong is said first, one thing at a time, in the words of `floordoc.problems`.
- The newest line is on top and eight are drawn; a longer document says how many more there are. Typing figures is its own sheet with the keypad of the till; the cost, batch and expiry fields are above where the keyboard comes up.
- After a count is stored the sheet says how many lines differed from the books and shows the first of them.

## 33.3 On the device

Sunmi V2s (`V2sNC_GL`, serial `V319225720476`), terminal T4, the debug build, driven by `apps/pos/scripts/ui.sh`. Scans are sent from the computer. Every result is read from the backend's database. The product is "Oil 3"; the figures follow from where its stock stood: 5 in, 1 out, 2 lost, then counted one fewer than the books.

```bash
zsh ~/.positive-dev/ch33/c33.sh
```

```text
oil before: 997587 at 1000
POSITIVE_WHOAMI {"serial":"TEST-V2S-0003","type":"handheld","code":"T4","person":"Salma (floor)","sell":true,"stockDocuments":true,"drawer":false,"token":true}
== goods coming in
title: Receive · 0
sent empty: Nothing on it yet: scan something.
three scans: Oil 3 x 3, offered: ৳ 10.00
typed: 5
the line: x 5, ৳ 10.00 · B-33 · 2027-06-30
Receive · stored: lines 1, value ৳ 50.00
backend: in submitted lines 1 value 5000 reason - by Salma (floor) on T4; oil 997592 at 1000; batch B-33 2027-06-30 5
== stock out needs a reason
no reason: Say why the stock leaves.
Stock out · stored
backend: out submitted lines 1 value -1000 reason Display by Salma (floor) on T4; oil 997591 at 1000
== a loss while the backend is down (staged: it is stopped), and the app is closed before it comes back
said: No connection: it is kept here. Send it again when there is one.
oil 997591 at 1000
the button on the till: content-desc="Floor ·"
still there: Loss · 1, Oil 3 x 2
Loss · stored
backend: loss submitted lines 1 value -2000 reason Broken by Salma (floor) on T4; oil 997589 at 1000
== a count: on hold, dropped here, taken up again from the backend, finished
held: On hold at the backend. Go on counting, here or on another device. | Count · 1 · on hold
backend: stocktake held lines 1 value 0 reason - by Salma (floor) on T4; oil 997589 at 1000
taken up: Count · 1 · on hold, x 2
counted: 997588
Count · stored: differing lines 1: −1 pc
backend: stocktake submitted lines 1 value -1000 reason - by Salma (floor) on T4; oil 997588 at 1000  (it was 997587; +5 in, -1 out, -2 lost: 997589 in the books; counted 997588)
== a cashier has no floor
till-floor on the screen: 0
== finished
```

Reading it:

- Each document is stored once, by the person who typed the PIN on the handheld, on terminal T4.
- Receiving: the cost of 10.00 was offered from the backend; batch B-33 with its expiry and 5 pieces is in `stock_batches`.
- Stock out without a reason is stopped on the device, before anything is sent.
- The loss: with the backend stopped the sheet says it is kept; the stock has not moved; after the app was closed and started again the till's button shows the dot and the document is there; sent, the stock falls by 2.
- The count: on hold it is at the backend and the stock is as it was; dropped on the device, it is listed, taken up with its line, corrected and stored: one line differed, by one piece, and the stock is what was counted.
- A cashier on the same handheld has no "Floor" button.

The finishing run (the backend and the back office did not change; their tests run all the same):

```text
== typecheck
== lint
apps/web lint: Found 0 warnings and 0 errors.
apps/backend lint: Found 8 warnings and 0 errors.
== documents
      Tests  26 passed (26)
== pricing
      Tests  82 passed (82)
== web unit
      Tests  31 passed (31)
== e2e 1
 Test Files  16 passed (16)
      Tests  314 passed (314)
== e2e 2
 Test Files  16 passed (16)
      Tests  314 passed (314)
== e2e 3
 Test Files  16 passed (16)
      Tests  314 passed (314)
== backend unit
      Tests  19 passed (19)
== browser
REHEARSAL rows: 26667
REHEARSAL file read in the browser: 0.4 s
REHEARSAL checked: 5.7 s
REHEARSAL imported: 38.0 s
REHEARSAL opening stock: 26667 lines, worth 165299557.42
REHEARSAL at the backend: 20000 products, 26667 variants, 36667 barcodes
REHEARSAL the same file again
REHEARSAL file read in the browser: 0.4 s
REHEARSAL checked: 2.7 s
REHEARSAL imported: 3.3 s
REHEARSAL wiped: 2.9 s
REHEARSAL after the wipe, again
REHEARSAL file read in the browser: 0.4 s
REHEARSAL checked: 5.7 s
REHEARSAL imported: 49.7 s
  66 passed (3.7m)
== finished
```

**What was looked at by eye.** Screenshots on the V2s: the floor's first sheet, goods coming in with two lines, a line's figures, and the same with the keyboard up (the three fields stay above it). One thing was changed after looking: the cost field showed a bare "10.00" once it was filled; it has a label now. The app was not looked at again after that change.

**What was staged or not done.** Scans came from the computer, not from the V2s's scan engine (hand test 37). "The backend is down" was staged by stopping it. A count was not resumed on a second device, only on the same one after dropping it (hand test 38). Nobody counted a real shelf. All of it passed the first time the script ran.

## Routes added

None. Used for the first time by the app: `PUT /v1/stock-documents/:id`, `GET /v1/stock-documents` (counts on hold), `GET /v1/stock-documents/:id`.

## Mistakes found while building

| What | How it showed | What was done |
| --- | --- | --- |
| Mine: a field that loses its meaning once it is filled (a placeholder is not a label) | A screenshot | A label above it |

## Versions pinned in this chapter

None.

## Alternatives rejected

| Instead of | I considered | Why not |
| --- | --- | --- |
| Sent by the person, with their PIN token | A row of the terminal's queue, sent whenever | The backend takes stock documents from a person it can check now (chapter 8's controller says why); the queue's documents carry `employeeId` and `offline` and are checked another way. That would be a backend change against OFF-02 |
| The draft in `meta` | A table for drafts | One document at a time is what a person on a floor does; a table is for many |
| One draft at a time | Several open documents | Which one a scan belongs to would have to be asked at every scan |
| A count resumed from the backend | Only from the device | "Held and resumed" on a handheld that is handed to the next shift, or broken, means the backend must be able to give it back |
| The backend's cost offered | The terminal's own | A terminal holds prices, not costs: what stock cost is not a cashier's to see |

## Left open

- **Receiving against an order** and the rest of the handheld's work: chapter 34.
- **A handheld that only does floor work**: should it open on the floor tools instead of the till? For the customer.
- **A count started offline** cannot be put on hold until there is a connection; it is kept on the device like any draft.

## The prompt that builds this chapter

For a Claude session with a terminal on the Mac, the repository at tag `ch32`, a Sunmi V2s on USB as the shop's handheld:

```text
Read HANDOFF.md ("For the session that takes over"), CLAUDE.md, the Product Requirements
HH-002, HH-004, HH-008, OFF-02, AC-15; chapter-08 (the four stock documents, a held
stocktake, PUT /stock-documents/:id), chapter-24 (DocumentEditor.tsx: the same form in the
back office), chapter-32 (floor.ts, basket.take, the Check sheet).

Build chapter 33. One commit "ch33: stock documents by scan, on the handheld", tagged, in the
owner's name, not pushed. No backend change: the route takes a handheld's document with the
PIN token of whoever is signed in.

1. src/floordoc.ts: one document being written (in, out, loss, stocktake), kept in meta at
every change, with an id made at start. add(found): a scan adds what the code sells to that
thing's line and moves it to the top; a weighed thing is added with nothing. change, remove,
setReason, discard. problems(): no lines; no reason for out and loss; a quantity of zero
except in a count; goods coming in without a cost; an expiry that is no date. send(hold):
PUT under the draft's id, 15 s; stored removes the draft if it is still the same one (a count
on hold stays, marked); anything else throws and the draft stays. heldCounts(), resume(id),
offerCost(variantId) from the backend.

2. Till.tsx: a button "Floor" for staff.can('STOCK_DOCUMENTS'), with a dot while something is
being written; a sheet that takes the scans (basket.take): the four kinds and the counts on
hold; the document with search by name, a reason for out and loss, the newest eight lines,
Close / Discard (asks) / Hold (a count) / Send (says what is wrong, then asks once); a sheet
for one line with the till's keypad and, for goods coming in, cost, batch and expiry above
the keyboard; what was stored, and for a count the lines that differed. Words in English and
Bangla.

3. Prove it on the device with a script under ~/.positive-dev/, reading every result from the
backend: goods in with cost offered, batch, expiry; out without and with a reason; a loss
with the backend stopped (only what LISTENS on its port), the app closed and started, then
sent; a count on hold, dropped, taken up from the backend, corrected, stored; a cashier
without the button. Work the stock figures out first. Look at each sheet on the handheld,
once with the keyboard up.

Finish as chapter 32 did.
```

## Hand tests waiting for the owner (all chapters so far)

Carried forward from HANDOFF.md as it stood after the hand tests of 2026-12-02 (ten rows were done that day on the D3 and have left the table) and added to. By the owner's word these are done together, in a chapter of their own, the last before the payment gateways; none is waited for before then.

| # | From | Do this | Should happen |
| --- | --- | --- | --- |
| 2 | ch20 | Refund one item; read the printed credit note on 58 mm (80 mm: done 2026-12-02) | Its own number and the invoice's number each on one line, minus amounts, "Paid back in cash" |
| 4 | ch21 | Give a weighed product the item number the shop's label scale prints (as a barcode), set `scale.weight_label_prefix`, scan a real label | A line with the label's weight to the gram |
| 5 | ch21 | Two real terminals: park a sale on one, open Held on the other, take it; then tap it on the first | The second gets the basket; the first says "Already taken at the other terminal" |
| 6 | ch21 | Sell a weighed item, an item not listed and a buyer in one sale; read the receipt on 58 mm (80 mm: done 2026-12-02) | Weight with its unit, the typed name, the buyer's name and BIN |
| 11 | ch22 | Close a shift that had card and transfer payments; read the printed shift report on 58 mm (again, after the fix; 80 mm: done 2026-12-02) | Under "Not in the drawer": each method on a line of its own, under it the number of payments and the amount; "Cash out 0.00" when nothing was taken out; expected cash counts cash only |
| 13 | ch22 | With a real slip from the bank's card terminal: key its approval code and last four digits (AC-22, the POS half) | The sale completes; the slip's figures are on the receipt |
| 14 | ch23 | Sign in to the back office on the Mac; pick the shop; search a product by name and by scanning a barcode into the search box with the gun; switch to Bangla and read a few pages | The product is found both ways; the Bangla reads right (or note what does not) |
| 15 | ch23 | Make a product with a barcode in the back office; on a terminal, wait for the next sync (or sign in again) and scan it. Then change its price in the back office and sell it again | The till sells it at the first price, then at the new one |
| 16 | ch23 | Open the back office on a real phone (same Wi-Fi; start it with `pnpm exec next dev -p 3001 -H 0.0.0.0` and use the Mac's address): the list, a product, categories, the stock list, a stock document | Nothing is cut off; every button can be reached with a thumb |
| 17 | ch23, ch24 | Take the pilot shop's real product list (Excel), with its stock column if it has one, to "Import a list" in a trial shop: match its columns, give the opening day, check, read the rows left out, import, wipe, import again (REL-11, AC-23) | The reasons make sense for that list; after the second import the stock list's value is what it was after the first; note what the list has that the page could not take |
| 18 | ch24 | In the back office write a stock-in of 10 for one product (with the gun in the "Find a product" box). Sell 2 of it at a till. Open the product's line in the stock list | The ledger shows the stock-in and, above it, the sale with the till's time; the level is 8 |
| 19 | ch24 | Count one shelf: Stocktake, add five products by scanning, type what you count, "Keep the count for later"; open it again from the documents, finish, Submit | Held, nothing changes; after Submit each line shows what the books said and the difference, and the stock list shows the counted figures |
| 20 | ch24 | Mark a product "sold out" in the stock list; look at the till after its next sync | The till treats it as sold out (or note what it shows) |
| 21 | ch25 | In the back office give an employee a new PIN (Staff). On a terminal, after its next sync, sign in with the new PIN, then try the old one; the same with the terminal's Wi-Fi off | The new PIN signs in, the old one is refused, with and without a connection |
| 22 | ch25 | In Shop, Settings, change "Cash is rounded to" to 5 taka and "Selling what the books say is not there" to "Refuse". After a terminal's next sync, sell something for cash, and try to sell something with no stock | Cash is rounded to 5 taka; the sale of what is not there is refused |
| 23 | ch25 | In Shop, Payment methods, add "bKash (printed QR)" with its fee and "The cashier must type a reference". Look at the till's payment screen after its next sync; then untick "Offered at the till" and look again | The method is there at its place and asks for a reference; switched off, it is gone |
| 24 | ch25 | Open Staff, Roles (one role opened) and the five tabs of Shop on a real phone, in Bangla; read the words | Nothing wider than the screen; note every word a native reader would change |
| 25 | ch26 | In the back office make a promotion "10% off" one product, starting now. After a terminal's next sync scan that product; then "End it now" in the back office, and after the next sync scan it again | The till takes 10% off and the receipt shows it; after the end it sells at the full price |
| 26 | ch26 | Products, "Change many prices": raise one category by 5%, rounded to the nearest 1 taka; note two of the new prices shown; change them. After a terminal's next sync scan those two products | The till charges exactly the two prices the page showed |
| 27 | ch27 | On a terminal sell a few things, one of them by card, refund one item, close the shift and keep its printed report. In the back office open Reports for today: Overview, Payments, Daily close | Total, the card's total and the cash expected agree with the printed shift report; the daily close says every shift is closed |
| 28 | ch27 | Download the overview and the product list as Excel; open both in Excel or Numbers on the Mac, and one on a phone | Amounts are numbers that can be added up; Bangla names read right; nothing is cut off |
| 29 | ch28 | Open a real sale that has a buyer's name and BIN (one above BDT 25,000) in Sales, "Invoice on A4", and print it on paper from the Mac. Show it to the accountant | One page, nothing cut off, Bangla names readable; note what the accountant says a VAT invoice must also carry |
| 30 | ch28 | Take one day's real statement for bKash or the bank's card terminal (or type one from that day's slips). In Reconcile pick the method and the day and compare | Payments match by their reference; note what the file's columns are called and whether it could be used without editing |
| 31 | ch30 | In Purchasing add a real supplier, write a real order to them (find two products by scanning their barcodes with a gun into the search box), "Save and mark as sent", "On paper", print it on A4 | The scan puts the product on the order; one page with the shop, the supplier, the lines and the total; Bangla product names readable |
| 32 | ch30 | When goods of that order arrive, open the order with the supplier's bill in hand: receive a part at the bill's costs, with a batch and an expiry for one line; later the rest | The order shows what is still to come; Stock shows the new quantities; the product's ledger shows a stock-in named with the order's number; note whether the bill's costs are with or without VAT |
| 33 | ch31 | In the stock list set a minimum for ten products that really sell; on each product's page choose whom it is bought from. After a week of real sales open Purchasing, "To order" | The products at or below their minimum stand under their suppliers; "Sells a day" looks like what the shop knows; type "Order each time" for two, "Make a draft order", read the draft and send it |
| 34 | ch31 | Send real goods back: open the order they came with, "Send some back" on that delivery, type how much, why; "On paper", print it and let the supplier's man sign | Stock falls by what went back; the paper names the supplier, the goods and "Owed by the supplier"; note whether the amount is what the supplier agrees to credit |
| 35 | ch32 | On the handheld sign in, tap "Price check", pull the scanner's trigger on three things from a shelf, one of them on promotion | Each shows its name, price and stock; the promotion shows both prices; nothing appears in the sale; close the sheet, scan again, and it is added |
| 36 | ch32 | With the counter beside it: on the handheld's price check mark a thing sold out; scan it at the counter; then "Back on sale" and scan again | The counter says it is sold out within seconds, and sells it again after |
| 37 | ch33 | On the handheld as floor staff: "Floor", "Receive", pull the trigger on three real things (one of them twice), tap a line and type its cost, a batch and an expiry, "Send" | Each scan adds one; the stock list in the back office shows the new quantities and the batch |
| 38 | ch33 | Count a real shelf: "Floor", "Count", scan twenty things, "Hold"; close the app; next morning (or on a second handheld) take the count up from "Counts on hold", go on, "Send"; sell one of the counted things at the counter in between | The count is where it was left; the differences are posted; the sale made in between is not undone (AC-15) |

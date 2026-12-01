# Chapter 32: The handheld is a handheld, and the price check

Until this chapter the app said the same thing to the backend on every device: "I am the counter `TEST-D3PRO-0001`". It was developed on a Sunmi V2s, a handheld, wearing the counter's name. That was good enough while the app only sold. It is not good enough for the shop floor: the right to write a stock document exists on a handheld and in the back office and not at a counter, and the right to open a cash drawer exists at a counter and nowhere else. So before the handheld can receive, count or write off, it has to be a handheld. This chapter makes it one, and gives every terminal its first floor tool: the price check, which shows what a thing costs now and how much of it there is, sells nothing, and can mark a thing sold out.

Tag `ch32`. No table, no migration, no route: the backend had all of it. The app changes; no native code, so no new APK.

The handheld's work was planned as one chapter. It is three: this one; 33, stock documents by scan (receive, write off, count); 34, receiving against an order, a supplier return by scan, the summary on the handheld's printer and labels. The chapters after it moved up by two.

**How to read this chapter.** A Sunmi on USB, Docker, the backend and Metro running (HANDOFF.md, "Running things").

```bash
git diff --stat ch31 ch32
git show ch32:apps/pos/src/floor.ts
```

Paths are inside `apps/pos/` unless they start with another top folder.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| Floor staff on a handheld: "Sell, price check, receive, count, print labels", set per role (section 3) | 32.1 |
| Price check: scan to see price and stock without adding (POS-035) | 32.2, 32.3 |
| Price and stock check: price, promotion, stock and batches (HH-006) | 32.2, 32.3 |
| Sold out and low-stock notice from the selling screen (HH-012, HH-013; POS-038: marked by hand at the till) | 32.2, 32.3 |
| Mobile selling: a full sale with receipt on the handheld (HH-001), now as a handheld | 32.4 |

Not in this chapter, and why:

- **Stock in the other pilot shop** (the rest of HH-006): there is one shop until the second-shop chapter.
- **Receive, count, write off, supplier return, labels, the stock summary on paper**: chapters 33 and 34.
- **Binding a real terminal by its own serial number.** The development build still borrows a terminal of the seeded shop; which one is now a development step. The release chapter binds real ones.
- **Telling the floor that something has become low.** The check says "Low" when someone looks. A notice that arrives by itself is live push, and has its chapter.

| Step | What it does | The file to understand |
| --- | --- | --- |
| 32.1 | Which terminal this is, and what kind | `src/api.ts` |
| 32.2 | Looking without selling | `src/floor.ts` |
| 32.3 | The sheet | `src/ui/Till.tsx`, `Check` |
| 32.4 | On the device | `~/.positive-dev/ch32/c32.sh` |

---

## 32.1 Which terminal this is, and what kind

**Why.** The backend decides what a person may do from three things: who they are, their role, and the kind of device they stand at. A role holds `POS_SELL` and `HANDHELD_SELL` as two permissions (chapter 2). The kind of device is a column of the terminal's row, set when the terminal is bound to the shop. The app has to say which terminal it is and then believe the backend about its kind.

**The part** (`src/api.ts`):

```ts
// Which terminal this is, and what kind (chapter 32). The backend knows a terminal by its serial
// number and keeps its kind: a counter or a handheld. The kind decides what the people at it may
// do: a role holds POS_... and HANDHELD_... permissions separately (stock documents exist on a
// handheld and not at a counter; a cash drawer the other way round).
// In development the serial is borrowed (config.ts) or set by a step (Dev.tsx: terminal-<serial>).
export const terminalSerial = () => meta('terminalSerial') ?? DEV.terminalSerial;
export const deviceType = () => (meta('deviceType') === 'handheld' ? 'handheld' : 'counter');
export const client = () => (deviceType() === 'handheld' ? 'HANDHELD' : 'POS');
```

What to notice:

- **The kind is the backend's.** `signIn` reads the terminal's row and keeps `deviceType` in `meta`; nothing on the device guesses it from its screen or its printer. Until a first sign-in it is a counter, which may do less with stock, never more.
- `x-device-type` and `x-terminal-serial` in every request come from these two functions, and `staff.ts` asks `client()` for the prefix of a permission. `staff.can('STOCK_DOCUMENTS')` is now true for floor staff on a handheld and false for the same person at a counter.
- Hardware is still only `hardware.ts`. This is identity, not hardware: a handheld that had a drawer would still have nobody allowed to open it.

**Written around it**

| File | What to notice |
| --- | --- |
| `src/api.ts`, `becomeTerminal` | Development only. Refuses while documents wait or a shift is open: a document goes out under the serial the app has when it is sent. Counters are deleted and `signIn` raises them to what the backend has seen of the new terminal (TAX-14), because invoice numbers belong to a terminal |
| `src/staff.ts`, `holds` | `${client()}_${permission}` in place of a constant |
| `src/ui/Dev.tsx` | Steps `terminal-<serial>` and `whoami` |
| `src/ui/Till.tsx` | No "Drawer" button on a handheld: `OPEN_DRAWER` exists only at a counter, so the button could only ever ask for a manager nobody is |
| `apps/backend/scripts/dev.py` | `dev.py handheld`: the development shop's handheld terminal `TEST-V2S-0003`, made once |

**Check** (Sunmi V2s, model `V2sNC_GL`; the lines the app wrote, from `adb logcat`)

```bash
python3 apps/backend/scripts/dev.py handheld
apps/pos/scripts/ui.sh link whoami
apps/pos/scripts/ui.sh link terminal-TEST-V2S-0003
```

```text
{"serial": "TEST-V2S-0003", "code": "T4", "name": "Handheld", "deviceType": "handheld"}
POSITIVE_WHOAMI {"serial":"TEST-D3PRO-0001","type":"counter","code":"T1","person":"Salma (floor)","sell":true,"stockDocuments":false,"drawer":false,"token":true}
POSITIVE_ERROR "a shift is open on this terminal: close it first"
POSITIVE_TERMINAL {"serial":"TEST-V2S-0003","type":"handheld","code":"T4","shop":"DH01"}
POSITIVE_WHOAMI {"serial":"TEST-V2S-0003","type":"handheld","code":"T4","person":"Salma (floor)","sell":true,"stockDocuments":true,"drawer":false,"token":true}
```

## 32.2 Looking without selling

**Why.** A price is the pricing engine's to say, and stock is the backend's. The check must not grow a second opinion on either.

**The file** (`src/floor.ts`):

```ts
import { api, hasEmployeeToken } from './api';
import { byBarcode, byLabel, priceLocally, type Found } from './catalogue';
import { one } from './db';
import type { Scan } from './hardware';
import * as sender from './sender';

// The shop floor: what a thing costs and how much of it there is, without selling it
// (POS-035, HH-006), and marking it sold out by hand (POS-038, HH-012).
//
// Two sources, kept apart on purpose.
//   look()  this terminal's own copy: the price as the till would charge it now, and the stock
//           level as of the last sync. Synchronous, and there with no connection.
//   ask()   the backend, when it answers: the level now, the minimum, the dated batches.
// A screen shows the first at once and the second when it comes; it never mixes them up.

export interface Looked {
  found: Found;
  normal: number; // what one scan of it costs with no promotion, as the shop writes its prices
  now: number; // what the engine makes of it at this moment
  promotion: boolean;
  total: number; // what a customer pays for it, VAT and duty in
  local: { quantity: number; soldOut: boolean } | null; // null: no stock was ever recorded for it
}

// Priced as a basket that holds exactly this, now: a promotion, a pack price and VAT are the
// pricing engine's to decide (packages/pricing), here as at the till.
export function look(found: Found, at = new Date().toISOString()): Looked {
  const pack = found.barcodeId && found.quantity !== 1000 ? { packBarcodeId: found.barcodeId } : {};
  const line = priceLocally({ at, lines: [{ id: 'L1', variantId: found.variantId, quantity: found.quantity, ...pack }] }).lines[0];
  const level = one<{ quantity: number; sold_out: number }>('select quantity, sold_out from stock_levels where variant_id = ?', [found.variantId]);
  return {
    found,
    normal: line ? line.gross : found.packPrice ?? found.price,
    now: line ? line.amount : found.packPrice ?? found.price,
    promotion: Boolean(line?.promotionId),
    total: line ? line.total : found.packPrice ?? found.price,
    local: level ? { quantity: level.quantity, soldOut: Boolean(level.sold_out) } : null,
  };
}

// What a scan names, for the price check: a product's barcode, or a label from the scale (the
// item it names; its weight is not the point here). Anything else names nothing.
export function named(scan: Pick<Scan, 'code'>): Found | null {
  const hit = byBarcode(scan.code);
  if (hit) return hit;
  const label = byLabel(scan.code);
  return label && 'found' in label ? { ...label.found, quantity: 1000 } : null;
}

export interface AtBackend {
  quantity: number; minStock: number | null; soldOut: boolean; low: boolean;
  batches: { batchNo: string | null; expiry: string | null; remaining: number }[];
}
const ASK_MS = 4000; // nobody stands at a shelf longer than this for an answer

export async function ask(variantId: string): Promise<AtBackend> {
  const level = await api<{ quantity: number; minStock: number | null; soldOut: boolean }>(`/stock/${variantId}`, { timeoutMs: ASK_MS });
  const batches = await api<{ batchNo: string | null; expiry: string | null; remaining: number }[]>(`/stock/${variantId}/batches`, { timeoutMs: ASK_MS });
  // "low" is the back office's rule (chapter 24): a minimum is set and the level is at or below it
  return { quantity: level.quantity, minStock: level.minStock, soldOut: level.soldOut, low: level.minStock !== null && level.quantity <= level.minStock, batches: batches.filter((b) => b.remaining > 0) };
}

// Sold out, or back on sale: said to the backend, which tells every terminal. This terminal's
// own copy is not touched here (only sync.ts writes copies): a fetch is started and brings it.
// It needs the backend and a person it knows: with no connection there is nothing to say it to.
export const canMark = () => hasEmployeeToken();
export async function markSoldOut(variantId: string, soldOut: boolean) {
  const level = await api<{ soldOut: boolean }>(`/stock/${variantId}/sold-out`, { method: 'PATCH', body: { soldOut }, timeoutMs: ASK_MS });
  sender.round(true, true).catch(() => {});
  return level.soldOut;
}
```

What to notice:

- **`look` prices a basket that holds exactly this thing**, with `priceLocally`: the same call the till makes at every change. A special price, a pack price, VAT on top: whatever the engine would do at the till it does here. The rule "never price one line alone" is kept: this is a whole basket, of one line.
- **Two figures for stock, and they are not merged.** `look` reads this terminal's copy, at once, with or without a connection. `ask` gets the level now, the minimum and the batches, and gives up after four seconds. On the screenshot taken after the check's sale the copy said 997,507 and the backend 997,506: the sale had gone through and the copy had not been fetched again yet. That is what the two rows are for.
- **`markSoldOut` does not touch the copy.** Copies are written by `sync.ts` and by nothing else. It tells the backend, which tells every terminal, and starts a fetch.
- A label from the scale names its item; the weight on it is not what someone checking a price asked about.

**Written around it**

| File | What to notice |
| --- | --- |
| `src/basket.ts`, `take` | While something has taken the scans, `scan()` hands them over and touches nothing. The second exception to "while a sheet is open, scans are dropped", after the receipt's code of chapter 20; like that one it never changes the basket |

## 32.3 The sheet

**The component** (`src/ui/Till.tsx`):

```tsx
// The price check (POS-035, HH-006): scan a thing or find it by name, and see what it costs now
// and how much of it there is. It sells nothing: while it is open every scan comes here
// (basket.take) and the basket is not touched. What is shown at once is this terminal's own
// copy; what the backend adds (the level now, the minimum, the batches) comes when it answers,
// and when it does not, the sheet says how old its figure is instead of pretending.
function Check({ onClose }: { onClose: () => void }) {
  const { t, name, lang } = useWords();
  const [query, setQuery] = useState('');
  const [seen, setSeen] = useState<floor.Looked | null>(null);
  const [unknown, setUnknown] = useState<string | null>(null);
  const [there, setThere] = useState<floor.AtBackend | 'asking' | 'no answer' | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const asked = useRef(0);
  const show = (found: Found) => {
    Keyboard.dismiss(); setQuery(''); setUnknown(null); setMessage(null);
    setSeen(floor.look(found)); setThere('asking');
    const mine = ++asked.current; // an answer about what was scanned before is not shown under what is on the screen now
    floor.ask(found.variantId).then((a) => { if (asked.current === mine) setThere(a); }).catch(() => { if (asked.current === mine) setThere('no answer'); });
  };
  useEffect(() => {
    basket.take((scan) => { const found = floor.named(scan); if (found) show(found); else { asked.current++; setSeen(null); setThere(null); setQuery(''); setUnknown(scan.code); } });
    return () => basket.take(null);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const results = useMemo(() => (query.trim().length >= 2 ? search(query.trim(), 6) : []), [query]);
  const f = seen?.found;
  const live = there && typeof there === 'object' ? there : null;
  const soldOut = live ? live.soldOut : seen?.local?.soldOut ?? false;
  const mark = () => {
    setBusy(true); setMessage(null);
    floor.markSoldOut(f!.variantId, !soldOut)
      .then((now) => { setBusy(false); setThere((x) => (x && typeof x === 'object' ? { ...x, soldOut: now } : x)); })
      .catch((e) => { setBusy(false); setMessage(e instanceof ApiError && e.error in ERRORS ? errorMessage(e.error as ErrorKey, lang) : t('cNoAnswer')); });
  };
  return (
    <Sheet footer={(
      <View style={s.rowButtons}>
        {f && staff.can('SELL') ? <Button id="check-sold-out" quiet label={t(soldOut ? 'cBackOnSale' : 'cMarkSoldOut')} disabled={busy || !live || !floor.canMark()} onPress={mark} /> : null}
        <Button id="check-close" big grow label={t('done')} onPress={onClose} />
      </View>
    )}>
      <Text style={s.barTitle}>{t('priceCheck')}</Text>
      <TextInput testID="check-search" style={s.search} value={query} onChangeText={setQuery} placeholder={t('cHint')} placeholderTextColor="#8a93a0" autoCorrect={false} autoCapitalize="none" />
      {results.map((r, i) => (
        <Pressable key={r.variantId} testID={`check-result-${i}`} style={s.result} onPress={() => show(r)}>
          <Text style={[s.resultNo, s.grow]} numberOfLines={1}>{name(r.name, r.nameBn)}{r.variantName ? ` · ${r.variantName}` : ''}</Text><Text style={s.linePrice}>{money(r.price)}</Text>
        </Pressable>
      ))}
      {unknown ? <Text style={[s.notice, s.bad]} testID="check-unknown">{t('notFound')}: {unknown}</Text> : null}
      {f && seen ? (
        <>
          <Text style={s.barTitle} testID="check-name">{name(f.name, f.nameBn)}{f.variantName ? ` · ${f.variantName}` : ''}</Text>
          <Text style={s.huge} testID="check-price">৳ {money(seen.total)}</Text>
          <Text style={s.lineSub} testID="check-per">{f.quantity === 1000 ? `/ ${f.unit}` : `/ ${quantity(f.quantity)} ${f.unit}`}</Text>
          {seen.promotion ? <Text style={[s.notice, s.good]} testID="check-promotion">{t('cPromotion')}: {money(seen.normal)} → {money(seen.now)}</Text> : null}
          {f.status !== 'on_sale' ? <Text style={[s.notice, s.bad]} testID="check-off">{t('offSale')}</Text> : null}
          {soldOut ? <Text style={[s.notice, s.bad]} testID="check-sold">{t('cSoldOut')}</Text> : null}
          <Row label={t('cStockHere')} value={seen.local ? `${quantity(seen.local.quantity)} ${f.unit}` : '–'} id="check-local" />
          {there === 'asking' ? <Text style={s.lineSub} testID="check-asking">{t('cAsking')}</Text> : null}
          {there === 'no answer' ? <Text style={s.lineSub} testID="check-offline">{t('cAsOfSync')}</Text> : null}
          {live ? (
            <>
              <Row label={t('cStockNow')} value={`${quantity(live.quantity)} ${f.unit}`} id="check-now" />
              {live.minStock !== null ? <Row label={t('cMinimum')} value={`${quantity(live.minStock)} ${f.unit}`} id="check-min" /> : null}
              {live.low ? <Text style={[s.notice, s.bad]} testID="check-low">{t('cLow')}</Text> : null}
              {live.batches.map((b, i) => <Row key={i} label={`${b.batchNo ?? t('cBatch')}${b.expiry ? ` · ${b.expiry}` : ''}`} value={`${quantity(b.remaining)} ${f.unit}`} id={`check-batch-${i}`} />)}
            </>
          ) : null}
          {message ? <Text style={[s.notice, s.bad]} testID="check-message">{message}</Text> : null}
        </>
      ) : !unknown && !results.length ? <Text style={s.hint} testID="check-empty">{t('cEmpty')}</Text> : null}
    </Sheet>
  );
}}
```

What to notice:

- It holds no rule: what is shown comes from `floor.look` and `floor.ask`, and the one thing it changes goes through `floor.markSoldOut`.
- **An answer about the thing scanned before is not shown under the thing on the screen**: each scan takes a number, and an answer is used only if its number is still the newest.
- With no answer from the backend the sheet says so and says how old its figure is. "Mark sold out" is then disabled: there is nobody to tell.
- The buttons stand in the sheet's `footer`, under the part that scrolls (the rule of chapter 22): a product with six batches is longer than a handheld's screen.

## 32.4 On the device

Sunmi V2s (`V2sNC_GL`, serial `V319225720476`), the debug build, driven by `apps/pos/scripts/ui.sh`; scans are sent from the computer (`posdev://run/scan-<code>`); results read from the backend's database. Prepared first, through the API: a delivery of 12 rice in batch B-32, a minimum for rice equal to its stock, and a special price of 9.00 on lentils that cost 10.37.

```bash
zsh ~/.positive-dev/ch32/c32.sh
```

```text
== prepared
{"rice": "9fd3d0d3-91c5-440c-8e34-862aedadf334", "riceBefore": 997495000, "riceNow": 997507000, "min": 997507000, "stockIn": true}
== a terminal with an open shift does not become another one
POSITIVE_WHOAMI {"serial":"TEST-V2S-0003","type":"handheld","code":"T4","person":null,"sell":false,"stockDocuments":fals
== this device becomes the shop's handheld
POSITIVE_SIGNIN {"name":"Salma (floor)","permissions":3}
POSITIVE_WHOAMI {"serial":"TEST-V2S-0003","type":"handheld","code":"T4","person":"Salma (floor)","sell":true,"stockDocuments":true,"drawer":false,"token":true}
== the till of a handheld
till-check: 1
till-drawer: 0
till-pay: 1
== price check: nothing yet
Scan something to see its price and stock. Nothing is added to the sale.
== rice: a delivery of 12 in batch B-32, a minimum that makes it low
Dhaka Test Shop|Salma (floor)|Price check|Scan it, or type its name|Rice 1 · Small|৳ 10.00|/ pc|Stock, as this terminal last heard|997507 pc|Stock now|997507 pc|Minimum|997507 pc|Low: at or below its minimum|B-32 · 2027-03-31|10 pc|B-32 · 2027-03-31|12 pc|B-32 · 2027-03-31|12 pc|B-32 · 2027-03-31|12 pc|Mark sold out|Done|Connected|বাংলা|Returns|Close shift|Lock|Dev|Search by name or code|Scan an i
== lentils: a special price
check-name: Lentil 2
check-price: ৳ 9.00
check-promotion: On promotion: 10.37 → 9.00
== a code that names nothing
Not in the catalogue: 1234567890123
== a label from the scale names its item
check-name: Onion (loose) · Onion (loose)
check-price: ৳ 85.50
check-per: / kg
== by name
check-name: Onion (loose) · Onion (loose)
check-price: ৳ 85.50
== sold out, said from the floor, and taken back
before: f
button: content-desc="Back on sale"  notice: Marked sold out  backend: t
again -> backend: f  who: Salma (floor) stock.level
== the backend does not answer (staged: it is stopped)
* daemon not running; starting now at tcp:5037
* daemon started successfully
Dhaka Test Shop|Salma (floor)|No connection 0 min|বাংলা|Returns|Close shift|Lock|Dev|Price check|Scan it, or type its name|Rice 1 · Small|৳ 10.00|/ pc|Stock, as this terminal last heard|997507 pc|No connection: this is the figure of the last sync. Batches are not known here.|Mark sold out|Done|Search by name or code
tapped with no connection -> backend: f
== nothing was added to the sale
lines on the till: 0
== a sale on the handheld, as terminal T4
POSITIVE_PAID {"id":"af5ad5d8-f1de-40d5-8cde-75dc678ff055","invoiceNo":"DH01-T4-2627-000002","total":1000,"due":1000,"tendered":10000,"change":9000,"cash":true,"drawer":false,"printed":true,"asked":"stored"}
DH01-T4-2627-000002|T4|handheld|Salma (floor)|1000|f|f
== a cashier on the handheld
POSITIVE_WHOAMI {"serial":"TEST-V2S-0003","type":"handheld","code":"T4","person":"Karim (cashier)","sell":true,"stockDocuments":false,"drawer":false,"token":true}
== finished
```

Reading it:

- Floor staff on the handheld may sell and write stock documents and has no drawer; the cashier on the same device may sell only.
- Rice shows four batches called B-32 because the check ran four times and each run brought a delivery; the 10 in the first is 12 less two sold by the runs before.
- Sold out and back: the backend's `stock_levels.sold_out` goes `f`, `t`, `f`, and the audit trail names the person who typed the PIN on the handheld.
- With the backend stopped the sheet shows the price and the copy's figure, says there is no connection, and a tap on "Mark sold out" changes nothing.
- The sale is `DH01-T4-2627-000002`: terminal T4, a handheld, by the floor staff, not flagged. Invoice numbers of the new terminal began at 1.

The finishing run (the backend and the back office did not change; their tests run all the same):

```text
== typecheck
== lint
apps/web lint: Found 0 warnings and 0 errors.
apps/backend lint: Found 8 warnings and 0 errors.
== documents
      Tests  24 passed (24)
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
REHEARSAL imported: 38.5 s
REHEARSAL opening stock: 26667 lines, worth 165299557.42
REHEARSAL at the backend: 20000 products, 26667 variants, 36667 barcodes
REHEARSAL the same file again
REHEARSAL file read in the browser: 0.4 s
REHEARSAL checked: 2.7 s
REHEARSAL imported: 3.3 s
REHEARSAL wiped: 3.4 s
REHEARSAL after the wipe, again
REHEARSAL file read in the browser: 0.4 s
REHEARSAL checked: 5.7 s
REHEARSAL imported: 50.6 s
  66 passed (3.7m)
== finished
```

**What was looked at by eye.** Screenshots of the sheet with rice (price, the two stock rows, the minimum, "Low", four batches, the buttons under them), with lentils on promotion, with the keyboard up and a name typed (the result and the item stay above the keyboard), and the till with its new button. One thing was changed after looking: the label "Stock, as this terminal last heard" ran into its figure and is now "Stock at last sync". The app was started again afterwards and, once the special price had been ended and fetched, the check showed lentils at 10.37 again; the shorter label itself was not looked at on the screen.

**What was staged or not done.** Scans came from the computer, not from the V2s's own scan engine (hand test 35). "No connection" was staged by stopping the backend. A first try by taking the USB forwarding away did not cut the connection the app already had, and the backend went on answering: the sheet was right, the staging was wrong. No second terminal watched the sold-out mark arrive (hand test 36). The app has no unit tests; what is proven here is proven on the device.

## Routes added

None. Used for the first time by the app: `GET /v1/stock/:variantId`, `GET /v1/stock/:variantId/batches`, `PATCH /v1/stock/:variantId/sold-out`.

## Mistakes found while building

| What | How it showed | What was done |
| --- | --- | --- |
| Mine: the check's script stopped the backend with `lsof -ti tcp:3000 \| xargs kill`, which also names adb (it holds a connection to that port for the forwarding) | "daemon not running; starting now" in the output | Only what listens there is killed (`-sTCP:LISTEN`). The output above is from the run before that correction and shows the line |
| Mine: "no connection" staged by removing the forwarding | The sheet went on showing the backend's figures | See "What was staged" |
| Mine: the check typed "Oil 3" to find oil by name and got "Oil 3279": the shop has 20,000 seeded products | The first run | It types a name only one product has |
| Mine: a product name with a bracket sent through `adb shell input text` | "syntax error: unexpected '('" | No brackets |
| The till still drawn for the terminal the device was before, after the development step changed it | The check found the till where the "open a shift" screen belonged | The script starts the app again after the step. Only that step can cause it |
| HANDOFF.md said the shift on the V2s was closed; it was open | `becomeTerminal` refused, as it should | The script closes it first, as the manager |
| Mine: a label too long for its row | A screenshot | Shorter words |

## Versions pinned in this chapter

None.

## Alternatives rejected

| Instead of | I considered | Why not |
| --- | --- | --- |
| The kind of device from the backend's terminal row | From the hardware (58 mm paper, no second screen) | A V3 can be a counter in a small shop. What a device may do is the shop's decision, made when it is bound |
| The price check as a sheet of the till, on every device | A separate "floor" screen now | One tool does not make a screen. Chapter 33 brings the others and decides where they live |
| Two stock rows | One row, the backend's when it answers | A figure that silently changes its source cannot be trusted at a shelf |
| Marking sold out only with a connection | Storing it as a document for later | Sold out is a message to the other terminals; later is too late, and the next sync would overwrite a local mark anyway |
| Stock documents permitted at a counter too | | The requirements give floor work to the handheld; the permission catalogue of chapter 2 says the same. Not this chapter's to change |

## Left open

- **The V2s is now the development shop's handheld** (terminal T4). The check scripts of chapters 16 to 22 were written against it as counter T1: they still drive the same till, but their invoice numbers now say T4, and the drawer steps have no button.
- **A counter has no stock documents.** A small shop with one device, a counter, receives in the back office.
- From earlier chapters and still open: see HANDOFF.md, "Questions for the customer".

## The prompt that builds this chapter

For a Claude session with a terminal on the Mac, the repository at tag `ch31`, a Sunmi V2s on USB:

```text
Read HANDOFF.md ("For the session that takes over", whole), CLAUDE.md, the Product
Requirements section 3 (roles and devices), POS-035, POS-038, HH-001, HH-006, HH-012;
apps/backend/src/v1/identity/permission/permissions.ts and auth/context.guard.ts;
apps/pos/src/api.ts, staff.ts, basket.ts (scan, hold), catalogue.ts (priceLocally), sync.ts.

Build chapter 32. One commit "ch32: the handheld is a handheld, and the price check", tagged,
in the owner's name, not pushed. No backend change is needed: check that before adding one.

1. api.ts: the terminal's serial from meta (default the development one) and its kind from
the backend's terminal row, kept at sign-in; both headers from them; client() is POS or
HANDHELD. staff.ts builds a permission's code with client(). A development step
terminal-<serial> (refuse while documents wait or a shift is open; delete the counters; sign
in again; sync) and a step whoami. dev.py handheld makes the shop's handheld terminal. No
Drawer button on a handheld.

2. floor.ts: look(found) prices a basket of exactly that thing with priceLocally and reads the
local stock level; named(scan) is a barcode or a scale label's item; ask(variantId) gets
GET /stock/:id and /stock/:id/batches with a four-second limit; markSoldOut tells the backend
and starts a fetch, and never writes the local copy.

3. basket.take(listener): while set, every scan goes to it and the basket is untouched.

4. Till.tsx: a button "Price check" and a sheet: search by name, the thing's name, what a
customer pays, the promotion when one applies, the local stock, then the backend's stock,
minimum, "Low" and batches, or "no connection: the figure of the last sync"; "Mark sold out"
/ "Back on sale" for who may sell, disabled without an answer; buttons in the footer. Words
in English and Bangla.

5. Prove it on the device with a script under ~/.positive-dev/: the device becomes the
handheld; floor staff may write stock documents, a cashier may not; no drawer button; the
check with nothing, with a product (prepared: a batch, a minimum), with a promotion, with an
unknown code, with a scale label, by name; sold out and back, read from the backend with who
did it; the backend stopped (kill only what LISTENS on its port); nothing added to the sale;
a sale as the handheld terminal. Look at the sheet on the handheld, once with the keyboard up.
Put the development data back afterwards.

Finish as chapter 31 did. In HANDOFF.md say that the V2s is the handheld now.
```

## Hand tests waiting for the owner (all chapters so far)

Carried forward from chapter 31 and added to. By the owner's word of 2026-12-01 these are done together, in a chapter of their own, the last before the payment gateways; none is waited for before then. For rows 14 to 34: `docker compose up -d`, `cd apps/backend && pnpm db:migrate && pnpm dev`, and in a second terminal `cd apps/web && pnpm dev`; then http://localhost:3001, `owner@positive.test` / `owner-password`.

| # | From | Do this | Should happen |
| --- | --- | --- | --- |
| 1 | ch20 | Sell something, then scan the code on its printed receipt with the handheld's own scanner or a gun | Returns opens on that sale (after a manager's PIN for a cashier) |
| 2 | ch20 | Refund one item; read the printed credit note on 58 mm and on 80 mm | Its own number and the invoice's number each on one line, minus amounts, "Paid back in cash" |
| 3 | ch20 | Close a shift that had a cash refund; read the printed shift report | A line for cash refunds; expected cash is float + cash sales - cash refunds |
| 4 | ch21 | Give a weighed product the item number the shop's label scale prints (as a barcode), set `scale.weight_label_prefix`, scan a real label | A line with the label's weight to the gram |
| 5 | ch21 | Two real terminals: park a sale on one, open Held on the other, take it; then tap it on the first | The second gets the basket; the first says "Already taken at the other terminal" |
| 6 | ch21 | Sell a weighed item, an item not listed and a buyer in one sale; read the receipt on 58 mm and 80 mm | Weight with its unit, the typed name, the buyer's name and BIN |
| 7 | ch21 | A sale above BDT 25,000 on the counter terminal (AC-07) | Cash asks for name and BIN first; the invoice prints them |
| 8 | ch22 | On the counter terminal with its drawer: pay one sale all by card, then one part card and part cash (AC-06) | The drawer stays shut for the first and opens for the second; the second receipt shows both payments, the card's last four digits and approval code, and the change |
| 9 | ch22 | Add a card part to a sale, then close the app from the recent-apps list and open it again (AC-11) | After the PIN the payment box is back with the card part; finish it; one sale exists |
| 10 | ch22 | Add a card part, press Cancel, give a reason | A manager's PIN for a cashier; the basket is still there; nothing was sold |
| 11 | ch22 | Close a shift that had card and transfer payments; read the printed shift report on 58 mm (again, after the fix) and on 80 mm | Under "Not in the drawer": each method on a line of its own, under it the number of payments and the amount; "Cash out 0.00" when nothing was taken out; expected cash counts cash only |
| 12 | ch22 | Refund a sale that was paid by card, back by card, with a reference; read the credit note | "Paid back", the card method and the reference; no cash line; the drawer stays shut |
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

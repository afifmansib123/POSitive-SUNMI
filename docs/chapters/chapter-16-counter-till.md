# Chapter 16: The counter till

The app gets the screen a cashier uses. A shift is opened with a float; items are scanned or searched for; the basket is changed; cash is taken and change given; the drawer opens, the receipt prints and the customer's screen follows; cash is put in and taken out with a reason; the shift is closed with a blind count and a printed report. Underneath it is nothing new: every action is the code of chapters 11 to 15.

Tag `ch16`. Nothing changed in the backend.

**How to read this chapter.** As before. The checks need a Sunmi counter terminal on USB with printer, second screen, cash drawer and scanner gun, and the backend running. They were run on a Sunmi D3.

```bash
git diff --stat ch15 ch16
git show ch16:apps/pos/src/basket.ts
```

Paths are inside `apps/pos/` unless they start with `packages/`.

**Why this chapter came now.** It is the one chapter that needs the terminal, the drawer and the scanner together, and the owner has them on loan. So the screen was built first, running as the seeded test cashier, and what was planned to come with it but needs no such hardware moved to chapter 17: staff sign-in with PINs, discounts and price changes within limits, asking the backend before payment.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| Scan, search by name in Bangla or English, quantity change, line removal (POS-023, POS-027, section 6.2) | 16.1, 16.4 |
| Cash payment with amount received and change; cash rounded to the shop's smallest unit (section 6.3, LOC-03) | 16.2, 16.4 |
| Receipt automatic at settlement; reprint; a sale never waits for the printer (POS-107, section 7.3) | 16.2 |
| Lines and total mirrored to the second screen (POS-063, CF-001) | 16.2 |
| Shift report at handover (section 7.2) | 16.3 |
| Every screen in Bangla and English, each user picks (LOC-01) | 16.4 |
| Acceptance AC-01: scan items, pay cash, print on 80 mm, drawer opens | 16.5 |

Not in this chapter: staff sign-in and what a cashier may do (chapter 17); discounts, price changes, items not in the catalogue, weighed items; any payment but cash; refunds; the handheld's layout on a handheld.

| Step | What it does | The file to understand |
| --- | --- | --- |
| 16.1 | The basket, outside the screen | `src/basket.ts` |
| 16.2 | What the till does, without a pixel | `src/till.ts` |
| 16.3 | The shift report | `packages/documents/src/receipt.ts` |
| 16.4 | The screen | `src/ui/Till.tsx`, `src/ui/Keypad.tsx` |
| 16.5 | A shift at the counter | (the check) |

---

## 16.1 The basket, outside the screen

**Why.** A scan arrives from the device whether or not a screen is listening, and it must land somewhere. And the same basket is shown in two places at once, to the cashier and to the customer. So the basket is not a piece of a screen's state. It is a small store of its own that screens subscribe to.

**The file to understand:** `src/basket.ts`. It replaces `src/scanning.ts` of chapter 14, which held the same idea in a plain array.

```ts
import type { CartLine, PricingResult } from '@positive/pricing';
import { byBarcode, priceLocally, type Found } from './catalogue';
import { one } from './db';
import type { Scan } from './hardware';

// The basket of the sale being made: the one piece of state the selling screen is built around.
//
// It lives outside React, as a small store with subscribe() and get(), for two reasons. A scan
// arrives from the device whether or not a screen is listening, and must land somewhere. And the
// same basket is shown in two places at once: the cashier's screen and the customer's.
//
// Every change prices the WHOLE basket again with the shared engine on the local catalogue.
// Nothing here knows about the network: there is none on this path (POS-023).
export interface Line { key: string; found: Found; packBarcodeId?: string; quantity: number }
export type Notice =
  | { kind: 'added'; name: string; nameBn?: string | null; code?: string; ms?: number }
  | { kind: 'not_found'; code: string }
  | { kind: 'off_sale'; name: string; nameBn?: string | null };
export interface Basket { lines: Line[]; result: PricingResult | null; notice: Notice | null }

let state: Basket = { lines: [], result: null, notice: null };
const listeners = new Set<() => void>();
let serial = 0;

const setting = <T>(key: string, fallback: T): T => { const r = one<{ value: string }>('select value from settings where key = ?', [key]); return r ? (JSON.parse(r.value) as T) : fallback; };
export const cartLines = (lines = state.lines): Omit<CartLine, 'id'>[] => lines.map((l) => ({ variantId: l.found.variantId, quantity: l.quantity, ...(l.packBarcodeId ? { packBarcodeId: l.packBarcodeId } : {}) }));

function set(lines: Line[], notice: Notice | null) {
  // The result's lines come back in the basket's order, one for one: a basket only ever holds
  // items that were found and on sale, so the engine leaves none out.
  const result = lines.length ? priceLocally({ at: new Date().toISOString(), lines: cartLines(lines).map((l, i) => ({ id: `L${i + 1}`, ...l })) }) : null;
  state = { lines, result, notice };
  listeners.forEach((l) => l());
}

// What a scan or a tap on a search result does: one more of this item.
export function add(found: Found, from?: { code: string; at: number }) {
  if (found.status !== 'on_sale') return set(state.lines, { kind: 'off_sale', name: found.name, nameBn: found.nameBn });
  // A pack barcode with its own price is its own line; otherwise the same item again raises the
  // quantity of its line, when the shop's setting says so.
  const pack = found.packPrice !== null ? found.barcodeId ?? undefined : undefined;
  const same = setting('selling.merge_identical_lines', true) ? state.lines.find((l) => l.found.variantId === found.variantId && l.packBarcodeId === pack) : undefined;
  const lines = same
    ? state.lines.map((l) => (l === same ? { ...l, quantity: l.quantity + found.quantity } : l))
    : [...state.lines, { key: `k${++serial}`, found, packBarcodeId: pack, quantity: found.quantity }];
  set(lines, null);
  // Set the notice after pricing, so `ms` is the time to the priced line (gate G1).
  state = { ...state, notice: { kind: 'added', name: found.name, nameBn: found.nameBn, code: from?.code, ms: from ? Date.now() - from.at : undefined } };
  listeners.forEach((l) => l());
}

// While the cashier is in the middle of something else (taking payment, counting the drawer) a
// scan must not change the basket under their hands: it is dropped, and the gun's beep is all
// that happened. The screen says when it is ready again.
let held = false;
export const hold = (on: boolean) => { held = on; };

// false: the scan was dropped because the till was busy.
export function scan(s: Scan): boolean {
  if (held) return false;
  const hit = byBarcode(s.code);
  if (!hit) set(state.lines, { kind: 'not_found', code: s.code });
  else add(hit, { code: s.code, at: s.at });
  return true;
}

// Quantity in thousandths. Zero or less removes the line.
export function setQuantity(key: string, quantity: number) {
  set(quantity > 0 ? state.lines.map((l) => (l.key === key ? { ...l, quantity } : l)) : state.lines.filter((l) => l.key !== key), null);
}
export const remove = (key: string) => setQuantity(key, 0);
export const clear = () => set([], null);
export const get = () => state;
export const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
```

**What to notice**

- **`subscribe` and `get` are the whole contract with React.** `useSyncExternalStore(basket.subscribe, basket.get)` in the screen re-draws when the basket changes. Because `set` always makes a new object, React can tell a change by comparing two references.
- **Every change prices the whole basket again**, as in chapter 14. The screen never adds anything up; it shows `result`.
- **`hold`.** While the cashier is taking payment or counting the drawer, a scan must not change the basket under their hands. The scan is dropped. The check in 16.5 does exactly that.
- **The basket is in memory only.** Kill the app with three items scanned and they are gone; nothing was sold, so nothing is wrong, but the cashier scans again. Keeping an unfinished basket through a restart is a decision for the selling rules of chapter 17 (a held sale is also a way to park a customer).

**Check**

```bash
adb shell am start -a android.intent.action.VIEW -d "posdev://run/scan-8940110000045"     # a scan made from the computer
```

Steps 16.4 and 16.5 use it throughout.

---

## 16.2 What the till does, without a pixel

**Why.** "Pay" is five things in a fixed order, and the order is what chapters 12 to 15 were about. If that order lived in a button's handler, the next screen (the handheld's) would write it again, slightly differently. So it lives in one file that no screen can get wrong, and the screens only call it.

**The file to understand:** `src/till.ts`.

```ts
import { cashRounding } from '@positive/pricing';
import { formatMoney, formatQuantity, shiftReceipt, type ReceiptOptions } from '@positive/documents';
import { api } from './api';
import * as basket from './basket';
import { meta, one } from './db';
import { clearCustomer, openDrawer, print, printerInfo, showCustomer, type PrintResult } from './hardware';
import { upload } from './outbox';
import { receiptOf, receiptOptions } from './receipt';
import { cashMovement, closeShift, expectedCash, makeCashSale, markPrinted, openShift, type MovementType } from './terminal';

// What the till DOES, without a pixel: the selling screen (src/ui) only calls these and shows
// what they return. Each is the order of things fixed in chapters 12 to 15:
//   a sale        stored and numbered -> drawer -> receipt -> marked printed
//   a movement    recorded -> drawer
//   a shift       float; then a count, a close and a report
// The upload is tried after each and never waited for: no connection changes nothing here.
const options = (): Pick<ReceiptOptions, 'numerals' | 'grouping'> => { const o = receiptOptions(80); return { numerals: o.numerals, grouping: o.grouping }; };
export const money = (poisha: number) => formatMoney(poisha, options());
export const quantity = (thousandths: number) => formatQuantity(thousandths, options());
const send = () => { upload().catch(() => {}); };

export const shiftOpen = () => Boolean(meta('shiftId'));
export const cashier = () => meta('employeeName') ?? '';
export const shopName = () => (JSON.parse(meta('shop') ?? '{}') as { name?: string }).name ?? meta('shopCode') ?? '';

// What the customer must hand over in cash for this total: the total as cash rounding changes it.
export function cashDue(total: number) {
  const unit = JSON.parse(one<{ value: string }>("select value from settings where key = 'payment.cash_rounding_unit'")?.value ?? '100') as number;
  return total + cashRounding(total, unit);
}

// ---------- the customer's screen ----------
export async function mirror(b = basket.get()) {
  if (!b.lines.length || !b.result) return void (await clearCustomer());
  await showCustomer({
    title: 'আপনার কেনাকাটা · Your purchase',
    rows: b.lines.map((l, i) => ({ left: `${quantity(l.quantity)} x ${l.found.nameBn ? `${l.found.nameBn} · ` : ''}${l.found.name}`, right: money(b.result!.lines[i]?.total ?? 0) })),
    totalLabel: 'সর্বমোট · Total', total: `৳ ${money(cashDue(b.result.totals.total))}`,
  });
}

// ---------- a sale ----------
export interface Paid { id: string; invoiceNo: string; total: number; due: number; tendered: number; change: number; drawer: boolean; printed: boolean; why?: string }
export async function payCash(tendered: number): Promise<Paid> {
  if (!basket.get().lines.length) throw new Error('the basket is empty');
  const sale = await makeCashSale(basket.cartLines(), tendered); // stored, numbered: from here on the sale exists
  basket.clear();
  const drawer = await openDrawer(); // at once: the customer is holding out cash
  showCustomer({ title: 'ধন্যবাদ · Thank you', rows: [{ left: 'গৃহীত · Received', right: money(sale.tendered) }], totalLabel: 'ফেরত · Change', total: `৳ ${money(sale.change)}` }).catch(() => {});
  const printed = await printSale(sale.id);
  send();
  return { id: sale.id, invoiceNo: sale.invoiceNo, total: sale.total, due: sale.due, tendered: sale.tendered, change: sale.change, drawer: drawer.ok, printed: printed.ok, why: printed.why };
}

// Print a stored sale. Marked printed only when the printer said the paper is out; printed
// before, it carries the reprint mark.
export async function printSale(id: string): Promise<PrintResult> {
  const already = one<{ printed: number }>('select printed from documents where id = ?', [id])?.printed === 1;
  const r = await print(await receiptOf(id, already));
  if (r.ok) markPrinted(id);
  return r;
}
export const lastSale = () => one<{ id: string; number: string; printed: number }>("select id, number, printed from documents where kind = 'sale' order by seq desc limit 1");

// ---------- the drawer without a sale ----------
export async function moveCash(type: MovementType, amount: number, reason: string) {
  await cashMovement(type, amount, reason); // recorded ...
  const drawer = await openDrawer(); //         ... then opened
  send();
  return drawer;
}

// ---------- the shift ----------
export async function startShift(float: number) { const id = await openShift(float); send(); return id; }

export interface Closed { id: string; counted: number; expected: number | null; difference: number | null; printed: boolean; why?: string }
// The cashier counts the drawer and types the figure WITHOUT being shown what is expected; only
// then is the shift closed and the difference shown and printed.
export async function endShift(counted: number): Promise<Closed> {
  const mine = expectedCash();
  const opened = one<{ made_at: string }>("select made_at from documents where kind = 'shift' and id = ?", [meta('shiftId') ?? '']);
  const id = await closeShift(counted);
  await clearCustomer();
  const paper = (await printerInfo()).paper ?? 80;
  const printed = await print(shiftReceipt({
    shop: JSON.parse(meta('shop') ?? '{}'), terminal: meta('terminalCode') ?? '', cashier: cashier(), openedAt: opened?.made_at ?? null, closedAt: new Date().toISOString(),
    float: mine?.float ?? null, sales: mine?.sales ?? null, cashSales: mine?.cashSales ?? null, cashIn: mine?.cashIn ?? null, cashOut: mine?.cashOut ?? null,
    drawerOpenedByHand: mine?.drawerOpenedByHand ?? null, expected: mine?.expected ?? null, counted,
  }, receiptOptions(paper)));
  send();
  return { id, counted, expected: mine?.expected ?? null, difference: mine ? counted - mine.expected : null, printed: printed.ok, why: printed.why };
}

// What the backend makes of a shift, for comparing with the terminal's own sum (chapter 15).
export const shiftAtBackend = (id: string) => api<{ openingFloat: number; sales: number; cashSales: number; cashIn: number; cashOut: number; expectedCash: number; countedCash: number; difference: number }>(`/shifts/${id}`);
```

**What to notice**

- **`payCash` is the order of things in six lines**: the sale is stored and numbered; the basket is emptied; the drawer opens; the customer sees the change; the receipt prints and is marked printed only if the paper came out; the upload is started and not waited for.
- **Nothing here asks whether there is a connection.** `send()` tries the upload and swallows a failure. The documents are in the queue either way (chapter 12).
- **`cashDue`** is the total as cash rounding changes it: 40.74 is paid as 41.00. The screen shows this figure as what to pay, the customer's screen shows the same, and `makeCashSale` refuses an amount received that is less.
- **`endShift` takes the count first.** The cashier is never shown what the drawer should hold before typing what it does hold.

**Around it**

| File | What |
| --- | --- |
| `src/terminal.ts`, `makeCashSale(lines, tendered?)` | Takes what the customer handed over, refuses less than what is due, and returns the change |
| `src/catalogue.ts`, `Found` | Now also carries the unit's symbol and whether it may be sold in fractions |

---

## 16.3 The shift report

**The part to understand:** `shiftReceipt` in `packages/documents/src/receipt.ts`.

```ts
// ---------- the shift report ----------
// Printed when a shift is closed (section 7.2). A figure the terminal does not have (a shift it
// did not open itself) is null and its line is left out: a wrong figure would be worse than none.
export interface ShiftReceiptData {
  shop: { name?: string; nameBn?: string | null };
  terminal: string;
  cashier?: string | null;
  openedAt: string | null;
  closedAt: string;
  float: number | null;
  sales: number | null;
  cashSales: number | null;
  cashIn: number | null;
  cashOut: number | null;
  drawerOpenedByHand: number | null;
  expected: number | null;
  counted: number;
}

const SHIFT_WORDS = {
  title: ['Shift report', 'শিফট রিপোর্ট'],
  terminal: ['Terminal', 'টার্মিনাল'],
  cashier: ['Cashier', 'ক্যাশিয়ার'],
  opened: ['Opened', 'শুরু'],
  closed: ['Closed', 'শেষ'],
  float: ['Opening float', 'শুরুর নগদ'],
  sales: ['Sales', 'বিক্রয় সংখ্যা'],
  cashSales: ['Cash sales', 'নগদ বিক্রয়'],
  cashIn: ['Cash in', 'নগদ জমা'],
  cashOut: ['Cash out', 'নগদ উত্তোলন'],
  byHand: ['Drawer opened, no sale', 'বিক্রয় ছাড়া ড্রয়ার খোলা'],
  expected: ['Expected in drawer', 'ড্রয়ারে থাকার কথা'],
  counted: ['Counted', 'গণনা'],
  over: ['Over', 'বেশি'],
  short: ['Short', 'কম'],
  exact: ['No difference', 'কোনো পার্থক্য নেই'],
  signature: ['Signature', 'স্বাক্ষর'],
} as const;

export function shiftReceipt(d: ShiftReceiptData, o: ReceiptOptions): Receipt {
  const w = (key: keyof typeof SHIFT_WORDS) => (o.language === 'en' ? SHIFT_WORDS[key][0] : o.language === 'bn' ? SHIFT_WORDS[key][1] : `${SHIFT_WORDS[key][1]} / ${SHIFT_WORDS[key][0]}`);
  const money = (n: number) => formatMoney(n, o);
  const pair = (left: string, right: string, bold = false, size?: Size): Block => ({ t: 'cols', size, cells: [{ text: left, w: 60, bold }, { text: right, w: 40, align: 'right', bold }] });
  const b: Block[] = [];
  const name = o.language === 'en' || !d.shop.nameBn ? d.shop.name : o.language === 'bn' ? d.shop.nameBn : `${d.shop.nameBn}\n${d.shop.name}`;
  if (name) b.push({ t: 'text', text: name, align: 'center', bold: true, size: 'l' });
  b.push({ t: 'text', text: w('title'), align: 'center', bold: true });
  b.push({ t: 'rule' });
  b.push(pair(w('terminal'), d.terminal));
  if (d.cashier) b.push(pair(w('cashier'), d.cashier));
  if (d.openedAt) b.push(pair(w('opened'), formatDhaka(d.openedAt, o)));
  b.push(pair(w('closed'), formatDhaka(d.closedAt, o)));
  b.push({ t: 'rule' });
  if (d.float !== null) b.push(pair(w('float'), money(d.float)));
  if (d.sales !== null) b.push(pair(w('sales'), digits(String(d.sales), o)));
  if (d.cashSales !== null) b.push(pair(w('cashSales'), money(d.cashSales)));
  if (d.cashIn !== null) b.push(pair(w('cashIn'), money(d.cashIn)));
  if (d.cashOut !== null) b.push(pair(w('cashOut'), `-${money(d.cashOut)}`));
  if (d.drawerOpenedByHand !== null) b.push(pair(w('byHand'), digits(String(d.drawerOpenedByHand), o)));
  b.push({ t: 'rule', dashed: true });
  if (d.expected !== null) b.push(pair(w('expected'), money(d.expected), true));
  b.push(pair(w('counted'), money(d.counted), true));
  if (d.expected !== null) {
    const diff = d.counted - d.expected;
    b.push(diff === 0 ? { t: 'text', text: w('exact'), bold: true } : pair(w(diff > 0 ? 'over' : 'short'), money(Math.abs(diff)), true, 'l'));
  }
  b.push({ t: 'rule' });
  b.push({ t: 'feed', lines: 2 });
  b.push({ t: 'text', text: `${w('signature')}: ______________________` });
  return { paper: o.paper, blocks: b };
}
```

**What to notice**

- It returns the same blocks as a sales receipt, so the device prints it with no new code at all.
- **A figure the terminal does not have is left out, never guessed.** A shift adopted after a reinstall has no float on this device; its report shows the count and says nothing of a difference.

**Check**

```bash
pnpm --filter @positive/documents test
```

```
 Test Files  1 passed (1)
      Tests  15 passed (15)
```

Three of the fifteen are new: every figure and "No difference"; short and over with the amount; the adopted shift.

---

## 16.4 The screen

**Why.** With 16.1 and 16.2 in place the screen has one job left: arrange, show and ask.

**The part to understand:** the component `Till` in `src/ui/Till.tsx`.

```tsx
type Modal = null | { kind: 'pay' } | { kind: 'paid'; paid: Paid } | { kind: 'drawer' } | { kind: 'close' } | { kind: 'closed'; closed: Closed } | { kind: 'quantity'; key: string; decimals: 0 | 3; now: number };

export function Till({ onDev }: { onDev: () => void }) {
  const { t, name, lang } = useWords();
  const b = useSyncExternalStore(basket.subscribe, basket.get);
  const { width, height } = useWindowDimensions();
  const wide = width > height;
  const [query, setQuery] = useState('');
  const [modal, setModal] = useState<Modal>(null);
  const [tick, setTick] = useState(0); // raised when something outside React's sight changed (a shift, a print)
  const refresh = () => setTick((n) => n + 1);
  const [error, setError] = useState<string | null>(null);
  const guard = async (work: () => Promise<void>) => { try { setError(null); await work(); } catch (e) { setError((e as Error).message); } refresh(); };

  // The customer sees every change of the basket.
  useEffect(() => { if (!modal || modal.kind === 'pay' || modal.kind === 'quantity') mirror(b).catch(() => {}); }, [b, modal]);

  // No scan lands in the basket while a sheet is open or no shift is.
  useEffect(() => { basket.hold(modal !== null || !shiftOpen()); return () => basket.hold(false); }, [modal, tick]);

  const results = useMemo(() => (query.trim().length >= 2 ? search(query.trim(), 30) : []), [query]);
  const waiting = useMemo(() => unprinted(), [tick, b, modal]);
  const open = useMemo(() => shiftOpen(), [tick, modal]);

  if (!meta('shopCode') || !meta('employeeId')) return <Centered><Text style={s.big}>{t('notSetUp')}</Text><Button id="till-dev" label="Dev" onPress={onDev} /></Centered>;
  if (!open && modal?.kind !== 'closed') return <OpenShift onOpen={(float) => guard(async () => { await startShift(float); })} onDev={onDev} error={error} />;

  const total = b.result?.totals.total ?? 0;
  const due = cashDue(total);
  const pick = (found: Found) => { basket.add(found); setQuery(''); };

  return (
    <View style={s.screen}>
      <View style={s.bar}>
        <Text style={s.barTitle}>{shopName()}</Text>
        <Text style={s.barText}>{cashier()}</Text>
        <View style={s.grow} />
        <Button id="till-lang" small label={lang === 'en' ? 'বাংলা' : 'English'} onPress={() => setLang(lang === 'en' ? 'bn' : 'en')} />
        <Button id="till-drawer" small label={t('drawer')} onPress={() => setModal({ kind: 'drawer' })} />
        <Button id="till-close-shift" small label={t('closeShift')} onPress={() => (b.lines.length ? setError(t('basketNotEmpty')) : setModal({ kind: 'close' }))} />
        <Button id="till-dev" small quiet label="Dev" onPress={onDev} />
      </View>

      <View style={[s.body, !wide && s.column]}>
        <View style={s.left}>
          <TextInput testID="till-search" style={s.search} value={query} onChangeText={setQuery} placeholder={t('search')} placeholderTextColor="#8a93a0" autoCorrect={false} autoCapitalize="none" />
          {query.trim().length >= 2 ? (
            <FlatList data={results} keyExtractor={(r) => r.variantId} keyboardShouldPersistTaps="handled" ListEmptyComponent={<Text style={s.hint}>{t('noResults')}</Text>}
              renderItem={({ item }) => (
                <Pressable testID={`result-${item.variantId}`} style={s.result} onPress={() => pick(item)}>
                  <Text style={s.lineName}>{name(item.name, item.nameBn)}{item.variantName && item.variantName !== item.name ? ` · ${item.variantName}` : ''}</Text>
                  <Text style={s.linePrice}>{money(item.price)}</Text>
                </Pressable>
              )} />
          ) : (
            <FlatList data={b.lines} keyExtractor={(l) => l.key} ListEmptyComponent={<Text style={s.hint}>{t('empty')}</Text>}
              renderItem={({ item, index }) => (
                <View style={s.line} testID={`line-${index}`}>
                  <View style={s.grow}>
                    <Text style={s.lineName}>{name(item.found.name, item.found.nameBn)}</Text>
                    <Text style={s.lineSub}>{money(item.found.packPrice ?? item.found.price)} / {item.packBarcodeId ? quantity(item.found.quantity) + ' ' : ''}{item.found.unit}</Text>
                  </View>
                  <Round id={`line-${index}-minus`} label="−" onPress={() => basket.setQuantity(item.key, item.quantity - 1000)} />
                  <Pressable testID={`line-${index}-qty`} style={s.qty} onPress={() => setModal({ kind: 'quantity', key: item.key, decimals: item.found.allowsDecimal ? 3 : 0, now: item.quantity })}>
                    <Text style={s.qtyText}>{quantity(item.quantity)}</Text>
                  </Pressable>
                  <Round id={`line-${index}-plus`} label="+" onPress={() => basket.setQuantity(item.key, item.quantity + 1000)} />
                  <Text style={s.lineTotal} testID={`line-${index}-total`}>{money(b.result?.lines[index]?.total ?? 0)}</Text>
                  <Round id={`line-${index}-remove`} label="×" quiet onPress={() => basket.remove(item.key)} />
                </View>
              )} />
          )}
        </View>

        <View style={[s.right, !wide && s.rightNarrow]}>
          {error ? <Text style={[s.notice, s.bad]} testID="till-error">{error}</Text> : null}
          {b.notice ? (
            <Text testID="till-notice" style={[s.notice, b.notice.kind === 'added' ? s.good : s.bad]}>
              {b.notice.kind === 'added' ? `${t('added')}: ${name(b.notice.name, b.notice.nameBn)}` : b.notice.kind === 'not_found' ? `${t('notFound')}: ${b.notice.code}` : `${t('offSale')}: ${name(b.notice.name, b.notice.nameBn)}`}
            </Text>
          ) : null}
          <View style={s.grow} />
          <Row label={t('items')} value={String(b.lines.length)} />
          <Row label={b.result?.pricesIncludeVat === false ? t('vatAdded') : t('vat')} value={money(b.result?.totals.vat ?? 0)} />
          <Row label={t('total')} value={money(total)} />
          <View style={s.totalBox}>
            <Text style={s.totalLabel}>{t('toPay')}</Text>
            <Text style={s.total} testID="till-due">৳ {money(due)}</Text>
          </View>
          <Button id="till-pay" big label={t('cash')} disabled={!b.lines.length} onPress={() => setModal({ kind: 'pay' })} />
          <View style={s.rowButtons}>
            <Button id="till-empty" small quiet label={t('emptyBasket')} disabled={!b.lines.length} onPress={() => basket.clear()} />
            <Button id="till-reprint" small quiet label={t('reprint')} disabled={!lastSale()} onPress={() => guard(async () => { const last = lastSale(); if (last) { const r = await printSale(last.id); if (!r.ok) throw new Error(`${t('receiptFailed')}: ${r.why}`); } })} />
          </View>
          {waiting ? <Text style={[s.notice, s.bad]} testID="till-unprinted">{t('unprinted')}: {waiting}</Text> : null}
        </View>
      </View>

      {modal?.kind === 'pay' ? <Pay due={due} onCancel={() => setModal(null)} onPay={(tendered) => guard(async () => { setModal({ kind: 'paid', paid: await payCash(tendered) }); })} /> : null}
      {modal?.kind === 'paid' ? <PaidView paid={modal.paid} onAgain={() => guard(async () => { const r = await printSale(modal.paid.id); setModal({ kind: 'paid', paid: { ...modal.paid, printed: r.ok, why: r.why } }); })} onDone={() => { setModal(null); mirror().catch(() => {}); }} /> : null}
      {modal?.kind === 'drawer' ? <Drawer onCancel={() => setModal(null)} onDo={(type, amount, reason) => guard(async () => { await moveCash(type, amount, reason); setModal(null); })} /> : null}
      {modal?.kind === 'close' ? <CloseShift onCancel={() => setModal(null)} onClose={(counted) => guard(async () => { setModal({ kind: 'closed', closed: await endShift(counted) }); })} /> : null}
      {modal?.kind === 'closed' ? <ClosedView closed={modal.closed} onDone={() => { setModal(null); refresh(); }} /> : null}
      {modal?.kind === 'quantity' ? <Quantity decimals={modal.decimals} now={modal.now} onCancel={() => setModal(null)} onSet={(q) => { basket.setQuantity(modal.key, q); setModal(null); }} /> : null}
    </View>
  );
}
```

and `src/ui/Keypad.tsx`, because of how it holds a number:

```tsx
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

// A keypad for amounts and quantities. The value is TEXT while it is typed ("12.5") and is only
// turned into whole poisha or thousandths by parse(): no floating-point number ever holds it.
export function parse(text: string, decimals: 2 | 3): number {
  const [whole = '', fraction = ''] = text.split('.');
  return Number(whole || '0') * 10 ** decimals + Number(fraction.padEnd(decimals, '0').slice(0, decimals) || '0');
}

export function Keypad({ value, onChange, decimals, id }: { value: string; onChange: (next: string) => void; decimals: 0 | 2 | 3; id: string }) {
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
        <Pressable key={k} testID={`${id}-key-${k === '.' ? 'dot' : k}`} style={({ pressed }) => [styles.key, pressed && styles.pressed]} onPress={() => press(k)}>
          <Text style={styles.keyText}>{k}</Text>
        </Pressable>
      ))}
      {decimals ? (
        <Pressable testID={`${id}-key-back`} style={({ pressed }) => [styles.key, styles.wide, pressed && styles.pressed]} onPress={() => press('⌫')}><Text style={styles.keyText}>⌫</Text></Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  pad: { flexDirection: 'row', flexWrap: 'wrap', width: 312 },
  key: { width: 96, height: 64, margin: 4, borderRadius: 10, backgroundColor: '#eef1f5', alignItems: 'center', justifyContent: 'center' },
  wide: { width: 304, height: 52 },
  pressed: { backgroundColor: '#cfd6e0' },
  keyText: { fontSize: 26, fontWeight: '600', color: '#111' },
});
```

**What to notice**

- **The screen holds no rule.** Find a place in `Till` where money is added or a document is stored: there is none. It calls `basket` and `till`.
- **One `modal` value says what is in front of the cashier**: nothing, payment, the paid result, the drawer sheet, the count, the closed result, a quantity. There cannot be two sheets open, and "is the till busy" is `modal !== null`.
- **An amount is text while it is typed.** "120.5" becomes 12,050 poisha by splitting at the point and padding. No floating-point number holds money, here as everywhere else.
- **Every control has a `testID`.** On Android it becomes the view's resource id, which is what lets the checks below find and press a button from the computer without knowing where it is on the screen.
- **Two languages, picked per terminal** and remembered (`src/ui/words.ts`). Product names follow the language where a Bangla name exists.

**Around it**

| File | What |
| --- | --- |
| `App.tsx` | Chooses between the till and the development screen. The development screen stays mounted underneath: it is what syncs on start, listens to the scanner and takes steps from the computer |
| `src/ui/Dev.tsx` | The development screen of chapters 10 to 15, moved out of `App.tsx` unchanged in what it does, plus `scan-<code>` and `till` as steps |
| `src/ui/words.ts` | Every word the till shows, English and Bangla. The Bangla is mine, to be corrected |
| In `Till.tsx`, below the main component | `Pay`, `PaidView`, `Drawer`, `OpenShift`, `CloseShift`, `ClosedView`, `Quantity`: one small component per sheet |

**Check.** A helper on the computer finds a control by its id and taps it:

```bash
# /tmp/ui.sh, in short
dump() { adb shell uiautomator dump /sdcard/ui.xml >/dev/null; adb shell cat /sdcard/ui.xml | perl -pe 's/>/>\n/g'; }
tap()  { b=$(dump | grep "resource-id=\"$1\"" | grep -oE '\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]' | grep -oE '[0-9]+' | tr '\n' ' '); set -- $(echo $b); adb shell input tap $(( ($1+$3)/2 )) $(( ($2+$4)/2 )); }
text() { dump | grep "resource-id=\"$1\"" | grep -oE ' text="[^"]*"'; }
```

Every line below is what the screen itself said when asked, on the D3:

| What was done | What the screen answered |
| --- | --- |
| Float typed 1000, "Open the shift" | the selling screen |
| Scans of Lentil, Rice, Rice, Oil, and a code not in the catalogue | three lines; `Not in the catalogue: 2000000000015`; to pay `৳ 41.00` (the total is 41.11) |
| `+` on the first line, `×` on the third | first line `20.74`; to pay `৳ 41.00` (40.74 rounded) |
| Typed "sham" in the search field, tapped the first result | `Added: Shampoo 15492`; to pay `৳ 282.00` |
| Quantity of a line set to 7 on the keypad | line `70.00` |
| "Close shift" with items in the basket | `Finish or empty the basket first` |
| Cash, received 50 | change `—`, Confirm off |
| A scan while the payment sheet was open | to pay unchanged; log: `ignored: the till was busy` |
| Received 5000, Confirm | change `৳ 4,718.00`; `Receipt printed`; invoice DH01-T1-2627-003005 |
| "Exact" on a basket of 70.00 | change `৳ 0.00`; `Receipt printed` |
| Drawer, "Open, no sale", Confirm without a reason | nothing: Confirm is off |
| The same with the reason "Checking the drawer" | done |
| Cash in 500, "Change from the bank"; cash out 120.5, "Paid a supplier" | done |
| Language switched | `ড্রয়ার`, `শিফট শেষ`, `নাম বা কোড দিয়ে খুঁজুন`, `ডাল 2`, `সর্বমোট` |
| "Print last receipt again" | printed, no error |
| "Close shift", counted 1700 | `Short ৳ 31.50`; counted `1,700.00`, expected `1,731.50`; a shift report printed |

Expected is 1,000.00 + 282.00 + 70.00 + 500.00 - 120.50 = 1,731.50. And everything had reached the backend by itself, unflagged:

```bash
docker exec positive-sunmi-postgres-1 psql -U positive -d positive_dev -tAc "select opening_float, counted_cash, closed_at is not null from shifts where id='d0c201d3-d0a5-49eb-ace1-16427f4377d3'; select type, amount, reason from shift_cash_movements where shift_id='d0c201d3-d0a5-49eb-ace1-16427f4377d3' order by at; select invoice_no, total, flagged from sales where shift_id='d0c201d3-d0a5-49eb-ace1-16427f4377d3' order by serial"
```

```
100000|170000|t
drawer|0|Checking the drawer
in|50000|Change from the bank
out|12050|Paid a supplier
DH01-T1-2627-003005|28241|f
DH01-T1-2627-003006|7000|f
```

---

## 16.5 A shift at the counter

**Commands.** None from the computer: the owner at the terminal. He opened a shift with a float of 1,000, scanned with the gun, pressed Cash, typed 500 and confirmed.

**Check**

```bash
adb logcat -d -s ReactNativeJS:V | grep POSITIVE_SCAN
docker exec positive-sunmi-postgres-1 psql -U positive -d positive_dev -tAc "select s.invoice_no, s.total, s.flagged, p.tendered, p.change, p.rounding from sales s join sale_payments p on p.sale_id=s.id where s.invoice_no='DH01-T1-2627-003007'"
```

```
POSITIVE_SCAN {"code":"8940110000045","source":"Newland Auto-ID NS021 USB HID Keyboard","found":true,"name":"Lentil 2","lines":1,"total":1037,"typedMs":96,"ms":5}
POSITIVE_SCAN {"code":"2000000000015","source":"Newland Auto-ID NS021 USB HID Keyboard","found":false,"notice":"not_found"}
POSITIVE_SCAN {"code":"2000000000015","source":"Newland Auto-ID NS021 USB HID Keyboard","found":false,"notice":"not_found"}
POSITIVE_SCAN {"code":"2000000000015","source":"Newland Auto-ID NS021 USB HID Keyboard","found":false,"notice":"not_found"}
DH01-T1-2627-003007|1037|f|50000|49000|-37
```

One item at 10.37, paid as 10.00 in cash (rounding -0.37), 500.00 received, 490.00 change. The owner's word on what he saw: all good, it worked properly: the drawer, the receipt, the customer's screen.

The three scans of a code that is not in the catalogue close what chapter 14 left open: from the real gun, an unknown code is a notice and adds nothing.

**What this does and does not show**

| It shows | It does not show |
| --- | --- |
| A cashier can run a shift at a counter from float to count with nothing done at the computer | **AC-01 as written**: ten items. The owner's sale had one. Ten were scanned in chapter 14 and 15 between them, never in one basket |
| The screen's answers are the till's: every figure on it was checked against the documents at the backend | **A print that fails** from this screen. "Receipt NOT printed" with "Print again" is written; no cover was opened |
| A real gun's unknown code is handled | **The portrait layout.** The screen arranges itself for a tall display; no handheld was on the desk |
| | **Speed with a long basket**: forty lines, priced whole at each scan, drawn in a list |
| | A cashier who is someone: the till runs as the seeded cashier until chapter 17 |

---

## Mistakes found while building

| What went wrong | How it showed | Fix |
| --- | --- | --- |
| The buttons under "Cash" were hidden behind the system's task bar | The first screenshot | The till was laid over the development screen with absolute position, and an absolutely placed view ignores its parent's padding, which is where the safe area lives. The two screens are now siblings and the hidden one has `display: 'none'` |
| The clock was drawn over the shop's name | The same screenshot | A till owns its screen: the status bar is hidden |
| "Cash" was a third of the screen high | The same screenshot | A button that may grow sideways in a row grew downwards in a column. Growing is now asked for where it is wanted |
| My helper tapped the middle of the screen whatever it was asked | A float of 22222 | On a Mac, `tr '>' '>\n'` does not put each view on its own line; the whole screen was one line and its first bounds were the screen's. `perl -pe 's/>/>\n/g'` |
| The log said a scan had been added when it had been dropped | The scan sent while the payment sheet was open | The log line read the basket's last notice, which was an older one. `basket.scan` now says whether it took the scan |
| "যোগ হয়েছে: Lentil 2" | The Bangla screenshot | The notice carried only the English name |
| A tap on a quantity found no keypad | Right after typing in the search field | The on-screen keyboard was still up and took the tap. Not a fault of the screen; the helper now closes the keyboard first |

## Versions pinned in this chapter

None.

## Alternatives rejected

| Instead of | I considered | Why not |
| --- | --- | --- |
| The basket as a store outside React | `useState` in the selling screen | A scan can arrive while another screen is showing, and two screens show one basket |
| A store of thirty lines | A state library | One value, three functions |
| `till.ts` between the screen and the documents | Handlers in the screen | The handheld's screen would write the order of a sale a second time |
| Sheets drawn inside the screen | Android dialogs (`Modal`) | A dialog is its own window: it would sit above everything, and the checks from the computer could not see through to what is behind |
| A blind count | Showing the expected figure while counting | A count that can be copied from the screen proves nothing |
| Dropping a scan while a sheet is open | Queueing it for after | The cashier has moved on; an item appearing later, unasked, is worse than a beep that did nothing |
| Building the screen before staff sign-in | The planned order | The hardware was on loan; sign-in needs none of it |
| Driving the screen by `testID` from the computer | A UI test framework | It needed nothing installed, and the same ids will serve one when it comes |

## Left open

- Chapter 17 takes what moved: staff and PINs on the terminal, limits, discounts, asking the backend before payment, each line's name stored with the sale.
- From this chapter's table: ten items in one basket, a failed print from the till, the portrait layout on a handheld, a long basket.
- An unfinished basket does not survive the app being killed.
- The Bangla of the screen (`src/ui/words.ts`) and of the shift report is not a native speaker's.

## The prompt that builds this chapter

For a Claude session with a terminal on the Mac, the repository at tag `ch15`, a Sunmi counter terminal on USB with printer, second screen, drawer and scanner gun, the backend able to run, and the owner at the desk:

```text
Read HANDOFF.md, CLAUDE.md and docs/chapters/chapter-11 to chapter-15. Build chapter 16, "The
counter till", as one commit "ch16: the counter till", tagged ch16, in the owner's name only. Do
not push. No backend change. The till runs as the seeded cashier; staff sign-in is chapter 17.

Scope. (1) src/basket.ts replaces src/scanning.ts: a store outside React (subscribe, get) holding
lines, the priced result and a notice; add(found), scan(scan) returning false when held,
setQuantity, remove, clear, hold(on); the whole basket priced with priceLocally at every change;
identical lines merged by the shop's setting, a priced pack barcode its own line. (2) src/till.ts,
no React: cashDue(total) with cash rounding; payCash(tendered) = makeCashSale -> clear basket ->
openDrawer -> customer screen shows the change -> print, mark printed only on success -> start the
upload without waiting; printSale(id) with the reprint mark; moveCash (record, then open);
startShift; endShift(counted) = close, print a shift report, return expected and difference;
mirror() to the customer's screen. makeCashSale takes the amount received and refuses less than
what is due. (3) shiftReceipt in packages/documents: the same blocks as a receipt; a figure the
terminal lacks is left out, never guessed; tests. (4) src/ui: Till.tsx (bar, search, basket with
+ - x and a quantity keypad, totals, Cash; sheets for payment with quick amounts, paid result
with Print again, drawer with reasons, blind count, closed result), Keypad.tsx (the value is text
until parsed to whole poisha), words.ts (English and Bangla, picked per terminal), Dev.tsx (the
old development screen, still mounted, with scan-<code> as a step). No rule in the screen: it
calls basket and till. A testID on every control. Landscape and portrait from one layout.

Prove on the device by driving the screen from the computer: uiautomator dump, find a control by
its resource id, tap its middle, read texts back. Go through a whole shift: float, scans (send
them with posdev://run/scan-<code>), an unknown code, + and x, search, quantity keypad, close
refused with a basket, too little received, a scan during payment ignored, pay, exact pay, no
sale without and with a reason, cash in, cash out, Bangla, reprint, close with a wrong count.
Check expected cash by hand and the documents in the database. Warn the owner before the drawer
and printer run. Then ask him to do one sale himself with the gun, including a code that is not
in the catalogue, and write down his word on the drawer, the paper and the customer's screen.

Finish: type-check, lint, all tests; docs/chapters/chapter-16-counter-till.md as a tutorial in the
form CLAUDE.md describes, ending with this prompt; HANDOFF.md, CLAUDE.md, README.md updated; stop
the servers you started; tell the owner what to push.
```

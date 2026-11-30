# Chapter 14: The scanner

A barcode is scanned with a real scanner gun and becomes a priced line of a basket; the basket is paid in cash and its receipt prints. It is the first time every part built since chapter 10 runs as one path: scanner, local catalogue, shared engine, the terminal's own sale and number, the printer, the customer's screen.

Tag `ch14`. Nothing changed in the backend.

**How to read this chapter.** As before. The checks need a Sunmi counter terminal on USB with a scanner gun plugged into it, the backend running, and the 20,000 products of chapter 11 in shop DH01. They were run on a Sunmi D3 with a Newland NS021 gun.

```bash
git diff --stat ch13 ch14
git show ch14:apps/pos/android/app/src/main/java/com/positivepos/hardware/ScanInput.kt
```

Paths are inside `apps/pos/`.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| A scan finds its product in the terminal's local catalogue, never at the backend (POS-023) | 14.3 |
| Several barcodes per product; a pack barcode sells its own quantity at its own price (POS-024) | 14.3 |
| Lines and total mirrored to the customer's screen (POS-063) | 14.3 |
| Gate G1: each line appears within 0.5 seconds of its scan (section 12.1), now measured from a real scanner | 14.4 |

Not in this chapter, and why:

- **The cash drawer.** Chapter 15, by the owner's decision: the scanner was on the desk first, and each chapter is one commit.
- **The scanner built into a handheld.** The code that listens for it is written (14.2) but no handheld was on the desk: it is not proven.
- **Weight barcodes from a label scale** (POS-025, POS-030). They need a sample label.
- **A screen.** The basket lives in memory and shows on the customer's display and in the log. The selling screen is chapter 16.

| Step | What it does | The file to understand |
| --- | --- | --- |
| 14.1 | Keys that are a scan | `android/.../hardware/ScanInput.kt` |
| 14.2 | From the device to the app: an event | `src/native/NativeHardware.ts` |
| 14.3 | From a scan to a line | `src/scanning.ts` |
| 14.4 | Scanned, paid, printed | (the check) |

---

## 14.1 Keys that are a scan

**Why.** A scanner gun on USB or Bluetooth is, to Android, a keyboard. It types the barcode very fast and presses Enter. Left alone, those keys go to whatever has the cursor: a search field, a quantity field, or nothing at all. A barcode must become a line of the sale wherever the cursor is, so the keys are caught before the screen sees them.

**Commands.** Find out what the gun is to the device:

```bash
adb shell dumpsys input | grep -B1 -A2 "HID Keyboard"
```

```
    9: Newland Auto-ID NS021 USB HID Keyboard
      Classes: KEYBOARD | ALPHAKEY | LIGHT | EXTERNAL
      Identifier: bus=0x0003, vendor=0x324f, product=0x0041, version=0x0200, bluetoothAddress=<not set>
```

A keyboard, alphabetic, external. That is all Android knows, and all the rule below uses.

**The file to understand:** `android/app/src/main/java/com/positivepos/hardware/ScanInput.kt`.

```kotlin
package com.positivepos.hardware

import android.os.Build
import android.view.InputDevice
import android.view.KeyEvent
import org.json.JSONObject

// A scanner gun on USB or Bluetooth is, to Android, a keyboard. It "types" the barcode very fast
// and presses Enter. Nothing tells the app that the keys came from a scanner, so this object
// decides, and turns such a burst of keys into one scan.
//
// The rule: keys from an EXTERNAL keyboard are taken away from the screen and collected. When
// Enter (or Tab) arrives and the keys before it came without a pause, that is a scan.
// The on-screen keyboard is not external, so typing on the screen is never touched.
object ScanInput {
  @Volatile var listener: ((String) -> Unit)? = null

  private const val PAUSE = 100L // ms. A gun sends its keys a few ms apart; no person types this evenly.
  private const val SHORTEST = 3 // fewer characters than this is not a barcode
  private val text = StringBuilder()
  private var first = 0L
  private var last = 0L

  // Called by MainActivity for every key before anything else sees it. true: the key was ours.
  fun key(event: KeyEvent): Boolean {
    val device = event.device ?: return false
    if (device.isVirtual || (device.sources and InputDevice.SOURCE_KEYBOARD) != InputDevice.SOURCE_KEYBOARD) return false
    if (device.keyboardType != InputDevice.KEYBOARD_TYPE_ALPHABETIC) return false // power, volume and other buttons are "keyboards" too
    if (Build.VERSION.SDK_INT >= 29 && !device.isExternal) return false
    if (event.action != KeyEvent.ACTION_DOWN) return true // the key going up again: ours too, nothing to do

    val now = event.eventTime
    if (text.isNotEmpty() && now - last > PAUSE) text.setLength(0) // a pause: whatever came before was not one scan
    when (event.keyCode) {
      KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER, KeyEvent.KEYCODE_TAB -> {
        if (text.length >= SHORTEST) {
          listener?.invoke(JSONObject().put("code", text.toString()).put("source", device.name)
            .put("keys", text.length).put("typedMs", last - first).put("at", System.currentTimeMillis()).toString())
        }
        text.setLength(0)
      }
      else -> {
        val c = event.unicodeChar // 0 for Shift and the like
        if (c != 0 && !Character.isISOControl(c)) {
          if (text.isEmpty()) first = now
          text.append(c.toChar())
          last = now
        }
      }
    }
    return true
  }
}
```

and the three lines in `MainActivity.kt` that feed it:

```kotlin
  override fun dispatchKeyEvent(event: KeyEvent): Boolean = ScanInput.key(event) || super.dispatchKeyEvent(event)
```

**What to notice**

- **`dispatchKeyEvent` is the first place a key arrives in the app.** Returning true there means nothing else ever sees the key.
- **Three questions decide whether a key is the gun's**: is the device real (not the on-screen keyboard, which is "virtual"), is it an alphabetic keyboard (the power button is a keyboard too), is it external. The touch screen's own keyboard answers no to the first, so typing on the screen is never touched.
- **A pause of more than 100 ms empties the buffer.** The gun's keys come 8 ms apart (measured below). A stray key press, or half a scan from a cable that was pulled, cannot join the next scan.
- **The limit of this rule: a real USB keyboard cannot be used for typing.** Its keys are taken too, and since a person pauses, they are thrown away. A counter with both a gun and a keyboard needs the terminal to be told which device is which. That is a setting of the terminal and belongs to the selling screen's chapter.
- No timestamp of ours is used for the pause: `event.eventTime` is when the system received the key, so a busy app cannot make a scan look slow.

**Check.** Step 14.4.

---

## 14.2 From the device to the app: an event

**Why.** Everything the native module did so far was asked for: print this, show that. A scan is the other direction: the device has something to say when nobody asked. That is an event.

**The part to understand:** one line added to `src/native/NativeHardware.ts`.

```ts
import type { CodegenTypes, TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

// The face of the native module (android/app/src/main/java/com/positivepos/hardware).
// React Native reads THIS file when the app is built and generates the Kotlin class the module
// must fill in, so the two sides cannot disagree about a name or a type.
// Everything complicated crosses as JSON text; src/hardware.ts gives it types again.
export interface Spec extends TurboModule {
  printerInfo(): Promise<string>;
  renderReceipt(receipt: string, widthDots: number): Promise<string>;
  printReceipt(receipt: string, widthDots: number, cut: boolean): Promise<string>;
  customerDisplay(): Promise<string>;
  showCustomer(content: string): Promise<boolean>;
  clearCustomer(): Promise<boolean>;
  // Not a function to call but an event to listen to: one scan, as JSON, whichever scanner read it.
  readonly onScan: CodegenTypes.EventEmitter<string>;
}

export default TurboModuleRegistry.getEnforcing<Spec>('Hardware');
```

**What to notice**

- `readonly onScan: CodegenTypes.EventEmitter<string>` makes the build generate a function `emitOnScan(String)` in the class the Kotlin module extends. Calling it in Kotlin calls every listener in TypeScript. There is no event name written as text on either side that could be misspelt.
- The scan crosses as JSON, like everything else: `{ code, source, at, keys, typedMs }`.

**Around it**

| File | What |
| --- | --- |
| `android/.../hardware/HardwareModule.kt`, `initialize()` | Connects the two sources to the one event. `ScanInput.listener` for guns. A broadcast receiver for the scanner built into a Sunmi handheld, which the system announces as `com.sunmi.scanner.ACTION_DATA_CODE_RECEIVED`. **The second is written from Sunmi's documentation and has not met a device** |
| `src/hardware.ts`, `onScan(listener)` | What the app imports. It parses the JSON; nothing else in the app knows where a scan came from |

**Check.** The app builds, which it would not if the Kotlin did not match the face:

```bash
cd android && ./gradlew assembleDebug -PreactNativeArchitectures=arm64-v8a
```

```
BUILD SUCCESSFUL in 11s
```

---

## 14.3 From a scan to a line

**Why.** This is the heart of the selling screen, without the screen: look the code up, put it in the basket, price the basket. Written now, with nothing to look at but a log line and the customer's display, it can be measured on its own.

**The file to understand:** `src/scanning.ts`.

```ts
import { formatMoney, formatQuantity } from '@positive/documents';
import type { CartLine } from '@positive/pricing';
import { byBarcode, priceLocally, type Found } from './catalogue';
import { one } from './db';
import { clearCustomer, print, showCustomer, type Scan } from './hardware';
import { receiptOf } from './receipt';
import { makeCashSale, markPrinted, openShift } from './terminal';
import { meta } from './db';

// From a scan to a line of the sale. This is the heart of the selling screen that chapter 15
// builds; here it has no screen of its own, only a basket in memory, the customer's display and
// the log. What it proves is the path: scanner -> local lookup -> shared engine -> priced basket,
// with no network anywhere on it (POS-023), and how long that path takes from a real scanner.
type Say = (tag: string, value: unknown) => void;
interface Line { found: Found; packBarcodeId?: string; quantity: number }
const basket: Line[] = [];
const money = (n: number) => formatMoney(n, { numerals: 'western', grouping: 'lakh' });
const setting = <T>(key: string, fallback: T): T => { const r = one<{ value: string }>('select value from settings where key = ?', [key]); return r ? (JSON.parse(r.value) as T) : fallback; };

const cartLines = (): Omit<CartLine, 'id'>[] => basket.map((l) => ({ variantId: l.found.variantId, quantity: l.quantity, ...(l.packBarcodeId ? { packBarcodeId: l.packBarcodeId } : {}) }));
const priced = () => priceLocally({ at: new Date().toISOString(), lines: cartLines().map((l, i) => ({ id: `L${i + 1}`, ...l })) });

async function mirror() {
  if (!basket.length) return void (await clearCustomer());
  const result = priced();
  await showCustomer({
    title: 'আপনার কেনাকাটা · Your purchase',
    rows: basket.map((l, i) => ({ left: `${formatQuantity(l.quantity, { numerals: 'western' })} x ${l.found.nameBn ? `${l.found.nameBn} · ` : ''}${l.found.name}`, right: money(result.lines[i]?.total ?? 0) })),
    totalLabel: 'সর্বমোট · Total', total: `৳ ${money(result.totals.total)}`,
  });
}

export async function scanned(scan: Scan, say: Say) {
  const hit = byBarcode(scan.code);
  if (!hit) return say('SCAN', { code: scan.code, source: scan.source, found: false, typedMs: scan.typedMs, ms: Date.now() - scan.at });
  if (hit.status !== 'on_sale') return say('SCAN', { code: scan.code, source: scan.source, found: true, offSale: true, name: hit.name });
  // A pack barcode with its own price is its own line; otherwise the same item scanned again
  // raises the quantity of its line, when the shop's setting says so.
  const pack = hit.packPrice !== null ? hit.barcodeId ?? undefined : undefined;
  const same = setting('selling.merge_identical_lines', true) ? basket.find((l) => l.found.variantId === hit.variantId && l.packBarcodeId === pack) : undefined;
  if (same) same.quantity += hit.quantity; else basket.push({ found: hit, packBarcodeId: pack, quantity: hit.quantity });
  const result = priced();
  // The line is priced: this is the moment gate G1 measures, from the scanner's last key.
  say('SCAN', { code: scan.code, source: scan.source, found: true, name: hit.name, nameBn: hit.nameBn, lines: basket.length, total: result.totals.total, typedMs: scan.typedMs, ms: Date.now() - scan.at });
  await mirror();
}

export async function clearBasket(say: Say) { basket.length = 0; await clearCustomer(); say('BASKET', 'cleared'); }

// Pay the basket in cash: the sale of chapter 12, the receipt of chapter 13.
export async function payBasket(say: Say) {
  if (!basket.length) return say('PAID', 'the basket is empty: scan something first');
  if (!meta('shiftId')) await openShift(50000);
  const sale = await makeCashSale(cartLines());
  basket.length = 0;
  await clearCustomer();
  const printed = await print(await receiptOf(sale.id));
  if (printed.ok) markPrinted(sale.id);
  say('PAID', { invoiceNo: sale.invoiceNo, total: sale.total, printed: printed.ok, why: printed.why, paperOutMs: printed.doneMs });
}
```

**What to notice**

- **Nothing here is new.** `byBarcode` and `priceLocally` are chapter 11, `makeCashSale` and `markPrinted` chapter 12, `receiptOf`, `print` and `showCustomer` chapter 13. This file is forty lines of joining.
- **The whole basket is priced again at every scan**, not just the new line. A promotion on the whole order, or one that depends on what else is in the basket, changes lines that were scanned earlier. Pricing is fast enough to afford it (see the times below).
- **The same item scanned twice raises the quantity** of its line when the shop's setting `selling.merge_identical_lines` says so. A pack barcode with its own price stays its own line.
- **The time in the log runs from the device's clock at the gun's last key to the priced line.** It is the real figure gate G1 asks for; chapter 11 could only measure a loop.
- An unknown code and an item off sale end in a log line and change nothing.

**Around it**

| File | What |
| --- | --- |
| `App.tsx` | Listens with `onScan` for as long as the screen is up; two more buttons, "Pay basket (cash) + print" and "Empty basket"; the log now scrolls to its newest line |

**Check.** Step 14.4.

---

## 14.4 Scanned, paid, printed

**Commands.** A page of barcodes for the gun to read off the computer's screen. The codes are three of the seeded catalogue; they are valid EAN-13, check digit included, so a scanner accepts them:

```bash
docker exec positive-sunmi-postgres-1 psql -U positive -d positive_dev -tAc "select b.code, p.name, p.name_bn, v.price from barcodes b join variants v on v.id=b.variant_id join products p on p.id=v.product_id where p.shop_id=(select id from shops where code='DH01') and b.pack_price is null order by b.code limit 6"
```

```
8940110000014|Rice 1|চাল 1|1000
8940110000021|Rice 1|চাল 1|1000
8940110000038|Rice 1|চাল 1|1000
8940110000045|Lentil 2|ডাল 2|1037
8940110000052|Oil 3|তেল 3|1074
8940110000069|Oil 3|তেল 3|1074
```

The owner scanned Lentil, Rice, Rice again, Lentil again and Oil with the gun, and pressed "Pay basket (cash) + print".

**Check**

```bash
adb logcat -d -s ReactNativeJS:V | grep -E "POSITIVE_(SCAN|PAID)"
```

```
POSITIVE_SCAN {"code":"8940110000045","source":"Newland Auto-ID NS021 USB HID Keyboard","found":true,"name":"Lentil 2","nameBn":"ডাল 2","lines":1,"total":1037,"typedMs":96,"ms":27}
POSITIVE_SCAN {"code":"8940110000014","source":"Newland Auto-ID NS021 USB HID Keyboard","found":true,"name":"Rice 1","nameBn":"চাল 1","lines":2,"total":2037,"typedMs":96,"ms":11}
POSITIVE_SCAN {"code":"8940110000014","source":"Newland Auto-ID NS021 USB HID Keyboard","found":true,"name":"Rice 1","nameBn":"চাল 1","lines":2,"total":3037,"typedMs":96,"ms":5}
POSITIVE_SCAN {"code":"8940110000045","source":"Newland Auto-ID NS021 USB HID Keyboard","found":true,"name":"Lentil 2","nameBn":"ডাল 2","lines":2,"total":4074,"typedMs":96,"ms":6}
POSITIVE_SCAN {"code":"8940110000052","source":"Newland Auto-ID NS021 USB HID Keyboard","found":true,"name":"Oil 3","nameBn":"তেল 3","lines":3,"total":5148,"typedMs":96,"ms":10}
POSITIVE_PAID {"invoiceNo":"DH01-T1-2627-003003","total":5148,"printed":true,"paperOutMs":1965}
```

| | Limit | Measured (Sunmi D3, Newland NS021) |
| --- | --- | --- |
| The gun types 13 digits | | 96 ms, 8 ms a key |
| From the last key to the priced line, among 36,667 barcodes | 500 ms | 5 to 27 ms (the first scan is the slowest) |
| From "pay" to the paper out | | 2.0 s |

The sale reached the backend unflagged:

```bash
docker exec positive-sunmi-postgres-1 psql -U positive -d positive_dev -tAc "select invoice_no, flagged, total from sales where shop_id=(select id from shops where code='DH01') and serial=3003 and fiscal_year='2627'"
```

```
DH01-T1-2627-003003|f|5148
```

Five scans made three lines: the second Rice and the second Lentil raised a quantity. The receipt the owner photographed reads: Lentil 2 pc 20.74, Rice 2 pc 20.00, Oil 1 pc 10.74; without VAT 44.76, VAT 15% 6.72, total 51.48; cash rounding -0.48, received 100.00, change 49.00. Every figure agrees with the log, and the Bangla on the paper is correct and readable, which is the half of gate G2 that chapter 13 had to leave to a person.

**What this does and does not show**

| It shows | It does not show |
| --- | --- |
| A gun's scan reaches a priced line in a few hundredths of a second: gate G1 holds from a real scanner on this device | **A code that is not in the catalogue**, from the gun. The path is written (a log line, nothing added); nobody scanned one |
| The whole path of a cash sale works on one device with no step done by hand at the computer | **A handheld's built-in scanner**, a Bluetooth gun, a second make of gun |
| Gate G2's legibility on 80 mm, from a photograph of the paper | **Weight barcodes**; a USB keyboard next to the gun |

---

## Mistakes found while building

| What went wrong | How it showed | Fix |
| --- | --- | --- |
| The log on the device did not show new lines | Only by thinking about who would look at the screen: with the buttons of chapter 13 the log had become shorter than its content | The log scrolls to its end whenever it grows |
| A type error on the scroll view's ref | `Property 'scrollToEnd' does not exist` | In this React Native `ScrollView` is a function component: the ref's type is `React.ComponentRef<typeof ScrollView>`, not `ScrollView` |

Nothing went wrong in the scanner itself. That is worth saying because it was not expected: the catch-the-keys rule worked on its first run with a real gun.

## Versions pinned in this chapter

None.

## Alternatives rejected

| Instead of | I considered | Why not |
| --- | --- | --- |
| Catching the gun's keys in the activity | A hidden text field that always has the cursor | The classic way, and fragile: any real field takes the cursor away and scans go into it, or are lost |
| Deciding by the device (external keyboard) | Deciding by typing speed alone | The first key of a scan would already have reached the screen before speed can be judged |
| Deciding by the device | Asking Sunmi's scanner service to take over the gun | It can, by a setting on each device, and then scans arrive as the broadcast of 14.2. But that is a setting somebody must make on every terminal, and it only exists on Sunmi devices |
| An event generated from the face file | An event by name through the old emitter | A name as text on both sides that nothing checks |
| Pricing the whole basket at every scan | Pricing only the new line | Order promotions change earlier lines. Measured: 5 to 27 ms for the whole path |

## Left open

- The limit of 14.1: a USB keyboard cannot be used beside the gun until a terminal can be told which is which.
- The built-in scanner of a handheld, written and unproven.
- The leftovers of chapter 13 that still wait for hardware: 58 mm on paper, a generic ESC/POS printer, a print with the cover open.

## The prompt that builds this chapter

For a Claude session with a terminal on the Mac, the repository at tag `ch13`, a Sunmi counter terminal on USB with a scanner gun plugged in, and the backend able to run:

```text
Read HANDOFF.md, CLAUDE.md and docs/chapters/chapter-13-printing.md. Build chapter 14, "The
scanner", as one commit "ch14: the scanner", tagged ch14, in the owner's name only. Do not push.

Scope. (1) android/.../hardware/ScanInput.kt: an object fed by MainActivity.dispatchKeyEvent.
Keys from a real, alphabetic, external keyboard are consumed and collected; a pause over 100 ms
(by event.eventTime) empties the buffer; Enter or Tab after three or more characters emits one
scan as JSON { code, source, keys, typedMs, at }. Keys of the on-screen keyboard are never
touched. (2) An event in the module's face: readonly onScan: CodegenTypes.EventEmitter<string>;
HardwareModule.initialize() connects ScanInput and a receiver for the broadcast
com.sunmi.scanner.ACTION_DATA_CODE_RECEIVED (extra "data") to emitOnScan; src/hardware.ts exports
onScan(listener). (3) src/scanning.ts: a basket in memory; scanned() looks the code up with
byBarcode, merges an identical line when selling.merge_identical_lines says so (a pack barcode
with its own price stays its own line), prices the WHOLE basket with priceLocally, logs
POSITIVE_SCAN with the milliseconds from scan.at to the priced line, mirrors the basket to the
customer's screen; payBasket() makes the cash sale of chapter 12, prints its receipt of chapter
13, marks it printed only on success; clearBasket(). App.tsx listens with onScan and gets the
steps "pay" and "basket-clear"; the log scrolls to its newest line.

Prove on the device. Run `adb shell dumpsys input` and paste what the gun is. You cannot pull a
trigger: make a page of EAN-13 barcodes of seeded products (valid check digits; add one code that
is not in the catalogue), open it on the Mac, and ask the owner to scan them, scan one twice, and
press pay. Then paste POSITIVE_SCAN and POSITIVE_PAID from the log and compare every figure with
the receipt. Say plainly what was not shown. The cash drawer is chapter 15: do not build it.

Finish: type-check, lint, all tests; docs/chapters/chapter-14-scanner.md as a tutorial in the form
CLAUDE.md describes, ending with this prompt; HANDOFF.md, CLAUDE.md, README.md updated; stop the
servers you started; tell the owner what to push.
```

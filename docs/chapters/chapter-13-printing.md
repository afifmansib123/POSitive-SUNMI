# Chapter 13: Printing and the customer's screen

The app meets the device's hardware for the first time. It prints a receipt, in Bangla and English, on the printer built into a Sunmi terminal, and it shows a cart on the screen that faces the customer. This chapter also takes the first reading of gate G2: a 20-line receipt in both languages, printed as graphics.

Tag `ch13`. Nothing changed in the backend.

**How to read this chapter.** As before. The checks need a Sunmi device with a built-in printer on USB, paper in it, and the backend running. They were run on a Sunmi D3 (Android 14, 80 mm printer, second screen).

```bash
git diff --stat ch12 ch13
git show ch13:apps/pos/android/app/src/main/java/com/positivepos/hardware/ReceiptRenderer.kt
```

Paths are inside `apps/pos/` unless they start with `packages/`.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| Receipt on 80 mm (full layout) and 58 mm (compact layout of the same content) (section 7.1, POS-107) | 13.1 |
| The invoice carries the shop's name, address and BIN; date and time; the number; each line's description, quantity and value; VAT and supplementary duty; the total (TAX-01, TAX-03) | 13.1, 13.5 |
| Receipts in Bangla, English or both, as the shop picks; Western or Bangla numerals; lakh or thousands grouping; Bangladesh time (LOC-01, LOC-04, LOC-05, LOC-06) | 13.1 |
| A sale never waits for the printer; a failed print can be printed again (section 7.3) | 13.4, 13.5 |
| Lines and total mirrored to the second screen (POS-063, CF-001, IOT-012) | 13.6 |
| Gate G2: a 20-line receipt in Bangla and English printed as graphics; printing starts within 2 seconds; legible; the finish time measured (section 12.1) | 13.7 |

Not in this chapter, and why:

- **The cash drawer and the scanner gun.** They are chapter 14, by the owner's decision: the device on the desk had neither attached.
- **A generic ESC/POS printer** (the third printer gate G2 names) and **58 mm paper**. The 58 mm layout is built and tested as data and drawn as a picture; it has not been on paper. Both wait for their hardware.
- **The print queue** of section 7.3 (retry twice, not twice within the hour, jobs from other devices). Chapter 15, with the selling screen that needs it.
- **Templates the shop edits** (logo, footer, fields on and off: POS-205). The back office, chapter 18.

| Step | What it does | The file to understand |
| --- | --- | --- |
| 13.1 | A receipt as data | `packages/documents/src/receipt.ts` |
| 13.2 | A door to the hardware | `src/native/NativeHardware.ts` |
| 13.3 | From data to dots | `android/.../hardware/ReceiptRenderer.kt` |
| 13.4 | The printer | `android/.../hardware/SunmiPrinter.kt` |
| 13.5 | The receipt of a stored sale | `src/receipt.ts` |
| 13.6 | The customer's screen | `android/.../hardware/CustomerScreen.kt` |
| 13.7 | Gate G2, a first reading | `src/g2.ts` |

---

## 13.1 A receipt as data

**Why.** A receipt will come out of an 80 mm printer, a 58 mm printer, a printer that is not Sunmi's, and later a web page. If the function that decides what is on a receipt also spoke to a printer, there would be one such function per printer, and they would drift apart. So that function makes data: a list of blocks that says what is on the paper. Turning blocks into dots is a second, separate job (13.3) that knows nothing about sales.

It lives in `packages/documents`, beside the invoice numbers, because the back office will need the same receipt.

**Commands**

```bash
pnpm --filter @positive/documents add -D vitest@^4.1.2
pnpm -w build:packages
```

**The part to understand:** in `packages/documents/src/receipt.ts`, the types and the function `saleReceipt`.

```ts
export type Align = 'left' | 'center' | 'right';
export type Size = 's' | 'm' | 'l' | 'xl';
export type Block =
  | { t: 'text'; text: string; align?: Align; bold?: boolean; size?: Size }
  | { t: 'cols'; cells: { text: string; w: number; align?: Align; bold?: boolean }[]; size?: Size }
  | { t: 'rule'; dashed?: boolean }
  | { t: 'qr'; value: string; px?: number }
  | { t: 'feed'; lines: number };
export interface Receipt { paper: 58 | 80; blocks: Block[] }

// How many dots wide a printer prints: 8 dots per millimetre on 48 mm or 72 mm of the paper.
```

```ts
export function saleReceipt(d: SaleReceiptData, o: ReceiptOptions): Receipt {
  const wide = o.paper === 80;
  const w = (key: Word) => (o.language === 'en' ? WORDS[key][0] : o.language === 'bn' ? WORDS[key][1] : `${WORDS[key][1]} / ${WORDS[key][0]}`);
  // A name that exists in both languages: the shop's choice, and on "both" each on its own line.
  const named = (en: string, bn?: string | null) => (o.language === 'en' || !bn ? en : o.language === 'bn' ? bn : `${bn}\n${en}`);
  const money = (n: number) => formatMoney(n, o);
  const pair = (left: string, right: string, bold = false, size?: Size, leftShare = 58): Block => ({ t: 'cols', size, cells: [{ text: left, w: leftShare, bold }, { text: right, w: 100 - leftShare, align: 'right', bold }] });
  const b: Block[] = [];

  // Who sold (TAX-01, TAX-03): name, address, BIN.
  b.push({ t: 'text', text: named(d.shop.name, d.shop.nameBn), align: 'center', bold: true, size: 'l' });
  if (d.shop.address) b.push({ t: 'text', text: d.shop.address, align: 'center', size: 's' });
  if (d.shop.phone) b.push({ t: 'text', text: digits(d.shop.phone, o), align: 'center', size: 's' });
  if (d.shop.bin) b.push({ t: 'text', text: `${w('bin')}: ${digits(d.shop.bin, o)}`, align: 'center' });
  b.push({ t: 'text', text: w('title'), align: 'center', bold: true });
  if (d.reprint) b.push({ t: 'text', text: w('reprint'), align: 'center', bold: true });
  b.push({ t: 'rule' });

  // The invoice number is never put into Bangla numerals: it is a code, matched character by
  // character with the VAT report (TAX-05).
  b.push(pair(w('invoice'), d.invoiceNo, true, undefined, 36)); // the number gets the room: it must not break in two
  b.push(pair(w('date'), formatDhaka(d.at, o), false, undefined, 36));
  if (d.cashier) b.push(pair(w('cashier'), d.cashier, false, undefined, 36));
  if (d.buyer) b.push(pair(w('buyer'), d.buyer.bin ? `${d.buyer.name}\n${w('bin')}: ${d.buyer.bin}` : d.buyer.name, false, undefined, 36));
  b.push({ t: 'rule' });

  // The lines (TAX-03): description, quantity, value.
  if (wide) b.push({ t: 'cols', size: 's', cells: [{ text: w('item'), w: 44, bold: true }, { text: w('qty'), w: 16, align: 'right', bold: true }, { text: w('price'), w: 18, align: 'right', bold: true }, { text: w('amount'), w: 22, align: 'right', bold: true }] });
  else b.push({ t: 'cols', size: 's', cells: [{ text: `${w('item')}`, w: 60, bold: true }, { text: w('amount'), w: 40, align: 'right', bold: true }] });
  b.push({ t: 'rule', dashed: true });
  for (const l of d.lines) {
    const qty = `${formatQuantity(l.quantity, o)}${l.unit ? ' ' + l.unit : ''}`;
    const each = l.per === 1000 ? money(l.price) : `${money(l.price)}/${formatQuantity(l.per, o)}`;
    const name = named(l.name, l.nameBn);
    if (wide) {
      b.push({ t: 'cols', cells: [{ text: name, w: 44 }, { text: qty, w: 16, align: 'right' }, { text: each, w: 18, align: 'right' }, { text: money(l.gross), w: 22, align: 'right' }] });
    } else {
      // 58 mm: the name on its own line, quantity x price and the amount under it.
      b.push({ t: 'text', text: name });
      b.push({ t: 'cols', cells: [{ text: `  ${qty} x ${each}`, w: 60 }, { text: money(l.gross), w: 40, align: 'right' }] });
    }
    if (l.discount) b.push(pair(`  ${w('discount')}`, `-${money(l.discount)}`, false, 's'));
  }
  b.push({ t: 'rule' });

  // The totals (TAX-03): VAT and supplementary duty as amounts, and the total including VAT.
  if (d.totals.discount) { b.push(pair(w('subtotal'), money(d.totals.gross))); b.push(pair(w('discount'), `-${money(d.totals.discount)}`)); }
  b.push(pair(w('base'), money(d.totals.base)));
  if (d.totals.sd) b.push(pair(w('sd'), money(d.totals.sd)));
  for (const v of d.byVat) b.push(pair(v.exempt ? w('exempt') : `${w('vat')} ${formatRate(v.rate, o)}`, v.exempt ? money(v.base) : money(v.vat)));
  b.push({ t: 'rule', dashed: true });
  b.push(pair(w('total'), money(d.totals.total), true, 'l'));
  if (d.pricesIncludeVat) b.push({ t: 'text', text: w('included'), size: 's' });
  b.push({ t: 'rule' });

  // How it was paid. Cash rounding belongs to the cash payment, not to the invoice (chapter 6).
  for (const p of d.payments) {
    b.push(pair(named(p.name, p.nameBn).replace('\n', ' / '), money(p.amount)));
    if (p.rounding) b.push(pair(`  ${w('rounding')}`, `${p.rounding > 0 ? '+' : '-'}${money(Math.abs(p.rounding))}`, false, 's'));
    if (p.tendered !== undefined && p.tendered !== p.amount + (p.rounding ?? 0)) { b.push(pair(`  ${w('received')}`, money(p.tendered))); b.push(pair(`  ${w('change')}`, money(p.change ?? 0))); }
  }

  if (d.qr) { b.push({ t: 'feed', lines: 1 }); b.push({ t: 'qr', value: d.qr, px: wide ? 180 : 150 }); }
  b.push({ t: 'text', text: d.footer ?? w('thanks'), align: 'center' });
  return { paper: o.paper, blocks: b };
}
```

**What to notice**

- **Five kinds of block are enough**: text, columns, a rule, a QR code, a feed. `cols` is the one that does the work: each cell has a share of the width and wraps inside it, so a long product name takes more lines and never pushes the amount off the paper.
- **One function, two papers.** The only place the paper width changes anything is the item line: four columns on 80 mm, the name on its own line on 58 mm. Everything else is the same code, so the two receipts cannot come to hold different content.
- **The invoice number is never put into Bangla numerals.** It is a code that is matched character by character against the VAT report. Amounts, quantities and dates follow the shop's setting.
- **No arithmetic.** Every amount is handed in. The function formats; it never adds, so a receipt cannot disagree with the sale it was made from.
- Money is formatted from whole poisha with integer division. No floating-point number ever holds an amount.

**Around it**

| In the same file | What |
| --- | --- |
| `formatMoney`, `formatQuantity`, `formatRate`, `formatDhaka` | Poisha, thousandths, basis points and a moment in time, written for paper. `formatDhaka` adds six hours and reads the UTC fields, as `fiscalYearOf` does: the device's own time zone is never asked |
| `WORDS` | Every word printed, in English and Bangla. The Bangla is mine and must be read by the owner before a shop sees it |
| `PAPER_DOTS` | 576 dots for 80 mm, 384 for 58 mm: eight dots to the millimetre over the printable width |

**Check**

```bash
pnpm --filter @positive/documents test
```

```
 ✓ test/receipt.spec.ts (12 tests) 5ms

 Test Files  1 passed (1)
      Tests  12 passed (12)
```

The twelve tests cover the grouping (12,34,567.89 and 1,234,567.89), Bangla numerals, the fiscal year turning at midnight in Dhaka, each language, both papers, the discount line, the reprint mark and the invoice number staying in Western digits. The package had no tests of its own until now; the number helpers moved in chapter 12 are covered here too.

---

## 13.2 A door to the hardware

**Why.** A printer service, a second screen: these are reached from Kotlin, not from TypeScript. React Native's way across is a native module. Ours is written inside the app (it is not a library), and it is the only place in the app that knows what device it runs on.

**Commands**

```bash
mkdir -p src/native android/app/src/main/java/com/positivepos/hardware
# after writing the files below, and adding "codegenConfig" to package.json:
cd android && rm -rf app/.cxx app/build/intermediates/cxx        # see "Mistakes found"
./gradlew assembleDebug -PreactNativeArchitectures=arm64-v8a
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

**The file to understand:** `src/native/NativeHardware.ts`.

```ts
import type { TurboModule } from 'react-native';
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
}

export default TurboModuleRegistry.getEnforcing<Spec>('Hardware');
```

and what points React Native at it, in `package.json`:

```json
  "codegenConfig": {
    "name": "PosHardwareSpec",
    "type": "modules",
    "jsSrcsDir": "src/native",
    "android": { "javaPackageName": "com.positivepos.hardware" }
  }
```

**What to notice**

- **This file is read twice.** By the app, as ordinary TypeScript. And by the build: React Native generates from it an abstract class, `NativeHardwareSpec`, which the Kotlin module must extend. Rename a function here and the Kotlin no longer compiles. The two sides cannot drift.
- **Everything crosses as text.** Six functions that take and return strings, numbers and booleans. The generator supports richer types; plain JSON keeps the face small and the Kotlin readable, and `src/hardware.ts` gives everything its types back.
- `getEnforcing` throws when the module is missing, on purpose: an app whose printer door is missing should not start quietly.

**Around it**

| File | What |
| --- | --- |
| `android/.../hardware/HardwareModule.kt` | The Kotlin side: fills in the six functions, does the drawing off the screen's thread, answers with JSON |
| `android/.../hardware/HardwarePackage.kt` | Tells React Native that a module called `Hardware` exists and how to make it |
| `android/.../MainApplication.kt` | `add(HardwarePackage())`: a module inside the app is not found by itself |
| `src/hardware.ts` | What the rest of the app imports: `printerInfo`, `print`, `preview`, `customerDisplay`, `showCustomer`, `clearCustomer`. It turns the printer's state numbers into words, and a failed print into an answer instead of an error |
| `android/app/src/main/AndroidManifest.xml` | `<queries>` for `woyou.aidlservice.jiuiv5`. Since Android 11 an app cannot see, and so cannot connect to, another app's service unless it names it here |
| `android/app/src/debug/` | For development builds only: the app is labelled "Dev build", and a step of the development screen can be started from the computer (`posdev://run/<step>`) |

**Check.** The app starts, and asks the device what it has:

```bash
adb logcat -d -s ReactNativeJS:V | grep -E "POSITIVE_(PRINTER|CUSTOMER_DISPLAY)"
```

```
POSITIVE_PRINTER {"present":true,"state":"ready","paper":80,"model":"D3 MINI 80","version":"1.04","service":"6.9.5","density":100,"code":1}
POSITIVE_CUSTOMER_DISPLAY {"present":true,"width":1280,"height":800,"name":"HDMI Screen"}
```

(The model line is what the printer says of itself.) Everything from chapters 10 to 12 also ran on this second device, untouched: golden cases 12 of 12 in 41 ms, first sync of 83,359 rows in 16 s, 200 scans at a median of 5 ms.

---

## 13.3 From data to dots

**Why.** Bangla cannot be sent to a thermal printer as text. In "ক্ষ" three codes are drawn as one shape; in "কি" the vowel sign is drawn before the consonant it follows. A printer's text mode prints one shape per code, in order, and gets both wrong. Android's own text layout gets them right, because it is what draws Bangla on the screen. So the receipt is laid out on the device as a picture exactly as wide as the paper has dots, and the picture is printed. Gate G2 says "printed as graphics" for this reason.

**Commands.** One line in `android/app/build.gradle`, for the QR code:

```gradle
    implementation("com.google.zxing:core:3.5.4")
```

**The file to understand:** `android/app/src/main/java/com/positivepos/hardware/ReceiptRenderer.kt`.

```kotlin
package com.positivepos.hardware

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Typeface
import android.os.Build
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import org.json.JSONObject

// Turns a receipt (the data made by saleReceipt() in packages/documents) into one picture as
// wide as the paper has dots: 576 for 80 mm, 384 for 58 mm.
//
// Why a picture and not text: Bangla is a complex script. "ক্ষ" is three codes drawn as one shape,
// and the vowel sign of "কি" is drawn BEFORE its consonant. A thermal printer's own text mode
// prints one shape per code, in order, and gets both wrong. Android's text layout gets them right
// (it is what draws Bangla on the screen), so the receipt is laid out here and printed as dots.
// It also means the same receipt comes out the same on every printer that can print a picture.
object ReceiptRenderer {
  private val SIZES = mapOf("s" to 20f, "m" to 24f, "l" to 30f, "xl" to 42f)
  private const val GAP = 10 // dots between two columns

  private interface Piece { val height: Int; fun draw(c: Canvas, top: Float) }

  private fun text(s: String, width: Int, size: String?, bold: Boolean, align: String?): StaticLayout {
    val paint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.BLACK
      textSize = SIZES[size] ?: SIZES.getValue("m")
      typeface = if (bold) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
    }
    val a = when (align) { "center" -> Layout.Alignment.ALIGN_CENTER; "right" -> Layout.Alignment.ALIGN_OPPOSITE; else -> Layout.Alignment.ALIGN_NORMAL }
    val b = StaticLayout.Builder.obtain(s, 0, s.length, paint, maxOf(width, 1)).setAlignment(a).setIncludePad(true).setLineSpacing(0f, 1.05f)
    // A line that holds Bangla is taller than a line of Latin letters. Without this the signs
    // above and below a Bangla letter are cut by the next line.
    if (Build.VERSION.SDK_INT >= 28) b.setUseLineSpacingFromFallbacks(true)
    return b.build()
  }

  fun render(receipt: JSONObject, width: Int): Bitmap {
    val blocks = receipt.getJSONArray("blocks")
    val pieces = ArrayList<Piece>()
    for (i in 0 until blocks.length()) {
      val b = blocks.getJSONObject(i)
      when (b.getString("t")) {
        "text" -> {
          val l = text(b.getString("text"), width, b.optString("size", "m"), b.optBoolean("bold"), b.optString("align", "left"))
          pieces += object : Piece { override val height = l.height; override fun draw(c: Canvas, top: Float) { c.save(); c.translate(0f, top); l.draw(c); c.restore() } }
        }
        "cols" -> {
          // Cells share the width by their weights. Each cell wraps inside its own column, so a
          // long product name takes more lines and never pushes the amount off the paper.
          val cells = b.getJSONArray("cells")
          val total = (0 until cells.length()).sumOf { cells.getJSONObject(it).getDouble("w") }
          val usable = width - GAP * (cells.length() - 1)
          var x = 0f
          val laid = ArrayList<Pair<Float, StaticLayout>>()
          for (j in 0 until cells.length()) {
            val cell = cells.getJSONObject(j)
            val w = (usable * cell.getDouble("w") / total).toInt()
            laid += x to text(cell.getString("text"), w, b.optString("size", "m"), cell.optBoolean("bold"), cell.optString("align", "left"))
            x += w + GAP
          }
          pieces += object : Piece {
            override val height = laid.maxOf { it.second.height }
            override fun draw(c: Canvas, top: Float) { for ((left, l) in laid) { c.save(); c.translate(left, top); l.draw(c); c.restore() } }
          }
        }
        "rule" -> {
          val p = Paint().apply { color = Color.BLACK; strokeWidth = 2f; style = Paint.Style.STROKE; if (b.optBoolean("dashed")) pathEffect = DashPathEffect(floatArrayOf(8f, 6f), 0f) }
          pieces += object : Piece { override val height = 14; override fun draw(c: Canvas, top: Float) { c.drawLine(0f, top + 7f, width.toFloat(), top + 7f, p) } }
        }
        "qr" -> {
          val m = QRCodeWriter().encode(b.getString("value"), BarcodeFormat.QR_CODE, 0, 0, mapOf(EncodeHintType.MARGIN to 0))
          val dot = maxOf(1, b.optInt("px", 200) / m.width) // whole dots per module: a QR code must not be blurred
          val side = m.width * dot
          val p = Paint().apply { color = Color.BLACK }
          pieces += object : Piece {
            override val height = side + 16
            override fun draw(c: Canvas, top: Float) {
              val left = (width - side) / 2f
              for (y in 0 until m.height) for (x in 0 until m.width) if (m.get(x, y)) c.drawRect(left + x * dot, top + 8 + y * dot, left + (x + 1) * dot, top + 8 + (y + 1) * dot, p)
            }
          }
        }
        "feed" -> { val h = b.optInt("lines", 1) * 24; pieces += object : Piece { override val height = h; override fun draw(c: Canvas, top: Float) {} } }
      }
    }
    val bitmap = Bitmap.createBitmap(width, maxOf(1, pieces.sumOf { it.height }), Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)
    canvas.drawColor(Color.WHITE)
    var y = 0f
    for (p in pieces) { p.draw(canvas, y); y += p.height }
    return bitmap
  }
}
```

**What to notice**

- **Two passes.** First every block is laid out and its height is known; only then is the picture made, exactly that tall, and everything drawn into it.
- `StaticLayout` is Android's paragraph layout: it shapes the text (conjuncts, vowel signs), picks a Bangla font where the main font has no Bangla, and wraps at the width given. `setUseLineSpacingFromFallbacks` makes a line that holds Bangla as tall as Bangla needs; without it the signs above and below are cut.
- **The QR code is drawn in whole dots per module.** A code scaled by a fraction has blurred edges and scans badly.
- Nothing here knows about sales, money or Sunmi. It draws blocks.

**Check.** The picture can be made without printing and fetched from the device:

```bash
adb shell am start -a android.intent.action.VIEW -d "posdev://run/draw-test"
adb exec-out run-as com.positivepos cat cache/receipt-preview.png > receipt-80.png
adb shell am start -a android.intent.action.VIEW -d "posdev://run/draw-test-58"
adb exec-out run-as com.positivepos cat cache/receipt-preview.png > receipt-58.png
adb logcat -d -s ReactNativeJS:V | grep POSITIVE_G2_DRAWN
```

```
POSITIVE_G2_DRAWN {"paper":80,"language":"both","path":"/data/user/0/com.positivepos/cache/receipt-preview.png","width":576,"height":2329,"renderMs":165}
POSITIVE_G2_DRAWN {"paper":58,"language":"both","path":"/data/user/0/com.positivepos/cache/receipt-preview.png","width":384,"height":3000,"renderMs":86}
```

Open the two pictures. In them "পরীক্ষামূলক" has its conjunct, "মিনিকেট" and "বিস্কুট" their vowel signs in the right place, "শ্যাম্পু" its ya-phala. I looked at both; a reader of Bangla (the owner) must look at the paper.

---

## 13.4 The printer

**Why.** The printer inside a Sunmi device is not driven by the app. A system service on the device owns it, and an app asks that service to print. The service is the same, under the same name, on the handhelds and on the counter terminals, which is why one class covers both.

**Commands.** One line in `android/app/build.gradle`:

```gradle
    implementation("com.sunmi:printerlibrary:1.0.24")
```

**The file to understand:** `android/app/src/main/java/com/positivepos/hardware/SunmiPrinter.kt`.

```kotlin
package com.positivepos.hardware

import android.content.Context
import android.graphics.Bitmap
import android.os.Handler
import android.os.Looper
import com.sunmi.peripheral.printer.InnerPrinterCallback
import com.sunmi.peripheral.printer.InnerPrinterManager
import com.sunmi.peripheral.printer.InnerResultCallback
import com.sunmi.peripheral.printer.SunmiPrinterService
import java.util.concurrent.atomic.AtomicBoolean

// The printer built into a Sunmi device. It is not driven directly: a system service on the
// device owns it, and an app asks that service to print. The same service, under the same
// name, is on the handhelds (58 mm) and the counter terminals (80 mm).
class SunmiPrinter(private val context: Context) {
  @Volatile private var service: SunmiPrinterService? = null
  private val main = Handler(Looper.getMainLooper())
  private val waiting = ArrayList<(SunmiPrinterService?) -> Unit>()
  private var binding = false

  private val connection = object : InnerPrinterCallback() {
    override fun onConnected(s: SunmiPrinterService) { service = s; answer(s) }
    override fun onDisconnected() { service = null; binding = false }
  }

  private fun answer(s: SunmiPrinterService?) {
    val all = synchronized(waiting) { ArrayList(waiting).also { waiting.clear() } }
    all.forEach { it(s) }
  }

  // Hands over the service, connecting first when needed. null: this device has none.
  fun connect(then: (SunmiPrinterService?) -> Unit) {
    service?.let { then(it); return }
    synchronized(waiting) { waiting += then }
    if (binding) return
    binding = true
    val asked = try { InnerPrinterManager.getInstance().bindService(context, connection) } catch (e: Exception) { false }
    if (!asked) { binding = false; answer(null); return }
    main.postDelayed({ if (service == null) { binding = false; answer(null) } }, 3000)
  }

  // Prints one picture and reports when the PAPER is out, not when the job was accepted.
  // The printer's "buffer" mode is what makes that possible: everything between enter and exit
  // is one job, and the callback of exit is called once that job has been printed, or has failed.
  fun print(s: SunmiPrinterService, picture: Bitmap, cut: Boolean, done: (ok: Boolean, code: Int, message: String) -> Unit) {
    val once = AtomicBoolean(false)
    val finish = { ok: Boolean, code: Int, message: String -> if (once.compareAndSet(false, true)) done(ok, code, message) }
    try {
      s.enterPrinterBuffer(true)
      s.printBitmap(picture, null)
      s.lineWrap(3, null)
      if (cut) s.cutPaper(null) // a printer with no cutter ignores it
      s.exitPrinterBufferWithCallback(true, object : InnerResultCallback() {
        override fun onRunResult(isSuccess: Boolean) {}
        override fun onReturnString(result: String?) {}
        override fun onRaiseException(code: Int, msg: String?) { finish(false, code, msg ?: "printer error") }
        override fun onPrintResult(code: Int, msg: String?) { finish(code == 0, code, msg ?: "") }
      })
      main.postDelayed({ finish(false, -1, "the printer did not answer in 30 seconds") }, 30000)
    } catch (e: Exception) {
      finish(false, -2, e.message ?: e.javaClass.simpleName)
    }
  }
}
```

**What to notice**

- **The answer comes when the paper is out, not when the job was accepted.** Everything between `enterPrinterBuffer` and `exitPrinterBufferWithCallback` is one job, and that callback is called once the job has been printed or has failed. Chapter 12 fixed the order "stored, then printed, then marked printed"; this callback is what "printed" means.
- `connect` hands over `null` on a device with no such service, after three seconds at most. Nothing above it throws for a printer's sake.
- One answer only: `AtomicBoolean` makes sure a callback and the 30-second timeout cannot both answer.

**Around it**

| In `HardwareModule.kt` | What |
| --- | --- |
| `printReceipt` | Asks the printer's state first. Not ready (no paper, cover open, too hot): it answers at once with the reason and prints nothing. Otherwise it draws, prints, and answers with three times: drawn, handed to the printer, paper out |
| `printerInfo` | Present or not, state, paper width, model, versions |

**Check.** Step 13.7 prints.

---

## 13.5 The receipt of a stored sale

**Why.** Chapter 12 stores a sale as the request the backend will get. That same row is everything a receipt needs, except the names: a sale records which variant was sold, not what it was called.

**The file to understand:** `src/receipt.ts`.

```ts
import { saleReceipt, type Receipt, type ReceiptOptions, type SaleReceiptData } from '@positive/documents';
import type { Cart, PricingResult } from '@positive/pricing';
import { meta, one, rows } from './db';
import { printerInfo } from './hardware';

// From a sale stored on this terminal to its receipt.
//
// Everything on the receipt is read from the stored document, never worked out again: the
// amounts are the ones the sale was made with (TAX-09: an invoice can be reproduced at any time,
// unaltered). Only the NAMES come from the catalogue, because a sale stores which variant was
// sold, not what it was called.
const setting = <T>(key: string, fallback: T): T => { const r = one<{ value: string }>('select value from settings where key = ?', [key]); return r ? (JSON.parse(r.value) as T) : fallback; };

export const receiptOptions = (paper: 58 | 80): ReceiptOptions => ({
  paper,
  language: setting('receipt.language', 'both'),
  numerals: setting('format.numerals', 'western'),
  grouping: setting('format.grouping', 'lakh'),
});

interface SaleBody { invoiceNo: string; cart: Cart; result: PricingResult; payments: { methodId: string; amount: number; rounding?: number; tendered?: number; change?: number }[] }

export function saleData(documentId: string, reprint = false): SaleReceiptData {
  const doc = one<{ body: string }>("select body from documents where id = ? and kind = 'sale'", [documentId]);
  if (!doc) throw new Error(`no sale ${documentId} on this terminal`);
  const sale = JSON.parse(doc.body) as SaleBody;
  const shop = JSON.parse(meta('shop') ?? '{}') as SaleReceiptData['shop'];
  const names = new Map(rows<{ id: string; name: string; nameBn: string | null; variantName: string; unit: string }>(
    `select v.id, p.name, p.name_bn as nameBn, v.name as variantName, u.symbol as unit from variants v join products p on p.id = v.product_id join units u on u.id = p.unit_id
     where v.id in (${sale.result.lines.map(() => '?').join(', ')})`, sale.result.lines.map((l) => l.variantId ?? '')).map((n) => [n.id, n]));
  const methods = new Map(rows<{ id: string; name: string; nameBn: string | null }>('select id, name, name_bn as nameBn from payment_methods').map((m) => [m.id, m]));
  const t = sale.result.totals;
  return {
    shop: { name: shop.name ?? meta('shopCode') ?? '', nameBn: shop.nameBn, address: shop.address, phone: shop.phone, bin: shop.bin },
    invoiceNo: sale.invoiceNo,
    at: sale.cart.at,
    cashier: meta('employeeName'),
    pricesIncludeVat: sale.result.pricesIncludeVat,
    lines: sale.result.lines.map((l) => {
      const n = l.variantId ? names.get(l.variantId) : undefined;
      const open = sale.cart.lines.find((c) => c.id === l.id)?.open;
      return {
        name: n?.name ?? open?.name ?? '?', nameBn: n?.nameBn, unit: n?.unit, quantity: l.quantity, price: l.price, per: l.per, gross: l.gross,
        discount: l.promotionDiscount + l.manualDiscount, total: l.total,
      };
    }),
    totals: { gross: t.gross, discount: t.promotionDiscount + t.manualDiscount + t.orderDiscount, base: t.base, sd: t.sd, vat: t.vat, total: t.total },
    byVat: t.byVat.map((v) => ({ rate: v.vatRate, exempt: v.exempt, base: v.base, vat: v.vat })),
    payments: sale.payments.map((p) => ({ name: methods.get(p.methodId)?.name ?? 'Payment', nameBn: methods.get(p.methodId)?.nameBn, amount: p.amount, rounding: p.rounding, tendered: p.tendered, change: p.change })),
    reprint,
    qr: sale.invoiceNo,
  };
}

// The receipt of a stored sale, laid out for the paper this device's printer holds.
export async function receiptOf(documentId: string, reprint = false): Promise<Receipt> {
  const printer = await printerInfo();
  return saleReceipt(saleData(documentId, reprint), receiptOptions(printer.paper ?? 80));
}
```

**What to notice**

- **Nothing is priced again.** Amounts come from `result`, stored when the sale was made. A reprint next month, after prices changed, prints the same invoice (TAX-09).
- **Names are read from the catalogue as it is now.** That is a weakness: a product renamed since the sale prints under its new name. It is small (the amounts and the number are what the law cares about) and it has a clean cure, which is to store each line's name with the sale. That changes what chapter 12 stores and what chapter 5 accepts, so it is listed in `HANDOFF.md` and not slipped in here.
- The language, numerals and grouping are the shop's settings, which the terminal already syncs.

**Around it**

| File | What |
| --- | --- |
| `src/api.ts`, `signIn()` | Now also stores the shop's name, address, phone and BIN (`GET /shops/current`) and the cashier's name, so a receipt can be printed with no connection |
| `src/g2.ts`, `printLastSale` | Prints the newest sale and calls `markPrinted` only when the printer said the paper is out. A sale already printed is printed again with the reprint mark |
| `App.tsx` | Says on every start how many sales are stored but not printed |

**Check.** A sale is made, the app is killed before anything is printed, and started again:

```bash
adb shell am start -a android.intent.action.VIEW -d "posdev://run/one-sale"
adb shell am force-stop com.positivepos
adb shell am start -n com.positivepos/.MainActivity          # wait for it to start
adb shell am start -a android.intent.action.VIEW -d "posdev://run/print-sale"
adb shell am force-stop com.positivepos && adb shell am start -n com.positivepos/.MainActivity
adb logcat -d -s ReactNativeJS:V | grep -E "POSITIVE_(SALE|UNPRINTED|RECEIPT)"
```

```
POSITIVE_UNPRINTED 0
POSITIVE_SALE {"id":"ed0bf04f-0fbd-4e54-8dbb-f8436bba5d8e","invoiceNo":"DH01-T1-2627-003002","total":75926}
POSITIVE_UNPRINTED 1
POSITIVE_RECEIPT {"invoiceNo":"DH01-T1-2627-003002","reprint":false,"ok":true,"code":0,"message":"Transaction print successful!","width":576,"height":1054,"drawnMs":87,"sentMs":94,"doneMs":1568}
POSITIVE_UNPRINTED 0
```

The sale survived the kill unprinted, was printed 1.6 seconds after it was asked for, and is no longer waiting. The number 003002 is worth a second look: this device had never run the app before, and it continued where the V2s stopped at 3000 (TAX-14, chapter 12, step 12.5). Both sales it made reached the backend unflagged:

```bash
docker exec positive-sunmi-postgres-1 psql -U positive -d positive_dev -tAc "select invoice_no, flagged, total from sales where shop_id=(select id from shops where code='DH01') and serial in (3001,3002) and fiscal_year='2627' order by serial"
```

```
DH01-T1-2627-003001|f|101974
DH01-T1-2627-003002|f|75926
```

---

## 13.6 The customer's screen

**Why.** The counter terminal has a second screen facing the customer. To Android it is simply another display, so it is driven with Android's own class for that, and nothing of Sunmi's.

**The file to understand:** `android/app/src/main/java/com/positivepos/hardware/CustomerScreen.kt`.

```kotlin
package com.positivepos.hardware

import android.app.Activity
import android.app.Presentation
import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.hardware.display.DisplayManager
import android.os.Bundle
import android.view.Display
import android.view.Gravity
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.json.JSONObject

// The screen that faces the customer. To Android it is simply a second display, so it is
// driven with Android's own class for that, Presentation: a window that lives on another screen.
// Nothing here is Sunmi's; any terminal with a second screen works the same.
class CustomerScreen(activity: Activity, display: Display) : Presentation(activity, display) {
  private lateinit var title: TextView
  private lateinit var rows: LinearLayout
  private lateinit var totalLabel: TextView
  private lateinit var total: TextView
  private var pending: JSONObject? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val c = context
    fun label(size: Float, bold: Boolean = false) = TextView(c).apply { textSize = size; setTextColor(Color.rgb(20, 20, 20)); if (bold) typeface = Typeface.DEFAULT_BOLD }
    title = label(30f, true).apply { setPadding(0, 0, 0, 24) }
    rows = LinearLayout(c).apply { orientation = LinearLayout.VERTICAL }
    totalLabel = label(28f)
    total = label(64f, true).apply { gravity = Gravity.END }
    val foot = LinearLayout(c).apply {
      orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL; setPadding(0, 24, 0, 0)
      addView(totalLabel, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
      addView(total, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 2f))
    }
    setContentView(LinearLayout(c).apply {
      orientation = LinearLayout.VERTICAL; setBackgroundColor(Color.WHITE); setPadding(48, 40, 48, 40)
      addView(title)
      addView(ScrollView(c).apply { addView(rows) }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f))
      addView(foot)
    })
    pending?.let { show(it) }
  }

  // content: { title, rows: [{ left, right }], totalLabel, total }
  fun show(content: JSONObject) {
    if (!::title.isInitialized) { pending = content; return }
    title.text = content.optString("title")
    rows.removeAllViews()
    val list = content.optJSONArray("rows")
    for (i in 0 until (list?.length() ?: 0)) {
      val r = list!!.getJSONObject(i)
      rows.addView(LinearLayout(context).apply {
        orientation = LinearLayout.HORIZONTAL; setPadding(0, 10, 0, 10)
        addView(TextView(context).apply { text = r.optString("left"); textSize = 26f; setTextColor(Color.rgb(30, 30, 30)) }, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 3f))
        addView(TextView(context).apply { text = r.optString("right"); textSize = 26f; gravity = Gravity.END; setTextColor(Color.rgb(30, 30, 30)) }, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
      })
    }
    totalLabel.text = content.optString("totalLabel")
    total.text = content.optString("total")
  }

  companion object {
    // The first display the system offers for presentations; null on a device with one screen.
    fun find(context: Context): Display? =
      (context.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager).getDisplays(DisplayManager.DISPLAY_CATEGORY_PRESENTATION).firstOrNull()
  }
}
```

**What to notice**

- `Presentation` is a window that lives on another display. It belongs to the app's main window and goes away with it.
- `DISPLAY_CATEGORY_PRESENTATION` asks the system for displays meant for this. A handheld has none, `find` returns null, and `showCustomer` answers false. The caller does not need to know which device it is on.
- The content is a title, rows of left and right text, and a total. That is enough for a cart. The QR code for payment (POS-095) will be a second kind of content, in the payments chapter of the app.

**Check**

```bash
adb shell am start -a android.intent.action.VIEW -d "posdev://run/customer-show"
adb shell dumpsys SurfaceFlinger --display-id                 # lists the displays' ids
adb exec-out screencap -d 1 -p > customer.png                 # the second one
adb logcat -d -s ReactNativeJS:V | grep POSITIVE_CUSTOMER
```

```
POSITIVE_CUSTOMER_SHOWN true
POSITIVE_CUSTOMER_CLEARED true
```

The screenshot shows six lines in Bangla and English, each with its amount, and the total in large figures.

---

## 13.7 Gate G2, a first reading

**Why.** A receipt printed as a picture is slower than text, and the requirements want to know by how much before the app is built on it: printing must start within 2 seconds, the paper must be legible, and the time to finish is measured and becomes the target.

**The file to understand:** `src/g2.ts`.

```ts
import { saleReceipt, type SaleReceiptData } from '@positive/documents';
import { one } from './db';
import { clearCustomer, customerDisplay, preview, print, printerInfo, showCustomer } from './hardware';
import { receiptOf } from './receipt';
import { markPrinted } from './terminal';

// Gate G2 of the requirements (section 12.1): a 20-line receipt in Bangla and English, printed
// as graphics. It passes when printing starts within 2 seconds and the paper is legible; the
// time to finish is measured, to be agreed as the target.
//
// The receipt is a fixed one, so the same paper comes out of every device and can be compared.
// It names no real shop. Its twenty names are chosen to be hard to print: conjuncts (ক্ষ, ষ্ট, ন্ড),
// vowel signs that stand before, above and below their letter (ি, ী, ু, ূ, ৃ, ে, ৈ, ো, ৌ), the
// reph (র্ক) and the ya-phala (ব্য).
const ITEMS: [string, string, number, number][] = [ // English, Bangla, quantity in thousandths, price in poisha
  ['Miniket rice 5 kg', 'মিনিকেট চাল ৫ কেজি', 1000, 42500], ['Red lentils', 'মসুর ডাল', 2000, 13500], ['Soybean oil 1 L', 'সয়াবিন তেল ১ লিটার', 1000, 18500],
  ['Sugar', 'চিনি', 1500, 13000], ['Iodised salt', 'আয়োডিনযুক্ত লবণ', 1000, 4200], ['Onion', 'পেঁয়াজ', 2250, 9000],
  ['Potato', 'আলু', 3000, 3500], ['Green chilli', 'কাঁচা মরিচ', 250, 16000], ['Turmeric powder', 'হলুদের গুঁড়া', 1000, 6500],
  ['Mustard oil 500 ml', 'সরিষার তেল ৫০০ মিলি', 1000, 14500], ['Powdered milk', 'গুঁড়ো দুধ', 1000, 42000], ['Tea leaves', 'চা পাতা', 1000, 12000],
  ['Toast biscuit', 'টোস্ট বিস্কুট', 2000, 4500], ['Laundry soap', 'কাপড় কাচার সাবান', 3000, 2500], ['Toothpaste', 'টুথপেস্ট', 1000, 9500],
  ['Shampoo', 'শ্যাম্পু', 1000, 22000], ['Eggs, dozen', 'ডিম (এক ডজন)', 1000, 15000], ['Chicken', 'ব্রয়লার মুরগি', 1750, 21000],
  ['Hilsa fish', 'ইলিশ মাছ', 1200, 140000], ['Drinking water 2 L', 'খাবার পানি ২ লিটার', 2000, 3500],
];

export function sample(): SaleReceiptData {
  const lines = ITEMS.map(([name, nameBn, quantity, price]) => { const gross = Math.round((quantity * price) / 1000); return { name, nameBn, quantity, price, per: 1000, gross, discount: 0, total: gross }; });
  const total = lines.reduce((sum, l) => sum + l.gross, 0);
  const vat = Math.round((total * 1500) / 11500); // 15% inside the price, as in the standard regime
  const tendered = Math.ceil(total / 100000) * 100000;
  return {
    shop: { name: 'Test shop', nameBn: 'পরীক্ষামূলক দোকান', address: 'Test print · পরীক্ষামূলক ছাপা', bin: '0000000000000' },
    invoiceNo: 'TEST-T1-2627-000001', at: '2026-11-30T08:15:00.000Z', cashier: 'Test', pricesIncludeVat: true,
    lines, totals: { gross: total, discount: 0, base: total - vat, sd: 0, vat, total },
    byVat: [{ rate: 1500, exempt: false, base: total - vat, vat }],
    payments: [{ name: 'Cash', nameBn: 'নগদ', amount: total, rounding: 0, tendered, change: tendered - total }],
    qr: 'TEST-T1-2627-000001',
  };
}

type Say = (tag: string, value: unknown) => void;

// What is this device's printer, and is it ready?
export async function hardware(say: Say) {
  say('PRINTER', await printerInfo());
  say('CUSTOMER_DISPLAY', await customerDisplay());
}

// The test receipt as a picture only: nothing is printed. `paper` may be forced, to see the
// 58 mm layout on a device whose printer is 80 mm.
export async function drawTest(say: Say, paper?: 58 | 80, language: 'bn' | 'en' | 'both' = 'both') {
  const p = paper ?? (await printerInfo()).paper ?? 80;
  say('G2_DRAWN', { paper: p, language, ...(await preview(saleReceipt(sample(), { paper: p, language, numerals: 'western', grouping: 'lakh' }))) });
}

// The gate: print it, three times, and report the times of each.
export async function printTest(say: Say, times = 3) {
  const info = await printerInfo();
  if (!info.present || info.state !== 'ready') return say('G2', { printed: 0, why: info.present ? info.state : 'no printer' });
  const receipt = saleReceipt(sample(), { paper: info.paper ?? 80, language: 'both', numerals: 'western', grouping: 'lakh' });
  for (let i = 1; i <= times; i++) say('G2_PRINT', { run: i, paper: info.paper, lines: 20, ...(await print(receipt)) });
}

// A sale made in chapter 12, printed from its stored document, and marked printed only when the
// printer says the paper is out. A failed print leaves it unmarked: it stays in the list of
// receipts still to print.
export async function printLastSale(say: Say) {
  const doc = one<{ id: string; number: string; printed: number }>("select id, number, printed from documents where kind = 'sale' order by seq desc limit 1");
  if (!doc) return say('RECEIPT', 'no sale on this terminal yet');
  const r = await print(await receiptOf(doc.id, doc.printed === 1));
  if (r.ok) markPrinted(doc.id);
  say('RECEIPT', { invoiceNo: doc.number, reprint: doc.printed === 1, ...r });
}

// The customer's screen: a cart, then cleared.
export async function customerTest(say: Say) {
  const shown = await showCustomer({
    title: 'পরীক্ষা · Test',
    rows: ITEMS.slice(0, 6).map(([en, bn, q, price]) => ({ left: `${bn} · ${en}`, right: (Math.round((q * price) / 1000) / 100).toFixed(2) })),
    totalLabel: 'সর্বমোট · Total', total: '৳ 1,264.50',
  });
  say('CUSTOMER_SHOWN', shown);
}
export const customerClear = async (say: Say) => say('CUSTOMER_CLEARED', await clearCustomer());
```

**What to notice**

- **The test receipt is fixed**, so the same paper comes out of every device and two devices can be compared. It names no real shop.
- **Its twenty names are chosen to be hard to print**: conjuncts, vowel signs before, above and below their letter, the ya-phala. A receipt of "Item 1" to "Item 20" would pass on any printer and prove nothing.

**Check**

```bash
adb shell am start -a android.intent.action.VIEW -d "posdev://run/print-test"
adb logcat -d -s ReactNativeJS:V | grep POSITIVE_G2_PRINT
```

```
POSITIVE_G2_PRINT {"run":1,"paper":80,"lines":20,"ok":true,"code":0,"message":"Transaction print successful!","width":576,"height":2329,"drawnMs":94,"sentMs":103,"doneMs":2800}
POSITIVE_G2_PRINT {"run":2,"paper":80,"lines":20,"ok":true,"code":0,"message":"Transaction print successful!","width":576,"height":2329,"drawnMs":67,"sentMs":76,"doneMs":3105}
POSITIVE_G2_PRINT {"run":3,"paper":80,"lines":20,"ok":true,"code":0,"message":"Transaction print successful!","width":576,"height":2329,"drawnMs":72,"sentMs":81,"doneMs":3090}
```

| | Limit | Measured (Sunmi D3, 80 mm) |
| --- | --- | --- |
| Drawing the receipt (20 lines, both languages, 576 x 2,329 dots, 29 cm of paper) | | 67 to 94 ms |
| Handed to the printer: printing starts | 2,000 ms | 76 to 103 ms |
| Paper out | to be agreed | 2.8 to 3.1 s |

A one-line sale (step 13.5) is out in 1.6 seconds.

**What this reading does and does not show**

| It shows | It does not show |
| --- | --- |
| Drawing Bangla as a picture costs a tenth of a second, not seconds: the gate's worry does not come true on this device | **Legible at normal density.** The pictures are right; whether the paper is, a person must say. I cannot see paper. The owner reads the four test receipts |
| The printer reports the real end of a job, so "printed" can be trusted | A printer that is **not ready**. The code path is there (no paper, cover open: an answer with the reason, nothing marked printed), but nobody opened the cover during a print. A one-minute check for the owner: open the cover, press "Print last sale", read the screen |
| The same app, unchanged, runs on Android 11 (V2s) and Android 14 (D3) | **58 mm on paper**, and the **generic ESC/POS printer** the gate names. The V2s was not on the desk for this chapter |
| | The launch devices by name. The device answers to "D3"; the gate says D3 PRO and V3 |

So: on 80 mm the gate's times are met with a wide margin; legibility waits for the owner's eyes; two of the gate's three printers are still to come.

---

## Mistakes found while building

| What went wrong | How it showed | Fix |
| --- | --- | --- |
| The app started and could not find its own module | `TurboModuleRegistry.getEnforcing(...): 'Hardware' could not be found`, although the Kotlin had compiled | The build keeps a configured copy of its C++ project in `android/app/.cxx`. It was configured before the module existed, so the generated C++ half of the module was never compiled in. `rm -rf app/.cxx app/build/intermediates/cxx` and build again. To do once after adding the first module, not every time |
| Every later function failed with "Cannot read property 'printerInfo' of undefined" | The development screen | The same fault, one step on: the import had thrown, so the imported value was empty. The first error in the log was the true one |
| The invoice number broke over two lines | The first picture: `TEST-T1-2627-0000` / `01` | The label column was given 58% of the width in every row. The number, date and cashier rows now give the value 64% |
| A script on the Mac ran `adb -s <serial> shell` from a variable and nothing worked | `command not found: adb -s D40… shell` | zsh does not split a variable into words as bash does. A function instead: `A() { adb -s $S shell "$@"; }` |

## Versions pinned in this chapter

| What | Version | Why this one |
| --- | --- | --- |
| `com.sunmi:printerlibrary` | 1.0.24 | Sunmi's own client for the printer service, the newest on Maven Central. It speaks to the service that is on both devices at hand (service 6.9.5 on the D3) |
| `com.google.zxing:core` | 3.5.4 | Makes the QR code's pattern; the drawing is ours. The core only: no camera, no Android parts |
| `vitest` in `packages/documents` | ^4.1.2 | The same as `packages/pricing` |

## Alternatives rejected

| Instead of | I considered | Why not |
| --- | --- | --- |
| The whole receipt as one picture | Bangla names as pictures and the rest as printer text (the gate's own fallback) | Measured: the whole picture is drawn in under 0.1 s and starts printing at once. The fallback buys nothing here and costs two code paths and a receipt in two typefaces |
| The whole receipt as one picture | The printer service's own text functions | They draw text for us, but only on Sunmi's built-in printers. A generic printer would need a second layout. A picture goes to anything that prints dots |
| Receipt as data in a shared package | Building the receipt in Kotlin | The back office and the tests cannot read Kotlin. And the layout would be decided once per platform |
| A native module inside the app | A library package in the workspace | One app uses it. A library adds a build to wire up and nothing else |
| JSON text across the bridge | Typed objects in the generated interface | Six functions stay six lines; a new block kind needs no change on the bridge at all |
| Android's `Presentation` for the second screen | Sunmi's customer-display API | The device offers the screen as a standard second display. Standard code runs on any terminal that has one |
| Sunmi's `printerlibrary` (the service every device has) | Sunmi's newer `printerx` SDK | The older service is the one present on both the Android 11 handheld and the Android 14 terminal |
| Starting development steps by a link from the computer | Tapping buttons at coordinates | Coordinates differ on every screen (this chapter added a landscape one). The door is in the debug manifest only |

## Left open

- **The owner reads the paper**: the four test receipts (three from the gate, one before it) and the three sale receipts (one of them a reprint).
- **The Bangla words on the receipt** (`WORDS` in `packages/documents/src/receipt.ts`) are mine. They need a native reader's correction before a shop sees them; "মূসক চালান (মূসক-৬.৩)" and "সম্পূরক শুল্ক" follow NBR's usage as far as I know it.
- **A line's name is not stored with the sale** (13.5).
- **58 mm paper, a generic printer, a printer that is not ready**: as in the table of 13.7.

## The prompt that builds this chapter

For a Claude session with a terminal on the Mac, the repository at tag `ch12`, a Sunmi device with a built-in printer on USB and the backend able to run:

```text
Read HANDOFF.md, CLAUDE.md and docs/chapters/chapter-12-terminal-documents.md. Build chapter 13,
"Printing and the customer's screen", as one commit "ch13: printing and the customer's screen",
tagged ch13, in the owner's name only. Do not push.

Scope. (1) packages/documents/src/receipt.ts: a receipt as data (blocks: text, cols with weighted
wrapping cells, rule, qr, feed), saleReceipt(data, options) for 80 mm (four columns per item) and
58 mm (name on its own line), in bn, en or both, Western or Bangla numerals, lakh or thousands
grouping, Dhaka time; the invoice number always in Western digits; no arithmetic on amounts.
Tests with vitest. (2) A TurboModule inside apps/pos called Hardware, its face in
src/native/NativeHardware.ts with codegenConfig in package.json, six functions passing JSON text:
printerInfo, renderReceipt, printReceipt, customerDisplay, showCustomer, clearCustomer.
(3) Kotlin in android/app/src/main/java/com/positivepos/hardware: ReceiptRenderer (StaticLayout,
fallback line spacing, QR by zxing in whole dots, one bitmap as wide as the paper's dots),
SunmiPrinter (com.sunmi:printerlibrary, buffer mode, answer only when the paper is out or failed,
never throw for a missing printer), CustomerScreen (android.app.Presentation on the first
presentation display), HardwareModule, HardwarePackage added in MainApplication; <queries> for
woyou.aidlservice.jiuiv5 in the manifest. After adding the module delete android/app/.cxx once.
(4) src/hardware.ts (typed wrapper; a failed print is an answer, not an error), src/receipt.ts
(the receipt of a stored sale from its document row; names from the catalogue; shop identity and
cashier name stored at sign-in from GET /shops/current and /pin/check), src/g2.ts (a fixed
20-line test receipt in Bangla and English with hard conjuncts, naming no real shop; print three
times and log drawnMs, sentMs, doneMs; print the last stored sale and mark it printed only on
success; show and clear the customer screen). (5) Debug builds only: app label "Dev build" and a
posdev://run/<step> link that starts a step of the development screen; no product name on the
device or on test paper.

Prove on the device, and paste what it printed to the log: printer and second screen found; the
test receipt drawn for 80 and 58 mm, fetched with run-as and LOOKED AT for correct Bangla; gate G2
three prints with times; a sale made, the app killed before printing, restarted (UNPRINTED 1),
printed, restarted (UNPRINTED 0); the customer screen captured with screencap -d. Say plainly what
was not shown: paper legibility (the owner's eyes), 58 mm paper, a generic printer, a printer
that is not ready. The cash drawer and the scanner gun are chapter 14: do not build them.

Finish: type-check, lint, all tests; docs/chapters/chapter-13-printing.md as a tutorial in the form
CLAUDE.md describes; HANDOFF.md, CLAUDE.md, README.md updated; stop the servers you started; tell
the owner what to push and what to read on paper.
```

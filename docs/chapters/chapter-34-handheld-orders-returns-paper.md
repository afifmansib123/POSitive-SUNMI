# Chapter 34: The rest of the handheld's floor work

Chapter 33 gave the handheld its stock documents. This chapter finishes the handheld's side of purchasing and adds paper: goods arriving are scanned against the purchase order they belong to, and the shortage is said line by line; goods going back to a supplier are scanned into a return; any stored document can be printed as a summary on the handheld's own printer; and a label for a shelf can be printed from the price check. The backend had the routes since chapters 30 and 31. What is new is the handheld's way of writing them, two functions in the shared documents package that say what goes on the paper, and a block of bars in the picture the device prints.

Tag `ch34`. No table, no migration, no route. The app changes, with native code (the device learned to draw a barcode): a new APK.

**How to read this chapter.** A Sunmi handheld on USB, Docker, the backend and Metro running.

```bash
git diff --stat ch33 ch34
git show ch34:apps/pos/src/floordoc.ts
```

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| Receive against a purchase order: scanned quantities matched to the order (HH-003); stock, batch, expiry and cost recorded, the shortage shown against the order (AC-14) | 34.1, 34.4 |
| Supplier return by scan, with reason and batch (HH-010) | 34.1, 34.4 |
| Print a stock document: a summary on the handheld's printer (HH-015; section 7.2) | 34.2, 34.3 |
| Shelf label on the spot: print a label after a scan (HH-007) | 34.2, 34.3 |

Not in this chapter, and why:

- **Choosing the batch that goes back** (the "and batch" of HH-010). Stock leaves by the earliest expiry (chapter 8), whoever sends it and why. Picking a batch by hand would be a second rule for which goods leave. For the customer: is the shop's rule enough?
- **A label printer.** None has been on the desk. The label is made as blocks and proven as a picture and on the handheld's own 58 mm paper; a label printer is a device to meet (`hardware.ts`), not a different label.
- **Barcode labels for goods without a manufacturer's barcode, printed from the back office** (WS-028): the back office chapter that makes the shop's own codes.
- **Transfers by scan** (HH-009): with the second shop.

| Step | What it does | The file to understand |
| --- | --- | --- |
| 34.1 | Against an order, and back to a supplier | `apps/pos/src/floordoc.ts` |
| 34.2 | What goes on the paper | `packages/documents/src/receipt.ts`, `stockSummaryReceipt` and `shelfLabel` |
| 34.3 | Bars, and the two prints | `apps/pos/android/.../ReceiptRenderer.kt`, `apps/pos/src/floor.ts` |
| 34.4 | On the device | `~/.positive-dev/ch34/c34.sh` |

---

## 34.1 Against an order, and back to a supplier

**Why.** Both are stock documents with something attached: an order that must learn what arrived, a supplier who must be named. The backend stores each in one transaction (chapters 30 and 31). On the handheld they are two more kinds of the one document being written.

**The file** (`apps/pos/src/floordoc.ts`), whole, as it stands after this chapter:

```ts
import { api } from './api';
import { byVariant, type Found } from './catalogue';
import { db, meta } from './db';
import { uuid } from './terminal';

// A document about stock being written on the shop floor: goods coming in, goods leaving without
// a sale, a count (HH-002, HH-004, HH-008, chapter 33); goods arriving against a purchase order
// and goods going back to a supplier (HH-003, HH-010, chapter 34). One at a time.
//
// It is NOT one of the terminal's documents (terminal.ts, the queue): the requirements let stock
// documents wait for a connection (OFF-02), and the backend takes one only from a person it can
// ask about now (their PIN token). So it is written here, kept on the device while it is being
// written, and sent once, by the person, under an id made when it was started: pressed twice,
// or sent again after a lost answer, it changes the stock once (chapters 8, 30 and 31).
//
// What is being written is kept in `meta`, at every change: a count of two hundred lines must
// survive a flat battery and an app that was closed.

export type Kind = 'in' | 'out' | 'loss' | 'stocktake' | 'receipt' | 'supplier_return';
export interface Line {
  variantId: string; name: string; nameBn: string | null; unit: string; decimals: 0 | 3;
  quantity: number; // thousandths. A count: what was counted. Otherwise: how much comes or goes.
  unitCost: number | null; batchNo: string; expiry: string; // goods coming in only
  lineId?: string; toCome?: number; // against an order: the order's line, and what was still to come of it
}
export interface Draft {
  id: string; kind: Kind; reason: string; lines: Line[]; startedAt: string; held: boolean;
  order?: { id: string; number: string; supplierName: string }; // goods arriving against it
  supplier?: { id: string; name: string }; // goods going back to them
}
// Goods that come in carry a cost, a batch and an expiry.
export const comesIn = (kind: Kind) => kind === 'in' || kind === 'receipt';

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
const fresh = (kind: Kind): Draft => ({ id: uuid(), kind, reason: '', lines: [], startedAt: new Date().toISOString(), held: false });
const called = (name: string | null, variantName: string | null) => `${name ?? '?'}${variantName && variantName !== name ? ` · ${variantName}` : ''}`;

export const start = (kind: 'in' | 'out' | 'loss' | 'stocktake') => set(fresh(kind));
export const discard = () => set(null);
export const setReason = (reason: string) => { if (draft) set({ ...draft, reason }); };

// ---------- against a purchase order, and back to a supplier ----------

export interface OpenOrder { id: string; number: string; supplierName: string; lines: number; arrived: number }
export const openOrders = async () => (await api<{ items: OpenOrder[] }>('/purchase-orders?status=sent&pageSize=30', { timeoutMs: 6000 })).items;
export const suppliers = () => api<{ id: string; name: string }[]>('/suppliers', { timeoutMs: 6000 });

interface OrderAtBackend { id: string; number: string; status: string; supplierName: string; lines: { id: string; variantId: string; quantity: number; received: number; unitCost: number; name: string; nameBn: string | null; variantName: string; unit: string | null }[]; receipts: { id: string; lines: number; value: number }[] }
// Goods arriving against an order: its lines that are still open, each with nothing arrived yet
// and the cost the order expected. A scan counts up the line of that thing.
export async function startReceipt(orderId: string) {
  const o = await api<OrderAtBackend>(`/purchase-orders/${orderId}`, { timeoutMs: 8000 });
  set({
    ...fresh('receipt'), order: { id: o.id, number: o.number, supplierName: o.supplierName },
    lines: o.lines.filter((l) => l.received < l.quantity).map((l) => ({
      variantId: l.variantId, name: called(l.name, l.variantName), nameBn: l.nameBn, unit: l.unit ?? '', decimals: byVariant(l.variantId)?.allowsDecimal ? 3 : 0,
      quantity: 0, unitCost: l.unitCost, batchNo: '', expiry: '', lineId: l.id, toCome: l.quantity - l.received,
    })),
  });
}
export const startReturn = (supplier: { id: string; name: string }) => set({ ...fresh('supplier_return'), supplier });

// ---------- lines ----------

// One scan adds what that code sells: one piece, or a pack's quantity. The line of the thing
// moves to the top, so the person sees what the last scan did. A weighed thing is added with
// nothing: its quantity is typed. Against an order only what the order names can arrive:
// anything else answers 'not_on_order' and changes nothing.
export function add(found: Found): Line | 'not_on_order' | null {
  if (!draft) return null;
  const by = found.priceMethod === 'weight' ? 0 : found.quantity;
  const old = draft.lines.find((l) => l.variantId === found.variantId);
  if (draft.kind === 'receipt' && !old) return 'not_on_order';
  const line: Line = old ? { ...old, quantity: old.quantity + by }
    : { variantId: found.variantId, name: called(found.name, found.variantName), nameBn: found.nameBn, unit: found.unit, decimals: found.allowsDecimal ? 3 : 0, quantity: by, unitCost: null, batchNo: '', expiry: '' };
  // against an order the lines keep the order's order: a person reads them beside the delivery note
  set({ ...draft, lines: draft.kind === 'receipt' ? draft.lines.map((l) => (l.variantId === line.variantId ? line : l)) : [line, ...draft.lines.filter((l) => l.variantId !== found.variantId)] });
  return line;
}
export function change(variantId: string, patch: Partial<Pick<Line, 'quantity' | 'unitCost' | 'batchNo' | 'expiry'>>) {
  if (draft) set({ ...draft, lines: draft.lines.map((l) => (l.variantId === variantId ? { ...l, ...patch } : l)) });
}
// A line of an order is not taken off the order: it has simply not arrived.
export const remove = (variantId: string) => { if (draft) set({ ...draft, lines: draft.kind === 'receipt' ? draft.lines.map((l) => (l.variantId === variantId ? { ...l, quantity: 0 } : l)) : draft.lines.filter((l) => l.variantId !== variantId) }); };

// What the backend will also check, said before sending.
export type Problem = 'no_lines' | 'reason' | 'quantity' | 'cost' | 'expiry';
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export function problems(d: Draft): Problem[] {
  const p = new Set<Problem>();
  // against an order, a line with nothing is a line that did not come
  const lines = d.kind === 'receipt' ? d.lines.filter((l) => l.quantity > 0) : d.lines;
  if (!lines.length) p.add('no_lines');
  if ((d.kind === 'out' || d.kind === 'loss') && !d.reason.trim()) p.add('reason');
  for (const l of lines) {
    if (d.kind !== 'stocktake' && l.quantity <= 0) p.add('quantity');
    if (comesIn(d.kind) && l.unitCost === null) p.add('cost');
    if (comesIn(d.kind) && l.expiry.trim() && (!DAY.test(l.expiry.trim()) || Number.isNaN(Date.parse(l.expiry.trim())))) p.add('expiry');
  }
  return [...p];
}

// ---------- sending ----------

// What was stored, as the sheet shows it and the handheld's printer prints it (HH-015).
export interface Sent {
  id: string; kind: Kind; at: string; number: string | null; party: string | null; reason: string | null; value: number;
  lines: { name: string; nameBn: string | null; unit: string; quantity: number; unitCost: number | null; difference: number | null; short: number | null }[];
}
interface StockDoc { id: string; type: string; status: string; lines: number; value: number; items: { variantId: string; quantity: number; unitCost: number | null; difference: number | null; name: string | null; nameBn: string | null; variantName: string | null; unit: string | null }[] }
const SEND_MS = 15_000;
const dated = (l: Line) => ({ ...(l.batchNo.trim() ? { batchNo: l.batchNo.trim() } : {}), ...(l.expiry.trim() ? { expiry: l.expiry.trim() } : {}) });

// Sent as it stands. `hold`: a count that is not finished; the backend keeps it and changes
// nothing yet, and it can be taken up again here or on another device.
// Stored: the draft is gone (a count on hold stays, to be gone on with). Anything else throws,
// and the draft is still there to be sent again under the same id.
export async function send(hold = false): Promise<Sent> {
  const d = draft;
  if (!d) throw new Error('nothing is being written');
  const at = new Date().toISOString();
  let sent: Sent;
  if (d.kind === 'receipt') {
    const arrived = d.lines.filter((l) => l.quantity > 0);
    const o = await api<OrderAtBackend>(`/purchase-orders/${d.order!.id}/receipts/${d.id}`, { method: 'PUT', timeoutMs: SEND_MS, body: { lines: arrived.map((l) => ({ lineId: l.lineId, quantity: l.quantity, unitCost: l.unitCost ?? 0, ...dated(l) })) } });
    // the shortage is the backend's word: what the order still waits for, line by line (AC-14)
    const still = new Map(o.lines.map((l) => [l.id, Math.max(0, l.quantity - l.received)]));
    sent = {
      id: d.id, kind: d.kind, at, number: o.number, party: o.supplierName, reason: null, value: o.receipts.find((r) => r.id === d.id)?.value ?? 0,
      lines: d.lines.map((l) => ({ name: l.name, nameBn: l.nameBn, unit: l.unit, quantity: l.quantity, unitCost: l.quantity > 0 ? l.unitCost : null, difference: null, short: still.get(l.lineId!) ?? 0 })),
    };
  } else if (d.kind === 'supplier_return') {
    const r = await api<{ number: string; supplierName: string; amount: number; lines: { name: string; nameBn: string | null; variantName: string; unit: string | null; quantity: number; unitCost: number }[] }>(`/supplier-returns/${d.id}`, {
      method: 'PUT', timeoutMs: SEND_MS, body: { supplierId: d.supplier!.id, ...(d.reason.trim() ? { note: d.reason.trim().slice(0, 150) } : {}), lines: d.lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity })) },
    });
    sent = { id: d.id, kind: d.kind, at, number: r.number, party: r.supplierName, reason: d.reason.trim() || null, value: r.amount, lines: r.lines.map((l) => ({ name: called(l.name, l.variantName), nameBn: l.nameBn, unit: l.unit ?? '', quantity: l.quantity, unitCost: l.unitCost, difference: null, short: null })) };
  } else {
    const s = await api<StockDoc>(`/stock-documents/${d.id}`, { method: 'PUT', timeoutMs: SEND_MS, body: { type: d.kind, hold, ...(d.reason.trim() ? { reason: d.reason.trim() } : {}), lines: d.lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity, ...(d.kind === 'in' ? { unitCost: l.unitCost ?? 0, ...dated(l) } : {}) })) } });
    sent = { id: d.id, kind: d.kind, at, number: null, party: null, reason: d.reason.trim() || null, value: Math.abs(s.value), lines: s.items.map((l) => ({ name: called(l.name, l.variantName), nameBn: l.nameBn, unit: l.unit ?? '', quantity: l.quantity, unitCost: l.unitCost, difference: l.difference, short: null })) };
  }
  // only if it is still the same document: nobody started another while this one was on its way
  if (draft?.id === d.id) set(hold ? { ...draft, held: true } : null);
  return sent;
}

// Counts on hold at the backend, the newest first: started on this device or another.
export const heldCounts = async () => (await api<{ items: { id: string; lines: number; createdAt: string }[] }>('/stock-documents?type=stocktake&status=held&pageSize=20', { timeoutMs: 6000 })).items;

// A count on hold is taken up again: its lines as the backend has them.
export async function resume(id: string) {
  const doc = await api<StockDoc>(`/stock-documents/${id}`, { timeoutMs: 8000 });
  set({ ...fresh('stocktake'), id, held: true, lines: doc.items.map((l) => ({ variantId: l.variantId, name: called(l.name, l.variantName), nameBn: l.nameBn, unit: l.unit ?? '', decimals: byVariant(l.variantId)?.allowsDecimal ? 3 : 0, quantity: l.quantity, unitCost: null, batchNo: '', expiry: '' })) });
}

// What the thing cost last, to offer for goods coming in. Asked of the backend; no answer, no offer.
export async function offerCost(variantId: string) {
  const level = await api<{ avgCost: number }>(`/stock/${variantId}`, { timeoutMs: 4000 });
  const line = draft?.lines.find((l) => l.variantId === variantId);
  if (draft?.kind === 'in' && line && line.unitCost === null && level.avgCost > 0) change(variantId, { unitCost: level.avgCost });
}
```

What to notice:

- **`startReceipt` reads the order from the backend and makes its open lines the document's lines**, each with nothing arrived and the cost the order expected. The person does not build the list; they count against it.
- **Against an order, only what the order names can arrive.** `add` answers `'not_on_order'` for anything else and changes nothing. Something that came without being ordered is ordinary goods coming in.
- **A line with nothing is a line that did not come**: it is not sent, and it is not a problem.
- **The shortage is the backend's word.** After storing, `send` reads from the answer what each line of the order still waits for, and that is what the sheet and the paper say (AC-14). The device does not subtract.
- **A return carries no cost**: the backend values what leaves at the stock's average and answers with the amount the supplier owes (chapter 31).
- `Sent` is one shape for all six kinds: the sheet shows it and the printer prints it.

## 34.2 What goes on the paper

**Why.** A receipt is data (chapter 13): blocks made in the shared package, with tests, drawn by the device. A summary and a label are two more functions there.

**The part** (`packages/documents/src/receipt.ts`):

```ts
// ---------- stock, on the handheld's paper (chapter 34) ----------

// The summary of a document about stock (HH-015; section 7.2: "summary on the handheld"): what
// kind, who wrote it where and when, each line, the value at cost. It formats and arranges what
// the backend answered; it adds nothing up.
export interface StockSummaryData {
  shop: { name: string; nameBn?: string | null };
  kind: 'in' | 'out' | 'loss' | 'stocktake' | 'receipt' | 'supplier_return';
  number?: string | null; // the order's number, or the return's
  party?: string | null; // the supplier
  at: string; terminal: string; person: string; reason?: string | null;
  // difference: a count's correction. short: what an order still waits for of that line.
  lines: { name: string; nameBn?: string | null; quantity: number; unit: string; unitCost?: number | null; difference?: number | null; short?: number | null }[];
  value: number; // at cost; for goods going back, what the supplier owes
}
const STOCK_WORDS = {
  in: ['Stock in', 'স্টক ইন'], out: ['Stock out', 'স্টক আউট'], loss: ['Loss', 'ক্ষতি'], stocktake: ['Stocktake', 'স্টক গণনা'],
  receipt: ['Goods received', 'পণ্য গ্রহণ'], supplier_return: ['Return to supplier', 'সরবরাহকারীকে ফেরত'],
  order: ['Order', 'অর্ডার'], number: ['Number', 'নম্বর'], supplier: ['Supplier', 'সরবরাহকারী'],
  date: ['Date', 'তারিখ'], terminal: ['Terminal', 'টার্মিনাল'], by: ['By', 'কর্মী'], reason: ['Reason', 'কারণ'],
  value: ['Value at cost', 'ক্রয়মূল্যে মূল্য'], owed: ['Owed by the supplier', 'সরবরাহকারীর কাছে পাওনা'],
  short: ['still to come', 'এখনও বাকি'], difference: ['difference', 'পার্থক্য'], signature: ['Signature', 'স্বাক্ষর'],
} as const;

export function stockSummaryReceipt(d: StockSummaryData, o: ReceiptOptions): Receipt {
  const w = (key: keyof typeof STOCK_WORDS) => (o.language === 'en' ? STOCK_WORDS[key][0] : o.language === 'bn' ? STOCK_WORDS[key][1] : `${STOCK_WORDS[key][1]} / ${STOCK_WORDS[key][0]}`);
  const named = (en: string, bn?: string | null) => (o.language === 'en' || !bn ? en : o.language === 'bn' ? bn : `${bn}\n${en}`);
  const money = (n: number) => formatMoney(n, o);
  const pair = (left: string, right: string, bold = false, size?: Size, leftShare = 50): Block => ({ t: 'cols', size, cells: [{ text: left, w: leftShare, bold }, { text: right, w: 100 - leftShare, align: 'right', bold }] });
  const b: Block[] = [];
  b.push({ t: 'text', text: named(d.shop.name, d.shop.nameBn), align: 'center', bold: true, size: 'l' });
  b.push({ t: 'text', text: w(d.kind), align: 'center', bold: true });
  b.push({ t: 'rule' });
  if (d.number) b.push(pair(w(d.kind === 'receipt' ? 'order' : 'number'), d.number, true, undefined, 40));
  if (d.party) b.push(pair(w('supplier'), d.party, false, undefined, 40));
  b.push(pair(w('date'), formatDhaka(d.at, o), false, undefined, 40));
  b.push(pair(w('terminal'), d.terminal, false, undefined, 40));
  b.push(pair(w('by'), d.person, false, undefined, 40));
  if (d.reason) b.push(pair(w('reason'), d.reason, false, undefined, 40));
  b.push({ t: 'rule', dashed: true });
  for (const l of d.lines) {
    b.push({ t: 'text', text: named(l.name, l.nameBn) });
    const amount = `  ${formatQuantity(l.quantity, o)} ${l.unit}${l.unitCost != null ? ` x ${money(l.unitCost)}` : ''}`;
    const note = l.short ? `${w('short')} ${formatQuantity(l.short, o)}` : l.difference ? `${w('difference')} ${l.difference > 0 ? '+' : '-'}${formatQuantity(Math.abs(l.difference), o)}` : '';
    b.push(pair(amount, note, false, 's'));
  }
  b.push({ t: 'rule' });
  b.push(pair(w(d.kind === 'supplier_return' ? 'owed' : 'value'), money(d.value), true, undefined, 60));
  b.push({ t: 'feed', lines: 2 });
  b.push({ t: 'text', text: `${w('signature')}: ______________` });
  return { paper: o.paper, blocks: b };
}
```

What to notice:

- `stockSummaryReceipt` formats and arranges. The value, the shortage and a count's difference come in as figures; nothing is added up.
- For goods going back the last line is "Owed by the supplier": the same figure the back office prints on the A4 return.
- A new block, `{ t: 'barcode' }`, joins text, columns, rules and the QR code. A label printer will get the same blocks.

**Written the same way**

| File | What to notice |
| --- | --- |
| the same file, `shelfLabel` | The name in the shop's languages, what a customer pays, the unit, the bars and the digits under them; without a barcode it is a label all the same |
| `packages/documents/test/stock.spec.ts` | Eight tests: each kind of summary, what it must not say, the label with and without bars |

**Check**

```bash
pnpm --filter @positive/documents test
```

```text
 ✓ test/stock.spec.ts (8 tests) 5ms
 ✓ test/receipt.spec.ts (26 tests) 8ms
 Test Files  2 passed (2)
      Tests  34 passed (34)
```

## 34.3 Bars, and the two prints

**The part** (`apps/pos/android/app/src/main/java/com/positivepos/hardware/ReceiptRenderer.kt`):

```kotlin
        "barcode" -> {
          // Code 128 (chapter 34: a shelf label). Every bar is a whole number of dots wide, or a
          // scanner misreads it; the widest such that fits the paper, at most three dots.
          val m = MultiFormatWriter().encode(b.getString("value"), BarcodeFormat.CODE_128, 0, 1, mapOf(EncodeHintType.MARGIN to 0))
          val dot = minOf(3, maxOf(1, (width - 40) / m.width))
          val h = b.optInt("height", 70)
          val p = Paint().apply { color = Color.BLACK }
          pieces += object : Piece {
            override val height = h + 12
            override fun draw(c: Canvas, top: Float) {
              val left = (width - m.width * dot) / 2f
              for (x in 0 until m.width) if (m.get(x, 0)) c.drawRect(left + x * dot, top + 6, left + (x + 1) * dot, top + 6 + h, p)
            }
          }
        }
```

What to notice:

- **Every bar is a whole number of dots wide.** A barcode stretched to fit has bars of uneven width and a scanner misreads it. The widest whole number that fits the paper is used, three dots at most.
- Code 128, written by the ZXing library the QR code already uses. It carries any digits and letters, so it serves the shop's own codes too.

**Written around it**

| File | What to notice |
| --- | --- |
| `apps/pos/src/floor.ts`, `summaryOf`, `printSummary` | The summary of what was just stored, from `floordoc.Sent`: nothing is read again or worked out |
| the same file, `labelOf`, `printLabel` | The price is what the price check shows (the engine's); the code is the thing's own barcode for one piece |
| `apps/pos/src/ui/Till.tsx`, `Floor` | "Against an order" and "Back to a supplier" on the first sheet; the list to choose from; `4 / 6` on a line of an order; after storing, the order's number, the supplier, the lines still short, and "Print" |
| the same file, `Check` | "Label" beside "Done" |
| `apps/pos/src/ui/Dev.tsx` | `draw-summary` and `draw-label` draw without printing, to be looked at from the computer |

## 34.4 On the device

Sunmi V2s (`V2sNC_GL`, serial `V319225720476`), terminal T4, a new debug APK installed. Scans are sent from the computer; results are read from the backend's database. Prepared through the API: a supplier, and an order of 6 oil at 9.00 and 4 lentils at 8.00, sent.

```bash
zsh ~/.positive-dev/ch34/c34.sh
```

The first half, as it printed:

```text
== prepared in the back office: a supplier, and an order of 6 oil at 9.00 and 4 lentils at 8.00, sent
PO-000001 sent 8d4eae20-443f-477d-8312-0f745bfd5c8f
oil before: 997588 at 1000
== goods against the order
asked: Which order has arrived?
Against an order · PO-000001 | AA Check 34 Traders | Oil 3 0 / 6 ৳ 9.00 | Lentil 2 0 / 4
something else scanned: Rice 1: not on this order
four oil scanned: 4 / 6
Against an order · stored | PO-000001 | AA Check 34 Traders | lines 1 | value ৳ 36.00 | short 2: still to come 2 pc; still to come 4 pc
backend: order sent, lines 4 of 6, 0 of 4; stock-in PO-000001 value 3600 by Salma (floor) on T4; oil 997592 at 1000; batch B-34 2027-09-30 4 at 900
== its summary, drawn to be looked at, then printed once
drawn: "width":384,"height":761
printer said: Receipt printed
```

The second half, run again by itself (`c34b.sh`) after the first run lost its USB forwarding there; see "Mistakes":

```text
oil now: 997588 at 1000
== goods back to the supplier
(said: )
asked: Back to whom?
Back to a supplier · 0 | AA Check 34 Traders
Back to a supplier · stored | SR-000001 | AA Check 34 Traders | lines 1 | owed ৳ 20.00
backend: SR-000001 to AA Check 34 Traders amount 2000 note Dented; oil 997586 at 1000  (it was 997588; -2: 997586)
drawn: "width":384,"height":778
== with the backend stopped (staged), an order cannot be chosen
said: This needs a connection.
== a label from the price check: drawn, then printed once
checked: Rice 1 · Small ৳ 10.00
drawn: "width":384,"height":323
after printing: 
== finished
```

Reading it:

- Against the order: rice is refused as not on it; four of six oil arrive at the order's 9.00 with batch B-34; the lentils do not come. Stored once: a stock-in of 36.00 named `PO-000001`, by the person on the handheld; the order stays "sent" with 4 of 6 and 0 of 4; the sheet says two lines are short, by 2 and by 4.
- Back to the supplier: two oil, "Dented". The backend answers `SR-000001`, 20.00 owed: two at the stock's average of 10.00, not at the 9.00 they came at. That is chapter 31's rule and its open question.
- With the backend stopped, choosing an order says it needs a connection.

The finishing run:

```text
== typecheck
== lint
apps/web lint: Found 0 warnings and 0 errors.
apps/backend lint: Found 8 warnings and 0 errors.
== documents
      Tests  34 passed (34)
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
REHEARSAL imported: 3.4 s
REHEARSAL wiped: 2.9 s
REHEARSAL after the wipe, again
REHEARSAL file read in the browser: 0.4 s
REHEARSAL checked: 5.7 s
REHEARSAL imported: 50.1 s
  66 passed (3.8m)
== finished
```

**What was looked at by eye.** The summary of the receipt and of the return and the label, each drawn by the device and fetched as a picture: on 58 mm the summary's labels in two languages wrap to two lines and stay readable; the label has the name in both languages, the price, the unit, the bars and the digits. On paper, from the V2s: one summary (the device answered "Receipt printed") and one label. I have not seen either slip, and no scanner has read the printed bars: hand test 39.

**What was staged or not done.** Scans came from the computer. The order and the supplier were made through the API. The label was printed on receipt paper, not on a label. A sheet for choosing an order or a supplier with more entries than fit the screen was not tried.

## Routes added

None. Used for the first time by the app: `GET /v1/purchase-orders?status=sent`, `GET /v1/purchase-orders/:id`, `PUT /v1/purchase-orders/:id/receipts/:receiptId`, `GET /v1/suppliers`, `PUT /v1/supplier-returns/:id`.

## Mistakes found while building

| What | How it showed | What was done |
| --- | --- | --- |
| The USB forwarding dropped in the middle of the first run (the till said "No connection 1 min"), and with it the sheet the script was driving was gone | Everything after the printed summary answered "NOT FOUND" | The rest was run again by itself, with the forwarding put back before each part. This is very likely also what made the "Shift closed" sheet go away on the D3 on 2026-12-02 (HANDOFF.md): the app reconnects to Metro and draws the till afresh. A debug build's trouble, not a release build's; a check must put the forwarding back before every part |
| Mine: the script did not print the sheet's message when a list did not open | The cause above took several runs with a log line in the till to find | It prints the message |

## Versions pinned in this chapter

None. ZXing was already in the app for the QR code.

## Alternatives rejected

| Instead of | I considered | Why not |
| --- | --- | --- |
| Lines taken from the order | Scanning freely and matching afterwards | "Scanned quantities matched to the order" is the requirement; a list to count against is how a delivery is checked |
| The shortage from the backend's answer | Ordered less scanned, on the device | Another delivery of the same order may have been received at the back office meanwhile |
| Code 128 | EAN-13 when the code has 13 digits | One symbology that carries every code the shop has; every scanner on the hardware list reads it |
| A label as blocks on the receipt printer | Waiting for a label printer | The label is the same data either way; what is missing is a device, and that is said |
| "Print" after storing | Printing every document by itself | Paper is the shop's; most stock documents need none |

## Left open

- **A label printer**, and labels from the back office (WS-028, WS-029).
- **Which batch goes back** to a supplier: the earliest expiry, by the stock's rule.
- **Receiving more than was ordered** on the handheld: a scan counts past the order's quantity and the backend takes it (chapter 30); the sheet does not warn.

## The prompt that builds this chapter

For a Claude session with a terminal on the Mac, the repository at tag `ch33`, a Sunmi V2s on USB as the shop's handheld:

```text
Read HANDOFF.md, CLAUDE.md, the Product Requirements HH-003, HH-007, HH-010, HH-015, AC-14,
section 7.2 (which document prints where); chapter-30 (PUT purchase-orders/:id/receipts/:id),
chapter-31 (PUT supplier-returns/:id), chapter-33 (floordoc.ts, the Floor sheet), chapter-13
(a receipt is blocks; the renderer).

Build chapter 34. One commit "ch34: the rest of the handheld's floor work", tagged, in the
owner's name, not pushed. No backend change.

1. floordoc.ts: two more kinds. startReceipt(orderId) reads the order and makes its open
lines the draft's lines (nothing arrived, the order's cost, the line's id and what is still
to come); add() against an order counts up a line and answers 'not_on_order' for anything
else; a line with nothing is not sent. startReturn(supplier). send() by kind: the receipt to
the order's route, the return to the supplier-returns route, both under the draft's id. One
shape, Sent, for what was stored: number, supplier, lines with what an order still waits for
(from the answer) or a count's difference, the value.

2. packages/documents: a block { t: 'barcode' }; stockSummaryReceipt (kind, number, supplier,
when, terminal, who, reason, lines, value; "Owed by the supplier" for a return) and
shelfLabel (name, price, unit, bars, digits), with tests in test/stock.spec.ts.

3. ReceiptRenderer.kt draws the barcode as Code 128 with bars of whole dots. floor.ts:
summaryOf/printSummary from Sent, labelOf/printLabel from what the price check shows. The
Floor sheet: "Against an order" (a list of sent orders), "Back to a supplier" (a list), the
order's lines as arrived / to come, and after storing the short lines and "Print". "Label"
in the price check. Development steps draw-summary and draw-label.

4. A new APK. Prove it on the device with a script that puts the USB forwarding back before
every part and prints the sheet's message whenever something does not open: an order made
through the API, something not on it refused, part of it received with a batch, the order
and the stock read from the backend, the shortage on the sheet; a return with its amount; no
connection; the summary and the label drawn and looked at, each printed once.

Finish as chapter 33 did.
```

## Hand tests waiting for the owner (all chapters so far)

Carried forward from chapter 33 and added to. By the owner's word these are done together, in a chapter of their own, the last before the payment gateways; none is waited for before then.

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
| 39 | ch34 | On the handheld: price check, scan a real thing, "Label"; then scan the printed bars with the gun or the handheld's scanner at the till | A slip with the name, the price and bars; the scan sells that thing |
| 40 | ch34 | Write and send a real order in the back office; when it arrives, on the handheld "Floor", "Against an order", pick it, scan what came (leave one line short), type a batch and expiry, "Send", "Print" | The sheet and the slip say what is still to come; the back office shows the order with the same figures and the stock with the batch (AC-14) |

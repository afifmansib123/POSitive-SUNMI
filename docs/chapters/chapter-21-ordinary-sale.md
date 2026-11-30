# Chapter 21: The rest of an ordinary sale

Four things a counter meets every day and the till could not do: park a sale while the customer fetches something and bring it back, on this terminal or the shop's other one; put the buyer's name and BIN on a large invoice; sell something that is not in the catalogue; sell by weight, typed or read from a label the shop's scale printed.

Tag `ch21`. The backend gained one table and three routes (parked sales) and two settings (the scale's labels). Buyer details and items not in the catalogue were already there since chapters 4 and 5; this chapter is the terminal catching up with them.

**How to read this chapter.** As before. The checks need the backend, Metro and one device on USB. They were run on a Sunmi V2s; the shop's second terminal was played by a script on the computer speaking to the same backend.

```bash
git diff --stat ch20 ch21
git show ch21:apps/pos/src/held.ts
```

Paths are inside `apps/pos/` unless they start with another top folder.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| Park a sale with a name and bring it back. Kept on the terminal and copied to the backend when online, so the other terminal can retrieve it; the first terminal to retrieve it takes it (POS-059) | 21.1, 21.2, 21.6 |
| Buyer name and BIN on request; required by the POS above BDT 25,000, a setting (POS-109, TAX-04); the POS asks before payment (AC-07) | 21.3, 21.6 |
| An open-price item: typed name and price, with VAT (POS-033) | 21.3, 21.6 |
| Selling by weight: the weight can be typed (POS-030) | 21.4, 21.6 |
| Labels from the shop's label scale are read by a configurable pattern (POS-025, IOT-010) | 21.4, 21.6 |

Not in this chapter, and why:

- **Live weight from a scale** (POS-030, IOT-009). There is no scale on the desk: no S2, no connected scale. The weight is typed. The place a reading would arrive is the sheet that asks for the weight.
- **Labels that carry a price instead of a weight.** A price label gives the total; the quantity would have to be worked back from it, and at 85.50 a kilo a thousandth of a kilo is 8.55 poisha, so the line could differ from the label by a few poisha. That needs a decision (the line takes the label's total as it is) and a real label to read. See "Left open".
- **Buyer details added after payment** (TAX-11): a credit note and a new invoice. Above the threshold the POS asks first, so it cannot arise there; below it, it is a back-office action and waits for the consultant's answer.
- **The A4 invoice** of AC-07: printed from the back office (chapter 24).
- **Held sales in the orders list** (POS-140): the list is back-office work.

| Step | What it does | The file to understand |
| --- | --- | --- |
| 21.1 | A parked basket at the backend | `apps/backend/src/v1/sales/held/held-sale.service.ts` |
| 21.2 | Parking on the terminal, and the two places a parked basket can be | `src/held.ts` |
| 21.3 | An item not in the catalogue; the buyer; what a parked basket holds | `src/basket.ts` |
| 21.4 | Weight: typed, and from a scale's label | `src/catalogue.ts` |
| 21.5 | The screens | `src/ui/Till.tsx` |
| 21.6 | On the device | (the check) |

---

## 21.1 A parked basket at the backend

**Why.** The requirement names the backend's part exactly: a copy, so the other terminal can see it, and one rule, the first to retrieve it takes it. A parked basket is not a sale: no number, no stock, no VAT, in no report. So it gets its own small table and nothing of chapter 5 is touched.

**Commands.**

```bash
cd apps/backend
npx drizzle-kit generate --name held_sales     # writes drizzle/0008_held_sales.sql from the schema file
pnpm db:migrate
```

**The file to understand:** `apps/backend/src/v1/sales/held/held-sale.service.ts`.

```ts
import { Injectable } from '@nestjs/common';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { terminals } from '../../organization/terminal/schemas/terminal.schema.js';
import { AuditService } from '../../platform/audit/audit.service.js';
import { ActorService } from '../actor.js';
import type { HoldDto, TakeDto } from './dto/held-sale.dto.js';
import { heldSales } from './schemas/held-sale.schema.js';

// Parked sales (POS-059): "kept on the terminal and copied to the backend when online, so the
// other terminal can retrieve it; the first terminal to retrieve it takes it."
//
// Three things can be said, and each can be said twice without harm:
//   PUT /held-sales/:id        here is a basket I parked
//   GET /held-sales            what is parked in this shop and not yet taken
//   PUT /held-sales/:id/take   I am taking it
// No permission beyond being a bound terminal of the shop: parking a basket moves no money and
// no stock. Who did it is recorded when the shop knows them.
@Injectable()
export class HeldSaleService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly actor: ActorService,
    private readonly audit: AuditService,
  ) {}

  private async known(shopId: string, employeeId: string) {
    return (await this.actor.grantsOf(shopId, employeeId)) ? employeeId : null;
  }

  async hold(ctx: RequestContext, id: string, dto: HoldDto) {
    const terminal = await this.actor.terminal(ctx);
    const [existing] = await this.db.select().from(heldSales).where(eq(heldSales.id, id));
    if (existing) {
      if (existing.shopId !== ctx.shopId) throw new AppError('NOT_FOUND');
      return existing; // said before: the first telling stands
    }
    const [held] = await this.db
      .insert(heldSales)
      .values({
        id, shopId: ctx.shopId!, terminalId: terminal.id, heldBy: await this.known(ctx.shopId!, dto.employeeId), name: dto.name,
        basket: { cart: dto.cart, ...(dto.buyer ? { buyer: dto.buyer } : {}) }, lines: dto.cart.lines.length, total: dto.total, heldAt: new Date(dto.heldAt),
      })
      .onConflictDoNothing({ target: heldSales.id })
      .returning();
    if (!held) return (await this.db.select().from(heldSales).where(eq(heldSales.id, id)))[0]!;
    await this.audit.record(ctx, { action: 'sale.held', entity: 'held_sale', entityId: id, after: { name: held.name, lines: held.lines, total: held.total } });
    return held;
  }

  // What waits in the shop, oldest first, with the name of the terminal it was parked at.
  async list(ctx: RequestContext) {
    if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
    return this.db
      .select({ id: heldSales.id, name: heldSales.name, lines: heldSales.lines, total: heldSales.total, heldAt: heldSales.heldAt, terminalId: heldSales.terminalId, terminalCode: terminals.code })
      .from(heldSales)
      .innerJoin(terminals, eq(terminals.id, heldSales.terminalId))
      .where(and(eq(heldSales.shopId, ctx.shopId), isNull(heldSales.takenAt)))
      .orderBy(asc(heldSales.heldAt))
      .limit(200);
  }

  // The first terminal to say "take" gets it. One UPDATE that matches only an untaken row: of
  // two terminals asking in the same instant, the database lets exactly one through.
  async take(ctx: RequestContext, id: string, dto: TakeDto) {
    const terminal = await this.actor.terminal(ctx);
    const [taken] = await this.db
      .update(heldSales)
      .set({ takenByTerminalId: terminal.id, takenBy: await this.known(ctx.shopId!, dto.employeeId), takenAt: new Date(dto.takenAt) })
      .where(and(eq(heldSales.id, id), eq(heldSales.shopId, ctx.shopId!), isNull(heldSales.takenAt)))
      .returning();
    if (taken) {
      await this.audit.record(ctx, { action: 'sale.held_taken', entity: 'held_sale', entityId: id, after: { name: taken.name, heldAt: taken.terminalId, takenAt: terminal.id } });
      return taken;
    }
    const [row] = await this.db.select().from(heldSales).where(and(eq(heldSales.id, id), eq(heldSales.shopId, ctx.shopId!)));
    if (!row) throw new AppError('HELD_SALE_NOT_FOUND');
    if (row.takenByTerminalId === terminal.id) return row; // this terminal, saying it again
    const [by] = await this.db.select({ code: terminals.code, name: terminals.name }).from(terminals).where(eq(terminals.id, row.takenByTerminalId!));
    throw new AppError('HELD_SALE_TAKEN', { terminal: by?.code ?? null, takenAt: row.takenAt });
  }
}
```

**What to notice.**

- **The race is decided by one statement.** `update ... where taken_at is null returning`: of two terminals asking in the same instant the database lets one row through once. No lock, no "read, then write".
- **Each of the three requests can be repeated.** Parking twice: the first telling stands. Taking twice from the same terminal: the same answer. That is what lets the terminal send them through its queue.
- **What is stored is the cart, not prices.** The `total` is kept for the list only. Whoever brings the basket back prices it again; a price that changed in between is simply the price.
- **No permission** beyond being a bound terminal of the shop. A shop that wants to know who parked what has the audit log.

**Around it.**

| File | What it is |
| --- | --- |
| `held/schemas/held-sale.schema.ts` | The table; a partial index on what still waits |
| `held/dto/held-sale.dto.ts` | The request shapes; the cart is chapter 4's `cartDto`, unchanged |
| `sales.controller.ts` | `GET /held-sales`, `PUT /held-sales/:id`, `PUT /held-sales/:id/take` |
| `packages/error-codes` | `HELD_SALE_NOT_FOUND` (170011), `HELD_SALE_TAKEN` (170012) |
| `platform/settings/settings.registry.ts` | `scale.weight_label_prefix`, `scale.weight_label_item_digits` (step 21.4) |
| `platform/settings/settings.service.ts` | A stored text value made of digits is read back as text (see "Mistakes") |

**Check.**

```bash
pnpm test:e2e test/held.e2e-spec.ts
```

```text
 Tests  14 passed (14)
```

Among them: both terminals see it; another shop neither sees nor takes it; the terminal that parked it is told `HELD_SALE_TAKEN` and which terminal has it; two terminals taking at the same instant, five rounds, exactly one `200` and one `409` each time.

## 21.2 Parking on the terminal

**Why.** "Kept on the terminal and copied to the backend when online." So a parked basket has two homes, and one file has to know both so that no screen does.

**The file to understand:** `src/held.ts`, all of it.

```ts
import { api, ApiError } from './api';
import * as basket from './basket';
import { meta, one, rows } from './db';
import * as sender from './sender';
import { heldGone, holdSale } from './terminal';

// Parked sales (POS-059): "Park a sale with a name and bring it back. A held sale is kept on
// the terminal and copied to the backend when online, so the other terminal can retrieve it;
// the first terminal to retrieve it takes it."
//
// So there are two places a parked basket can be, and this file is where they meet:
//   here     in this terminal's own table. Parked and brought back with or without a connection.
//   there    at the backend, parked by the shop's other terminal. Needs a connection to see or take.
// The rule the screens never have to know: before a basket is brought back, the backend is
// asked "is it still mine to take?" whenever it can be asked.
export interface Held { id: string; name: string; lines: number; total: number; at: string; where: 'here' | string } // where: 'here', or the other terminal's code

type There = { id: string; name: string; lines: number; total: number; heldAt: string; terminalCode: string };
const mine = () => rows<{ id: string; name: string; lines: number; total: number; held_at: string }>('select id, name, lines, total, held_at from held where gone = 0 order by held_at');
export const heldHere = () => one<{ n: number }>('select count(*) as n from held where gone = 0')!.n;

// What can be brought back now. `asked`: the backend answered, so the other terminal's baskets
// are in the list; false: only this terminal's own.
export async function list(): Promise<{ held: Held[]; asked: boolean }> {
  const there = await api<There[]>('/held-sales', { timeoutMs: 3000 }).catch(() => null);
  if (there) {
    // One of ours that the backend has heard of and no longer lists was taken at the other terminal.
    const waiting = new Set(there.map((t) => t.id));
    for (const h of mine()) {
      const sent = one<{ state: string }>("select state from documents where id = ? and kind = 'hold'", [h.id])?.state === 'sent';
      if (sent && !waiting.has(h.id)) await heldGone(h.id, false);
    }
  }
  const here = mine();
  const ids = new Set(here.map((h) => h.id));
  return {
    held: [
      ...here.map((h): Held => ({ id: h.id, name: h.name, lines: h.lines, total: h.total, at: h.held_at, where: 'here' })),
      ...(there ?? []).filter((t) => !ids.has(t.id)).map((t): Held => ({ id: t.id, name: t.name, lines: t.lines, total: t.total, at: t.heldAt, where: t.terminalCode })),
    ],
    asked: there !== null,
  };
}

// Park what is in the basket. Stored here first, then the basket is emptied; the copy to the
// backend goes with the queue.
export async function hold(name: string) {
  const b = basket.get();
  if (!b.lines.length || !b.result) throw new Error('the basket is empty');
  const made = await holdSale(name.trim() || defaultName(), basket.parked(b), b.result.totals.total);
  basket.clear();
  sender.kick();
  return made;
}
// A basket nobody named is called by the time it was parked.
const defaultName = () => { const d = new Date(Date.now() + 6 * 3600000); return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`; };

export class Taken extends Error { constructor(public readonly terminal: string | null) { super('taken at the other terminal'); } }
export class NeedsConnection extends Error { constructor() { super('needs a connection'); } }

// Bring a parked basket back into the (empty) basket.
//   ours     ask the backend to mark it taken; with no answer, or if the backend has not even
//            heard of it yet, take it anyway and tell the backend through the queue. Only the
//            answer "the other terminal has it" stops us.
//   theirs   only on the backend's word.
// `missing`: items that could not be put back (no longer in this terminal's catalogue, or off sale).
export async function take(h: Pick<Held, 'id' | 'where'>): Promise<{ missing: number }> {
  if (basket.get().lines.length) throw new Error('finish or park the sale in the basket first');
  const say = () => api<{ basket: basket.Parked }>(`/held-sales/${h.id}/take`, { method: 'PUT', body: { employeeId: meta('employeeId'), takenAt: new Date().toISOString() }, timeoutMs: 3000 });
  if (h.where === 'here') {
    const row = one<{ body: string }>('select body from held where id = ? and gone = 0', [h.id]);
    if (!row) throw new Error('no longer here');
    let told = false;
    try { await say(); told = true; } catch (e) {
      if (e instanceof ApiError && e.error === 'HELD_SALE_TAKEN') { await heldGone(h.id, false); throw new Taken(null); }
    }
    await heldGone(h.id, !told);
    if (!told) sender.kick();
    return basket.unpark(JSON.parse(row.body) as basket.Parked);
  }
  try {
    return basket.unpark((await say()).basket);
  } catch (e) {
    if (e instanceof ApiError) { if (e.error === 'HELD_SALE_TAKEN') throw new Taken(null); throw e; }
    throw new NeedsConnection();
  }
}
```

**What to notice.**

- **Parking never needs a connection.** `holdSale` (in `terminal.ts`) writes two rows in one transaction: the row in the local table `held` that this terminal brings the basket back from, and a `documents` row, the `PUT /held-sales/<id>` that the queue of chapter 12 sends whenever it can.
- **Bringing our own back asks first, and does not wait for a yes.** Only the answer `HELD_SALE_TAKEN` stops it. No answer, or a backend that has not even received the parking yet, and the basket comes back anyway; the "take" then joins the queue behind the parking.
- **Bringing the other terminal's back needs the backend's word.** There is nothing here to bring back otherwise.
- **The list tidies up.** One of ours that the backend has received and no longer lists was taken elsewhere: it leaves the local list without anyone tapping it.
- **One case this cannot prevent:** this terminal parks a basket, the copy reaches the backend, the connection drops, and both terminals bring it back. Ours is told "taken" only when the connection returns, as a refused document in the status sheet. The basket was then sold twice, once to the customer; the cashier is the one who knows which.

**Around it.**

| File | What changed |
| --- | --- |
| `src/terminal.ts` | `holdSale`, `heldGone`; a sale's `buyer` |
| `src/db.ts` | The table `held`; a way to add a column to a copied table (step 21.4) |

## 21.3 An item not in the catalogue; the buyer; what a parked basket holds

**Why.** All three are things the basket must be able to hold. The pricing engine has priced "open" lines since chapter 4 and the backend has stored buyers since chapter 5; the basket could express neither.

**The file to understand:** `src/basket.ts`, the three new parts.

```ts
// An item that is not in the catalogue: a name, a price for one, and the VAT it carries
// (left out: the shop's regime decides, as the engine does for any item without one).
export function addOpen(item: OpenItem, quantity = 1000) {
  const found: Found = { barcodeId: null, variantId: '', productId: '', name: item.name, nameBn: null, variantName: '', price: item.price, quantity: 1000, packPrice: null, status: 'on_sale', unit: '', allowsDecimal: 0, priceMethod: 'piece', gramsPerUnit: null };
  set({ lines: [...state.lines, { key: `k${++serial}`, found, quantity, open: item, own: true }] }, { kind: 'added', name: item.name });
}

// ---------- the buyer ----------
// Name and BIN on the invoice: on request, and required when the invoice is above the shop's
// threshold (TAX-04). The backend asks the same question with the same setting when the sale arrives.
export const setBuyer = (buyer: Buyer | null) => { const { buyer: _old, ...rest } = state; state = buyer ? { ...rest, buyer } : rest; listeners.forEach((l) => l()); };
export const validBin = (bin: string) => /^\d{13}$/.test(bin);
export function buyerRequired(b: Basket = state) {
  return Boolean(b.result) && b.result!.totals.total > setting('tax.buyer_details_threshold', 2_500_000) && !b.buyer;
}

// ---------- parking ----------
// What a parked basket is: what the cashier put in. No prices and no go-aheads: whoever brings
// it back prices it with the prices of that moment, and asks a manager again if it needs one.
export interface Parked { cart: Cart; buyer?: Buyer }
export const parked = (b: Basket = state): Parked => ({ cart: cart(b), ...(b.buyer ? { buyer: b.buyer } : {}) });
// Put a parked basket back. An item this terminal no longer has, or that is no longer on sale,
// is left out and counted: the cashier is told, the rest is sold.
export function unpark(p: Parked): { missing: number } {
  let missing = 0;
  const lines: Line[] = [];
  for (const l of p.cart.lines) {
    if (l.open) { lines.push({ key: `k${++serial}`, found: { barcodeId: null, variantId: '', productId: '', name: l.open.name, nameBn: null, variantName: '', price: l.open.price, quantity: 1000, packPrice: null, status: 'on_sale', unit: '', allowsDecimal: 0, priceMethod: 'piece', gramsPerUnit: null }, quantity: l.quantity, open: l.open, own: true }); continue; }
    const found = l.variantId ? byVariant(l.variantId, l.packBarcodeId) : undefined;
    if (!found || found.status !== 'on_sale') { missing++; continue; }
    lines.push({
      key: `k${++serial}`, found, quantity: l.quantity, ...(l.packBarcodeId && found.barcodeId ? { packBarcodeId: l.packBarcodeId } : {}),
      ...(l.discount ? { discount: l.discount } : {}), ...(l.manualPrice !== undefined ? { manualPrice: l.manualPrice } : {}), ...(found.priceMethod === 'weight' ? { own: true } : {}),
    });
  }
  state = { lines: [], result: null, notice: null, approvals: {} };
  set({ lines, ...(p.cart.discount ? { discount: p.cart.discount } : {}), ...(p.buyer ? { buyer: p.buyer } : {}) });
  return { missing };
}
```

**What to notice.**

- **An open line has no product.** It carries its name, a price for one and, when the cashier chose one, a VAT item; otherwise the shop's regime decides, as the engine does for any item that names none. It is never merged with another line, and the engine refuses a discount on it (the cashier typed the price they wanted), so the screen does not offer one.
- **`buyerRequired` is the backend's own question** (`SaleService`, step 9: total above `tax.buyer_details_threshold` and no buyer) asked before the cashier presses Cash rather than answered with `BUYER_DETAILS_REQUIRED` after. `payCash` asks it once more, so no path around the screen sells without.
- **A parked basket is `{ cart, buyer }`:** what the cashier put in. A manager's go-ahead is not parked; a basket brought back asks again if it needs one.
- **`unpark` leaves out what it cannot find** and says how many: an item taken off sale since, or not in this terminal's catalogue.

## 21.4 Weight: typed, and from a scale's label

**Why.** A kilo item is not "one more" when it is scanned: it has no quantity until it is weighed. And a shop with a label scale has the weight printed in a barcode already.

**The file to understand:** `src/catalogue.ts`, reading a label.

```ts
// A label from the shop's label scale (POS-025): an EAN-13 that says "this item, this many
// grams". Two settings describe it (chapter 21): the two digits such labels start with, and how
// many digits name the item. What is left before the check digit is the weight in grams.
//   21 01234 01250 7   prefix 21, item 01234, 1250 g
// The item's digits are looked up among the barcodes, like any code: the shop gives each
// weighed product the number its scale prints as one more barcode.
// `quantity` of what comes back is the weight, in thousandths of the product's unit.
export type Label = { found: Found; grams: number } | { problem: 'check_digit' | 'unknown_item' | 'not_weighed' | 'no_weight' };
export function byLabel(code: string): Label | null {
  const prefix = setting('scale.weight_label_prefix', '') as string;
  if (!prefix || !/^\d{13}$/.test(code) || !code.startsWith(prefix)) return null;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(code[i]) * (i % 2 === 0 ? 1 : 3);
  if ((10 - (sum % 10)) % 10 !== Number(code[12])) return { problem: 'check_digit' };
  const digits = setting('scale.weight_label_item_digits', 5) as number;
  const found = byBarcode(code.slice(2, 2 + digits));
  if (!found) return { problem: 'unknown_item' };
  if (!found.gramsPerUnit) return { problem: 'not_weighed' };
  const grams = Number(code.slice(2 + digits, 12));
  if (!grams) return { problem: 'no_weight' };
  // Whole-number arithmetic: grams to thousandths of the unit. 1250 g of a kg item is 1250; of a g item, 1,250,000.
  return { found: { ...found, quantity: Math.round((grams * 1000) / found.gramsPerUnit) }, grams };
}
```

**What to notice.**

- **The pattern is two settings**, so a shop is set up without a release: the two digits its labels start with (20 to 28; 29 is the shop's own printed barcodes since chapter 3; empty means no labels), and how many digits name the item (5 or 6). Not fewer than 5, because the item's digits are looked up as a barcode and a barcode has at least five.
- **The item's digits are one more barcode on the product.** Nothing new in the catalogue: the shop types the number its scale prints for onions into the product's barcodes.
- **Whole numbers only.** Grams become thousandths of the product's unit through the unit's `gramsPerUnit`; 1,250 g of a kilo item is the quantity 1250.
- **A label that cannot be used says why:** misread (check digit), an item number nobody knows, an item not sold by weight, no weight on it.

**Around it.**

| File | What changed |
| --- | --- |
| `src/basket.ts`, `scan` | A product's own barcode first, then a scale label, then a receipt's code |
| `src/basket.ts`, `add` | A weighed item with no weight is not added: the notice `weigh` makes the screen ask. A weighed line is always its own line |
| `src/db.ts`, `migrate` | `units` gained `grams_per_unit`. "create table if not exists" adds no column, and the feed passed those rows long ago: the column is added and the cursor forgotten, so the next sync writes every row again, whole |
| `src/sync.ts` | Writes the unit's grams |

## 21.5 The screens

**The file to understand:** `src/ui/Till.tsx`, the four new sheets.

```tsx
// ---------- parking a sale, and bringing one back ----------
const LABEL_PROBLEMS: Record<'check_digit' | 'unknown_item' | 'not_weighed' | 'no_weight', Word> = { check_digit: 'lblCheck', unknown_item: 'lblUnknown', not_weighed: 'lblNotWeighed', no_weight: 'lblNoWeight' };

function HoldSheet({ onHold, onCancel }: { onHold: (name: string) => void; onCancel: () => void }) {
  const { t } = useWords();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const go = () => { Keyboard.dismiss(); setBusy(true); onHold(text); };
  return (
    <Sheet>
      <Text style={s.barTitle}>{t('holdTitle')}</Text>
      <TextInput testID="hold-name" style={s.search} value={text} onChangeText={setText} placeholder={t('holdName')} placeholderTextColor="#8a93a0" maxLength={60} returnKeyType="done" onSubmitEditing={go} />
      <View style={s.rowButtons}>
        <Button id="hold-cancel" quiet label={t('cancel')} disabled={busy} onPress={onCancel} />
        <Button id="hold-confirm" big grow label={t('hold')} disabled={busy} onPress={go} />
      </View>
    </Sheet>
  );
}

// `busy`: there is a sale in the basket; nothing can be brought back on top of it.
function HeldSheet({ busy, onTaken, onCancel }: { busy: boolean; onTaken: (missing: number) => void; onCancel: () => void }) {
  const { t } = useWords();
  const [list, setList] = useState<{ held: held.Held[]; asked: boolean } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [taking, setTaking] = useState(false);
  const load = () => held.list().then(setList).catch((e) => setMessage((e as Error).message));
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const take = (h: held.Held) => {
    setTaking(true); setMessage(null);
    held.take(h).then((r) => onTaken(r.missing)).catch((e) => {
      setTaking(false);
      setMessage(e instanceof held.Taken ? t('heldTaken') : e instanceof held.NeedsConnection ? t('heldNeedsConnection') : (e as Error).message);
      load();
    });
  };
  return (
    <Sheet>
      <Text style={s.barTitle}>{t('heldTitle')}</Text>
      {busy ? <Text style={[s.notice, s.bad]} testID="held-busy">{t('heldBasketFirst')}</Text> : null}
      {message ? <Text style={[s.notice, s.bad]} testID="held-message">{message}</Text> : null}
      {list && !list.asked ? <Text style={s.notice} testID="held-offline">{t('heldOffline')}</Text> : null}
      {list && !list.held.length ? <Text style={s.hint} testID="held-none">{t('noneHeld')}</Text> : null}
      {(list?.held ?? []).map((h, i) => (
        <Pressable key={h.id} testID={`held-${i}`} style={s.result} disabled={busy || taking} onPress={() => take(h)}>
          <View style={s.grow}><Text style={s.resultNo} numberOfLines={1} testID={`held-${i}-name`}>{h.name}</Text><Text style={s.lineSub} testID={`held-${i}-info`}>{clock(h.at)} · {h.where === 'here' ? t('here') : h.where} · {h.lines}</Text></View>
          <Text style={s.linePrice}>{money(h.total)}</Text>
        </Pressable>
      ))}
      <View style={s.rowButtons}><Button id="held-cancel" quiet label={t('cancel')} disabled={taking} onPress={onCancel} /></View>
    </Sheet>
  );
}

function BuyerSheet({ now, required, onSet, onCancel }: { now?: basket.Buyer; required: boolean; onSet: (buyer: basket.Buyer | null) => void; onCancel: () => void }) {
  const { t } = useWords();
  const [who, setWho] = useState(now?.name ?? '');
  const [bin, setBin] = useState(now?.bin ?? '');
  const ready = who.trim().length > 0 && basket.validBin(bin);
  return (
    <Sheet>
      <Text style={s.barTitle}>{t('buyer')}</Text>
      {required ? <Text style={[s.notice, s.bad]} testID="buyer-needed">{t('buyerNeeded')}</Text> : null}
      <TextInput testID="buyer-name" style={s.search} value={who} onChangeText={setWho} placeholder={t('buyerName')} placeholderTextColor="#8a93a0" maxLength={120} autoCorrect={false} />
      <TextInput testID="buyer-bin" style={s.search} value={bin} onChangeText={(v) => setBin(v.replace(/\D/g, '').slice(0, 13))} placeholder={t('buyerBin')} placeholderTextColor="#8a93a0" keyboardType="number-pad" maxLength={13} />
      <View style={s.rowButtons}>
        <Button id="buyer-cancel" quiet label={t('cancel')} onPress={onCancel} />
        {now && !required ? <Button id="buyer-remove" quiet label={t('remove')} onPress={() => onSet(null)} /> : null}
        <Button id="buyer-save" big grow label={t(required ? 'cash' : 'save')} disabled={!ready} onPress={() => { Keyboard.dismiss(); onSet({ name: who.trim(), bin }); }} />
      </View>
    </Sheet>
  );
}

// An item that is not in the catalogue (POS-033): its name, its price for one, the VAT it carries.
function OpenSheet({ onAdd, onCancel }: { onAdd: (item: basket.OpenItem) => void; onCancel: () => void }) {
  const { t } = useWords();
  const choices = useMemo(() => vatChoices(), []);
  const [what, setWhat] = useState('');
  const [text, setText] = useState('');
  const [vat, setVat] = useState<string | undefined>(choices.find((c) => c.usual)?.id);
  const price = text ? parse(text, 2) : 0;
  return (
    <Sheet>
      <Text style={s.barTitle}>{t('openItem')}</Text>
      <TextInput testID="open-name" style={s.search} value={what} onChangeText={setWhat} placeholder={t('openName')} placeholderTextColor="#8a93a0" maxLength={120} returnKeyType="done" />
      <View style={s.rowButtons}>
        {choices.map((c) => <Button key={c.id} id={`open-vat-${c.key}`} small quiet={vat !== c.id} label={c.exempt ? t('vatExempt') : `${t('vatWord')} ${c.rate / 100}%`} onPress={() => setVat(c.id)} />)}
      </View>
      <Text style={s.label}>{t('price')}</Text>
      <Text style={s.huge} testID="open-price">৳ {text || '0'}</Text>
      <Keypad id="open" value={text} onChange={setText} decimals={2} />
      <View style={s.rowButtons}>
        <Button id="open-cancel" quiet label={t('cancel')} onPress={onCancel} />
        <Button id="open-confirm" big grow label={t('ok')} disabled={!what.trim() || price <= 0} onPress={() => { Keyboard.dismiss(); onAdd({ name: what.trim(), price, ...(vat ? { vatItemId: vat } : {}) }); }} />
      </View>
    </Sheet>
  );
}
```

**What to notice.**

- A basket nobody names is called by the time it was parked: the cashier presses Hold twice and serves the next customer.
- The held list says where each basket is (this terminal, or the other one's code), and says so when there was no connection and it can show only its own.
- Above the threshold the Cash button opens the buyer sheet first, and its confirm button reads Cash: the cashier is still paying, with one question in between.
- The BIN field takes digits only and Save stays off until there are thirteen.
- The sheet that asks for a weight is the quantity sheet with a title: item, price per unit.

## 21.6 On the device

Sunmi V2s, cashier Karim, everything through the screen's own controls. A product was added for this: "Onion (loose)", sold by weight at 85.50 a kilo, with the barcodes `8949990000017` and, for the scale, `00123`; the shop's `scale.weight_label_prefix` set to `21`. Scans were sent from the computer.

**Weight.**

```text
scan 8949990000017          the sheet: "Onion (loose) · 85.50 / kg"; typed 1.25 -> line 106.88, to pay ৳ 107.00
scan 2100123004751          Added: Onion (loose)   (0.475 kg, 40.61)
scan 2100123004751 again    a line of its own; to pay ৳ 188.00
scan 2100999004756          Scale label not read (2100999004756): its item number is not in the catalogue
scan 2100123004752          Scale label not read (2100123004752): misread, scan it again
```

**An item not listed, a buyer on request, parked, brought back, paid.** "Gift bag" at 20 with the shop's usual VAT: to pay ৳ 208.00. Buyer "Karim Traders": with seven digits of a BIN the sheet stays open; with thirteen it saves. Hold, named "Mr Karim":

```text
after hold: to pay ৳ 0.00 | Held · 1
next customer in the basket, Held opened: "Finish or hold the sale in the basket first" | Mr Karim  01-12 01:10 · this terminal · 4
next customer paid; Held, tap: Onion (loose) 1.25 ... to pay ৳ 208.00 | Buyer Karim Traders
backend: DH01-T1-2627-003029 | 20810 | Karim Traders | 1234567890123
         held_sales: Mr Karim | 4 lines | held at T1 | taken by T1
```

**The other terminal** (a script on the computer, bound as a second terminal of the shop; the backend gave it the code T3).

```text
parked there, seen here:    From the handheld | 01-12 01:13 · T3 · 2      tap -> to pay ৳ 25.00; the other terminal's list: []
parked here, taken there:   the other terminal's list: [('01:14', 'T1', 1, 1037)] -> it takes it
                            tap here -> "Already taken at the other terminal"; the list: "No sale is held"
one item unknown here:      tap -> to pay ৳ 25.00 | "1 item(s) could not be put back: no longer on sale here"
```

**No connection** (`adb reverse --remove tcp:3000`). Parked as "Offline"; the list says "No connection: only sales held on this terminal are shown"; brought back, paid (৳ 11.00). After the connection returned:

```text
POSITIVE_STATUS {"online":true,...,"waiting":0,...,"refused":[]}
held_sales: Offline | 1 line | held at T1 | taken by T1
```

**The buyer, required.** One line of rice, quantity typed.

```text
2500 x 10.00   to pay ৳ 25,000.00   Cash -> the payment sheet (not above the threshold)
2501 x 10.00   to pay ৳ 25,010.00   Cash -> "An invoice of this amount needs the buyer's name and BIN"
               name and 13 digits, then the same button -> the payment sheet, ৳ 25,010.00
POSITIVE_PAID {"invoiceNo":"DH01-T1-2627-003031","asked":"stored","receiptStartedMs":563,"printed":true,"tries":1}
backend: DH01-T1-2627-003031 | 2501000 | Rahman Stores Ltd | 0012345678901 | flags []
```

Its receipt was drawn for 58 mm and looked at (`posdev://run/draw-sale`): the buyer and "BIN: 0012345678901" under the cashier, `2501 pc x 10.00`, 25,010.00.

What was staged or not done by hand: the second terminal was a script; the scans came from the computer; no label came off a real scale; the receipt of the weighed sale was printed but not looked at.

## Mistakes found while building

| What went wrong | How it showed | Fix |
| --- | --- | --- |
| A setting saved as the text `"21"` came back as the number `21` | The new test of the scale prefix: `expected 21 to be '21'` | The column is jsonb; Drizzle reads any text it gets back once more in case it is JSON, and `21` is. No setting until now had a text value made of digits. `asStored` in the settings service gives the value back as its setting means it. Present since chapter 2 |
| Item numbers of 4 digits were allowed in the setting | Reasoning, before any run: the item's digits are looked up as a barcode, and a barcode has 5 to 14 | The setting takes 5 or 6 |
| The handheld showed one basket line | A screenshot, after the new row of buttons | Two long labels have short forms on a narrow screen. It still shows about a line and a half: the handheld's own layout is chapter 26 |
| A line "not found" by the check | `line-2-remove` did not exist | Not the product: a list draws only the rows on screen, and the check asked for one below. The check now reads the totals |

## Versions pinned in this chapter

None.

## Alternatives rejected

| Instead of | I considered | Why not |
| --- | --- | --- |
| A table of its own for parked baskets | A sale with a status "held" | A sale has a number, a shift, VAT and stock, and every report would have to learn to skip it |
| One conditional `update` | A lock, or a version column on the row | The condition is the lock, and it cannot be forgotten by a caller |
| Bringing our own basket back without a yes | Refusing with no connection | The customer is standing there and the basket is on this terminal. The requirement says kept on the terminal |
| Parking the cart | Parking the priced result | Prices change; a result priced an hour ago would be sold at an old price or refused at payment |
| The scale's item number as a barcode of the product | A new field "scale code" | It is looked up exactly as a barcode is, and the catalogue, the feed and the index for it exist |
| Asking for the buyer when Cash is pressed | Asking when the total crosses the threshold | The basket crosses it and comes back as lines are added and removed; the question belongs to the moment of paying |
| A weighed line never merges | Adding weights of the same item together | Two packs are two packs on the receipt and when one comes back |

## Left open

- **Price labels**, and which of the two the pilot shop's scale prints.
- **A live scale** when one is on the desk.
- **Held sales when a shift is closed**: nothing warns that baskets are still parked, and nothing ever discards one. A day's end should say so.
- **Both terminals bringing the same basket back while one is offline** (step 21.2): recorded, not prevented.
- **The handheld's till** shows too little of the basket (chapter 26).
- For the owner's hand, with the ones from chapter 20, in `HANDOFF.md`: a real label from a scale; two real terminals parking for each other; the printed receipt of a sale with a weighed line, an item not listed and a buyer, on 58 and 80 mm.

## The prompt that builds this chapter

For a Claude session with a terminal on the Mac, the repository at tag `ch20`, the backend able to run and one Sunmi device on USB:

```text
Read HANDOFF.md, CLAUDE.md and docs/chapters/chapter-20-returns.md; the Product Requirements
POS-025, POS-030, POS-033, POS-059, POS-109, TAX-04, TAX-11, AC-03, AC-07. Build chapter 21, "The
rest of an ordinary sale", as one commit "ch21: the rest of an ordinary sale", tagged ch21, in the
owner's name only. Do not push.

Backend. (1) Parked sales: table held_sales (id from the terminal, shop, terminal, heldBy, name,
basket jsonb = { cart, buyer? } with chapter 4's cartDto, lines, total, heldAt, takenByTerminalId,
takenBy, takenAt), migration by drizzle-kit; HeldSaleService with hold (said twice: the first
stands), list (what waits in the shop, with the terminal's code), take (one UPDATE ... WHERE
taken_at IS NULL RETURNING; the same terminal again gets the same answer; another gets
HELD_SALE_TAKEN with the terminal that has it; unknown HELD_SALE_NOT_FOUND); routes GET
/held-sales, PUT /held-sales/:id, PUT /held-sales/:id/take; a bound terminal is all it needs; audit
both. (2) Settings scale.weight_label_prefix ('' or 20 to 28) and scale.weight_label_item_digits
(5 or 6). (3) Tests in test/held.e2e-spec.ts, including two terminals taking at the same instant
and another shop. If a text setting made of digits comes back as a number, find out why and fix it
in the settings service.

App. (1) db.ts: table held; units.grams_per_unit added to existing databases by alter table, and
the sync cursor forgotten so the catalogue is fetched again. (2) catalogue.ts: Found gains
priceMethod and gramsPerUnit; byVariant; byLabel(code) from the two settings (check digit, item
digits looked up as a barcode, grams to thousandths of the unit, a reason when it cannot be used);
vatChoices. (3) basket.ts: open lines (addOpen), a buyer (setBuyer, validBin, buyerRequired against
tax.buyer_details_threshold), parked() and unpark() (leaving out and counting what is not on sale
here), add() refusing a weighed item without a weight with the notice "weigh", weighed lines never
merged, scan(): barcode, then label, then receipt. (4) terminal.ts: buyer in a sale; holdSale (the
held row and the PUT document in one transaction); heldGone(id, tell). (5) held.ts: list (ours,
and the backend's when it answers within 3 s; ours that the backend received and no longer lists
are gone), hold, take (ours: ask, and only HELD_SALE_TAKEN stops it, otherwise queue the take;
theirs: only on the backend's word). (6) till.ts and returns.ts refuse to sell when a buyer is
required and missing; receipt.ts prints the buyer. (7) Till.tsx: Hold, Held (with the count),
Buyer, Item not listed; the four sheets; the weight sheet; Cash opening the buyer sheet first above
the threshold. Words in English and Bangla.

Prove on a device through the screen's own controls, with a product sold by weight added to the
shop and a script on the computer bound as the shop's second terminal: a weight typed; a label
read, read twice, with an unknown item, misread; an item not listed; a buyer on request with a
short BIN refused; park with a basket of all of these, serve another customer, bring it back, pay,
read the sale and the held_sales row at the backend; parked there and taken here; parked here and
taken there, then tapped here; a basket with an item unknown here; parked and brought back with
no connection, then the queue empty and the backend knowing; 2500 x 10.00 not asking for a buyer
and 2501 asking; draw that receipt and look at it. Look at every new sheet on the handheld.

Finish: type-check, lint, all tests three times; docs/chapters/chapter-21-ordinary-sale.md as a
tutorial in the form CLAUDE.md describes, ending with this prompt; HANDOFF.md (with the owner's
hand tests of chapters 20 and 21 in one list), CLAUDE.md, README.md updated; stop the servers; tell
the owner what to push.
```

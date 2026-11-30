# Chapter 20: Goods come back

A customer brings something back. The till finds the sale (by the code on the receipt, by its number, or from the list of recent sales), the cashier picks what came back, and the terminal makes a credit note: numbered on the terminal, stored before the drawer opens, printed, sent later. Or the customer swaps it for something else, and only the difference changes hands. All of it works with no connection for a sale this terminal made.

Tag `ch20`. The backend did not change: refunds, exchanges and credit notes have been there since chapter 7. This chapter is the terminal's side of them.

**How to read this chapter.** As before. The checks need the backend, Metro and one device on USB. They were run on a Sunmi V2s (58 mm paper).

```bash
git diff --stat ch19 ch20
git show ch20:apps/pos/src/returns.ts
```

Paths are inside `apps/pos/` unless they start with another top folder.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| A refund against the original sale, whole or part, never more than was sold; amounts taken from what the sale recorded, not priced again (section 6.4) | 20.1, 20.2 |
| A refund with no connection on the terminal that made the sale, "because only that terminal holds it" (section 6.4) | 20.2, 20.6 |
| A refund needs the REFUND permission, or a manager's PIN | 20.3, 20.6 |
| Returned goods go back on the shelf or are written off | 20.3, 20.6 |
| A credit note is printed and names the invoice it corrects (section 7.2, TAX-06) | 20.4 |
| An exchange is a credit note and a new invoice joined by a credit; only the difference is paid (POS-130, TAX-12) | 20.2, 20.6 |
| The shift's expected cash counts what refunds took out of the drawer | 20.5, 20.6 |

Not in this chapter, and why:

- **Voiding a sale** (POS-127, AC-11). A void is for a sale that got its number and was then not paid. The till sells only for cash, and a cash sale gets its number in the same step that records it as paid: there is never a numbered, unpaid sale on a terminal to void. That changes the day a payment can be started and not finished (a QR the customer walks away from, a card that is declined). The void belongs with those payments: chapter 22, and chapter 32 for the providers. Nothing was built for it here rather than a button that can never be pressed.
- **Refunds to anything but cash.** The till takes only cash, so it gives back only cash. A sale paid another way comes with chapter 22.
- **Refunding a sale from another shop**, and store credit: chapters 27 and 29.
- **Weighed lines.** The screen steps a line by one whole unit. Weighed items reach the till in chapter 21 and bring their own way of entering a quantity.

| Step | What it does | The file to understand |
| --- | --- | --- |
| 20.1 | A credit note is a document the terminal makes | `src/terminal.ts` |
| 20.2 | Finding the sale; money back; an exchange | `src/returns.ts` |
| 20.3 | The screens | `src/ui/Till.tsx` |
| 20.4 | The credit note on paper | `packages/documents/src/receipt.ts` |
| 20.5 | The drawer adds up | `src/terminal.ts` |
| 20.6 | On the device | (the check) |

---

## 20.1 A credit note is a document the terminal makes

**Why.** Chapter 12 settled how the terminal makes anything: one row in `documents` holding the request itself, its number taken from the terminal's own counter in the transaction that stores it, sent later by the queue under its own id. A refund follows the same road. There is no "online refund": the connection only decides when the backend sees it.

**The file to understand:** `src/terminal.ts`, the part about refunds.

```ts
// ---------- a refund ----------
// What the terminal knows of a sale it is taking goods back for: its own stored sale, or one the
// backend sent. Each line carries what the sale RECORDED and how much of it has come back already.
export interface KnownLine extends RecordedLine { lineId: string; name: string; nameBn?: string | null; unit?: string | null; returned: number }
export interface KnownSale { id: string; invoiceNo: string; at: string; pricesIncludeVat: boolean; total: number; lines: KnownLine[]; local: boolean }
export interface RefundPick { lineId: string; quantity: number }
export interface RefundInput {
  sale: KnownSale;
  picks: RefundPick[];
  stock: 'restock' | 'write_off'; // back on the shelf, or not fit to sell
  reason: string;
  approvedBy?: string; // the manager who allowed it, when the person at the till may not refund
  // An exchange: this much of the refund is not paid out but is a credit towards that new sale.
  exchange?: { saleId: string; credit: number };
}

// The amounts of a refund, from what the sale recorded (never priced again: requirements 6.4).
// The same function the backend checks them with: refundLine of packages/pricing.
export function refundAmounts(sale: KnownSale, picks: RefundPick[]) {
  const lines = picks.filter((p) => p.quantity > 0).map((p) => {
    const line = sale.lines.find((l) => l.lineId === p.lineId)!;
    return { lineId: p.lineId, quantity: p.quantity, name: line.name, nameBn: line.nameBn, unit: line.unit, amounts: refundLine(line, line.returned, p.quantity, sale.pricesIncludeVat) };
  });
  return { lines, totals: refundTotals(lines.map((l) => l.amounts)) };
}

// A credit note, from picked lines to stored document. Like a sale: its number is taken from
// this terminal's own sequence in the transaction that stores it, and it is sent later, after
// the sale it belongs to (the queue is in order of making).
export async function makeRefund(input: RefundInput) {
  const at = new Date();
  const { lines, totals } = refundAmounts(input.sale, input.picks);
  if (!lines.length) throw new Error('nothing was picked to return');
  if (!input.reason.trim()) throw new Error('say why');
  const cash = one<{ id: string }>("select id from payment_methods where type = 'cash'")!.id;
  const unit = JSON.parse(one<{ value: string }>("select value from settings where key = 'payment.cash_rounding_unit'")!.value) as number;
  const credit = input.exchange?.credit ?? 0;
  if (credit > totals.total) throw new Error('the exchange credit is more than the refund');
  const inCash = totals.total - credit; // what leaves the drawer
  const rounding = cashRounding(inCash, unit);

  const fy = fiscalYearOf(at);
  const serial = (one<{ value: number }>("select value from counters where kind = 'credit_note' and fiscal_year = ?", [fy])?.value ?? 0) + 1;
  const creditNoteNo = formatCreditNoteNo(need('shopCode'), need('terminalCode'), fy, serial);
  const id = uuid();
  await store('refund', id, `/refunds/${id}`, {
    saleId: input.sale.id, shiftId: need('shiftId'), employeeId: need('employeeId'), offline: true,
    kind: input.exchange ? 'exchange' : 'refund', creditNoteNo, refundedAt: at.toISOString(), reason: input.reason.trim(),
    lines: lines.map((l) => ({ lineId: l.lineId, quantity: l.quantity, stock: input.stock, amounts: l.amounts })),
    totals: { amount: totals.amount, base: totals.base, sd: totals.sd, vat: totals.vat, total: totals.total },
    payments: [
      ...(credit ? [{ exchangeSaleId: input.exchange!.saleId, amount: credit }] : []),
      ...(inCash ? [{ methodId: cash, amount: inCash, rounding }] : []),
    ],
    ...(input.approvedBy ? { approvals: [{ permission: 'REFUND', approvedBy: input.approvedBy }] } : {}),
    // For this terminal's own use (the printed credit note); the backend does not read them.
    invoiceNo: input.sale.invoiceNo, names: Object.fromEntries(lines.map((l) => [l.lineId, { name: l.name, nameBn: l.nameBn ?? null, unit: l.unit ?? null }])),
  }, creditNoteNo, [["insert or replace into counters (kind, fiscal_year, value) values ('credit_note', ?, ?)", [fy, serial]]]);
  return { id, creditNoteNo, total: totals.total, credit, cashBack: inCash + rounding, rounding };
}
```

**What to notice.**

- `refundAmounts` calls `refundLine` and `refundTotals` of `packages/pricing`: the functions the backend checks a refund with. A line's refund is its share of what the sale recorded, and the last unit to come back takes whatever is left, so three part refunds of a line add up to the line exactly. The terminal never prices a returned item again.
- The counter `credit_note` is raised in the same `executeBatch` that stores the document (the last argument of `store`). A kill between the two cannot happen: there is no "between".
- `payments` has at most two entries: the part used by an exchange (`exchangeSaleId`), and the part paid out in cash. Cash rounding is worked out on the cash part only and recorded on it; the credit note's own total and VAT stay exact.
- `invoiceNo` and `names` are in the stored body for the terminal's own printing. The backend's request schema does not read them.
- The refund is stored `offline: true`: it happened, the customer has the money. The backend stores it and flags what it does not like; it cannot refuse it.

**Around it.**

| File | What changed |
| --- | --- |
| `src/terminal.ts`, `SaleExtras` | `id` (a sale can be given the id it will have before it is made) and `exchange: { refundId, amount }`: the sale's payments become the exchange credit plus cash for the rest |

**Check.** The refunds of step 20.6 at the backend, each with the number the terminal gave it.

## 20.2 Finding the sale; money back; an exchange

**Why.** Three things need a place that is not a screen: where a sale is looked for, the order in which a refund happens, and how an exchange's two documents are tied together. `till.ts` holds the order of a sale; this file holds the order of a return.

**The file to understand:** `src/returns.ts`, all of it.

```ts
import { creditNoteReceipt } from '@positive/documents';
import type { Cart, PricingResult } from '@positive/pricing';
import { api } from './api';
import * as basket from './basket';
import { meta, one, rows } from './db';
import { openDrawer, print, printerInfo } from './hardware';
import { receiptOptions } from './receipt';
import * as sender from './sender';
import { cashDue, cashier, printSale } from './till';
import { makeCashSale, makeRefund, refundAmounts, type KnownLine, type KnownSale, type RefundPick } from './terminal';

// Goods coming back: finding the sale, giving the money back, or swapping for something else.
//
// A sale made on this terminal is here whether or not it has been sent, so it can be refunded
// with no connection (requirements 6.4: "only on the terminal that made it, because only that
// terminal holds it"). A sale made anywhere else is found at the backend, which needs a connection.
const uuid = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => { const r = Math.floor(Math.random() * 16); return (c === 'x' ? r : (r % 4) + 8).toString(16); });

interface SaleBody { invoiceNo: string; cart: Cart; result: PricingResult; names?: Record<string, { name: string; nameBn?: string | null }> }
interface RefundBody { saleId: string; lines: { lineId: string; quantity: number }[] }

// The sales this terminal holds, newest first: for picking one without its receipt.
export const recentSales = (limit = 30) =>
  rows<{ id: string; number: string; made_at: string; body: string }>("select id, number, made_at, body from documents where kind = 'sale' order by seq desc limit ?", [limit])
    .map((d) => ({ id: d.id, invoiceNo: d.number, at: d.made_at, total: (JSON.parse(d.body) as SaleBody).result.totals.total }));

// How much of each line this terminal has already taken back (its own credit notes, sent or not).
function returnedHere(saleId: string) {
  const back = new Map<string, number>();
  for (const d of rows<{ body: string }>("select body from documents where kind = 'refund'")) {
    const r = JSON.parse(d.body) as RefundBody;
    if (r.saleId === saleId) for (const l of r.lines) back.set(l.lineId, (back.get(l.lineId) ?? 0) + l.quantity);
  }
  return back;
}

type AtBackend = { id: string; invoiceNo: string; soldAt: string; pricesIncludeVat: boolean; total: number; lines: (Omit<KnownLine, 'lineId' | 'returned'> & { lineId: string; returned: number })[] };

// Find a sale by its invoice number (typed, or scanned from the code on the receipt).
export async function findSale(invoiceNo: string): Promise<KnownSale | null> {
  const no = invoiceNo.trim().toUpperCase();
  const mine = one<{ id: string; body: string; made_at: string }>("select id, body, made_at from documents where kind = 'sale' and number = ?", [no]);
  // Ask the backend too when it can be asked: another terminal may have taken some of it back.
  const theirs = await api<AtBackend>(`/sales/by-invoice/${encodeURIComponent(no)}`, { timeoutMs: 3000 }).catch(() => null);
  if (mine) {
    const sale = JSON.parse(mine.body) as SaleBody;
    const here = returnedHere(mine.id);
    const units = new Map(rows<{ id: string; unit: string }>(`select v.id, u.symbol as unit from variants v join products p on p.id = v.product_id join units u on u.id = p.unit_id where v.id in (${sale.result.lines.map(() => '?').join(', ')})`, sale.result.lines.map((l) => l.variantId ?? '')).map((u) => [u.id, u.unit]));
    return {
      id: mine.id, invoiceNo: sale.invoiceNo, at: sale.cart.at, pricesIncludeVat: sale.result.pricesIncludeVat, total: sale.result.totals.total, local: true,
      lines: sale.result.lines.map((l) => ({
        lineId: l.id, name: sale.names?.[l.id]?.name ?? '?', nameBn: sale.names?.[l.id]?.nameBn, unit: l.variantId ? units.get(l.variantId) : null,
        quantity: l.quantity, gross: l.gross, promotionDiscount: l.promotionDiscount, manualDiscount: l.manualDiscount, orderDiscount: l.orderDiscount, amount: l.amount, base: l.base, sd: l.sd, vat: l.vat, total: l.total,
        // The larger of what we took back and what the backend knows of: neither can be less than the truth.
        returned: Math.max(here.get(l.id) ?? 0, theirs?.lines.find((t) => t.lineId === l.id)?.returned ?? 0),
      })),
    };
  }
  if (!theirs) return null;
  const here = returnedHere(theirs.id);
  return {
    id: theirs.id, invoiceNo: theirs.invoiceNo, at: theirs.soldAt, pricesIncludeVat: theirs.pricesIncludeVat, total: theirs.total, local: false,
    lines: theirs.lines.map((l) => ({ ...l, returned: Math.max(l.returned, here.get(l.lineId) ?? 0) })),
  };
}

export interface Returned { id: string; creditNoteNo: string; total: number; cashBack: number; printed: boolean; why?: string; newSale?: { id: string; invoiceNo: string; total: number; toPay: number; change: number } }
export interface ReturnInput { sale: KnownSale; picks: RefundPick[]; stock: 'restock' | 'write_off'; reason: string; approvedBy?: string }

// The credit note of a stored refund, laid out for this device's paper.
export async function creditNoteOf(id: string, reprint = false) {
  const d = one<{ body: string; number: string }>("select body, number from documents where id = ? and kind = 'refund'", [id])!;
  const r = JSON.parse(d.body) as { invoiceNo: string; refundedAt: string; reason: string; kind: string; lines: { lineId: string; quantity: number; amounts: { total: number } }[]; totals: { base: number; sd: number; vat: number; total: number }; payments: { methodId?: string; exchangeSaleId?: string; amount: number; rounding?: number }[]; names: Record<string, { name: string; nameBn: string | null; unit: string | null }> };
  const paid = r.payments.find((p) => p.methodId);
  const paper = (await printerInfo()).paper ?? 80;
  return creditNoteReceipt({
    shop: JSON.parse(meta('shop') ?? '{}'), creditNoteNo: d.number, invoiceNo: r.invoiceNo, at: r.refundedAt, cashier: cashier(), reason: r.reason, exchange: r.kind === 'exchange',
    lines: r.lines.map((l) => ({ ...r.names[l.lineId]!, quantity: l.quantity, total: l.amounts.total })), totals: r.totals,
    credit: r.payments.find((p) => p.exchangeSaleId)?.amount ?? 0, cash: paid?.amount ?? 0, rounding: paid?.rounding ?? 0, reprint,
  }, receiptOptions(paper));
}
const printCreditNote = async (id: string) => print(await creditNoteOf(id));

// Money back. The order is the till's order: recorded (and numbered), then the drawer, then the paper.
export async function refund(input: ReturnInput): Promise<Returned> {
  const made = await makeRefund(input);
  if (made.cashBack > 0) await openDrawer();
  const printed = await printCreditNote(made.id);
  sender.kick();
  return { id: made.id, creditNoteNo: made.creditNoteNo, total: made.total, cashBack: made.cashBack, printed: printed.ok, why: printed.why };
}

// What an exchange would come to, before anyone commits to it: what comes back against what is
// in the basket now.
export function exchangeQuote(sale: KnownSale, picks: RefundPick[]) {
  const back = refundAmounts(sale, picks).totals.total;
  const out = basket.get().result?.totals.total ?? 0;
  const credit = Math.min(back, out);
  return { back, out, credit, toPay: cashDue(out - credit), cashBack: cashDue(back - credit) }; // one of the last two is 0
}

// An exchange: a credit note for what comes back and a new invoice for what goes out, joined by
// a credit; only the difference changes hands (POS-130, TAX-12). There is no third document.
// The credit note is made first, made out to the id the new sale will have; the queue sends
// them in that order, which is the order the backend needs.
export async function exchange(input: ReturnInput, tendered?: number): Promise<Returned> {
  const quote = exchangeQuote(input.sale, input.picks);
  if (!basket.get().lines.length) throw new Error('nothing in the basket to exchange for');
  if (basket.needs().length) throw new Error('the basket needs a manager first');
  const saleId = uuid();
  const b = basket.get();
  const made = await makeRefund({ ...input, exchange: { saleId, credit: quote.credit } });
  const sale = await makeCashSale(basket.cart(b), { id: saleId, exchange: { refundId: made.id, amount: quote.credit }, tendered: quote.toPay ? tendered : undefined, approvals: basket.approvals(b), names: basket.names(b) });
  basket.clear();
  if (made.cashBack > 0 || sale.due > 0) await openDrawer();
  const printed = await printCreditNote(made.id);
  await printSale(sale.id, 3);
  sender.kick();
  return { id: made.id, creditNoteNo: made.creditNoteNo, total: made.total, cashBack: made.cashBack, printed: printed.ok, why: printed.why, newSale: { id: sale.id, invoiceNo: sale.invoiceNo, total: sale.total, toPay: sale.due, change: sale.change } };
}
```

**What to notice.**

- **Where a sale is looked for.** First in this terminal's own documents, where a sale is whether or not it was ever sent. The backend is asked as well, with a 3 second limit, because another terminal may have taken part of the sale back. What has come back already is the larger of the two answers: neither can be more than the truth, so the larger is the safer.
- **A sale from another terminal needs a connection.** There is nothing to refund from otherwise. The cashier is told so in those words.
- **The order of a refund** is the order of a sale: recorded and numbered, then the drawer, then the paper. A credit note that fails to print still exists; the screen says so and the sale's "came back" count already includes it.
- **An exchange is two documents and no third.** The credit note is made first and names the id the new sale will have; the sale is then made with that id and names the credit note. The queue sends in the order of making, which is the order the backend needs: the credit note must exist before a sale can be paid with it.
- **`exchangeQuote`** is what the screen shows before anyone commits: what comes back, what goes out, the credit (the smaller of the two), and then either what the customer pays or what the customer is given. One of the two is always zero.

**Around it.**

| File | What changed |
| --- | --- |
| `src/basket.ts` | A scanned code that is no product but reads as an invoice number becomes the notice `invoice`. While the till is asking "which sale?", that one kind of scan is let through the hold that drops every other scan |
| `src/till.ts` | The shift report is given `cashRefunds` |

## 20.3 The screens

**Why.** A cashier with a customer and a bag in front of them has to answer four things: which sale, which items, do they go back on the shelf, why. The screen asks exactly those and holds no rule: every amount it shows comes from `refundAmounts` and `exchangeQuote`.

**The file to understand:** `src/ui/Till.tsx`, the `Return` sheet.

```tsx
function Return({ sale, hasBasket, onRefund, onExchange, onCancel }: { sale: KnownSale; hasBasket: boolean; onRefund: (input: ReturnInput) => void; onExchange: (input: ReturnInput) => void; onCancel: () => void }) {
  const { t, name } = useWords();
  const [picked, setPicked] = useState<Record<string, number>>({});
  const [stock, setStock] = useState<'restock' | 'write_off'>('restock');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const left = (l: KnownSale['lines'][number]) => l.quantity - l.returned;
  const picks = sale.lines.map((l) => ({ lineId: l.lineId, quantity: picked[l.lineId] ?? 0 })).filter((p) => p.quantity > 0);
  const total = picks.length ? refundAmounts(sale, picks).totals.total : 0;
  const quote = picks.length && hasBasket ? exchangeQuote(sale, picks) : null;
  const ready = picks.length > 0 && reason.trim().length > 0 && !busy;
  const input: ReturnInput = { sale, picks, stock, reason };
  // A whole unit at a time, or whatever is left of a line sold by weight.
  const step = (l: KnownSale['lines'][number], by: number) => setPicked((p) => ({ ...p, [l.lineId]: Math.max(0, Math.min(left(l), (p[l.lineId] ?? 0) + by)) }));
  const nothing = sale.lines.every((l) => left(l) === 0);
  return (
    <Sheet>
      <Text style={s.barTitle} testID="return-title">{sale.invoiceNo} · {clock(sale.at)}</Text>
      {nothing ? <Text style={[s.notice, s.bad]} testID="return-nothing">{t('nothingLeft')}</Text> : null}
      {sale.lines.map((l, i) => (
        <View key={l.lineId} style={s.line}>
          <View style={s.grow}>
            <Text style={[s.lineName, s.flat]}>{name(l.name, l.nameBn)}</Text>
            <Text style={s.lineSub} testID={`return-${i}-info`}>{quantity(l.quantity)} {t('sold')}{l.returned ? ` · ${quantity(l.returned)} ${t('cameBack')}` : ''}</Text>
          </View>
          <Round id={`return-${i}-minus`} label="−" onPress={() => step(l, -1000)} />
          <View style={s.qty}><Text style={s.qtyText} testID={`return-${i}-qty`}>{quantity(picked[l.lineId] ?? 0)}</Text></View>
          <Round id={`return-${i}-plus`} label="+" onPress={() => step(l, 1000)} />
        </View>
      ))}
      <View style={s.rowButtons}>
        <Button id="return-all" small quiet label={t('all')} onPress={() => setPicked(Object.fromEntries(sale.lines.map((l) => [l.lineId, left(l)])))} />
        <Button id="return-restock" small quiet={stock !== 'restock'} label={t('restock')} onPress={() => setStock('restock')} />
        <Button id="return-writeoff" small quiet={stock !== 'write_off'} label={t('writeOff')} onPress={() => setStock('write_off')} />
      </View>
      <View style={s.rowButtons}>
        {RETURN_REASONS.map((r) => <Button key={r} id={`return-reason-${r}`} small quiet={reason !== t(r)} label={t(r)} onPress={() => setReason(t(r))} />)}
      </View>
      <TextInput testID="return-reason" style={s.search} value={reason} onChangeText={setReason} placeholder={t('reasonNeeded')} placeholderTextColor="#8a93a0" maxLength={200} />
      <Row label={t('refundTotal')} value={`৳ ${money(cashDue(total))}`} id="return-total" />
      {quote ? <Row label={quote.toPay ? t('customerPays') : t('giveBack')} value={`৳ ${money(quote.toPay || quote.cashBack)}`} id="return-exchange-difference" /> : null}
      <View style={s.rowButtons}>
        <Button id="return-cancel" quiet label={t('cancel')} disabled={busy} onPress={onCancel} />
        {hasBasket ? <Button id="return-exchange" label={t('exchangeFor')} disabled={!ready} onPress={() => { setBusy(true); onExchange(input); }} /> : null}
        <Button id="return-refund" big grow label={t('refundCash')} disabled={!ready} onPress={() => { setBusy(true); onRefund(input); }} />
      </View>
    </Sheet>
  );
}
```

**What to notice.**

- A line shows what was sold and what came back before; `+` stops at what is left. When nothing is left on any line the sheet says "Everything on this sale has come back already" and no button can be pressed.
- A reason is required (the backend requires it too). Three common ones are buttons; anything else is typed.
- "Exchange" appears only when there is something in the basket: the cashier scans what the customer takes instead, then opens Returns. The sheet then shows the difference before anything is recorded.
- The figure beside "To give back" is what leaves the drawer: the refund after cash rounding.

**Around it.**

| Part of `Till.tsx` | What it does |
| --- | --- |
| The bar button `till-returns`, and `openReturns` | Opens "Which sale?" for someone who may refund; otherwise the manager's PIN sheet first, as for the drawer (chapter 17). The manager's id travels in the credit note as an approval |
| `Find` | The number typed or scanned, or one of the last six sales tapped. The buttons are directly under the field so the keyboard does not cover them, and the keyboard's own search key does the same as Find |
| `ReturnedView` | The credit note's number, the new invoice's number for an exchange, the amount to hand over (or the change), whether it printed |
| The payment sheet | For an exchange where the customer pays, the ordinary payment sheet asks for the difference |

## 20.4 The credit note on paper

**Why.** A credit note is a tax document (TAX-06): it has its own number and names the invoice it corrects. It is made the way chapter 13 made the receipt: data blocks from one shared function for both paper widths, drawn as a picture on the device.

**The file to understand:** `packages/documents/src/receipt.ts`, the credit note.

```ts
// ---------- the credit note ----------
// Printed when goods come back (section 7.2, TAX-06). It names the invoice it corrects.
export interface CreditNoteData {
  shop: SaleReceiptData['shop'];
  creditNoteNo: string;
  invoiceNo: string; // the sale the goods were bought on
  at: string;
  cashier?: string | null;
  reason: string;
  exchange: boolean;
  lines: { name: string; nameBn?: string | null; quantity: number; unit?: string | null; total: number }[];
  totals: { base: number; sd: number; vat: number; total: number };
  credit: number; // taken up by the new sale of an exchange, not paid out
  cash: number; // paid out in cash, before rounding
  rounding: number;
  reprint?: boolean;
}

const CN_WORDS = {
  title: ['VAT Credit Note', 'ভ্যাট ক্রেডিট নোট'],
  number: ['Credit note', 'ক্রেডিট নোট নং'],
  against: ['For invoice', 'চালান নং'],
  date: ['Date', 'তারিখ'],
  cashier: ['Cashier', 'ক্যাশিয়ার'],
  reason: ['Reason', 'কারণ'],
  item: ['Returned', 'ফেরত পণ্য'],
  amount: ['Amount', 'মূল্য'],
  base: ['Excl. VAT', 'ভ্যাট ছাড়া মূল্য'],
  sd: ['Supplementary duty', 'সম্পূরক শুল্ক'],
  vat: ['VAT', 'ভ্যাট'],
  total: ['Total returned', 'মোট ফেরত'],
  credit: ['Used for the exchange', 'বদলে ব্যবহৃত'],
  cash: ['Paid back in cash', 'নগদে ফেরত'],
  rounding: ['Rounding', 'রাউন্ডিং'],
  reprint: ['REPRINT', 'পুনর্মুদ্রণ'],
  signature: ['Customer signature', 'ক্রেতার স্বাক্ষর'],
} as const;

export function creditNoteReceipt(d: CreditNoteData, o: ReceiptOptions): Receipt {
  const w = (key: keyof typeof CN_WORDS) => (o.language === 'en' ? CN_WORDS[key][0] : o.language === 'bn' ? CN_WORDS[key][1] : `${CN_WORDS[key][1]} / ${CN_WORDS[key][0]}`);
  const named = (en: string, bn?: string | null) => (o.language === 'en' || !bn ? en : o.language === 'bn' ? bn : `${bn}\n${en}`);
  const money = (n: number) => formatMoney(n, o);
  const pair = (left: string, right: string, bold = false, size?: Size): Block => ({ t: 'cols', size, cells: [{ text: left, w: 58, bold }, { text: right, w: 42, align: 'right', bold }] });
  // A number never breaks in two: a line of its own (as on the 58 mm sales receipt).
  const numbered = (label: string, no: string): Block[] => [{ t: 'text', text: label, bold: true }, { t: 'text', text: no, bold: true, align: 'right' }];
  const b: Block[] = [];
  b.push({ t: 'text', text: named(d.shop.name, d.shop.nameBn), align: 'center', bold: true, size: 'l' });
  if (d.shop.address) b.push({ t: 'text', text: d.shop.address, align: 'center', size: 's' });
  if (d.shop.bin) b.push({ t: 'text', text: `BIN: ${d.shop.bin}`, align: 'center' });
  b.push({ t: 'text', text: w('title'), align: 'center', bold: true });
  if (d.reprint) b.push({ t: 'text', text: w('reprint'), align: 'center', bold: true });
  b.push({ t: 'rule' });
  b.push(...numbered(w('number'), d.creditNoteNo));
  b.push(...numbered(w('against'), d.invoiceNo));
  b.push(pair(w('date'), formatDhaka(d.at, o)));
  if (d.cashier) b.push(pair(w('cashier'), d.cashier));
  b.push(pair(w('reason'), d.reason));
  b.push({ t: 'rule' });
  b.push({ t: 'cols', size: 's', cells: [{ text: w('item'), w: 60, bold: true }, { text: w('amount'), w: 40, align: 'right', bold: true }] });
  b.push({ t: 'rule', dashed: true });
  for (const l of d.lines) {
    b.push({ t: 'text', text: named(l.name, l.nameBn) });
    b.push(pair(`  ${formatQuantity(l.quantity, o)}${l.unit ? ' ' + l.unit : ''}`, `-${money(l.total)}`));
  }
  b.push({ t: 'rule' });
  b.push(pair(w('base'), `-${money(d.totals.base)}`));
  if (d.totals.sd) b.push(pair(w('sd'), `-${money(d.totals.sd)}`));
  b.push(pair(w('vat'), `-${money(d.totals.vat)}`));
  b.push({ t: 'rule', dashed: true });
  b.push(pair(w('total'), money(d.totals.total), true, 'l'));
  b.push({ t: 'rule' });
  if (d.credit) b.push(pair(w('credit'), money(d.credit)));
  if (d.cash) {
    b.push(pair(w('cash'), money(d.cash + d.rounding), true));
    if (d.rounding) b.push(pair(`  ${w('rounding')}`, `${d.rounding > 0 ? '+' : '-'}${money(Math.abs(d.rounding))}`, false, 's'));
  }
  b.push({ t: 'feed', lines: 2 });
  b.push({ t: 'text', text: `${w('signature')}: ______________` });
  return { paper: o.paper, blocks: b };
}
```

**What to notice.**

- The two numbers each have a line of their own. `DH01-T1-2627-CN000004` beside its label does not fit on 58 mm, and a number must never break in two.
- Amounts that came back are printed with a minus; the total and what was paid are printed as plain amounts under words that say what they are.
- "Paid back in cash" is the amount after rounding, with the rounding beneath it, as the sales receipt does for cash.

**Check.**

```bash
pnpm --filter @positive/documents test
```

```text
 Tests  19 passed (19)
```

Three of them are new: a refund in cash with rounding, an exchange (the credit line, no cash line), and the shift report's refund line.

## 20.5 The drawer adds up

**Why.** Chapter 15 made the terminal work out what should be in the drawer. A refund takes cash out; if the terminal did not count it, every shift with a refund would close "short" on the screen and correct at the backend.

**The file to understand:** `src/terminal.ts`, `expectedCash`.

```ts
// What should be in the drawer now, from this terminal's own documents: the float, plus what
// cash sales put in (their amounts as cash rounding changed them), minus what cash refunds took
// out, plus cash in, minus cash out.
// The backend works out the same figure from what was uploaded (chapter 5); the two must agree.
// null when the shift was not opened on this terminal (adopted after a reinstall): its float
// and its earlier sales are not here.
export function expectedCash(shiftId = meta('shiftId')) {
  if (!shiftId) return null;
  const opened = one<{ body: string }>("select body from documents where kind = 'shift' and id = ?", [shiftId]);
  if (!opened) return null;
  const float = (JSON.parse(opened.body) as { openingFloat: number }).openingFloat;
  const cashIds = new Set(rows<{ id: string }>("select id from payment_methods where type = 'cash'").map((m) => m.id));
  let cashSales = 0, sales = 0, cashIn = 0, cashOut = 0, opens = 0, cashRefunds = 0, refunds = 0;
  for (const d of rows<{ kind: string; body: string; path: string }>("select kind, body, path from documents where kind in ('sale', 'cash_movement', 'refund') order by seq")) {
    const body = JSON.parse(d.body);
    if (d.kind === 'sale' && body.shiftId === shiftId) { sales++; for (const p of body.payments as { methodId: string; amount: number; rounding?: number }[]) if (cashIds.has(p.methodId)) cashSales += p.amount + (p.rounding ?? 0); }
    // A refund belongs to the shift it was made in, whichever shift its sale was in.
    if (d.kind === 'refund' && body.shiftId === shiftId) { refunds++; for (const p of body.payments as { methodId?: string; amount: number; rounding?: number }[]) if (p.methodId && cashIds.has(p.methodId)) cashRefunds += p.amount + (p.rounding ?? 0); }
    if (d.kind === 'cash_movement' && d.path.startsWith(`/shifts/${shiftId}/`)) { if (body.type === 'in') cashIn += body.amount; else if (body.type === 'out') cashOut += body.amount; else opens++; }
  }
  return { float, sales, cashSales, refunds, cashRefunds, cashIn, cashOut, drawerOpenedByHand: opens, expected: float + cashSales - cashRefunds + cashIn - cashOut };
}
```

**What to notice.** Only the cash part of a refund counts, as rounding changed it: the credit of an exchange never touches the drawer. The backend works out the same figure from what was uploaded; step 20.6 compares the two.

## 20.6 On the device

Everything below was done on a Sunmi V2s through the screen's own controls, driven over USB by their ids, with the cashier Karim (no REFUND permission) signed in. The amounts in brackets are poisha as the backend stored them.

**Money back, by a cashier, allowed by a manager.** Sale `DH01-T1-2627-003023`: three rice and one lentil, 40.37, paid 40.00 in cash. Returns asks for a manager; Rahim's PIN; one rice, "Changed their mind", back on the shelf.

```text
Credit note · DH01-T1-2627-CN000003 | give back ৳ 10.00
backend: refund total 1000, approved by Rahim; stock movement refund +1000
```

**The rest of it, written off.** The same sale again shows "3 sold · 1 returned before". Everything, "Not fit to sell":

```text
Credit note · DH01-T1-2627-CN000004 | 30.37, paid back in cash 30.00 (rounding -0.37)
backend: lines write_off; stock movements refund and loss
```

A third time, the sheet says "Everything on this sale has come back already".

**An exchange where the customer pays.** One oil (10.74) back, three lentils (31.11) in the basket. The sheet shows "Customer pays ৳ 20.00"; paid with 100, change 80.

```text
Credit note · DH01-T1-2627-CN000005 | New invoice · DH01-T1-2627-003025
backend: refund payments: exchange 1074 (used)
         sale payments:   exchange 1074, cash 2037 rounding -37
```

**An exchange where the customer is given money.** Five rice (50.00, invoice 003026) back, one lentil (10.37) in the basket: "To give back ৳ 40.00".

```text
Credit note · DH01-T1-2627-CN000006 | New invoice · DH01-T1-2627-003027
backend: refund payments: exchange 1037 (used), cash 3963 rounding +37
         sale payments:   exchange 1037
```

**A sale this device does not hold, by its number.** `DH01-T1-2627-003005` was sold the day before on another device. Typed into "Which sale?":

```text
DH01-T1-2627-003005 · 30-11 16:50 | Lentil 2: 2 sold | Rice 1: 2 sold | Shampoo 15492: 1 sold
one lentil, Faulty:  Credit note · DH01-T1-2627-CN000007 | give back ৳ 10.00
```

The same for `003006` with the connection cut (`adb reverse --remove tcp:3000`):

```text
No such sale here. A sale from another terminal needs a connection.
```

**The code on a receipt.** Sent as a scan from the computer (`posdev://run/scan-DH01-T1-2627-003026`), at the till with nothing open: the manager's sheet ("A manager must allow a refund"), then the sale, straight away:

```text
DH01-T1-2627-003026 · 01-12 00:17 | 5 sold · 5 returned before
```

With "Which sale?" already open, a scanned receipt opens its sale; a scanned product is dropped as before:

```text
DH01-T1-2627-003005 · 30-11 16:50 | 2 sold · 1 returned before
POSITIVE_SCAN {"code":"8940110000014","source":"the computer","ignored":"the till was busy"}
```

**The shift.** The terminal's figure, then the drawer "counted" as exactly that, then the backend's summary of the same shift (`GET /v1/shifts/:id`):

```text
POSITIVE_EXPECTED {"float":100000,"sales":17,"cashSales":51100,"refunds":5,"cashRefunds":9000,"cashIn":0,"cashOut":0,"drawerOpenedByHand":0,"expected":142100}
Shift closed | Counted 1,421.00 | Expected 1,421.00 | No difference
backend: "refunds": 5, "refundTotal": 11148, "cashSales": 51100, "cashRefunds": 9000, "cashIn": 0, "cashOut": 0, "expectedCash": 142100, "difference": 0
```

The credit note was drawn for 58 mm and looked at on the screen (`posdev://run/draw-credit`), and each one above came out of the printer.

What was not done by a hand: the scans came from the computer, not from the V2s's own scanner or a gun, and nobody counted real cash.

## Mistakes found while building

| What went wrong | How it showed | Fix |
| --- | --- | --- |
| On the handheld the keyboard covered Find and Cancel | A screenshot: the field, the list, the keyboard, no buttons | The buttons sit directly under the field; the keyboard's search key finds too |
| The first tap on Find only closed the keyboard | The check tapped Find and nothing was looked up | The sheet's scroll view passes a tap to the button it lands on (`keyboardShouldPersistTaps="handled"`) |
| A receipt scanned by a cashier lost its number at the manager's PIN | After the PIN, "Which sale?" was empty | The number travels through the approval sheet |
| A receipt scanned while "Which sale?" was open was dropped | `POSITIVE_SCAN ... "ignored":"the till was busy"` | That one kind of scan is let through the hold; it never touches the basket |
| Recent sales wrapped their numbers over two lines on the handheld | The same screenshot | The number on one line, the time under it |
| Mine, not the product's: a key sent over USB opened React Native's developer menu and a later tap switched Fast Refresh off | Three checks ran against code that had not loaded and failed for no visible reason | The app was restarted. Before believing a failed check, make sure the device runs what was just written |

## Versions pinned in this chapter

None.

## Alternatives rejected

| Instead of | I considered | Why not |
| --- | --- | --- |
| Making the credit note on the terminal | Asking the backend to make it when there is a connection | Two ways of doing one thing, and the one used least (offline) would be the one tested least. Section 10 says the same of sales |
| The larger of "returned here" and "returned at the backend" | Trusting the backend when it answers | Its answer is behind by whatever this terminal has not sent yet |
| The credit note made first, naming the sale's id in advance | The sale first | The backend will not take a payment of kind exchange for a credit note it has never seen, and the queue sends in the order of making |
| No void button | A void that marks the last sale as not paid | For a cash sale that is a refund with a different name and no credit note. The requirement is about a number issued and not used; see "Not in this chapter" |
| A required reason with three buttons | A free field only | It would be left as "." by the second day |
| Letting only receipt scans through an open "Which sale?" | Lifting the hold for every scan while it is open | A product scanned behind an open sheet would change a basket nobody is looking at |

## Left open

- **The owner's hand:** scan a printed receipt's code with the V2s's own scanner or a gun and see Returns open; read a printed credit note and the refund line of a printed shift report on 58 mm and on 80 mm.
- **The Bangla wording** of the returns screens (`src/ui/words.ts`) and of the credit note (`CN_WORDS`) is not a native speaker's.
- **A credit note that did not print** has no list of its own as unprinted receipts have (chapter 19); it can be printed again only from the sheet that reported it. To be joined to that list.
- **Voids**, with the payments that make them possible (chapter 22).
- A sale partly refunded on this terminal while offline and partly on another terminal at the same time: the backend takes the first and flags the second (chapter 7). The terminal has no screen yet for what the backend flagged; that is back-office work (chapter 24).

## The prompt that builds this chapter

For a Claude session with a terminal on the Mac, the repository at tag `ch19`, the backend able to run and one Sunmi device on USB:

```text
Read HANDOFF.md, CLAUDE.md, docs/chapters/chapter-07-refunds.md (the backend's side) and
docs/chapters/chapter-19-connection.md; the Product Requirements section 6.4, POS-127, POS-130,
TAX-06, TAX-12 and section 7.2. Build chapter 20, "Goods come back", as one commit
"ch20: goods come back", tagged ch20, in the owner's name only. Do not push. The backend is not
to change.

packages/documents: creditNoteReceipt(data, options) for both paper widths (shop head, "VAT Credit
Note", the credit note's number and the invoice's number each on a line of its own, date, cashier,
reason, returned lines with minus amounts, base / SD / VAT, total returned, the part used for an
exchange, the part paid back in cash with its rounding, a signature line); cashRefunds on the
shift report; tests.

App. (1) terminal.ts: KnownSale / KnownLine (what a sale recorded per line, and how much has come
back); refundAmounts(sale, picks) with refundLine and refundTotals of packages/pricing;
makeRefund(input): number from the counter credit_note raised in the storing transaction, document
kind refund at /refunds/<id>, offline: true, kind refund or exchange, lines with amounts and
restock or write_off, payments = the exchange credit (exchangeSaleId) and the rest in cash with
rounding, the manager's approval, and for the terminal's own printing the invoice number and the
names. SaleExtras gains id and exchange { refundId, amount }. expectedCash subtracts cash refunds.
(2) returns.ts: recentSales; findSale(invoiceNo) from the terminal's own documents and from GET
/sales/by-invoice/:no with a 3 s limit, taking the larger "returned"; refund(input): record,
drawer, print, kick the sender; exchangeQuote; exchange(input, tendered): the credit note first,
made out to an id made in advance for the new sale, then the sale with that id. (3) basket.ts: a
scanned code that is no product and parses as an invoice number gives the notice "invoice"; while
the screen asks which sale, only that kind of scan passes the hold. (4) Till.tsx: Returns in the
bar; the manager's PIN sheet for someone without REFUND, carrying a scanned number through; a
"Which sale?" sheet (number, recent sales, buttons above the keyboard); the return sheet (lines
with sold and returned-before, plus and minus up to what is left, everything, back on the shelf or
not fit to sell, a required reason with three ready ones, the total, the exchange difference when
the basket is not empty); the result sheet. (5) Dev steps draw-credit and expected.

Do not build a void: say in the chapter why a cash-only till has nothing to void.

Prove on a device, through the screen's own controls, as a cashier without REFUND: a part refund
allowed by a manager; the rest of the same sale written off, then a third try refused on the
screen; an exchange where the customer pays and one where the customer is given money; a sale
this device does not hold, by number, with and without a connection; a receipt's code scanned at
the till and with "Which sale?" open; then close the shift and compare the terminal's expected
cash with GET /shifts/:id at the backend: the difference must be 0. Read each refund back from the
backend. Look at a screenshot of every new sheet on the handheld with the keyboard up. Check adb
reverse --list whenever something looks wrong.

Finish: type-check, lint, all tests three times; docs/chapters/chapter-20-returns.md as a tutorial
in the form CLAUDE.md describes, ending with this prompt; HANDOFF.md (with the plan of chapters 21
to 32 the owner agreed), CLAUDE.md, README.md updated; stop the servers; tell the owner what to
push.
```

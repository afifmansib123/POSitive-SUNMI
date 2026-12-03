# Chapter 40: Returns and money between the shops

A customer buys in the owner's first shop and brings the thing back to the second. This chapter makes that an ordinary return of the shop that takes the goods back, records where the thing was sold, and works out for the owner what the two shops then owe each other. Store credit given in one shop and spent in the other is counted the same way. And the handheld gets the screen chapter 39 left for it: goods sent to another shop by scanning, and goods arriving from one, counted line by line.

Tag `ch40`. One column (migration `0016_returns_between_shops`), one route, one page and a section of the owner's page, two kinds of document on the handheld, one new slip.

**How to read this chapter.** Docker, Google Chrome, and for steps 40.9 to 40.12 a Sunmi on the cable (here the V2s, the development shop's handheld T4).

```bash
git diff --stat ch39 ch40
git show ch40:apps/backend/src/v1/owner/settlement.service.ts
```

Paths in steps 40.1 to 40.5 are inside `apps/backend/`, in 40.6 and 40.7 inside `apps/web/`, in 40.9 and 40.10 inside `apps/pos/`, unless they start with another top folder.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| POS-134: a return at another branch of the same owner | 40.2, 40.3 (backend), 40.9 (the till) |
| AC-18: sell in shop one, return in shop two: refund and stock are recorded in shop two; the owner view shows the amount to settle | 40.5 (backend), 40.7 (in a browser), 40.12 (on a device) |
| HQ-023: returns taken at the other shop, with amounts to settle, listed; store credit issued in one shop and spent in the other the same way | 40.4, 40.6 |
| AC-36, the rest: the owner view shows the amount to settle for store credit given in one shop and spent in the other | 40.4, 40.5 |
| HH-009: a transfer by scan on the handheld | 40.10, 40.12 |
| HH-015: its summary on the handheld's paper | 40.8 |

**This chapter was built by two sessions.** The first wrote the matcher, the column, the error, `creditCrossings` with its tests and `SettlementService`, made the seven decisions below with the owner, and handed over in the middle (`HANDOFF.md`, "Chapter 40 is half built"). The second read all of it, changed none of the decisions, and built the rest. The chapter is one commit all the same.

**The decisions**

1. **A return at the other shop is an ordinary credit note of the shop that takes the goods back**: its terminal, its shift, its number, its drawer, its stock. Only the sale is the other shop's, and `refunds.other_shop_id` says whose. Empty for every ordinary return.
2. **The till finds the sale as it finds any sale it does not hold**: `GET /sales/by-invoice/:no`. The route looks in the shop and then in the owner's other shops. For another shop's sale it answers the same shape, plus `otherShop`, every payment without its method id (the methods are the other shop's), and `notHere: true` on a line whose product this shop does not have from the shared list.
3. **Money for another shop's sale goes back in cash, as store credit (the sale must have a customer) or into an exchange.** Never through the other shop's payment methods and never through a provider.
4. **The goods enter the returning shop's stock on ITS row of the product** (the one matcher, `counterparts`), **at the cost the sale recorded**: they come in from outside, like a transfer. A line whose product this shop does not have: refused by name while that can be done (`RETURN_PRODUCT_NOT_HERE`); in a return that already happened offline, stored as it happened, flagged `product_not_here`, and no stock moves for that line.
5. **What one shop owes another.** For a return: the shop that SOLD owes the shop that took it back the credit note's total, whatever way the money went back. For store credit: the shop where it was ISSUED owes the shop where it was SPENT. Nothing is marked "settled": the figures are for the days asked, like a report.
6. **The owner's view gets `settle`** (the pairs, for the view's days), and `GET /owner/settlement` gives the pairs with the returns and the credit they are made of, as lists.
7. **A credit note is still not opened from the other shop** (chapter 37's rule). The sale's page in the shop that sold lists it with the other shop's name and no link.

Not in this chapter, and why:

- **Recording that the shops settled.** A question for the customer; the figures are a report.
- **Paying back through the other shop's wallet or card.** A question for the customer.
- **Taking back a product the shop does not sell.** Refused; a question for the customer.
- **A request for goods** on the handheld, or **taking a transfer back** from the handheld: the back office does the second (chapter 39); the first was never asked for.
- **Live push** of an arriving transfer to the handheld: chapter 41.

| Step | What it does | The file to understand |
| --- | --- | --- |
| 40.1 | One matcher for the two shops' products; whose sale a credit note corrects | `src/v1/stock/counterpart.ts` |
| 40.2 | A sale found in the owner's other shop | `src/v1/sales/sale/sale.service.ts` (one function) |
| 40.3 | The credit note, its money and its stock | `src/v1/sales/refund/refund.service.ts` (one passage) |
| 40.4 | What the shops owe each other | `src/v1/owner/credit-crossings.ts`, `settlement.service.ts` |
| 40.5 | Every outcome, as a test | `test/between-shops.e2e-spec.ts` |
| 40.6 | The pages | `src/app/owner/settle.ts`, `settlement/Settlement.tsx` |
| 40.7 | Checked in a browser | `e2e/16-between-shops.spec.ts` |
| 40.8 | The paper: where it was sold, and the transfer slip | `packages/documents/src/receipt.ts` (one function) |
| 40.9 | The till: finding the sale and taking it back | `src/returns.ts` (one function) |
| 40.10 | The handheld: send to another shop, coming in | `src/floordoc.ts` |
| 40.11 | A second shop on the development database | `apps/backend/scripts/second-shop.ts` |
| 40.12 | On the device | the check scripts' output |

---

## 40.1 One matcher, and whose sale it was

**Why.** Shop two must put shop one's soap on shop two's shelf: on its own row of the same product. Chapter 39 found that row inside `TransferService.send`. A second copy of that query for returns would one day disagree with the first, so it became a function both use. And a credit note must say when the sale it corrects is another shop's.

**Commands.**

```bash
cd apps/backend
npx drizzle-kit generate --name returns_between_shops && pnpm db:migrate
```

**The file to understand:** `src/v1/stock/counterpart.ts`, whole.

```ts
import { and, eq, inArray, isNull, or } from 'drizzle-orm';
import type { Db } from '../../db/db.module.js';
import type { Tx } from '../catalogue/catalogue-writer.js';
import { variants } from '../catalogue/product/schemas/product.schema.js';

// The same things in another shop of the owner.
//
// Two shops hold the same product when both rows are tied to the same row of the owner's list
// (chapter 38): the list's own row has no source, a pushed copy points at it. So "which row of
// the list is this" is `source ?? id`, in the shop that keeps the list and in every other.
// Given variants of any shop, this answers which variant of `toShopId` each of them is there:
// a map from the variant asked about to the variant in that shop. What that shop does not
// have from the list is not in the map.
//
// It is the ONLY place two shops' products are matched after a push tied them: a transfer
// (chapter 39) and a return at the other shop (chapter 40) both ask here. The rows asked about
// may be deleted since (a sale of last year); the rows answered with are not.
export async function counterparts(db: Db | Tx, variantIds: string[], toShopId: string): Promise<Map<string, string>> {
  const ids = [...new Set(variantIds)];
  if (!ids.length) return new Map();
  const asked = await db.select({ id: variants.id, sourceId: variants.sourceId }).from(variants).where(inArray(variants.id, ids));
  const keys = [...new Set(asked.map((v) => v.sourceId ?? v.id))];
  if (!keys.length) return new Map();
  const there = await db.select({ id: variants.id, sourceId: variants.sourceId }).from(variants)
    .where(and(eq(variants.shopId, toShopId), isNull(variants.deletedAt), or(inArray(variants.id, keys), inArray(variants.sourceId, keys))));
  const byKey = new Map(there.map((v) => [v.sourceId ?? v.id, v.id]));
  return new Map(asked.flatMap((v) => { const to = byKey.get(v.sourceId ?? v.id); return to ? [[v.id, to] as [string, string]] : []; }));
}
```

**What to notice.**

- **It takes a database or a transaction.** A transfer asks before its transaction; a return asks inside it. A rule of this repository is that inside a transaction every query goes through `tx`; a helper that reached for `this.db` could not be used there.
- **A map, not a list.** What is not in it does not exist in that shop: the caller decides what that means (a transfer refuses by name, a return refuses or flags).
- **`source_id ?? id` on both sides**, so it works from the list's shop to a copy, from a copy to the list's shop, and between two copies.

**Written around it.**

| File | What is worth noticing |
| --- | --- |
| `src/v1/stock/transfer.service.ts` | `send` asks `counterparts` now; its 23 tests pass unchanged |
| `src/v1/sales/refund/schemas/refund.schema.ts` | `otherShopId`, and a partial index on it with the day: the settlement reads only rows that have one |
| `drizzle/0016_returns_between_shops.sql` | generated; one column, one key, one index. No row that exists needs anything |
| `packages/error-codes/src/index.ts` | `RETURN_PRODUCT_NOT_HERE` (190009, 422), English and Bangla |

**Check.**

```bash
pnpm test:e2e test/transfers.e2e-spec.ts 2>&1 | grep -E "Tests "
```

```text
      Tests  23 passed (23)
```

## 40.2 A sale found in the owner's other shop

**Why.** A till holds only its own sales. Any other sale it asks the backend for by number, and until now the backend looked in one shop. The customer at the counter of shop two holds a receipt of shop one.

**The part to understand:** in `src/v1/sales/sale/sale.service.ts`.

```ts
  async byInvoiceNo(shopId: string, invoiceNo: string) {
    // The original first; a flagged repeat of the number comes after it.
    const found = await this.db.select().from(sales).where(and(eq(sales.shopId, shopId), eq(sales.invoiceNo, invoiceNo))).orderBy(sales.invoiceRepeat, sales.receivedAt);
    if (found.length) return this.forReading(found[0]!);
    return this.ofAnotherShop(shopId, invoiceNo);
  }

  // POS-134: a sale of another shop of the same owner, asked for by its number at a till that
  // is about to take its goods back. The same shape as a sale of this shop, and three things
  // that make it usable here:
  //   otherShop  who sold it
  //   payments   without their method ids: the methods are the other shop's, and money for
  //              this sale goes back in cash, as store credit or into an exchange
  //   notHere    on a line whose product this shop does not have from the owner's list: it
  //              cannot be put on a shelf here
  // Built from `view` (what a terminal knows of a sale), not from `forReading`: the other
  // shop's terminal, cashier and credit notes are that shop's to show.
  private async ofAnotherShop(shopId: string, invoiceNo: string) {
    const [me] = await this.db.select({ groupId: shops.groupId }).from(shops).where(eq(shops.id, shopId));
    const others = me ? await this.db.select({ id: shops.id, code: shops.code, name: shops.name }).from(shops).where(and(eq(shops.groupId, me.groupId), ne(shops.id, shopId))) : [];
    if (!others.length) throw new AppError('NOT_FOUND');
    const [sale] = await this.db.select().from(sales).where(and(inArray(sales.shopId, others.map((s) => s.id)), eq(sales.invoiceNo, invoiceNo))).orderBy(sales.invoiceRepeat, sales.receivedAt);
    if (!sale) throw new AppError('NOT_FOUND');
    const seen = await this.view(sale);
    const here = await counterparts(this.db, seen.lines.flatMap((l) => (l.variantId ? [l.variantId] : [])), shopId);
    return {
      ...seen,
      otherShop: others.find((s) => s.id === sale.shopId)!,
      payments: seen.payments.map((p) => ({ ...p, methodId: null })),
      lines: seen.lines.map((l) => ({ ...l, notHere: Boolean(l.variantId) && !here.has(l.variantId!) })),
    };
  }
```

**What to notice.**

- **This shop first.** A number can exist in both shops only if their codes were the same, which they are not; but the order also means a shop's own sale is never answered as someone else's.
- **Built from `view`, not `forReading`.** `view` is what a terminal knows of a sale: lines, amounts, what came back. `forReading` adds the other shop's terminal, cashier and credit notes for a page of that shop; they are not this shop's to see.
- **`methodId: null` on every payment.** The till offers "back the way it came" from the method ids of a sale's payments (chapter 20). With none, it offers none, and no rule had to be written on the till for decision 3.
- **`notHere` is asked of the same matcher** the return will use. The till shows it before anyone promises the customer anything.
- **Another owner's sale is not found**, like a number nobody has: `NOT_FOUND` for both.

**Written around it.** In the same file `forReading` gives a credit note that another shop wrote `takenBackAt: { id, code, name }`, so a page can say where a thing came back. A credit note of the shop itself is answered exactly as before.

**Check.** Part of step 40.5.

## 40.3 The credit note, its money and its stock

**Why.** `RefundService.checkAndStore` is where a credit note is checked and stored (chapter 7). It must find the other shop's sale, refuse the ways of paying back that belong to the other shop, and put the goods on this shop's shelf at a cost.

**The part to understand:** in `src/v1/sales/refund/refund.service.ts`, inside the transaction, after the sale's row is locked and what is left of it is counted.

```ts
        // POS-134: goods of another shop's sale go on THIS shop's shelf, so on this shop's row
        // of the same product (`counterparts`, the one matcher). What this shop does not have
        // from the owner's list cannot be taken back here: refused while it can be, and a
        // return that already happened is stored as it happened, flagged, and moves no stock.
        const mine = otherShopId ? await counterparts(tx, sold.flatMap((s) => (s.variantId ? [s.variantId] : [])), shopId) : null;
        const soldLine = (l: (typeof lines)[number]) => sold.find((s) => s.id === l.saleLineId);
        for (const l of lines) {
          const line = soldLine(l);
          if (mine && line?.variantId && !mine.has(line.variantId)) wrongHere('RETURN_PRODUCT_NOT_HERE', { code: 'product_not_here', lineId: l.lineId, detail: { lineId: l.lineId, name: [line.name, line.variantName].filter(Boolean).join(' ') } });
        }

        const all = [...flags, ...found];
        await tx.insert(refunds).values({
          id, shopId, terminalId: terminal.id, shiftId: shift.id, employeeId, saleId: sale.id, otherShopId, kind: dto.kind,
          creditNoteNo: dto.creditNoteNo, fiscalYear: number.fiscalYear, serial: number.serial, numberRepeat,
          refundedAt, offline: dto.offline, reason: dto.reason, ...dto.totals,
          approvals: dto.approvals, flagged: all.length > 0, flags: all, requestHash,
        });
        await tx.insert(refundLines).values(lines);
        if (payments.length) await tx.insert(refundPayments).values(payments.map((p) => ({ ...p, originalAmount: undefined, shopId, refundId: id, shiftId: shift.id })));
        // Stock (chapter 8), in this same transaction. Returned goods come back at the current
        // average cost. Goods marked write_off come back and leave again as a loss, so the
        // ledger shows both what was returned and what was thrown away.
        // Goods of another shop's sale were never this shop's: they come in from outside, like
        // a transfer, at what the sale recorded they cost (the cost of the line, for one unit).
        const variantOf = (l: (typeof lines)[number]) => { const v = soldLine(l)?.variantId; return v ? (mine ? mine.get(v) : v) : undefined; };
        const costOfOne = (l: (typeof lines)[number]) => { const s = soldLine(l)!; return mine && s.cost !== null ? { unitCost: mulDiv(s.cost, 1000, s.quantity) } : {}; };
        const back = lines.filter((l) => variantOf(l));
        await this.stock.move(tx, shopId, id, refundedAt, back.flatMap((l): Move[] => [
          { variantId: variantOf(l)!, quantity: l.quantity, type: 'refund', ...costOfOne(l), ...(mine ? { note: `sold at another shop: ${sale.invoiceNo}` } : {}) },
          ...(l.stock === 'write_off' ? [{ variantId: variantOf(l)!, quantity: -l.quantity, type: 'loss' as const, note: `returned damaged: ${dto.reason}` }] : []),
        ]));
```

**What to notice.**

- **`wrongHere`** is this service's choice between refusing and flagging (chapter 5's `wrong()`): a return asked for online is refused with the product's name; one that was made with no connection has happened, so it is stored and flagged, and a manager reads the flag.
- **A line that is not here moves no stock** (`back` holds only lines with a variant in this shop). The money was given; the goods are in a box under the counter until somebody decides.
- **The cost.** An ordinary return comes back at the shop's current average and so does not move it. Goods of another shop were never part of this shop's average: they enter at `cost * 1000 / quantity` of the sale line (the line's cost is for its whole quantity, and quantities are thousandths), through `mulDiv`, with a note that names the invoice.
- **Counting what is left of a sale** already locked the sale's row by its id, whichever shop it belongs to. Two shops taking the same bar back at the same moment wait for each other there, and one is refused (tested in 40.5).
- **Nothing about the sale changes.** Shop one's reports for the day of the sale are what they were.

**Written around it.**

| Where | What is worth noticing |
| --- | --- |
| the top of `checkAndStore` | the sale is looked for in the shop, then in the group; `SALE_NOT_FOUND` stays the answer for neither, because the terminal's queue waits on exactly that word |
| `preparePayments` | for another shop's sale: a `record` or card method is `REFUND_PAYMENT_MISMATCH` with the reason in words; a payment of the sale named as the original is "not a payment of this sale"; store credit still needs the sale to have a customer |
| `get`, `list` | `otherShop` and `otherShopCode`, `otherShopName`, for the pages. `stored` (what a terminal is answered) is untouched |

**Check.** Part of step 40.5.

## 40.4 What the shops owe each other

**Why.** HQ-023 and AC-36. After a return at the other shop, shop two has paid out money for a sale whose money shop one holds. After store credit crosses, shop two has given goods for credit whose money shop one took. The owner wants both as amounts, between each two shops.

**The file to understand:** `src/v1/owner/credit-crossings.ts`, whole. It has no database in it.

```ts
// Store credit given in one shop and spent in another (HQ-023, AC-36), with no database in it.
//
// A customer's credit is one balance for all the shops of an owner (chapter 37). So "this
// taka was issued in shop one and spent in shop two" is not stored anywhere: it follows from
// the order of the ledger. The rule is the oldest credit is spent first:
//   - an entry above zero is credit ISSUED in its shop (a return paid as credit, or credit a
//     manager gave by hand): a lot, kept in the order it came;
//   - a sale paid with credit SPENDS: it uses up the oldest lots first. Every part of it that
//     comes out of a lot of another shop is a crossing: the shop that issued it holds the
//     money (it kept the customer's refund) and the shop that took it gave goods for nothing;
//   - credit taken away by hand uses up the oldest lots and crosses nothing: nobody gave goods;
//   - a sale that spent more than there was (an offline sale, stored as sold) is remembered,
//     and is matched to the credit that is issued next.
// The entries must be in the order the backend stored them.
export interface CreditEntry { id: string; customerId: string; shopId: string; type: 'refund' | 'sale' | 'adjustment'; amount: number; at: Date; saleId: string | null }
export interface Crossing { entryId: string; customerId: string; issuedShopId: string; spentShopId: string; amount: number; at: Date; saleId: string | null }

export function creditCrossings(entries: CreditEntry[]): Crossing[] {
  const out: Crossing[] = [];
  const lots = new Map<string, { shopId: string; left: number }[]>(); // per customer, oldest first
  const unbacked = new Map<string, { entry: CreditEntry; left: number }[]>(); // spent with nothing to spend
  const list = <T>(map: Map<string, T[]>, key: string) => { let l = map.get(key); if (!l) map.set(key, (l = [])); return l; };
  const cross = (spend: CreditEntry, issuedShopId: string, amount: number) => {
    if (issuedShopId !== spend.shopId) out.push({ entryId: spend.id, customerId: spend.customerId, issuedShopId, spentShopId: spend.shopId, amount, at: spend.at, saleId: spend.saleId });
  };
  for (const e of entries) {
    const mine = list(lots, e.customerId);
    const waiting = list(unbacked, e.customerId);
    if (e.amount > 0) {
      let left = e.amount;
      // First what was spent before there was anything: this credit is what backs it.
      while (left > 0 && waiting.length) {
        const w = waiting[0]!;
        const take = Math.min(left, w.left);
        cross(w.entry, e.shopId, take);
        w.left -= take; left -= take;
        if (!w.left) waiting.shift();
      }
      if (left > 0) mine.push({ shopId: e.shopId, left });
    } else if (e.amount < 0) {
      let left = -e.amount;
      while (left > 0 && mine.length) {
        const lot = mine[0]!;
        const take = Math.min(left, lot.left);
        if (e.type === 'sale') cross(e, lot.shopId, take);
        lot.left -= take; left -= take;
        if (!lot.left) mine.shift();
      }
      if (left > 0 && e.type === 'sale') waiting.push({ entry: e, left });
    }
  }
  return out;
}
```

**What to notice.**

- **A balance does not say where it came from.** A customer given 50.00 in shop one and 20.00 in shop two who spends 30.00 in shop two: whose credit was that? The function answers as a till would empty a drawer of vouchers: the oldest credit is spent first.
- **Only what crosses is returned.** Credit spent where it was issued is nobody's debt.
- **A return in shop two paid as store credit and spent in shop one** makes two entries that cancel: shop one owes shop two the return, shop two (the issuer) owes shop one the spending. That is right: in the end shop two has the goods back and shop one gave goods for them.

**Written around it.**

| File | What is worth noticing |
| --- | --- |
| `src/v1/owner/credit-crossings.spec.ts` | 7 cases, among them credit that is taken away again by an adjustment, and a balance pushed below zero by an offline sale |
| `src/v1/owner/settlement.service.ts` | reads credit notes with `other_shop_id` in the days asked, and the whole ledger of the group's customers (the crossings need the history; only spendings inside the days are listed); makes a pair for each two shops with both directions and the net. Only reads |
| `src/v1/owner/owner.service.ts` | `view` gets `settle`; `settle(accountId, range)` for the route. The owner's rule holds: which shops are whose is `account_shops.is_owner` |
| `src/v1/owner/owner.controller.ts` | `GET /owner/settlement?from=&to=`; days through `rangeOf`, as every report |

**Check.**

```bash
pnpm test src/v1/owner/credit-crossings.spec.ts 2>&1 | grep -E "Tests "
```

```text
      Tests  7 passed (7)
```

## 40.5 Every outcome, as a test

**Why.** The figures of AC-18 and AC-36 were worked out by hand before the test ran, and are written at the top of the file: soap sells at 40.00; shop one bought it at 30.00, shop two at 20.00 and holds 10. Each bar of shop one's that comes back in shop two enters at 30.00, so shop two's average goes 20.00, 20.91, 21.67, 22.31, 22.86, 23.34. What shop one owes grows by 40.00 with each return, whatever way the money went back.

**The part to understand:** in `test/between-shops.e2e-spec.ts`, AC-18.

```ts
describe('sell in shop one, return in shop two (AC-18)', () => {
  let sale: any, seen: any, note: any;
  it('shop two finds the sale by its number: who sold it, no method of the other shop, every line it can take', async () => {
    sale = await sellSoap(3000);
    expect(sale.total).toBe(12000);
    seen = await found(two, sale.invoiceNo);
    expect(seen).toMatchObject({ id: sale.id, shopId: one.id, invoiceNo: sale.invoiceNo, total: 12000, otherShop: { id: one.id, code: 'BTW1', name: 'Shop BTW1' } });
    expect(seen.lines).toMatchObject([{ lineId: 'L1', variantId: soap, quantity: 3000, returned: 0, notHere: false }]);
    expect(seen.payments).toMatchObject([{ method: 'cash', methodId: null, amount: 12000 }]);
    // shop one finds its own sale as before, and the page of a sale stays one shop's
    const own = await found(one, sale.invoiceNo);
    expect([own.otherShop, own.lines[0].notHere, own.payments[0].methodId]).toEqual([undefined, undefined, one.till.method('Cash').id]);
    expect((await call('get', `/sales/${sale.id}`, two.who)).status).toBe(404);
    expect((await call('get', `/sales/by-invoice/${sale.invoiceNo}`, theirs.till.as(theirs.cashier))).status).toBe(404);
    expect((await call('get', '/sales/by-invoice/BTW1-T1-2627-999999', two.till.as(two.cashier))).status).toBe(404);
  });

  it('one bar back for cash: the credit note, the money and the stock are shop two\'s', async () => {
    const r = two.till.refund(two.manager, seen, [{ lineId: 'L1', quantity: 1000 }]);
    const res = await two.till.submit(two.manager, r);
    expect(res.status).toBe(200);
    note = res.body.data;
    expect(note).toMatchObject({ id: r.id, shopId: two.id, otherShopId: one.id, saleId: sale.id, invoiceNo: sale.invoiceNo, total: 4000, flagged: false, creditNoteNo: r.body.creditNoteNo });
    expect(note.creditNoteNo.startsWith('BTW2-T1-')).toBe(true);
    expect(note.payments).toMatchObject([{ method: 'cash', methodId: two.till.method('Cash').id, amount: 4000, originalPaymentId: null }]);
    // 10 at 20.00 and 1 at 30.00: 11 at 20.91, in shop two, on shop two's row of the soap
    const mine = await there(two, soap);
    expect(await level(two, mine)).toEqual([11000, 2091]);
    expect(await moves(r.id)).toEqual([['BTW2', 'refund', 1000, 11000, 3000, `sold at another shop: ${sale.invoiceNo}`]]);
    // shop one: its stock is as the sale left it
    expect(await level(one, soap)).toEqual([97000, 3000]);
  });

  it('shop one\'s reports do not know of it; shop two\'s have a refund and no sale', async () => {
    const [a, b] = [(await call('get', `/reports/overview?${range()}`, one.who)).body.data, (await call('get', `/reports/overview?${range()}`, two.who)).body.data];
    expect([a.sales, a.total, a.refunds, a.refundTotal, a.net]).toEqual([1, 12000, 0, 0, 12000]);
    expect([b.sales, b.total, b.refunds, b.refundTotal, b.net]).toEqual([0, 0, 1, 4000, -4000]);
    const cash = (await call('get', `/reports/payments?${range()}`, two.who)).body.data.rows.find((x: any) => x.method === 'cash');
    expect([cash.refunds, cash.refunded, cash.expected]).toEqual([1, 4000, -4000]);
    // the drawer of shop two gave the 40.00
    const shift = (await call('get', `/shifts/${two.till.shiftId}`, two.who)).body.data;
    expect([shift.cashRefunds, shift.expectedCash]).toEqual([4000, 100000 - 4000]);
  });

  it('each shop reads its own document: the sale says where a bar came back, the credit note says who sold it', async () => {
    const page = (await call('get', `/sales/${sale.id}`, one.who)).body.data;
    expect([page.refunded, page.lines[0].returned]).toEqual([4000, 1000]);
    expect(page.creditNotes).toMatchObject([{ id: note.id, creditNoteNo: note.creditNoteNo, total: 4000, takenBackAt: { id: two.id, code: 'BTW2', name: 'Shop BTW2' } }]);
    expect((await call('get', `/refunds/${note.id}`, one.who)).status).toBe(404); // not opened from the other shop
    expect((await call('get', `/refunds?saleId=${sale.id}`, one.who)).body.data.total).toBe(0);
    expect((await call('get', `/refunds/${note.id}`, two.who)).body.data).toMatchObject({ otherShopId: one.id, otherShop: { code: 'BTW1', name: 'Shop BTW1' }, invoiceNo: sale.invoiceNo, lines: [{ name: 'Soap', quantity: 1000 }] });
    expect((await call('get', '/refunds', two.who)).body.data.items).toMatchObject([{ id: note.id, otherShopId: one.id, otherShopCode: 'BTW1', otherShopName: 'Shop BTW1', invoiceNo: sale.invoiceNo }]);
  });

  it('the owner sees the amount to settle: shop one owes shop two the 40.00', async () => {
    const view = (await call('get', `/owner/view?${range()}`, owner)).body.data;
    expect(view.settle).toEqual([{
      a: { id: one.id, code: 'BTW1', name: 'Shop BTW1', nameBn: null }, b: { id: two.id, code: 'BTW2', name: 'Shop BTW2', nameBn: null },
      aOwesB: { returns: 4000, credit: 0, total: 4000 }, bOwesA: { returns: 0, credit: 0, total: 0 },
      net: { from: { id: one.id, code: 'BTW1', name: 'Shop BTW1', nameBn: null }, to: { id: two.id, code: 'BTW2', name: 'Shop BTW2', nameBn: null }, amount: 4000 },
    }]);
    const listed = await settle();
    expect(listed.pairs).toEqual(view.settle);
    expect(listed.returns).toMatchObject([{ id: note.id, creditNoteNo: note.creditNoteNo, invoiceNo: sale.invoiceNo, kind: 'refund', total: 4000, soldIn: { code: 'BTW1' }, returnedIn: { code: 'BTW2' }, paid: [{ method: 'cash', name: 'Cash', amount: 4000 }] }]);
    expect(listed.credit).toEqual([]);
  });

  it('what is left of the sale is counted across both shops', async () => {
    // one more bar comes back where it was sold: an ordinary return, nothing to settle
    const home = await one.till.submit(one.manager, one.till.refund(one.manager, await one.till.fresh(sale.id), [{ lineId: 'L1', quantity: 1000 }]));
    expect([home.status, home.body.data.otherShopId]).toEqual([200, null]);
    expect(await level(one, soap)).toEqual([98000, 3000]);
    // two of three are back. Shop two is asked for two more (built from what it saw earlier): one too many
    const tooMany = await two.till.submit(two.manager, two.till.refund(two.manager, seen, [{ lineId: 'L1', quantity: 2000 }]));
    expect([tooMany.status, tooMany.body.error, tooMany.body.details]).toEqual([409, 'REFUND_EXCEEDS_SALE', { lineId: 'L1', sold: 3000, returnedBefore: 2000, returning: 2000 }]);
    const now = await found(two, sale.invoiceNo);
    expect([now.refunded, now.lines[0].returned]).toEqual([8000, 2000]);
    const last = await two.till.submit(two.manager, two.till.refund(two.manager, now, [{ lineId: 'L1', quantity: 1000 }]));
    expect(last.status).toBe(200);
    expect(await stored(sale.id)).toEqual([['BTW2', 'BTW1', 4000, false], ['BTW1', null, 4000, false], ['BTW2', 'BTW1', 4000, false]]);
    // 11 at 20.91 and 1 at 30.00: 12 at 21.67
    expect(await level(two, await there(two, soap))).toEqual([12000, 2167]);
    expect(await owed()).toEqual([[8000, 0, 8000], [0, 0, 0], ['BTW1', 'BTW2', 8000]]);
    const nothing = await two.till.submit(two.manager, two.till.refund(two.manager, now, [{ lineId: 'L1', quantity: 1000 }]));
    expect([nothing.status, nothing.body.error]).toEqual([409, 'REFUND_EXCEEDS_SALE']);
  });
});
```

**What to notice.**

- **Its own e-mails and shop codes** (`BTW1`, `BTW2`, `BTW9`): every backend test file shares one database.
- **The reports are asked**: shop one's day has a sale and no refund, shop two's a refund and no sale. Nothing was written for that; it follows from decision 1.
- **"What is left" across both shops**: one bar back in shop two, then the other three asked back in shop one, then a fourth: refused.

**Written the same way**, in the same file:

| Group | What it proves |
| --- | --- |
| asked twice | the same bar asked back in both shops at one moment: one credit note; the same credit note sent twice: one |
| an exchange in shop two | the credit goes into a sale of shop two; shop one owes the whole credit note |
| store credit between the shops | a return as credit needs a customer on the sale; spent back in shop one it nets to nothing; AC-36: given in one, 30.00 spent in two, one owes two 30.00 |
| a product shop two does not have | marked on the sale found; refused by name online; offline stored, flagged, no stock; after a push it is there |
| what is refused | another owner's sale; a transfer, a provider, a payment of the sale as the way back; a cashier alone |
| the amounts to settle | for the days asked; a bad range; another owner; an employee; every figure of a pair is the sum of the two lists |

**Check.**

```bash
pnpm test:e2e test/between-shops.e2e-spec.ts 2>&1 | grep -E "Tests "
```

```text
      Tests  21 passed (21)
```

## 40.6 The pages

**Why.** The owner reads the amounts; each shop reads its own documents and must see where the other half is without being let into the other shop's books.

**The file to understand:** `src/app/owner/settle.ts`, whole: the one place the table of pairs is made, for the owner's page, the settlement page and the file.

```ts
import type { Cell, Table } from '@/lib/export';
import type { Say } from '@/lib/words';
import type { SettlePair } from './types';

type Named = (name: string, nameBn: string | null) => string;
const shop = (name: Named, s: { code: string; name: string; nameBn: string | null }) => `${name(s.name, s.nameBn)} (${s.code})`;
const M = (money: number): Cell => ({ money });

// What the shops owe each other (HQ-023), as the owner's view and the settlement page both show
// it: for each two shops a line each way. Every figure is the backend's; nothing is added here.
export function settleTable(pairs: SettlePair[], t: Say, name: Named): Table {
  return {
    id: 'owner-settle', title: t('oSettle'), head: [t('oSettleWho'), t('oSettleReturns'), t('oSettleCredit'), t('rTotal')],
    rows: pairs.flatMap((p) => [
      [t('oSettleOwes', { from: shop(name, p.a), to: shop(name, p.b) }), M(p.aOwesB.returns), M(p.aOwesB.credit), M(p.aOwesB.total)],
      [t('oSettleOwes', { from: shop(name, p.b), to: shop(name, p.a) }), M(p.bOwesA.returns), M(p.bOwesA.credit), M(p.bOwesA.total)],
    ]),
  };
}

// The same pairs, each as a sentence: what is left when the two directions are set against
// each other. The backend worked it out (`net`); this only says it.
export const settleSentences = (pairs: SettlePair[], t: Say, name: Named, money: (poisha: number) => string) =>
  pairs.map((p) => (p.net ? t('oSettleNet', { from: shop(name, p.net.from), to: shop(name, p.net.to), amount: money(p.net.amount) }) : t('oSettleEven', { a: shop(name, p.a), b: shop(name, p.b) })));
export const shopTitle = shop;
```

**What to notice.**

- **It arranges and adds nothing.** Every figure, the net included, is the backend's.
- **The net is a sentence**: "First Shop pays Second Shop ৳ 55.00". A table of four totals leaves the owner to subtract.
- **No `'use client'`**: a server page uses it too (chapter 25's rule for lists a server page needs).

**Written around it.**

| File | What is worth noticing |
| --- | --- |
| `src/app/owner/settlement/page.tsx`, `Settlement.tsx` | the days in the address, passed on as they are; three tables (to settle, the returns, the credit) and one file of all three; with one shop a notice instead |
| `src/app/owner/OwnerView.tsx` | the section "To settle between the shops" with the link. It is NOT added to the owner's file: check 13 asserts that file's three sheets, and a passing check is not edited |
| `src/app/(office)/sales/Documents.tsx` | a sale's credit notes get a column "Taken back at" only when one is another shop's, and that one has no link; a return's page says "Sold at" and shows the invoice number as text |
| `src/app/(office)/sales/Lists.tsx` | the returns list: "number · sold at shop", unlinked |
| `src/lib/words.ts` | every word, English and Bangla. A sheet's name in a file may be 31 characters: "Store credit spent elsewhere" |

**Check.** Step 40.7.

## 40.7 Checked in a browser

**The part to understand:** in `e2e/16-between-shops.spec.ts`, the first check. Its figures were worked out by hand first: two bars of soap at 40.00 come back in the second shop (80.00), and 25.00 of credit given in the second shop is spent in the first.

```ts
test('sell in the first shop, return in the second: the owner sees what is to settle, listed, as a file (AC-18, AC-36, HQ-023)', async ({ page }) => {
  const { world, first, second, S1, R1, R2, S2 } = await day();
  const [F, S] = [`First Shop (${first.code})`, `Second Shop (${second.code})`];
  await signIn(page, world.email);
  await page.goto('/owner');
  // each shop's own figures: the first sold, the second only gave back
  await expect(page.getByTestId(`shop-${first.code}`).getByTestId('tile-net-0').locator('strong')).toHaveText('160.00');
  await expect(page.getByTestId(`shop-${second.code}`).getByTestId('tile-net-1').locator('strong')).toHaveText('-80.00');
  // to settle
  await expect(page.getByTestId('report-owner-settle').locator('th')).toHaveText(['Who owes whom', 'For returns taken there', 'For store credit spent there', 'Total']);
  expect(await cells(page, 'owner-settle', `${F} owes`)).toEqual([`${F} owes ${S}`, '80.00', '0.00', '80.00']);
  expect(await cells(page, 'owner-settle', `${S} owes`)).toEqual([`${S} owes ${F}`, '0.00', '25.00', '25.00']);
  await expect(page.getByTestId('settle-net')).toHaveText(`Set against each other: ${F} pays ${S} ৳ 55.00.`);

  // listed
  await page.getByTestId('to-settlement').click();
  await expect(page.locator('h1')).toHaveText('Between the shops: what is to settle');
  await expect(page.getByTestId('range-said')).toContainText(dhakaDay());
  expect(await cells(page, 'owner-settle', `${F} owes`)).toEqual([`${F} owes ${S}`, '80.00', '0.00', '80.00']);
  await expect(page.getByTestId('settle-net')).toHaveText(`Set against each other: ${F} pays ${S} ৳ 55.00.`);
  await expect(rows(page, 'settle-returns')).toHaveCount(2);
  const r1 = await cells(page, 'settle-returns', R1.creditNoteNo);
  expect([r1[0], ...r1.slice(2)]).toEqual([R1.creditNoteNo, S1.invoiceNo, F, S, 'Cash', '40.00']);
  expect((await cells(page, 'settle-returns', R2.creditNoteNo)).slice(2)).toEqual([S1.invoiceNo, F, S, 'Store credit', '40.00']);
  await expect(rows(page, 'settle-credit')).toHaveCount(1);
  expect((await cells(page, 'settle-credit', 'Amina')).slice(1)).toEqual(['Amina (C0000001)', S2.invoiceNo, S, F, '25.00']);
  // the documents are each shop's own: numbers here, not links
  await expect(page.getByRole('link', { name: R1.creditNoteNo })).toHaveCount(0);
  await expect(page.getByRole('link', { name: S1.invoiceNo })).toHaveCount(0);

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export').click()]);
  expect(download.suggestedFilename()).toBe(`to-settle-${dhakaDay()}.xlsx`);
  const sheets = await readExcelFile(await download.path());
  expect(sheets.map((s) => s.sheet)).toEqual(['To settle between the shops', 'Returns taken at another shop', 'Store credit spent elsewhere']);
  expect(sheets[0]!.data.slice(1)).toEqual([[`${F} owes ${S}`, 80, 0, 80], [`${S} owes ${F}`, 0, 25, 25]]);
  expect(sheets[1]!.data.slice(1).map((r) => [r[0], r[2], r[5], r[6]])).toEqual([[R1.creditNoteNo, S1.invoiceNo, 'Cash', 40], [R2.creditNoteNo, S1.invoiceNo, 'Store credit', 40]]);
  expect(sheets[2]!.data[1]!.slice(1)).toEqual(['Amina (C0000001)', S2.invoiceNo, S, F, 25]);

  // yesterday nothing crossed; and days that cannot be shown
  await page.goto(`/owner/settlement?from=${dhakaDay(-1)}&to=${dhakaDay(-1)}`);
  await expect(page.getByTestId('range-said')).toContainText(dhakaDay(-1));
  expect(await cells(page, 'owner-settle', `${F} owes`)).toEqual([`${F} owes ${S}`, '0.00', '0.00', '0.00']);
  await expect(page.getByTestId('settle-net')).toHaveText(`Set against each other: nothing is left between ${F} and ${S}.`);
  await expect(page.getByTestId('settle-returns-empty')).toHaveText('No return was taken at another shop in these days.');
  await expect(page.getByTestId('settle-credit-empty')).toHaveText('No store credit was spent in another shop in these days.');
  await page.getByTestId('to-owner').click(); // back to the owner's view, for the same days
  await expect(page.getByTestId('range-said')).toContainText(dhakaDay(-1));
  await expect(page.getByTestId('settle-net')).toContainText('nothing is left');
  await page.goto(`/owner/settlement?from=${dhakaDay()}&to=${dhakaDay(-2)}`);
  await expect(page.getByTestId('range-refused')).toBeVisible();
});
```

**Written the same way:** each shop reads its own document (the sale names the shop that took goods back, the return names the shop that sold, neither links across); to settle on a phone and in Bangla, with one shop, and not for an employee.

**Check.** The whole finishing run: type-check, lint, the unit tests, the backend's end-to-end tests three times, the browser checks.

```text
== typecheck
apps/backend typecheck: packages/error-codes build$ tsc -p tsconfig.json
apps/web typecheck: packages/error-codes build$ tsc -p tsconfig.json
apps/backend typecheck: packages/error-codes build: Done
apps/web typecheck: packages/error-codes build: Done
== lint
== documents
      Tests  49 passed (49)
== pricing
      Tests  82 passed (82)
== web unit
      Tests  37 passed (37)
== e2e 1
 Test Files  21 passed (21)
      Tests  420 passed (420)
== e2e 2
 Test Files  21 passed (21)
      Tests  420 passed (420)
== e2e 3
 Test Files  21 passed (21)
      Tests  420 passed (420)
== backend unit
      Tests  30 passed (30)
== browser
REHEARSAL push: the list of 26667 rows made in 12.4 s
REHEARSAL push: checked in 0.8 s
REHEARSAL push: 20,000 products into an empty shop in 7.3 s
REHEARSAL push: the same list again in 1.8 s
REHEARSAL rows: 26667
REHEARSAL file read in the browser: 0.5 s
REHEARSAL checked: 6.7 s
REHEARSAL imported: 43.1 s
REHEARSAL opening stock: 26667 lines, worth 165299557.42
REHEARSAL at the backend: 20000 products, 26667 variants, 36667 barcodes
REHEARSAL the same file again
REHEARSAL file read in the browser: 0.4 s
REHEARSAL checked: 2.7 s
REHEARSAL imported: 3.3 s
REHEARSAL wiped: 2.4 s
REHEARSAL after the wipe, again
REHEARSAL file read in the browser: 0.4 s
REHEARSAL checked: 6.8 s
REHEARSAL imported: 48.2 s
  85 passed (4.9m)
== finished
```

The finishing script's `grep` for lint's summary line printed nothing this time (the linter writes one line per warning when it is piped); counted by hand:

```bash
pnpm -r lint 2>&1 | grep -c " warning "; pnpm -r lint 2>&1 | grep -c " error "
```

```text
8
0
```

The eight are the standing ones of earlier chapters; a ninth (an import left unused in `settlement.service.ts`) was this chapter's and is gone.

## 40.8 The paper

**Why.** A credit note for another shop's invoice must say so: the number on it is not one this shop ever issued. And a van needs a slip from the handheld that loaded it and one from the handheld that unloaded it.

**The part to understand:** in `packages/documents/src/receipt.ts`.

```ts
// ---------- goods between the shops, on the handheld's paper (chapter 40) ----------

// The slip of a transfer (HH-009, WS-061): what left for another shop, or what arrived from one.
// Sent: every line and the value at cost, for whoever carries the goods. Received: beside what
// was sent, what arrived and what did not, as the backend recorded it. Nothing is added up here.
export interface TransferSlipData {
  shop: { name: string; nameBn?: string | null }; // the shop this handheld is in
  direction: 'out' | 'in';
  number: string; from: string; to: string; // the two shops, as they are called
  at: string; terminal: string; person: string;
  // received and short: only on what arrived
  lines: { name: string; nameBn?: string | null; quantity: number; unit: string; received?: number | null; short?: number | null }[];
  value: number; // what was sent, at the sending shop's cost
  receivedValue?: number | null; differenceValue?: number | null;
}
const TRANSFER_WORDS = {
  out: ['Sent to another shop', 'অন্য দোকানে পাঠানো'], in: ['Arrived from another shop', 'অন্য দোকান থেকে এসেছে'],
  number: ['Transfer', 'ট্রান্সফার'], from: ['From', 'থেকে'], to: ['To', 'প্রতি'],
  date: ['Date', 'তারিখ'], terminal: ['Terminal', 'টার্মিনাল'], by: ['By', 'কর্মী'],
  sent: ['sent', 'পাঠানো'], arrived: ['arrived', 'পৌঁছেছে'], short: ['short', 'কম'],
  value: ['Sent, at cost', 'পাঠানো, ক্রয়মূল্যে'], receivedValue: ['Arrived, at cost', 'পৌঁছেছে, ক্রয়মূল্যে'], differenceValue: ['Did not arrive, at cost', 'পৌঁছায়নি, ক্রয়মূল্যে'],
  handed: ['Handed over by', 'হস্তান্তরকারী'], taken: ['Taken over by', 'গ্রহণকারী'],
} as const;

export function transferSlip(d: TransferSlipData, o: ReceiptOptions): Receipt {
  const w = (key: keyof typeof TRANSFER_WORDS) => (o.language === 'en' ? TRANSFER_WORDS[key][0] : o.language === 'bn' ? TRANSFER_WORDS[key][1] : `${TRANSFER_WORDS[key][1]} / ${TRANSFER_WORDS[key][0]}`);
  const named = (en: string, bn?: string | null) => (o.language === 'en' || !bn ? en : o.language === 'bn' ? bn : `${bn}\n${en}`);
  const money = (n: number) => formatMoney(n, o);
  const pair = (left: string, right: string, bold = false, size?: Size, leftShare = 50): Block => ({ t: 'cols', size, cells: [{ text: left, w: leftShare, bold }, { text: right, w: 100 - leftShare, align: 'right', bold }] });
  const b: Block[] = [];
  b.push({ t: 'text', text: named(d.shop.name, d.shop.nameBn), align: 'center', bold: true, size: 'l' });
  b.push({ t: 'text', text: w(d.direction), align: 'center', bold: true });
  b.push({ t: 'rule' });
  b.push(pair(w('number'), d.number, true, undefined, 40));
  // a shop's name on a line of its own: it does not fit beside its label on 58 mm
  for (const side of ['from', 'to'] as const) { b.push({ t: 'text', text: w(side), bold: true }); b.push({ t: 'text', text: d[side], align: 'right' }); }
  b.push(pair(w('date'), formatDhaka(d.at, o), false, undefined, 40));
  b.push(pair(w('terminal'), d.terminal, false, undefined, 40));
  b.push(pair(w('by'), d.person, false, undefined, 40));
  b.push({ t: 'rule', dashed: true });
  for (const l of d.lines) {
    b.push({ t: 'text', text: named(l.name, l.nameBn) });
    if (d.direction === 'out') b.push({ t: 'text', text: `  ${formatQuantity(l.quantity, o)} ${l.unit}`, size: 's' });
    else b.push(pair(`  ${w('sent')} ${formatQuantity(l.quantity, o)} ${l.unit}`, `${w('arrived')} ${formatQuantity(l.received ?? 0, o)}${l.short ? ` · ${w('short')} ${formatQuantity(l.short, o)}` : ''}`, false, 's', 40));
  }
  b.push({ t: 'rule' });
  b.push(pair(w('value'), money(d.value), d.direction === 'out', undefined, 60));
  if (d.direction === 'in') {
    b.push(pair(w('receivedValue'), money(d.receivedValue ?? 0), true, undefined, 60));
    if (d.differenceValue) b.push(pair(w('differenceValue'), money(d.differenceValue), true, undefined, 60));
  }
  b.push({ t: 'feed', lines: 2 });
  b.push({ t: 'text', text: `${w('handed')}: ____________` });
  b.push({ t: 'feed', lines: 2 });
  b.push({ t: 'text', text: `${w('taken')}: ____________` });
  return { paper: o.paper, blocks: b };
}
```

**What to notice.**

- **Blocks, like every paper** (chapter 13). The device draws them as a picture; no Bangla goes to a printer as text.
- **It adds nothing up.** Sent, arrived and "did not arrive" are the backend's three figures.
- **Two lines to sign**, as on the A4 sheet of chapter 39.

**Written around it.** `creditNote` takes `soldAt` and prints "Sold at" with the shop under the invoice number. `packages/documents/test/stock.spec.ts` has five new cases.

**Check.**

```bash
pnpm --filter @positive/documents test 2>&1 | grep "Tests "
```

```text
      Tests  49 passed (49)
```

## 40.9 The till: finding the sale and taking it back

**Why.** The returns sheet exists (chapter 20). It must find a sale that is in neither this terminal nor this shop, say whose it is, and not offer what cannot be done.

**The part to understand:** in `src/returns.ts`.

```ts
// The sale is not on this terminal and the backend did not answer: it may exist all the same.
export class NoAnswer extends Error {}

// Find a sale by its invoice number (typed, or scanned from the code on the receipt).
// The backend looks in this shop and then in the owner's other shops (POS-134, chapter 40): a
// sale of another shop comes back with `otherShop`, no method on its payments, and `notHere` on
// a line this shop cannot take. Such a sale is never on this terminal, so it needs a
// connection; "the backend said there is none" (null) and "nobody answered" (NoAnswer) are told apart.
export async function findSale(invoiceNo: string): Promise<KnownSale | null> {
  const no = invoiceNo.trim().toUpperCase();
  const mine = one<{ id: string; body: string; made_at: string }>("select id, body, made_at from documents where kind = 'sale' and number = ?", [no]);
  // Ask the backend too when it can be asked: another terminal may have taken some of it back.
  let answered = true;
  const theirs = await api<AtBackend>(`/sales/by-invoice/${encodeURIComponent(no)}`, { timeoutMs: 3000 }).catch((e) => { answered = e instanceof ApiError; return null; });
  if (mine) {
    const sale = JSON.parse(mine.body) as SaleBody;
    const here = returnedHere(mine.id);
    const units = new Map(rows<{ id: string; unit: string }>(`select v.id, u.symbol as unit from variants v join products p on p.id = v.product_id join units u on u.id = p.unit_id where v.id in (${sale.result.lines.map(() => '?').join(', ')})`, sale.result.lines.map((l) => l.variantId ?? '')).map((u) => [u.id, u.unit]));
    const known = new Map(rows<{ id: string; type: string; name: string; nameBn: string | null }>('select id, type, name, name_bn as nameBn from payment_methods').map((m) => [m.id, m]));
    return {
      id: mine.id, invoiceNo: sale.invoiceNo, at: sale.cart.at, pricesIncludeVat: sale.result.pricesIncludeVat, total: sale.result.totals.total, local: true, customer: sale.customer ?? null,
      payments: (sale.payments ?? []).flatMap((p) => { const m = p.methodId ? known.get(p.methodId) : undefined; return m ? [{ methodId: m.id, type: m.type, name: m.name, nameBn: m.nameBn, amount: p.amount }] : []; }),
      lines: sale.result.lines.map((l) => ({
        lineId: l.id, name: sale.names?.[l.id]?.name ?? '?', nameBn: sale.names?.[l.id]?.nameBn, unit: l.variantId ? units.get(l.variantId) : null,
        quantity: l.quantity, gross: l.gross, promotionDiscount: l.promotionDiscount, manualDiscount: l.manualDiscount, orderDiscount: l.orderDiscount, amount: l.amount, base: l.base, sd: l.sd, vat: l.vat, total: l.total,
        // The larger of what we took back and what the backend knows of: neither can be less than the truth.
        returned: Math.max(here.get(l.id) ?? 0, theirs?.lines.find((t) => t.lineId === l.id)?.returned ?? 0),
      })),
    };
  }
  if (!theirs && !answered) throw new NoAnswer();
  if (!theirs) return null;
  const here = returnedHere(theirs.id);
  return {
    id: theirs.id, invoiceNo: theirs.invoiceNo, at: theirs.soldAt, pricesIncludeVat: theirs.pricesIncludeVat, total: theirs.total, local: false, otherShop: theirs.otherShop ?? null, customer: theirs.customer ?? null,
    // a payment of another shop's sale carries no method: no way back but cash, credit or an exchange
    payments: (theirs.payments ?? []).flatMap((p) => (p.methodId ? [{ methodId: p.methodId, type: p.method, name: p.methodName, amount: p.amount }] : [])),
    lines: theirs.lines.map((l) => ({ ...l, returned: Math.max(l.returned, here.get(l.lineId) ?? 0) })),
  };
}
```

**What to notice.**

- **Two different "no"s.** Before this chapter a sale that was not found and a backend that did not answer gave the same message. For a customer holding another shop's receipt they are different things: "there is no such sale" and "I cannot look now". `NoAnswer` is thrown only when nobody answered.
- **A sale of another shop is never on the terminal**, so taking it back needs a connection to FIND it. The credit note itself is made like every document: stored here, `offline: true`, sent by the queue.
- **Payments without a method are dropped**, so `refundRoutes` is empty and the sheet offers cash, store credit (when the sale has a customer) or an exchange. No new rule on the till.

**Written around it.**

| File | What is worth noticing |
| --- | --- |
| `src/terminal.ts` | `KnownSale.otherShop`, `KnownLine.notHere`; a refund's body keeps `soldAt` for its own paper |
| `src/ui/Till.tsx`, `Return` | "Sold at" with the shop; a `notHere` line has no buttons and says why; `left()` of such a line is 0, so "Everything" skips it; when nothing can be taken back because of that, the sheet says so |
| `src/ui/Till.tsx`, `Find` | `NoAnswer` has its own words |
| `src/returns.ts`, `sayOtherShop` | the proof line `POSITIVE_RETURN_OTHER_SHOP` |
| `src/ui/words.ts` | English and Bangla |

**Check.** Step 40.12.

## 40.10 The handheld: send to another shop, coming in

**Why.** HH-009. The routes of chapter 39 take a handheld; the screen was missing. Chapter 33's rule decides the shape: a stock document being written on the floor is `floordoc.ts`, one at a time, kept at every change, sent by the person under an id made when it was started.

**The part to understand:** in `src/floordoc.ts`.

```ts
// ---------- between the shops (chapter 40) ----------

export interface OtherShop { id: string; code: string; name: string }
// Where this shop can send to: the owner's other shops.
export const otherShops = () => api<OtherShop[]>('/stock-transfers/shops', { timeoutMs: 6000 });
// Goods for another shop: scanned into lines like goods leaving, sent as one transfer.
export const startTransfer = (shop: OtherShop) => set({ ...fresh('transfer_out'), shop: { id: shop.id, code: shop.code, name: shop.name } });

export interface Incoming { id: string; number: string; fromCode: string; fromName: string; lines: number; sentAt: string }
// What is on its way to this shop.
export const incoming = async () => (await api<{ items: Incoming[] }>('/stock-transfers?direction=in&status=in_transit&pageSize=30', { timeoutMs: 6000 })).items;

interface TransferAtBackend {
  id: string; number: string; status: string; value: number; receivedValue: number; differenceValue: number;
  from: OtherShop; to: OtherShop;
  items: { lineNo: number; variantId: string; quantity: number; unitCost: number; received: number | null; difference: number | null; name: string | null; nameBn: string | null; variantName: string | null; unit: string | null }[];
}
// A transfer that is on its way here is opened to be counted. Its id is the transfer's. Every
// line starts empty: nothing is assumed to have arrived (chapter 39's rule, here too).
export async function startArrival(id: string) {
  const t = await api<TransferAtBackend>(`/stock-transfers/${id}`, { timeoutMs: 8000 });
  set({
    ...fresh('transfer_in'), id: t.id, number: t.number, shop: t.from,
    lines: t.items.map((l) => ({
      variantId: l.variantId, name: called(l.name, l.variantName), nameBn: l.nameBn, unit: l.unit ?? '', decimals: byVariant(l.variantId)?.allowsDecimal ? 3 : 0,
      quantity: 0, unitCost: null, batchNo: '', expiry: '', lineNo: l.lineNo, sent: l.quantity, answered: false,
    })),
  });
}

// ---------- lines ----------

// One scan adds what that code sells: one piece, or a pack's quantity. The line of the thing
// moves to the top, so the person sees what the last scan did. A weighed thing is added with
// nothing: its quantity is typed. Against an order only what the order names can arrive:
// anything else answers 'not_on_order' and changes nothing.
// Arriving from another shop the same holds for the transfer ('not_on_transfer'), a scan
// answers its line, and a scan beyond what was sent changes nothing ('more_than_sent').
export function add(found: Found): Line | 'not_on_order' | 'not_on_transfer' | 'more_than_sent' | null {
  if (!draft) return null;
  const by = found.priceMethod === 'weight' ? 0 : found.quantity;
  const old = draft.lines.find((l) => l.variantId === found.variantId);
  if (draft.kind === 'receipt' && !old) return 'not_on_order';
  if (draft.kind === 'transfer_in' && !old) return 'not_on_transfer';
  if (draft.kind === 'transfer_in' && old!.quantity + by > old!.sent!) return 'more_than_sent';
  // a weighed thing scanned on an arrival is not answered yet: its weight is typed
  const line: Line = old ? { ...old, quantity: old.quantity + by, ...(draft.kind === 'transfer_in' && by > 0 ? { answered: true } : {}) }
    : { variantId: found.variantId, name: called(found.name, found.variantName), nameBn: found.nameBn, unit: found.unit, decimals: found.allowsDecimal ? 3 : 0, quantity: by, unitCost: null, batchNo: '', expiry: '' };
  // against an order the lines keep the order's order: a person reads them beside the delivery note
  set({ ...draft, lines: keepsOrder(draft.kind) ? draft.lines.map((l) => (l.variantId === line.variantId ? line : l)) : [line, ...draft.lines.filter((l) => l.variantId !== found.variantId)] });
  return line;
}
// A figure typed on an arriving line is its answer, zero included.
export function change(variantId: string, patch: Partial<Pick<Line, 'quantity' | 'unitCost' | 'batchNo' | 'expiry'>>) {
  if (draft) set({ ...draft, lines: draft.lines.map((l) => (l.variantId === variantId ? { ...l, ...patch, ...(draft!.kind === 'transfer_in' && patch.quantity !== undefined ? { answered: true } : {}) } : l)) });
}
// A line of an order is not taken off the order: it has simply not arrived. A line of an
// arriving transfer is not taken off either: its answer is taken back, and it is empty again.
export const remove = (variantId: string) => {
  if (!draft) return;
  const kind = draft.kind;
  set({ ...draft, lines: keepsOrder(kind) ? draft.lines.map((l) => (l.variantId === variantId ? { ...l, quantity: 0, ...(kind === 'transfer_in' ? { answered: false } : {}) } : l)) : draft.lines.filter((l) => l.variantId !== variantId) });
};
// The lines are somebody else's list (an order's, a transfer's): they keep its order and none leaves.
const keepsOrder = (kind: Kind) => kind === 'receipt' || kind === 'transfer_in';

// What the backend will also check, said before sending.
export type Problem = 'no_lines' | 'reason' | 'quantity' | 'cost' | 'expiry' | 'unanswered' | 'too_many';
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export function problems(d: Draft): Problem[] {
  const p = new Set<Problem>();
  // against an order, a line with nothing is a line that did not come
  const lines = d.kind === 'receipt' ? d.lines.filter((l) => l.quantity > 0) : d.lines;
  if (d.kind === 'transfer_in') {
    // every line is answered, and none with more than was sent; zero is an answer
    if (d.lines.some((l) => !l.answered)) p.add('unanswered');
    if (d.lines.some((l) => l.quantity > (l.sent ?? 0))) p.add('too_many');
    return [...p];
  }
  if (!lines.length) p.add('no_lines');
  if ((d.kind === 'out' || d.kind === 'loss') && !d.reason.trim()) p.add('reason');
  for (const l of lines) {
    if (d.kind !== 'stocktake' && l.quantity <= 0) p.add('quantity');
    if (comesIn(d.kind) && l.unitCost === null) p.add('cost');
    if (comesIn(d.kind) && l.expiry.trim() && (!DAY.test(l.expiry.trim()) || Number.isNaN(Date.parse(l.expiry.trim())))) p.add('expiry');
  }
  return [...p];
}
```

**What to notice.**

- **Two kinds of the one document**, not a second store. Sending is goods leaving: scanned into lines. Arriving is somebody else's list: the lines are the transfer's, in its order, and none can be added or taken off.
- **Every arriving line starts unanswered**, drawn as a dash, not as 0. A scan answers its line by one; a typed figure answers it, zero included; "No answer yet" takes the answer back. `problems` refuses to send while a line is unanswered: chapter 39's rule (the receiver answers every line), on the device too.
- **A scan beyond what was sent changes nothing** and says so. Without that, the sixth scan of five would be found only by the backend, after the count.
- **The draft's id is the transfer's id** when arriving, and an id of its own when sending: both requests can be said twice.
- **What was short is read from the answer** (`difference` of each line), never subtracted here.

**Written around it.**

| File | What is worth noticing |
| --- | --- |
| `src/floordoc.ts`, `send` | one branch for both kinds; `Sent.transfer` keeps both shops and the backend's values for the slip |
| `src/floor.ts`, `summaryOf` | a transfer's paper is `transferSlip`; printed when a person asks (chapter 34's rule) |
| `src/ui/Till.tsx`, `Floor` | two buttons, a picking sheet for the shop or the transfer, the line as "answer / sent", "Receive" asked twice, the stored sheet with what arrived, what did not and the short lines |
| `src/ui/Till.tsx`, `FloorLine` | for an arriving line: "Arrived (pc) · sent 3" above the keypad |

**Check.**

```bash
cd apps/pos && npx tsc --noEmit -p . && echo clean
```

```text
clean
```

## 40.11 A second shop on the development database

**Why.** The development database had one real shop. The checks on the device need a second shop of the same owner with the list in it, a sale made there with a thing the first shop does not have, and goods on their way.

**Commands.**

```bash
cd apps/backend && pnpm second:shop        # the backend must be running
```

```text
$ tsx scripts/second-shop.ts
Made shop DH02
Pushed the list into DH02: done in 7 s
Made "Second shop tea", which DH01 does not have
SALE_A DH02-T1-2627-000001  total 55.37  (2 Rice 1, 1 Lentil 2, 1 Second shop tea)
SALE_B DH02-T1-2627-000002  total 32.22  (3 Oil 3)
TRANSFER TR-000001  9d461090-b952-4adc-ad29-c2e79514724b  value 67.00  (5 Rice 1, 3 Lentil 2, 2 Oil 3 to DH01)
```

**What to notice** in `apps/backend/scripts/second-shop.ts`: the shop is made through `POST /shops`, so `ShopService` names its group (chapter 37's rule for anything that makes a shop); the list goes in by a push, the designed way; a second run makes two more sales and one more transfer and nothing else.

## 40.12 On the device

Sunmi **V2sNC_GL** (`V319225720476`), the development shop's handheld T4, debug build, through `apps/pos/scripts/ui.sh` by test id. Scans were sent from the computer (`posdev://run/scan-…`): **staged**. Prints were stopped with `fail-prints` and the papers drawn as pictures with `draw-credit` and `draw-summary`: nothing was printed. The backend was stopped where it says so: **staged**. The scripts are `~/.positive-dev/ch40/a.sh`, `b.sh`, `c.sh`.

**A return of the other shop's sale, for cash.** Sale A was made in DH02: 2 Rice at 10.00, 1 Lentil, 1 "Second shop tea" (which DH01 does not have). Rice cost DH02 6.00.

```text
the device: V2sNC_GL; the till: Connected; Rahim (manager)
rice in DH01 before: 997496000 at 1000
== a number nobody has
said: No such sale: not on this terminal, not in this shop, not in another shop of the owner.
== the sale of DH02, found by its number
DH02-T1-2627-000001 · 03-12 18:55 | Sold at: GPOS Test, second shop (DH02). Money goes back in cash, as store credit or into an exchange.
lines: 2 sold | 1 sold | 1 sold | third line: This shop does not have this product: it cannot be taken back here.
controls: 2 plus buttons for 3 lines; routes other than cash: 0
all: 2 1 | total ৳ 30.00
one rice: 1 0 | total ৳ 10.00
the till: Credit note · DH01-T4-2627-CN000003 | give back ৳ 10.00 | Receipt NOT printed: out of paper (staged)
log: POSITIVE_RETURN_OTHER_SHOP {"creditNoteNo":"DH01-T4-2627-CN000003","invoiceNo":"DH02-T1-2627-000001","soldAt":"DH02","total":1000,"cashBack":1000}
backend: DH01-T4-2627-CN000003 total 1000 kind refund sold at DH02 of DH02-T1-2627-000001 flags none
paid back: Cash (cash) 1000 rounding 0
stock: DH01 refund 1000 at 600 -> 997497000 (sold at another shop: DH02-T1-2627-000001)
rice in DH01 after: 997497000 at 1000
drawn: "width":384,"height":1091
== found again: what came back is known
lines: 2 sold · 1 returned before | 1 sold
== with the backend stopped (staged), a sale of the other shop cannot be found
said: Not on this terminal, and there is no connection. A sale of another terminal or another shop can be found only with a connection.
== finished
```

Read back from the database: the credit note is DH01's, it says `sold at DH02`, 10.00 went back in cash, and one bar entered DH01's stock at 6.00, DH02's cost, with the invoice named. DH01 holds 997,496 of that rice at 10.00, so its average does not visibly move.

**An exchange.** Two oil of sale B (10.74 each, 21.48) come back; one rice (10.00) goes out.

```text
oil in DH01 before: 997584 at 1000; rice: 997497 at 1000
== two oil of DH02-T1-2627-000002 (DH02, 10.74 each) come back; one rice (10.00) goes out
the basket: ৳ 10.00
DH02-T1-2627-000002 · 03-12 18:55 | Sold at: GPOS Test, second shop (DH02). Money goes back in cash, as store credit or into an exchange.
picked 2 | back ৳ 21.00 | the difference: ৳ 11.00
the till: Credit note · DH01-T4-2627-CN000004 | New invoice · DH01-T4-2627-000011 | give back ৳ 11.00
log: POSITIVE_RETURN_OTHER_SHOP {"creditNoteNo":"DH01-T4-2627-CN000004","invoiceNo":"DH02-T1-2627-000002","soldAt":"DH02","total":2148,"cashBack":1100,"newInvoiceNo":"DH01-T4-2627-000011"}
backend: DH01-T4-2627-CN000003 total 1000 kind refund sold at DH02 of DH02-T1-2627-000001 flags none
paid back: Cash (cash) 1000 rounding 0
stock: DH01 refund 1000 at 600 -> 997497000 (sold at another shop: DH02-T1-2627-000001)
the new sale: DH01-T4-2627-000010 total 1000 paid: Cash 1000
oil in DH01 after: 997584 at 1000; rice: 997497 at 1000
drawn: "width":384,"height":1183
== what the shops owe each other now (GET /owner/settlement)
Traceback (most recent call last):
  File "<stdin>", line 7, in <module>
TypeError: unhashable type: 'dict'
== finished
-- the USB forwarding had dropped (adb reverse --list was empty): the two documents waited on the till; after ui.sh fix:
the till: Connected
backend: DH01-T4-2627-CN000004 total 2148 kind exchange sold at DH02 of DH02-T1-2627-000002 flags none
paid back: Exchange (exchange) 1000 rounding 0; Cash (cash) 1148 rounding -48
stock: DH01 refund 2000 at 800 -> 997586000 (sold at another shop: DH02-T1-2627-000002)
the new sale: DH01-T4-2627-000011 total 1000 paid: Exchange 1000
oil in DH01 after: 997586 at 1000; rice: 997496 at 1000
```

The first read-back shows the credit note of the run before: the USB forwarding had dropped while the script ran, so the till was right to say there was no connection and the two documents waited in its queue. After `ui.sh fix` they went by themselves, and the lines below the dash are the same queries again. 21.48 came back, 10.00 of it into the new sale, 11.48 in cash rounded to 11.00. The traceback at the end is mine too: the script's few lines that print the settlement used a shop (an object) as a key. The settlement was asked again, below.

What the owner is then shown:

```text
DH01 owes BIG1: returns 0, credit 0, total 0 | BIG1 owes DH01: returns 0, credit 0, total 0 | net: None
DH01 owes DH02: returns 0, credit 0, total 0 | DH02 owes DH01: returns 3148, credit 0, total 3148 | net: DH02 pays DH01 3148
BIG1 owes DH02: returns 0, credit 0, total 0 | DH02 owes BIG1: returns 0, credit 0, total 0 | net: None
returns: [{"id": "c46f4c42-b6e1-48f6-b43a-e7245a6e2cdd", "creditNoteNo": "DH01-T4-2627-CN000003", "invoiceNo": "DH02-T1-2627-000001", "at": "2026-12-03T13:06:26.722Z", "soldAt": "2026-12-03T12:55:24.409Z", "kind": "refund", "total": 1000, "soldIn": {"id": "a13e6184-5a0d-40b1-8774-1947b388586e", "code": "DH02", "name": "GPOS Test, second shop", "nameBn": null}, "returnedIn": {"id": "ce1a63ec-3d06-42ed-a049-4b8737fd9523", "code": "DH01", "name": "GPOS Feature and Drivers Test", "nameBn": null}, "paid": [{"method": "cash", "name": "Cash", "amount": 1000}]}, {"id": "9e0c34e2-a0fe-40c9-ae33-03b3f171b6a0", "creditNoteNo": "DH01-T4-2627-CN000004", "invoiceNo": "DH02-T1-2627-000002", "at": "2026-12-03T13:11:
```

DH02 owes DH01 10.00 + 21.48 = 31.48: what DH01 gave the customers for DH02's sales.

**The handheld: a transfer received short, one refused, one sent.** TR-000001 from DH02: 5 rice at 6.00, 3 lentil at 7.00, 2 oil at 8.00 = 67.00. By hand before the run: 5, 2 and 0 arrive, so 30.00 + 14.00 = 44.00 arrived and 7.00 + 16.00 = 23.00 did not.

```text
DH01 before: rice 997496 at 1000, lentil 999976 at 1000, oil 997586 at 1000
on the way: TR-000001 in_transit DH02->DH01 value 6700 received 0 difference 0 lines 5 at 600 got -, 3 at 700 got -, 2 at 800 got -
== Coming in
asked: Which transfer has arrived? | TR-000001 GPOS Test, second shop (DH02) · 03-12 18:55 
Coming in · TR-000001 | From: GPOS Test, second shop (DH02) | Scan what came off the van, or tap a line and type how much. Every line needs an answer; 0 is one.
lines: Rice 1 · Small – / 5 | Lentil 2 – / 3 | Oil 3 – / 2
-- sent before every line has an answer
said: Say how much arrived on every line. 0 is an answer.
-- something that is not on the transfer
said: Onion (loose): not on this transfer
-- five rice scanned, then a sixth
rice: 5 / 5
the sixth: Rice 1: more than was sent | rice: 5 / 5
-- lentil: two typed of three; oil: none came
the line: Lentil 2 | –
lines: 5 / 5 | 2 / 3 | 0 / 2
asked: 
Coming in · stored | TR-000001 | GPOS Test, second shop (DH02) | lines 3 | arrived ৳ 44.00 | did not ৳ 23.00 | short lines 2: short by 1 pc; short by 2 pc
backend: TR-000001 received DH02->DH01 value 6700 received 4400 difference 2300 lines 5 at 600 got 5, 3 at 700 got 2, 2 at 800 got 0
DH01 after: rice 997501 at 1000, lentil 999978 at 1000, oil 997586 at 1000
drawn: "width":384,"height":1339
== Send to another shop
asked: Which shop are the goods for? | BIG1 DH02 
-- to a shop that does not have the product (BIG1 was never given the list)
Send to another shop · 0 | To: Timing shop (BIG1)
said: The other shop does not have these products from the shared list yet. Push the list into it first.
-- to DH02: two oil, one lentil
Send to another shop · 0 | To: GPOS Test, second shop (DH02)
lines: Lentil 2 1 | Oil 3 2
Send to another shop · stored | TR-000002 | GPOS Test, second shop (DH02) | lines 2 | value ৳ 30.00
backend: TR-000002 in_transit DH01->DH02 value 3000 received 0 difference 0 lines 1 at 1000 got -, 2 at 1000 got -
DH01 after sending: lentil 999977 at 1000, oil 997584 at 1000
drawn: "width":384,"height":1012
== with the backend stopped (staged), nothing can be chosen
said: This needs a connection.
== finished
```

(`asked:` is empty because a button's test id carries no text; the button was there and was pressed.) BIG1 is the timing shop: it is in the owner's group and was never given the list, so the backend refuses by name and the handheld shows its words.

---

## Routes added

| Route | Who | What |
| --- | --- | --- |
| `GET /v1/owner/settlement?from=&to=` | an account that owns shops, asked without a shop | `{ from, to, shops, pairs, returns, credit }` |

Changed: `GET /v1/sales/by-invoice/:no` also finds a sale of the owner's other shops (`otherShop`, `notHere`); `GET /v1/owner` has `settle`; `GET /v1/refunds/:id` and the list have the selling shop; `GET /v1/sales/:id` names the shop of each credit note; `PUT /v1/refunds/:id` takes a sale of the group.

## Mistakes found while building

- **Mine, in the backend test, three expectations**: I looked for a shift's expected cash under `summary.` (it is at the top of the answer), and expected 422 where `STORE_CREDIT_NEEDS_CUSTOMER` is 409 and 409 where `REFUND_PAYMENT_MISMATCH` is 422. The code was right each time; the product's figures (stock, averages, what is owed) were right at the first run.
- **Mine: a passing test of chapter 28 failed in the finishing run** (`reports.e2e-spec.ts`, "a sale comes with its terminal, who sold it, and the credit notes against it"). I had added the shop's id, code and name to EVERY credit note of a sale, and that test states what a credit note of a sale looks like, field by field. The test was right: an answer other code relies on had changed shape for no reason. The code changed, not the test: only a credit note written by another shop carries `takenBackAt`. I had run the new test file alone three times and not the whole suite; the finishing run was run again from the start.
- **The settlement was first worked out in the controller.** Controllers return what a service gives; it moved to `OwnerService.settle`.
- **A sheet name of 33 characters** for the credit table: a spreadsheet takes 31. Seen before the check ran.
- **An unused import** left in `settlement.service.ts` by the first session's draft: a ninth lint warning. Gone.
- **On the device, the first run pressed nothing below the lines of the sale.** The handheld lay on its side with auto-rotate on, the till drew sideways, and the buttons under the list were off the screen ("NOT FOUND"). The check scripts now hold the screen upright while they run and give auto-rotate back afterwards. Whether the till should ever turn is for the hand tests.
- **On the device, the exchange was read back too early**: see 40.12. The rule was already written (`adb reverse --list` first); the scripts of this chapter put the forwarding back before every part, and that part had no such line.
- **A return wrote no proof line.** Chapter 20 read its proof from the database only; `POSITIVE_RETURN_OTHER_SHOP` was added before the run that is pasted.

## Versions pinned in this chapter

None.

## Alternatives rejected

- **A credit note of the SELLING shop, written at the other shop's till.** A terminal is the only issuer of its numbers, and a shift's drawer must balance in the shop it stands in.
- **A third document, "inter-shop return".** A refund is a credit note; an exchange is a credit note and a sale. There is still no third.
- **Looking the product up by barcode at the return.** One matcher (chapter 38's tie).
- **Returned goods at the returning shop's average cost.** They would enter at a cost the shop never paid, and a cheap shop's stock would be valued by a dear shop's sale or the other way round. The sale recorded what they cost.
- **Settling at cost instead of at what the customer was given.** The debt between the shops is the money one paid out for the other. What the goods are worth to the shop that now holds them is a second question, asked of the customer.
- **A table of settlements with a "settled" tick.** Nobody asked for one yet; asked of the customer.
- **Working out the crossings in SQL.** Oldest-credit-first over a ledger with adjustments is a loop; as a function without a database it has seven tests.
- **Copying the other shop's sales to the terminal** so that a return could be found offline. A terminal holds its own sales; a shop's worth of another shop's is a sync nobody asked for.
- **Prefilling the arrived quantities on the handheld**, or drawing an unanswered line as 0.
- **A second store on the handheld for transfers.** `floordoc.ts` is one document at a time.
- **Adding the settlement to the owner's existing file.** A passing check asserts its three sheets; the settlement page has its own file.

## Left open

- **Nothing records that the shops settled.**
- **A flagged offline return of a product the shop does not have** moves no stock; nothing later puts the goods anywhere. A manager reads the flag.
- **The VAT of a credit note written by another shop** (two BINs): asked of the customer.
- **The till can turn sideways** on a handheld that lies on its side.
- **A transfer cannot be taken back from the handheld**, only from the back office.
- **An arriving transfer is not announced** on the handheld; a person opens "Coming in". Push is chapter 41.

## The prompt that builds this chapter

For a Claude session with a terminal on the Mac, the repository at tag `ch39` and a Sunmi handheld on the cable:

```text
Read HANDOFF.md, CLAUDE.md and docs/chapters/chapter-39-transfers.md; chapters 7 and 20 for
refunds at the backend and at the till, 33 and 34 for floordoc.ts and the handheld's paper,
35 to 38 for the credit ledger, the group, the owner's view and the ties; the Product
Requirements POS-134, HQ-023, AC-18, AC-36 and HH-009. Build chapter 40, "Returns and money
between the shops", as one commit "ch40: returns and money between the shops", tagged ch40, in
the owner's name only. Do not push.

Decide and write down: a return at the other shop is an ordinary credit note of the shop that
takes the goods back, with refunds.other_shop_id naming the shop that sold; the sale is found
through GET /sales/by-invoice/:no, which looks in the shop and then in the group and answers
another shop's sale with otherShop, payments without method ids, and notHere on lines this shop
does not have from the list; money goes back in cash, as store credit (the sale must have a
customer) or into an exchange; the goods enter this shop's stock on its own variant at the
cost the sale line recorded; a product not here is refused by name online and flagged
(product_not_here, no stock) offline; the shop that sold owes the shop that took back the
credit note's total; for store credit the shop that issued owes the shop where it was spent,
oldest credit first; nothing is marked settled.

Backend. (1) counterparts(db or tx, variantIds, toShopId) in stock/counterpart.ts, used by
TransferService.send and by returns. (2) refunds.other_shop_id with a partial index; migration
by drizzle-kit. (3) SaleService.byInvoiceNo with the group fallback, built from view();
forReading names the shop of each credit note. (4) RefundService: the sale in the shop or the
group (SALE_NOT_FOUND kept); preparePayments refuses record, card and provider methods and an
original payment for another shop's sale; in the transaction counterparts, RETURN_PRODUCT_NOT_HERE
through wrongHere, stock on this shop's variant with unitCost mulDiv(cost, 1000, quantity);
get and list name the selling shop; stored() untouched. (5) creditCrossings(entries), no
database, with unit tests; SettlementService.of(shops, range) -> pairs, returns, credit;
OwnerService.view gets settle; GET /owner/settlement. (6) test/between-shops.e2e-spec.ts with
its own e-mails and shop codes, the figures of AC-18 and AC-36 worked out by hand first, every
refusal, both shops asking for the same bar at once.

Back office. The owner's page: "To settle between the shops" (each pair both ways and the net
as a sentence), linking to /owner/settlement (the days in the address; three tables; one
file). A sale's credit notes written in another shop named and not linked; a return's page and
the returns list say "Sold at". Words in English and Bangla. e2e/16-between-shops.spec.ts. Do
not change the owner's existing file: check 13 asserts its sheets.

Shared paper. creditNote takes soldAt; transferSlip(d, o) for a transfer sent or received, with
tests.

The till. findSale keeps otherShop and notHere and tells "no such sale" from "no answer"
(NoAnswer); the returns sheet says "Sold at", gives a notHere line no buttons and a reason;
a proof line POSITIVE_RETURN_OTHER_SHOP.

The handheld. Two kinds of floordoc.ts: transfer_out (pick the shop from GET
/stock-transfers/shops, scan into lines, PUT /stock-transfers/:id under the draft's id) and
transfer_in (GET /stock-transfers?direction=in&status=in_transit, open one, the draft's id is
the transfer's, every line unanswered and drawn as a dash, a scan answers by one and is refused
beyond what was sent, a typed figure answers, zero included; not sent while a line is
unanswered; PUT /stock-transfers/:id/receive). The stored sheet shows what arrived, what did
not and the short lines from the answer; the slip is printed when asked.

On the device. A script apps/backend/scripts/second-shop.ts (pnpm second:shop): a second shop
of the seeded owner through POST /shops, the list pushed, one product only it has, stock, two
sales, a transfer to DH01. Then through the screen's own controls, prints stopped: find the
other shop's sale by number, one thing back for cash, a line that is not here, an exchange, no
connection; a transfer received short and one sent. Read each back from the database. Hold the
screen upright while a check runs, and put the forwarding back before every part.

Finish: type-check, lint, unit tests, the backend's e2e three times, the browser checks;
docs/chapters/chapter-40-between-shops.md built with scripts/chapter-doc.py, ending with this
prompt, then the hand-test table and the questions for the customer; HANDOFF.md, CLAUDE.md,
README.md; stop the servers; tell the owner what to push.
```

## Hand tests waiting for the owner (all chapters so far)

Carried forward from chapter 39 and added to (51 to 54 are new). By the owner's word these are done together, in a chapter of their own, the last before the payment gateways; none is waited for before then.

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
| 41 | ch35 | In the back office, "Customers", "Customers from a file": choose the shop's real customer list (Excel or CSV with the columns Name, Phone and Note) | The notice says how many were added and which rows could not be read; they are in the list with card codes; the same file again adds nobody |
| 42 | ch36 | Print the code `C0000001` as a barcode (Code 128; any barcode maker), and scan it with the gun at the counter and with the handheld's own scanner, with nothing in the basket and again with the customer sheet open | The customer sheet opens with that customer on the sale; in the open sheet the scan names her; a product's barcode scanned in the open sheet is said not to be a card and is not added |
| 43 | ch36 | With paper in the printer, on 80 mm (D3) and 58 mm (V2s): sell to a customer, take one thing back "As store credit", then sell to her again and pay part with "Store credit" | The credit note says "Given as store credit" and "Store credit now" with the same figure as the back office's ledger; the receipt names her and says "Store credit left"; no label breaks badly on either width |
| 44 | ch36 | With a customer who holds credit on the sale, switch the Wi-Fi off, wait for "No connection", open the payment box and choose "Store credit"; then pay in cash | The box says store credit needs a connection and Confirm stays grey; the cash sale goes through and is sent when the Wi-Fi is back |
| 45 | ch36 | On the counter (D3): open "Customer", find one, write a new one down, and pay a sale partly with store credit | The sheet and the payment box are laid out for the wide screen, nothing is cut off, and the customer's display shows the total as before |
| 46 | ch37 | On your own phone: sign in to the back office with the owner's account (it must own two shops), tap "Your shops side by side", then "Yesterday", then "Open" one of the shops | Today's net sales, number of sales and stock for each shop and together, readable without zooming; the tables scroll sideways inside the page; the shop opens, and "Your shops" leads back (AC-20) |
| 47 | ch38 | With a terminal in each of the two shops: change a price in the first shop's back office, open "The shared product list" from "Your shops side by side", press Push for the second shop (prices ticked), and when it says done scan the item on the second shop's terminal | The second shop's terminal sells at the new price within seconds, without anyone touching it; the receipt shows the new price; the first shop's terminal has it too |
| 48 | ch39 | With a real delivery between the two shops: in shop one's back office, "Stock", "Transfers", "Send to another shop"; add what is loaded by scanning it with a gun; send; "On paper", print, give the sheet to the driver. In shop two, count what comes off the van, open the transfer, type what arrived on every line (leave one line short on purpose), "Receive" | Shop one's stock fell when it was sent; shop two's rose by what was typed; the transfer says "Received" with the short line and its value as the difference; "Your shops side by side" showed it under "On the way between the shops" in between and "Stock in every shop" added up before and after |
| 49 | ch39 | Look at the printed transfer sheet of test 48 | One A4 page, both shops, the number, every line with batch and expiry where the goods have them, room for two signatures; decide whether the cost of the goods belongs on a paper the driver carries |
| 50 | ch39 | With a terminal signed in at shop two showing an item at 0 in stock: receive a transfer of that item in shop two's back office | The terminal shows the new stock within seconds, without anyone touching it |
| 51 | ch40 | With a real receipt of a sale made in shop two, at a till of shop one with the printer on: "Returns", scan the code on the receipt (or type its number), take one thing back, "Refund in cash" | The sheet says "Sold at" with shop two's name; the drawer opens (at a counter); the credit note on paper has shop one's head and number, the invoice number of shop two and the line "Sold at"; in shop one's back office the return says where it was sold, in shop two's the sale says where a thing came back |
| 52 | ch40 | The same receipt, a thing shop one does not sell (a product only shop two has) | Its line has no buttons and says the shop does not have the product; nothing of it can be taken back |
| 53 | ch40 | A real delivery, with two handhelds (or one, signed in at each shop in turn): at shop two "Floor", "Send to another shop", pick shop one, scan what is loaded with the handheld's scanner, "Send", "Print"; at shop one "Floor", "Coming in", pick it, scan what comes off the van (leave one line short, type 0 on one), "Receive", "Print" | Two slips, each with both shops, the number, every line and room for two signatures; the second says what was sent, what arrived and what was short; a scan beyond what was sent is refused and the line says so |
| 54 | ch40 | After tests 51 and 53, in the back office as the owner: "Your shops side by side", "To settle between the shops", then "The returns and the credit, listed"; download the file | Shop two owes shop one what was paid out for its sale; the list names the credit note and the invoice; the file opens in Excel with the same figures; work one pair out with a calculator |

## Questions for the customer (all chapters so far)

These travel with the hand tests (the owner's word, 2026-12-03): both are the end of every chapter document, both are in `HANDOFF.md`, and both are worked through together before the payment gateways. No chapter waits for an answer; what was decided meanwhile is said with each question. The first seven are new in this chapter.

- **A credit note written in shop two for an invoice of shop one: whose VAT return is it in?** Built: it is shop two's document in every way (its number, its books, its VAT figures), and it names the invoice and the shop that sold. If the two shops have BINs of their own, NBR may want the credit note to come from the shop that issued the invoice. Then a return at the other shop needs another paper, or must be refused.
- **Should money for a sale paid by bKash or card in shop one go back the same way when the goods come back in shop two?** Built: in cash, as store credit or into an exchange only. The other shop's wallet and bank account are not shop two's to pay from.
- **Do the shops record that they settled?** Built: "To settle" is a figure for the days asked, like a report; nothing is ticked off and nothing carries over. If the owner wants "settled up to this day" with a balance carried forward, that is a record still to build.
- **At what figure do the shops settle a return?** Built: the selling shop owes the returning shop what the customer was given (the credit note's total, VAT inside). The goods enter the returning shop's stock at what they cost the selling shop. Should the goods be settled too (they are now on the other shop's shelf), or sent back by a transfer?
- **A product the returning shop does not sell**: built: it cannot be taken back there. Should it be accepted and sent back to the shop that sells it?
- **Who may take back another shop's sale?** Built: whoever may refund, with the same manager's go-ahead as for the shop's own sales. Should it always need a manager?
- **Should the cost of the goods be on the handheld's transfer slip?** It shows the value at cost, like the A4 sheet of chapter 39; the driver carries it.
- **Goods that arrive short: whose loss is it?** Today what did not arrive is written on the transfer as the difference, at cost. It left the sending shop's stock and enters nobody's, and it is in no shop's loss report. Should it be booked as a loss of the shop that sent, or of the shop that received, or decided each time?
- **May a shop send more than its books say it has?** It can today, as with every stock document: the level goes below zero and says so. Or should sending be refused when the books hold less?
- **When dated goods arrive short, which batch is short?** The page assumes the latest expiry is missing (the earliest is taken as arrived, so it is sold first). Should the receiving shop say which batch was short?
- **Who may send and who may receive between the shops?** Whoever may write stock documents does both, in the back office (and on the handheld once it has the screen). Should receiving, or taking a transfer back, be a manager's? Should the owner have to approve a transfer?
- **Should a shop be able to ask for goods?** Today the shop that has the goods sends them. A request from the other shop, approved by the sender, is not built.
- **Should the cost of the goods be on the printed transfer?** The A4 sheet shows the cost of one and the value at cost; the driver carries it.
- **A product the other shop does not have** cannot be sent until the owner pushes the list into that shop. Is that right, or should sending it add it there?
- **Which shop keeps the product list?** The owner's first shop, by rule; the list is changed there and pushed into the other. Should the owner be able to choose, or to keep a list that is no shop's?
- **May the second shop have its own prices?** It can today: the owner pushes "without prices" and each shop keeps what it set. If prices must always be the same, the tick goes and prices are always pushed.
- **Should promotions and suppliers be shared too?** A push carries products, variants, barcodes, categories, units and (when asked) prices. Promotions and suppliers stay each shop's own.
- **Should every shop get every product?** A push carries the whole list. A shop that sells only part of it would need a list of its own or categories left out.
- **Who may see the owner's view?** Only whoever owns the shops. A manager who works in both shops signs in to one at a time. Should a role be able to see both?
- **A slip of its own for store credit?** When credit is given the credit note says what the customer holds now, and when it is spent the receipt says what is left. The requirements say 'a store credit slip': are these two papers that slip, or is a separate one wanted?
- **Store credit on a sale a manager allowed, and in an exchange.** The till does not offer store credit on a sale that carries a manager's go-ahead (a discount above the limit, a typed price) or as the payment of an exchange: such sales are not shown to the backend first. Is either needed?
- **Does store credit expire?** The requirements do not say. It does not expire.
- **Who may take a customer off the list?** Adding, changing and deleting a customer are one right, which a cashier has. Should deleting be a manager's?
- **Customer cards.** Every customer has a code (`C0000123`) that a scan will find. Does the shop hand out cards? If it already has cards with numbers of its own, those numbers have to be stored instead.
- **The pilot shop's real product list.** The import was rehearsed on made-up files. A copy of the shop's own list, as early as possible, shows which of its columns the page cannot take (hand test 17).
- **A password of one's own, and an owner's forgotten password.** Whoever may edit staff sets an employee's password; nobody can change their own, and nothing recovers an owner's. Recovery needs e-mail or SMS, which the backend does not send. Which, and when?
- **Checkout layout and shift mode** (WS-111, WS-113) are in the requirements as settings; no till reads either. What should each change at the till?
- **Where do pictures live** (customer-display adverts, later product pictures)? Chapter 29 cannot start its second half without an answer. (Reports were built first, as chapter 27; receipts are chapter 29.)
- **Which form is the pilot shop's VAT invoice?** The A4 page of chapter 28 is titled "VAT invoice" and carries seller, BIN, buyer and each line's VAT. The accountant should see one printed before a customer does (hand test 29).
- **Who reviews a flagged sale, and what must they write?** The backend can record a review; the back office shows flags and has no button yet.
- **Are costs typed with or without VAT?** A cost from a supplier's bill becomes the stock's cost and the profit in the reports. Whether the shop reclaims input VAT decides it: the accountant (hand test 32).
- **Should ordering from suppliers be a right of its own?** Today whoever may write stock documents may order and receive.
- **What a supplier owes is shown and never settled.** Returns add up; nothing takes a credit or a payment off. Does the owner want a supplier account?
- **Sales by staff and by device, and a dashboard** (WS-130 to WS-138 name them). Chapter 9's reports group by neither. Wanted for the pilot? And which three figures should the back office open with?
- **Should a batch price change move pack prices too?** A carton with its own price keeps it when its product goes up by 5%. And should rounding offer "always up" or prices ending in 9?
- **The Bangla of the back office** (`apps/web/src/lib/words.ts`) and of the reasons a row is left out (`ROW_PROBLEMS` in `packages/error-codes`).
- **Which labels does the pilot shop's scale print: weight or price?** Chapter 21 reads weight labels. A price label needs a decision: the line takes the label's total as it stands.
- **Held sales at the end of the day.** Nothing discards a parked basket. Should closing a shift refuse, warn, or clear them?
- **The Bangla wording of the till** (`apps/pos/src/ui/words.ts`), now including the returns screens, and of the credit note (`CN_WORDS` in `packages/documents/src/receipt.ts`).
- **The Bangla wording of the receipt** (`WORDS` in `packages/documents/src/receipt.ts`) is not a native speaker's: correct it. (That the printing itself is right and legible was settled by the owner's photograph in chapter 14.)
- **Hardware still to meet** (none of it blocks chapter 18): a handheld's built-in scanner (the V2s has one; nobody has pulled its trigger with the app running); a generic ESC/POS printer; a label-scale barcode. For chapter 36 the terminal, drawer and scanner are needed together again.
- **A printer that is not ready.** Open the D3's printer cover, press "Print last sale": the screen should say `cover open` and the sale must stay unprinted.
- **The 58 mm paper.** The V2s printed two receipts, a reprint and a shift report in chapter 17. Is the compact layout right and readable?
- **A shift and its cashiers.** Anyone who signs in sells into the open shift. May a second cashier, or must each open their own?
- **A keyboard beside the gun.** Every external keyboard is taken for a scanner (chapter 14, step 14.1), so a USB keyboard cannot be used for typing on a terminal. Does any pilot counter need one? If so the terminal needs a setting naming its scanner.
- **Gate G3 on real power cuts.** Five times during a run of sales: hold the power button until the device is off. Needs the owner's hand and a build that starts without the computer.

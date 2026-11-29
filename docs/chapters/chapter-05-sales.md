# Chapter 5: Sales, shifts and cash

The backend receives sales. It does not make them: the terminal prices a sale, gives it its invoice number and takes the cash, and then hands the finished sale over. The backend checks it and stores it, strictly while the customer is still at the counter, and tolerantly when the receipt was printed hours ago with no connection. Around the sale: shifts with a cash float, cash in and out, the closing count, the list of sales a manager must look at, and the check that no invoice number is missing or used twice.

Tag `ch05`. 30 new end-to-end tests (103 in all), 3 new unit tests in the backend (10), 8 new tests in `packages/pricing` (69).

**How to read this chapter.** As before: each step says why, gives the commands in order, shows one file in full, then lists the files written the same way so you can open and compare them, and ends with a check.

```bash
git diff --stat ch04 ch05      # every file this chapter added or changed
git show ch05:apps/backend/src/v1/sales/sale/sale.service.ts    # one file as this chapter left it
```

All paths below are inside `apps/backend/` unless they start with `packages/`.

**The one idea of this chapter.** Every check in it can fail in two situations, and they get opposite answers (requirements, section 10):

| | The sale is being made now (`offline: false`) | The sale was made without a connection (`offline: true`) |
| --- | --- | --- |
| Where is the customer? | At the counter | Gone, with a printed invoice |
| A check fails | Refuse, say why; nothing is stored | Store it exactly as sold, and flag it for the manager |
| Why | The cashier can still fix it | The invoice exists. Dropping or changing the record would make the books lie |

Once you see that, most of the code is one small function called `wrong()`, used at each check.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| The terminal sends the priced sale with its unique key; the backend checks and stores it; no per-shop lock (POS-060 to POS-062) | 5.8, 5.11 |
| Each sale has an id made on the terminal, which is also its duplicate-protection key (POS-140 to POS-145, OFF-06) | 5.4, 5.8 |
| The backend checks that the sale adds up, and online also that its prices are current (OFF-13) | 5.1, 5.8 |
| A sale already paid offline is stored as sold, at its prices, and never dropped or changed (OFF-07, OFF-14) | 5.8 |
| Price changed, item off sale: listed for the manager (OFF-08) | 5.8, 5.10 |
| Invoice number: shop, terminal, fiscal year, serial; issued by the terminal; the backend lists gaps and repeats (TAX-05, OFF-05) | 5.3, 5.10 |
| Buyer name and BIN above the threshold (TAX-04) | 5.8 |
| Role discount limits and price changes need a manager (POS-079, POS-050 to POS-055) | 5.9 |
| Settlement is one repeat-safe transaction; sale, payment and fulfilment status kept apart (POS-106, POS-113) | 5.4, 5.8 |
| A sale of nothing is settled without a payment line (POS-102) | 5.8 |
| The serving employee is recorded (POS-040) | 5.7 |
| Shifts: open with a float, cash in and out, open drawer, summary, handover with counted cash, history (POS-170 to POS-176) | 5.6 |
| Open and close a shift, cash in and out, without a connection (OFF-01) | 5.5, 5.6 |

Not in this chapter: other payment methods and cash rounding (chapter 6), refunds, voids and credit notes (chapter 7), stock (chapter 8; the place where it will hook in is marked `STOCK` in step 5.8), receipts (chapter 11), held sales and customers (later chapters).

| Step | What it does | The file to understand |
| --- | --- | --- |
| 5.1 | "Does this sale add up?" | `packages/pricing/src/verify.ts` |
| 5.2 | New error codes | `packages/error-codes/src/index.ts` |
| 5.3 | Invoice numbers | `sale/invoice-number.ts` |
| 5.4 | The models | `shift.schema.ts`, `sale.schema.ts` |
| 5.5 | Who did it, online and offline | `sales/actor.ts` |
| 5.6 | Shifts and cash | `shift.service.ts` |
| 5.7 | What a sale request looks like | `sale.dto.ts` |
| 5.8 | Receiving a sale | `SaleService.submit` |
| 5.9 | What a cashier may not do alone | `SaleService.checkApprovals` |
| 5.10 | Flagged sales and the number sequence | `SaleService.sequences` |
| 5.11 | The routes | `sales.controller.ts` |
| 5.12 | A terminal in one file | `scripts/sell-demo.ts` |
| 5.13 | The tests | `sales.e2e-spec.ts` |

---

## 5.1 "Does this sale add up?"

**Why.** The requirements split the backend's check in two (OFF-13). Chapter 4 built the second half: *are the prices the current ones?* (`comparePricing`, which needs the shop's price data). This is the first half: *is the arithmetic right?* It needs nothing but the sale itself. It takes the prices, promotions and VAT rates the sale *states* and redoes every calculation that follows from them.

The two halves catch different things. A terminal with yesterday's prices fails the second and passes the first: an honest sale on old data. A sale whose total is ৳10 less than its lines passes the second, if the prices are right, and fails the first: that is a broken app or a dishonest one.

It lives in `packages/pricing` because it is pricing arithmetic, and because the terminal can run it on its own sales before sending them.

**The file to understand:** `packages/pricing/src/verify.ts`.

```ts
import { discountOn, ENGINE_VERSION } from './engine.js';
import { mulDiv } from './money.js';
import type { Cart, PricingResult } from './types.js';
import { splitTax } from './vat.js';

export interface Issue {
  lineId?: string;
  field: string; // which number is wrong
  expected: number | string | null;
  actual: number | string | null;
}

// Does a priced sale add up?
//
// This is a different question from "are its prices the current ones" (comparePricing answers that
// one, and needs the shop's price data). verifyResult needs nothing but the sale itself: it takes
// the prices, promotions and VAT rates the result CLAIMS and redoes every calculation that follows
// from them. A result that came out of priceCart always passes. One that was edited afterwards,
// or produced by a broken build of the app, does not.
export function verifyResult(cart: Cart, result: PricingResult): Issue[] {
  const issues: Issue[] = [];
  const check = (field: string, expected: number | string | null, actual: number | string | null, lineId?: string) => {
    if (expected !== actual) issues.push({ ...(lineId ? { lineId } : {}), field, expected, actual });
  };

  check('engine', ENGINE_VERSION, result.engine);
  const cartLines = new Map(cart.lines.map((l) => [l.id, l]));
  const seen = new Set<string>();
  let eligibleLeft = 0; // what order-level discounts may be taken from: every line that is not open-price

  for (const l of result.lines) {
    const line = cartLines.get(l.id);
    if (!line || seen.has(l.id)) { issues.push({ lineId: l.id, field: 'line', expected: null, actual: l.id }); continue; }
    seen.add(l.id);
    const numbers = [l.price, l.per, l.gross, l.promotionDiscount, l.manualDiscount, l.orderDiscount, l.amount, l.vatRate, l.sdRate, l.base, l.sd, l.vat, l.total];
    if (numbers.some((n) => !Number.isSafeInteger(n) || n < 0) || l.per === 0) { issues.push({ lineId: l.id, field: 'numbers', expected: null, actual: null }); continue; }

    check('quantity', line.quantity, l.quantity, l.id);
    check('variantId', line.variantId ?? null, l.variantId, l.id);
    check('gross', mulDiv(l.quantity, l.price, l.per), l.gross, l.id);
    const open = Boolean(line.open);
    if (open) check('price', line.open!.price, l.price, l.id);
    if (line.manualPrice !== undefined) check('price', line.manualPrice, l.price, l.id);
    check('priceChanged', String(line.manualPrice !== undefined), String(l.priceChanged), l.id);
    // No promotion on an open-price line or on a price the cashier typed.
    if (open || l.priceChanged || l.promotionId === null) check('promotionDiscount', 0, l.promotionDiscount, l.id);
    if (l.promotionDiscount > l.gross) { issues.push({ lineId: l.id, field: 'promotionDiscount', expected: l.gross, actual: l.promotionDiscount }); continue; }
    const afterPromotion = l.gross - l.promotionDiscount;
    check('manualDiscount', open ? 0 : discountOn(afterPromotion, line.discount), l.manualDiscount, l.id);
    if (open) check('orderDiscount', 0, l.orderDiscount, l.id);
    else eligibleLeft += Math.max(0, afterPromotion - l.manualDiscount);

    const amount = afterPromotion - l.manualDiscount - l.orderDiscount;
    check('amount', amount, l.amount, l.id);
    if (amount < 0) continue;
    const tax = splitTax(amount, l.vatRate, l.sdRate, result.pricesIncludeVat);
    check('base', tax.base, l.base, l.id);
    check('sd', tax.sd, l.sd, l.id);
    check('vat', tax.vat, l.vat, l.id);
    check('total', tax.total, l.total, l.id);
    if (l.exempt) check('vatRate', 0, l.vatRate + l.sdRate, l.id);
  }
  // A sale holds every line of its cart: a line that could not be priced cannot be sold.
  for (const id of cartLines.keys()) if (!seen.has(id)) issues.push({ lineId: id, field: 'line', expected: id, actual: null });

  // Totals are sums of the lines and nothing else.
  const t = result.totals;
  const sum = (pick: (l: PricingResult['lines'][number]) => number) => result.lines.reduce((a, l) => a + pick(l), 0);
  check('totals.gross', sum((l) => l.gross), t.gross);
  check('totals.promotionDiscount', sum((l) => l.promotionDiscount), t.promotionDiscount);
  check('totals.manualDiscount', sum((l) => l.manualDiscount), t.manualDiscount);
  check('totals.orderDiscount', sum((l) => l.orderDiscount), t.orderDiscount);
  check('totals.amount', sum((l) => l.amount), t.amount);
  check('totals.base', sum((l) => l.base), t.base);
  check('totals.sd', sum((l) => l.sd), t.sd);
  check('totals.vat', sum((l) => l.vat), t.vat);
  check('totals.total', sum((l) => l.total), t.total);
  check('totals.byVat', t.total, t.byVat.reduce((a, v) => a + v.base + v.sd + v.vat, 0));

  // The order discount is the automatic part plus the cashier's part, and the cashier's part
  // is what their discount takes off whatever the automatic part left.
  check('totals.orderDiscount', t.orderPromotionDiscount + t.orderManualDiscount, t.orderDiscount);
  if (t.orderPromotionId === null) check('totals.orderPromotionDiscount', 0, t.orderPromotionDiscount);
  if (t.orderPromotionDiscount <= eligibleLeft) {
    check('totals.orderManualDiscount', discountOn(eligibleLeft - t.orderPromotionDiscount, cart.discount), t.orderManualDiscount);
  } else {
    issues.push({ field: 'totals.orderPromotionDiscount', expected: eligibleLeft, actual: t.orderPromotionDiscount });
  }
  return issues;
}
```

**Also changed in the package**

| File | Worth noticing |
| --- | --- |
| `src/engine.ts` | `discountOn` is now exported, with a comment. `verify.ts` must use the very same function the engine used, not a copy of it |
| `src/index.ts` | Exports `verifyResult` and `Issue` |
| `test/verify.spec.ts` | Eight cases, each bending one number of a good result and reading which issue comes back |
| `test/engine.spec.ts` | The 3,000 random carts now also prove: whatever the engine produces passes `verifyResult`, and stops passing when any one number is raised by one poisha |

No pricing rule changed, so `ENGINE_VERSION` stays 1 and `golden/cases.json` is untouched.

**Check**

```bash
pnpm --filter @positive/pricing test
# Test Files  5 passed (5)
#      Tests  69 passed (69)
```

---

## 5.2 New error codes

**The code to understand:** ten entries added to `packages/error-codes/src/index.ts`, range 17xxxx.

```ts
  // 17xxxx sales, shifts and cash
  SHIFT_NOT_FOUND: { code: '170001', http: 404, en: 'This shift is not known. Sync the shift first.', bn: 'এই শিফটটি অজানা। আগে শিফট সিঙ্ক করুন।' },
  SHIFT_ALREADY_OPEN: { code: '170002', http: 409, en: 'This terminal already has an open shift.', bn: 'এই টার্মিনালে ইতিমধ্যে একটি শিফট খোলা আছে।' },
  SHIFT_CLOSED: { code: '170003', http: 409, en: 'This shift is closed.', bn: 'এই শিফটটি বন্ধ।' },
  SALE_PRICES_CHANGED: { code: '170004', http: 409, en: 'Prices have changed. Review the sale before taking payment.', bn: 'দাম পরিবর্তিত হয়েছে। পেমেন্ট নেওয়ার আগে বিক্রয়টি দেখে নিন।' },
  SALE_DOES_NOT_ADD_UP: { code: '170005', http: 422, en: 'The amounts of this sale do not add up.', bn: 'এই বিক্রয়ের হিসাব মিলছে না।' },
  SALE_PAYMENT_MISMATCH: { code: '170006', http: 422, en: 'The payments do not equal the total.', bn: 'পেমেন্ট মোট টাকার সমান নয়।' },
  INVOICE_NUMBER_INVALID: { code: '170007', http: 422, en: 'The invoice number does not belong to this terminal and date.', bn: 'ইনভয়েস নম্বরটি এই টার্মিনাল ও তারিখের নয়।' },
  INVOICE_NUMBER_TAKEN: { code: '170008', http: 409, en: 'This invoice number was already used.', bn: 'এই ইনভয়েস নম্বর ইতিমধ্যে ব্যবহৃত।' },
  BUYER_DETAILS_REQUIRED: { code: '170009', http: 422, en: 'An invoice of this amount needs the buyer\'s name and BIN.', bn: 'এই পরিমাণের ইনভয়েসে ক্রেতার নাম ও বিআইএন প্রয়োজন।' },
  APPROVAL_REQUIRED: { code: '170010', http: 403, en: 'A manager must approve this.', bn: 'একজন ম্যানেজারের অনুমোদন প্রয়োজন।' },
```

What to notice: the HTTP status says what kind of "no" it is. 409 means "the world changed, look again" (prices, a number already used, a closed shift). 422 means "this request is wrong in itself" (it does not add up). 403 is about permission.

---

## 5.3 Invoice numbers

**Why.** TAX-05: the printed number is shop code, terminal code, fiscal year and serial, `DH01-T2-2627-000123`, one unbroken sequence per terminal per fiscal year, and **the terminal issues it**. It has to: an offline terminal cannot ask anyone for a number. So the backend never makes one up. It reads the number and checks that it fits the shop, the terminal and the date.

Bangladesh's fiscal year runs July to June, and "the date" means the date in Dhaka, not on the server.

**Commands**

```bash
mkdir -p src/v1/sales/shift/schemas src/v1/sales/shift/dto src/v1/sales/sale/schemas src/v1/sales/sale/dto
```

**The file to understand:** `src/v1/sales/sale/invoice-number.ts`.

```ts
// The invoice number: shop code, terminal code, fiscal year, serial.
//   DH01-T2-2627-000123
// The terminal issues it. The backend only reads it and checks that it fits.

const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000; // Bangladesh is UTC+6 all year

// Bangladesh's fiscal year runs July to June. 1 July 2026 to 30 June 2027 is "2627".
export function fiscalYearOf(at: Date): string {
  const local = new Date(at.getTime() + DHAKA_OFFSET_MS);
  const start = local.getUTCMonth() >= 6 ? local.getUTCFullYear() : local.getUTCFullYear() - 1;
  const two = (y: number) => String(y % 100).padStart(2, '0');
  return two(start) + two(start + 1);
}

export function formatInvoiceNo(shopCode: string, terminalCode: string, fiscalYear: string, serial: number): string {
  return `${shopCode}-${terminalCode}-${fiscalYear}-${String(serial).padStart(6, '0')}`;
}

export const INVOICE_NO_PATTERN = /^([A-Za-z0-9]{1,12})-([A-Za-z0-9]{1,4})-(\d{4})-(\d{6,9})$/;

export function parseInvoiceNo(invoiceNo: string) {
  const m = INVOICE_NO_PATTERN.exec(invoiceNo);
  if (!m) return null;
  return { shopCode: m[1]!, terminalCode: m[2]!, fiscalYear: m[3]!, serial: Number(m[4]) };
}

// Does this number belong to this shop, this terminal and the date of the sale?
export function invoiceNoFits(invoiceNo: string, shopCode: string, terminalCode: string, soldAt: Date): boolean {
  const p = parseInvoiceNo(invoiceNo);
  return Boolean(p && p.serial >= 1 && p.shopCode === shopCode && p.terminalCode === terminalCode && p.fiscalYear === fiscalYearOf(soldAt));
}
```

**Written around it:** `sale/invoice-number.spec.ts`, three unit tests. The one to read is the fiscal year turning over at midnight in Dhaka: 30 June, 19:00 in London, is already the new year.

**Check**

```bash
pnpm test
#      Tests  10 passed (10)
```

---

## 5.4 The models

**Why.** Five tables. Two things about them are new in this project.

**The id comes from the terminal.** Until now the database made every id. A shift or a sale made offline exists before the backend knows about it, and the terminal needs its id at once (the sale carries its shift's id). So the terminal makes up a random id (a UUID), and that id is also what makes sending the same thing twice harmless: the second arrival finds the first.

**A sale is never edited.** The `sales` table has no `version` and no `updatedAt`. An issued invoice stays as it was (TAX-09); what happens to a sale later (a refund, a review) is recorded beside it, not over it.

**The files to understand**

`src/v1/sales/shift/schemas/shift.schema.ts`

```ts
import { bigint, boolean, index, pgTable, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { baseColumns } from '../../../../db/columns.js';
import { employees } from '../../../organization/employee/schemas/employee.schema.js';
import { shops } from '../../../organization/shop/schemas/shop.schema.js';
import { terminals } from '../../../organization/terminal/schemas/terminal.schema.js';

// A shift is one person's turn at one cash drawer: opened with a float, closed with a count.
//
// Its id is made up by the TERMINAL, not by the database. A shift can be opened with no
// connection; the terminal already needs the id to put on its sales, and sends the shift later.
// Sending it twice finds the same id and changes nothing.
export const shifts = pgTable(
  'shifts',
  {
    ...baseColumns,
    shopId: uuid().notNull().references(() => shops.id),
    terminalId: uuid().notNull().references(() => terminals.id),
    openedBy: uuid().references(() => employees.id),
    openedAt: timestamp({ withTimezone: true }).notNull(), // the terminal's clock
    openingFloat: bigint({ mode: 'number' }).notNull(), // cash in the drawer at the start, poisha
    closedBy: uuid().references(() => employees.id),
    closedAt: timestamp({ withTimezone: true }),
    countedCash: bigint({ mode: 'number' }), // what the cashier counted at the end
    closeNote: varchar({ length: 200 }),
    // true: it happened while the terminal had no connection and was uploaded afterwards.
    offline: boolean().notNull().default(false),
  },
  (t) => [
    // The database itself refuses a second open shift on one terminal.
    uniqueIndex('shifts_one_open').on(t.terminalId).where(sql`${t.closedAt} is null`),
    index('shifts_shop_opened').on(t.shopId, t.openedAt),
  ],
);

// Cash that enters or leaves the drawer without a sale, and every time the drawer is opened by hand.
export const shiftCashMovements = pgTable(
  'shift_cash_movements',
  {
    id: uuid().primaryKey(), // from the terminal, like the shift's
    shopId: uuid().notNull().references(() => shops.id),
    shiftId: uuid().notNull().references(() => shifts.id),
    type: varchar({ length: 8 }).notNull(), // in | out | drawer (opened, nothing moved)
    amount: bigint({ mode: 'number' }).notNull(),
    reason: varchar({ length: 200 }).notNull(),
    employeeId: uuid().references(() => employees.id),
    at: timestamp({ withTimezone: true }).notNull(),
    offline: boolean().notNull().default(false),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('shift_cash_movements_shift').on(t.shiftId)],
);

export type Shift = typeof shifts.$inferSelect;
```

`src/v1/sales/sale/schemas/sale.schema.ts`. Read `sales` for its comments, then compare `saleLines` field by field with `PricedLine` in `packages/pricing/src/types.ts`: it is the same list. That is the refund rule of the requirements made into columns.

```ts
import { bigint, boolean, index, integer, jsonb, pgTable, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type { Cart, VatSummary } from '@positive/pricing';
import { employees } from '../../../organization/employee/schemas/employee.schema.js';
import { shops } from '../../../organization/shop/schemas/shop.schema.js';
import { terminals } from '../../../organization/terminal/schemas/terminal.schema.js';
import { shifts } from '../../shift/schemas/shift.schema.js';

// Why a sale was flagged for the manager. A flagged sale is stored exactly as it was sold.
export interface SaleFlag {
  code: string; // price_changed, does_not_add_up, invoice_repeat, approval_missing, ...
  lineId?: string;
  detail?: unknown;
}
export interface SaleApproval {
  permission: string;
  authorisationId?: string;
  approvedBy?: string;
}

// A sale, as the terminal sold it.
//
// id            made up by the terminal. It is also what makes sending the sale twice harmless.
// invoiceNo     issued by the terminal: DH01-T2-2627-000123. The backend only checks it.
// the amounts   copied from the terminal's result, never recomputed here. Refunds read them.
// There are no version and no updatedAt columns: an issued invoice is never edited.
export const sales = pgTable(
  'sales',
  {
    id: uuid().primaryKey(),
    shopId: uuid().notNull().references(() => shops.id),
    terminalId: uuid().notNull().references(() => terminals.id),
    shiftId: uuid().notNull().references(() => shifts.id),
    employeeId: uuid().references(() => employees.id), // who sold. Empty only if an offline sale named an unknown employee
    salespersonId: uuid().references(() => employees.id), // who served the customer, when that is someone else

    invoiceNo: varchar({ length: 32 }).notNull(),
    fiscalYear: varchar({ length: 4 }).notNull(), // 2627 = July 2026 to June 2027
    serial: integer().notNull(),
    // Set when an offline sale arrived with a number another sale already has. Both are kept.
    invoiceRepeat: boolean().notNull().default(false),

    soldAt: timestamp({ withTimezone: true }).notNull(), // the terminal's clock
    receivedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    offline: boolean().notNull().default(false),
    priceRev: bigint({ mode: 'number' }).notNull(), // the catalogue revision the terminal priced with
    engine: integer().notNull(), // the version of the pricing rules
    pricesIncludeVat: boolean().notNull(),

    // Three statuses, kept apart: what happened to the sale, to the money, to the goods.
    status: varchar({ length: 12 }).notNull().default('completed'),
    paymentStatus: varchar({ length: 12 }).notNull().default('paid'),
    fulfilmentStatus: varchar({ length: 12 }).notNull().default('fulfilled'),

    gross: bigint({ mode: 'number' }).notNull(),
    promotionDiscount: bigint({ mode: 'number' }).notNull(),
    manualDiscount: bigint({ mode: 'number' }).notNull(),
    orderDiscount: bigint({ mode: 'number' }).notNull(),
    orderPromotionDiscount: bigint({ mode: 'number' }).notNull(),
    orderManualDiscount: bigint({ mode: 'number' }).notNull(),
    orderPromotionId: uuid(),
    amount: bigint({ mode: 'number' }).notNull(),
    base: bigint({ mode: 'number' }).notNull(),
    sd: bigint({ mode: 'number' }).notNull(),
    vat: bigint({ mode: 'number' }).notNull(),
    total: bigint({ mode: 'number' }).notNull(),
    vatSummary: jsonb().$type<VatSummary[]>().notNull(),
    orderDiscountGiven: jsonb().$type<Cart['discount']>(), // what the cashier asked for: 5%, or 50.00

    buyerName: varchar({ length: 120 }),
    buyerBin: varchar({ length: 13 }),
    note: varchar({ length: 200 }),
    approvals: jsonb().$type<SaleApproval[]>().notNull().default([]),

    flagged: boolean().notNull().default(false),
    flags: jsonb().$type<SaleFlag[]>().notNull().default([]),
    reviewedBy: uuid().references(() => employees.id),
    reviewedAt: timestamp({ withTimezone: true }),
    reviewNote: varchar({ length: 200 }),

    // A fingerprint of the request, to tell "the same sale sent again" from "another sale with this id".
    requestHash: varchar({ length: 64 }).notNull(),
  },
  (t) => [
    // One number, one sale. This index, not a lock, is what keeps two sales from sharing a number.
    uniqueIndex('sales_shop_invoice').on(t.shopId, t.invoiceNo).where(sql`not ${t.invoiceRepeat}`),
    index('sales_sequence').on(t.terminalId, t.fiscalYear, t.serial),
    index('sales_shop_sold').on(t.shopId, t.soldAt),
    index('sales_shift').on(t.shiftId),
    index('sales_flagged').on(t.shopId).where(sql`${t.flagged} and ${t.reviewedAt} is null`),
  ],
);

// One line, with every number the pricing engine gave it (PricedLine in packages/pricing)
// and the names as they were when it was sold.
export const saleLines = pgTable(
  'sale_lines',
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: uuid().notNull().references(() => shops.id),
    saleId: uuid().notNull().references(() => sales.id),
    lineNo: integer().notNull(), // 1, 2, 3 in cart order
    lineId: varchar({ length: 40 }).notNull(), // the terminal's id for the line
    // No foreign keys on purpose: an offline sale must be storable whatever it names.
    variantId: uuid(),
    productId: uuid(),
    name: varchar({ length: 120 }).notNull(),
    nameBn: varchar({ length: 120 }),
    variantName: varchar({ length: 60 }).notNull().default(''),
    open: boolean().notNull().default(false), // an item typed at the till, not from the catalogue
    packBarcodeId: uuid(),

    quantity: integer().notNull(), // thousandths
    price: bigint({ mode: 'number' }).notNull(),
    per: integer().notNull(),
    priceChanged: boolean().notNull(),
    gross: bigint({ mode: 'number' }).notNull(),
    promotionId: uuid(),
    promotionDiscount: bigint({ mode: 'number' }).notNull(),
    manualDiscount: bigint({ mode: 'number' }).notNull(),
    orderDiscount: bigint({ mode: 'number' }).notNull(),
    amount: bigint({ mode: 'number' }).notNull(),
    vatItemId: uuid(),
    vatRate: integer().notNull(),
    sdRate: integer().notNull(),
    exempt: boolean().notNull(),
    base: bigint({ mode: 'number' }).notNull(),
    sd: bigint({ mode: 'number' }).notNull(),
    vat: bigint({ mode: 'number' }).notNull(),
    total: bigint({ mode: 'number' }).notNull(),
    discountGiven: jsonb().$type<Cart['discount']>(),
  },
  (t) => [uniqueIndex('sale_lines_sale_no').on(t.saleId, t.lineNo), index('sale_lines_variant').on(t.shopId, t.variantId)],
);

export const salePayments = pgTable(
  'sale_payments',
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: uuid().notNull().references(() => shops.id),
    saleId: uuid().notNull().references(() => sales.id),
    shiftId: uuid().notNull().references(() => shifts.id),
    method: varchar({ length: 20 }).notNull(), // cash. Chapter 6 adds the others
    amount: bigint({ mode: 'number' }).notNull(), // what this payment settles of the sale
    tendered: bigint({ mode: 'number' }), // cash handed over
    change: bigint({ mode: 'number' }), // cash given back
  },
  (t) => [index('sale_payments_sale').on(t.saleId), index('sale_payments_shift').on(t.shiftId, t.method)],
);

export type Sale = typeof sales.$inferSelect;
```

What to notice:

- `sales_shop_invoice` is a unique index with a condition, `where not invoice_repeat`. One number, one sale, enforced by the database with no lock. The condition leaves a door open for exactly one case, explained in step 5.8.
- `shifts_one_open`: a unique index on the terminal, counting only shifts that are not closed. A second open shift cannot exist, whatever the code does.
- `sale_lines` has no foreign key to `variants`. A sale made offline must be storable whatever it names.

**Commands**

```bash
# add the two schema files to src/db/schema.ts, then:
pnpm db:generate --name sales
pnpm db:migrate
```

---

## 5.5 Who did it, online and offline

**Why.** Until now a route said `@RequirePermission('X')` and the guard checked the employee whose PIN token came with the request. That cannot work here. A sale made offline at 14:00 by Karim is uploaded at 16:00, perhaps while Salma is at the terminal, perhaps with nobody signed in. So *who did it* travels in the body, and the rule becomes:

- **Online:** the name in the body must be the person whose PIN token the request carries. Nobody acts under another name. Missing permission: refused.
- **Offline:** the body is the only witness. An unknown employee or a missing permission does not undo what happened; it is returned as a problem for the caller to record.

**The file to understand:** `src/v1/sales/actor.ts`.

```ts
import { Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { AppError } from '../../common/app-error.js';
import type { RequestContext } from '../../common/request-context.js';
import { type Db, InjectDb } from '../../db/db.module.js';
import { permissionCode } from '../identity/permission/permissions.js';
import { PinService } from '../identity/pin/pin.service.js';
import { employees } from '../organization/employee/schemas/employee.schema.js';
import { terminals } from '../organization/terminal/schemas/terminal.schema.js';

// "Who did this, and were they allowed to?" for things that happen at a terminal.
//
// Online and offline get different answers to a failed check, and that difference is the whole
// design of this chapter (requirements section 10):
//   online   the thing has not happened yet       -> refuse it
//   offline  it happened hours ago, cash has moved -> record it, and say what was wrong with it
@Injectable()
export class ActorService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly pins: PinService,
  ) {}

  // The terminal the request came from. Everything in this chapter happens at one.
  async terminal(ctx: RequestContext) {
    if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
    if (!ctx.terminalId) throw new AppError('TERMINAL_NOT_BOUND');
    const [terminal] = await this.db.select().from(terminals).where(eq(terminals.id, ctx.terminalId));
    return terminal!;
  }

  // What this employee may do. null: no such employee in this shop.
  async grantsOf(shopId: string, employeeId: string) {
    const [employee] = await this.db.select({ id: employees.id }).from(employees).where(and(eq(employees.id, employeeId), eq(employees.shopId, shopId)));
    return employee ? this.pins.grants(employeeId) : null;
  }

  // Returns the problems found: none means allowed.
  //   online:  never returns a problem; it throws NO_PERMISSION instead.
  //   offline: returns 'employee_unknown' or 'no_permission' for the caller to record.
  async check(ctx: RequestContext, body: { employeeId: string; offline: boolean }, permission: string): Promise<string[]> {
    const code = permissionCode(ctx.client, permission);
    if (!body.offline) {
      // The PIN token says who is at the terminal right now. Nobody may act under another name.
      if (ctx.employeeId !== body.employeeId) throw new AppError('NO_PERMISSION', { permission: code });
      const { permissions } = await this.pins.grants(body.employeeId);
      if (!permissions.includes(code)) throw new AppError('NO_PERMISSION', { permission: code });
      return [];
    }
    const grants = await this.grantsOf(ctx.shopId!, body.employeeId);
    if (!grants) return ['employee_unknown'];
    return grants.permissions.includes(code) ? [] : ['no_permission'];
  }
}
```

---

## 5.6 Shifts and cash

**Why.** A shift is one person's turn at one drawer. It starts with a float, sales and cash movements happen in it, and it ends with a count. The number everyone wants is the difference between the cash counted and the cash expected.

That number is **not stored**. `summary()` works it out each time from what has arrived. The reason is offline again: a sale can reach the backend after its shift was closed, and a stored "expected cash" would then be wrong for ever.

**The file to understand:** `src/v1/sales/shift/shift.service.ts`.

```ts
import { Injectable } from '@nestjs/common';
import { and, count, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { uniqueViolation } from '../../catalogue/catalogue-writer.js';
import { AuditService } from '../../platform/audit/audit.service.js';
import { ActorService } from '../actor.js';
import { salePayments, sales } from '../sale/schemas/sale.schema.js';
import type { CashMovementDto, CloseShiftDto, OpenShiftDto } from './dto/shift.dto.js';
import { shiftCashMovements, shifts } from './schemas/shift.schema.js';

@Injectable()
export class ShiftService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly actor: ActorService,
    private readonly audit: AuditService,
  ) {}

  // The shift, if it is this shop's. `terminalId` narrows it to the terminal that owns it.
  private async find(shopId: string, id: string, terminalId?: string) {
    const [shift] = await this.db.select().from(shifts).where(and(eq(shifts.id, id), eq(shifts.shopId, shopId)));
    if (!shift || (terminalId && shift.terminalId !== terminalId)) return undefined;
    return shift;
  }

  // PUT /shifts/:id. The id comes from the terminal, so sending the same request again
  // finds the shift it already made and answers with it.
  async open(ctx: RequestContext, id: string, dto: OpenShiftDto) {
    const terminal = await this.actor.terminal(ctx);
    const [existing] = await this.db.select().from(shifts).where(eq(shifts.id, id));
    if (existing) {
      if (existing.shopId !== ctx.shopId || existing.terminalId !== terminal.id) throw new AppError('NOT_FOUND');
      return this.summary(ctx.shopId!, id);
    }
    const problems = await this.actor.check(ctx, dto, 'SELL');
    try {
      await this.db.transaction(async (tx) => {
        const [shift] = await tx
          .insert(shifts)
          .values({
            id, shopId: ctx.shopId!, terminalId: terminal.id, openedAt: new Date(dto.openedAt), openingFloat: dto.openingFloat, offline: dto.offline,
            openedBy: problems.includes('employee_unknown') ? null : dto.employeeId,
          })
          .onConflictDoNothing({ target: shifts.id }) // the same request arriving twice at once
          .returning();
        if (shift) await this.audit.record(ctx, { action: 'shift.open', entity: 'shift', entityId: id, after: { ...shift, problems } }, tx);
      });
    } catch (e) {
      if (uniqueViolation(e) === 'shifts_one_open') throw new AppError('SHIFT_ALREADY_OPEN');
      throw e;
    }
    return this.summary(ctx.shopId!, id);
  }

  // PUT /shifts/:id/movements/:movementId
  async move(ctx: RequestContext, shiftId: string, movementId: string, dto: CashMovementDto) {
    const terminal = await this.actor.terminal(ctx);
    const shift = await this.find(ctx.shopId!, shiftId, terminal.id);
    if (!shift) throw new AppError('SHIFT_NOT_FOUND');
    const [existing] = await this.db.select().from(shiftCashMovements).where(eq(shiftCashMovements.id, movementId));
    if (existing) {
      if (existing.shiftId !== shiftId) throw new AppError('NOT_FOUND');
      return existing;
    }
    if (!dto.offline && shift.closedAt) throw new AppError('SHIFT_CLOSED');
    // Whoever may open the drawer may put cash in and take it out. There is no drawer on a handheld.
    const problems = await this.actor.check(ctx, dto, 'OPEN_DRAWER');
    return this.db.transaction(async (tx) => {
      const [movement] = await tx
        .insert(shiftCashMovements)
        .values({
          id: movementId, shopId: ctx.shopId!, shiftId, type: dto.type, amount: dto.amount, reason: dto.reason, at: new Date(dto.at), offline: dto.offline,
          employeeId: problems.includes('employee_unknown') ? null : dto.employeeId,
        })
        .onConflictDoNothing({ target: shiftCashMovements.id })
        .returning();
      if (!movement) return (await tx.select().from(shiftCashMovements).where(eq(shiftCashMovements.id, movementId)))[0]!;
      await this.audit.record(ctx, { action: `shift.cash_${dto.type}`, entity: 'shift', entityId: shiftId, after: { ...movement, problems } }, tx);
      return movement;
    });
  }

  // PUT /shifts/:id/close. Closing a closed shift changes nothing and answers with the summary.
  async close(ctx: RequestContext, id: string, dto: CloseShiftDto) {
    const terminal = await this.actor.terminal(ctx);
    const shift = await this.find(ctx.shopId!, id, terminal.id);
    if (!shift) throw new AppError('SHIFT_NOT_FOUND');
    if (!shift.closedAt) {
      const problems = await this.actor.check(ctx, dto, 'SHIFT_CLOSE');
      await this.db.transaction(async (tx) => {
        const [closed] = await tx
          .update(shifts)
          .set({
            closedAt: new Date(dto.closedAt), countedCash: dto.countedCash, closeNote: dto.note ?? null,
            closedBy: problems.includes('employee_unknown') ? null : dto.employeeId,
            version: sql`${shifts.version} + 1`, updatedAt: new Date(),
          })
          .where(and(eq(shifts.id, id), isNull(shifts.closedAt))) // only the first of two closes does anything
          .returning();
        if (closed) await this.audit.record(ctx, { action: 'shift.close', entity: 'shift', entityId: id, before: shift, after: { ...closed, problems } }, tx);
      });
    }
    return this.summary(ctx.shopId!, id);
  }

  // The shift with its money, worked out from the sales and movements that have arrived so far.
  // Nothing here is stored: a sale uploaded after the shift was closed still lands in its shift,
  // and the next look at the summary includes it.
  async summary(shopId: string, id: string) {
    const shift = await this.find(shopId, id);
    if (!shift) throw new AppError('NOT_FOUND');
    const n = (column: unknown) => sql<number>`coalesce(sum(${column}), 0)::bigint`.mapWith(Number);

    const [sold] = await this.db
      .select({ sales: count(), total: n(sales.total), vat: n(sales.vat), flagged: sql<number>`count(*) filter (where ${sales.flagged})`.mapWith(Number) })
      .from(sales)
      .where(eq(sales.shiftId, id));
    const byMethod = await this.db
      .select({ method: salePayments.method, payments: count(), amount: n(salePayments.amount) })
      .from(salePayments)
      .where(eq(salePayments.shiftId, id))
      .groupBy(salePayments.method)
      .orderBy(salePayments.method);
    const movements = await this.db.select().from(shiftCashMovements).where(eq(shiftCashMovements.shiftId, id)).orderBy(shiftCashMovements.at);

    const cashSales = byMethod.find((m) => m.method === 'cash')?.amount ?? 0;
    const cashIn = movements.filter((m) => m.type === 'in').reduce((a, m) => a + m.amount, 0);
    const cashOut = movements.filter((m) => m.type === 'out').reduce((a, m) => a + m.amount, 0);
    const expectedCash = shift.openingFloat + cashSales + cashIn - cashOut;
    return {
      ...shift,
      state: shift.closedAt ? ('closed' as const) : ('open' as const),
      sales: sold!.sales, total: sold!.total, vat: sold!.vat, flagged: sold!.flagged,
      byMethod,
      cashSales, cashIn, cashOut, expectedCash,
      // Over (+) or short (-). Known only once the cash has been counted.
      difference: shift.countedCash === null ? null : shift.countedCash - expectedCash,
      movements,
    };
  }

  // The open shift of the calling terminal, or null. A terminal asks this when it starts.
  async current(ctx: RequestContext) {
    const terminal = await this.actor.terminal(ctx);
    const [open] = await this.db.select({ id: shifts.id }).from(shifts).where(and(eq(shifts.terminalId, terminal.id), isNull(shifts.closedAt)));
    return open ? this.summary(ctx.shopId!, open.id) : null;
  }

  async list(shopId: string, q: { terminalId?: string; state?: 'open' | 'closed'; page: number; pageSize: number }) {
    const where = and(
      eq(shifts.shopId, shopId),
      q.terminalId ? eq(shifts.terminalId, q.terminalId) : undefined,
      q.state === 'open' ? isNull(shifts.closedAt) : q.state === 'closed' ? isNotNull(shifts.closedAt) : undefined,
    );
    const [{ total }] = (await this.db.select({ total: count() }).from(shifts).where(where)) as [{ total: number }];
    const items = await this.db.select().from(shifts).where(where).orderBy(desc(shifts.openedAt)).limit(q.pageSize).offset((q.page - 1) * q.pageSize);
    return { items, total, page: q.page, pageSize: q.pageSize };
  }
}
```

What to notice:

- `open`, `move` and `close` all begin the same way: *does this already exist? Then answer with it.* That is what "safe to repeat" looks like in code. The audit entry is written only when the row was really created.
- `close` updates `where closedAt is null`. Of two closes arriving together, one changes the row and the other changes nothing.
- Cash in and out need `OPEN_DRAWER`, which exists on the counter POS only. A handheld has no drawer.

**Written around it**

| File | Worth noticing |
| --- | --- |
| `shift/dto/shift.dto.ts` | `who`: the two fields every request of this chapter carries, `employeeId` and `offline`. A drawer opening moves no amount; cash in and out must move one |

---

## 5.7 What a sale request looks like

**Why.** The terminal sends everything: the cart (what the cashier did), the result (what the engine made of it), the invoice number, the payments. The backend stores the result and uses the cart to check it.

**The file to understand:** `src/v1/sales/sale/dto/sale.dto.ts`.

```ts
import { z } from 'zod';
import { cartDto } from '../../../pricing/check/pricing.dto.js';

const money = z.number().int().min(0).max(9_999_999_999);
const rate = z.number().int().min(0).max(10_000);
const id = z.string().min(1).max(40);

// Every field of PricedLine and Totals (packages/pricing, types.ts). The sale stores them all.
const pricedLine = z.object({
  id, variantId: z.uuid().nullable(), quantity: z.number().int().min(1).max(1_000_000_000),
  price: money, per: z.number().int().min(1).max(1_000_000_000), priceChanged: z.boolean(), gross: money,
  promotionId: z.uuid().nullable(), promotionDiscount: money, manualDiscount: money, orderDiscount: money, amount: money,
  vatItemId: z.uuid().nullable(), vatRate: rate, sdRate: rate, exempt: z.boolean(),
  base: money, sd: money, vat: money, total: money,
});
const vatSummary = z.object({ vatItemId: z.uuid().nullable(), vatRate: rate, sdRate: rate, exempt: z.boolean(), base: money, sd: money, vat: money });
const totals = z.object({
  gross: money, promotionDiscount: money, manualDiscount: money, orderDiscount: money,
  orderPromotionDiscount: money, orderManualDiscount: money, orderPromotionId: z.uuid().nullable(),
  amount: money, base: money, sd: money, vat: money, total: money, byVat: z.array(vatSummary).max(50),
});
export const resultDto = z.object({
  engine: z.number().int().min(1), pricesIncludeVat: z.boolean(),
  lines: z.array(pricedLine).min(1).max(500), totals,
  problems: z.array(z.object({ lineId: id, code: z.string().max(20) })).max(500).default([]),
});

// Chapter 6 adds the other methods to this union.
const payment = z.object({ method: z.literal('cash'), amount: money, tendered: money, change: money });

export const saleDto = z.object({
  shiftId: z.uuid(),
  employeeId: z.uuid(),
  salespersonId: z.uuid().optional(),
  offline: z.boolean().default(false),
  invoiceNo: z.string().min(8).max(32),
  priceRev: z.number().int().min(0), // the catalogue revision the terminal had when it priced
  cart: cartDto, // cart.at is the time of the sale
  result: resultDto,
  payments: z.array(payment).max(10),
  buyer: z.object({ name: z.string().trim().min(1).max(120), bin: z.string().regex(/^\d{13}$/, 'A BIN is 13 digits') }).optional(),
  // A manager's go-ahead for something the cashier may not do alone.
  //   online:  authorisationId, from POST /pin/authorise (chapter 2); it is used up by this sale
  //   offline: approvedBy, the manager whose PIN the terminal checked against its local copy
  approvals: z.array(z.object({
    permission: z.enum(['DISCOUNT_OVER_LIMIT', 'PRICE_CHANGE']), authorisationId: z.uuid().optional(), approvedBy: z.uuid().optional(),
  })).max(4).default([]),
  note: z.string().trim().max(200).optional(),
});
export type SaleDto = z.infer<typeof saleDto>;

export const listSalesDto = z.object({
  shiftId: z.uuid().optional(),
  terminalId: z.uuid().optional(),
  flagged: z.enum(['open', 'reviewed', 'all']).optional(), // open = flagged and not yet reviewed
  offline: z.enum(['true', 'false']).optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export const reviewDto = z.object({ note: z.string().trim().min(1).max(200) });
```

What to notice:

- `cartDto` is imported from chapter 4's price check. A cart is a cart.
- `payment` allows only `cash` for now, as a `z.literal`. Chapter 6 turns it into a union of methods; nothing else in this file will change.
- `priceRev` is the catalogue revision the terminal had when it priced (OFF-12). When a manager wonders why an offline sale has an old price, this says how far behind the terminal was.

---

## 5.8 Receiving a sale

**Why.** This is the chapter. Eleven numbered steps, in an order that matters: cheap checks first, the one that uses something up (a manager's approval) last, the insert at the very end.

**The code to understand:** `submit()` and `repeatOf()` in `src/v1/sales/sale/sale.service.ts`.

```ts
  // PUT /sales/:id - the terminal hands over a sale it priced, numbered and took payment for.
  //
  // The backend does not make the sale; it CHECKS it and stores it. What a failed check leads to
  // depends on one field, `offline`:
  //   offline: false   the cashier is waiting, the customer has not left. Refuse, with the reason.
  //   offline: true    the receipt was printed hours ago. Store the sale exactly as sold and flag
  //                    it for the manager. It is never dropped and never changed.
  // In the code below that choice is the one function `wrong()`.
  async submit(ctx: RequestContext, id: string, dto: SaleDto) {
    const terminal = await this.actor.terminal(ctx);
    const shopId = ctx.shopId!;
    const requestHash = createHash('sha256').update(JSON.stringify(dto)).digest('hex');

    // 1. Sent before? The id is the terminal's own, so a repeat finds the first one.
    const repeat = await this.repeatOf(shopId, id, requestHash);
    if (repeat) return repeat;

    const flags: SaleFlag[] = [];
    const wrong = (error: ErrorKey, flag: SaleFlag) => {
      if (!dto.offline) throw new AppError(error, flag.detail ?? { reason: flag.code });
      flags.push(flag);
    };
    const cart = dto.cart as Cart;
    const result = dto.result as PricingResult;
    const soldAt = new Date(cart.at);

    // 2. The shift. A terminal uploads a shift before its sales, so an unknown shift is an
    //    upload in the wrong order: refused in both modes, and the terminal tries again.
    const [shift] = await this.db.select().from(shifts).where(and(eq(shifts.id, dto.shiftId), eq(shifts.shopId, shopId), eq(shifts.terminalId, terminal.id)));
    if (!shift) throw new AppError('SHIFT_NOT_FOUND');
    if (!dto.offline && shift.closedAt) throw new AppError('SHIFT_CLOSED');

    // 3. Who sold it
    const actorProblems = await this.actor.check(ctx, dto, 'SELL');
    for (const code of actorProblems) flags.push({ code, detail: { employeeId: dto.employeeId } });
    const employeeId = actorProblems.includes('employee_unknown') ? null : dto.employeeId;
    let salespersonId = dto.salespersonId ?? null;
    if (salespersonId && !(await this.actor.grantsOf(shopId, salespersonId))) {
      wrong('VALIDATION', { code: 'salesperson_unknown', detail: [{ path: 'salespersonId', message: 'unknown employee' }] });
      salespersonId = null;
    }

    // 4. The clock
    const skew = soldAt.getTime() - Date.now();
    if (!dto.offline && Math.abs(skew) > MAX_CLOCK_SKEW_MS) throw new AppError('PRICING_CLOCK_SKEW', { serverTime: new Date().toISOString() });
    if (dto.offline && skew > MAX_CLOCK_SKEW_MS) flags.push({ code: 'clock_ahead', detail: { soldAt: cart.at } });

    // 5. The invoice number: this shop, this terminal, the fiscal year of the sale
    const [shop] = await this.db.select().from(shops).where(eq(shops.id, shopId));
    const number = parseInvoiceNo(dto.invoiceNo);
    if (!number) throw new AppError('VALIDATION', [{ path: 'invoiceNo', message: 'not an invoice number' }]);
    if (!invoiceNoFits(dto.invoiceNo, shop!.code, terminal.code, soldAt)) {
      wrong('INVOICE_NUMBER_INVALID', { code: 'invoice_number_invalid', detail: { invoiceNo: dto.invoiceNo, expected: `${shop!.code}-${terminal.code}-${fiscalYearOf(soldAt)}-` } });
    }

    // 6. Does it add up? Every number is redone from the prices and rates the sale itself states.
    const issues = verifyResult(cart, result);
    if (issues.length) wrong('SALE_DOES_NOT_ADD_UP', { code: 'does_not_add_up', detail: { issues } });

    // 7. Do the payments settle exactly the total? A sale of nothing has no payment line.
    const paid = dto.payments.reduce((a, p) => a + p.amount, 0);
    const cashOk = dto.payments.every((p) => p.amount > 0 && p.tendered - p.change === p.amount);
    if (paid !== result.totals.total || !cashOk) wrong('SALE_PAYMENT_MISMATCH', { code: 'payment_mismatch', detail: { total: result.totals.total, paid } });

    // 8. Are the prices the current ones? The same engine, on the backend's own data.
    const current = await this.pricing.price(shopId, cart).catch((e) => {
      if (!dto.offline) throw e;
      return null; // an offline cart the engine refuses outright
    });
    if (!current) flags.push({ code: 'cannot_reprice' });
    const differences = current ? comparePricing(result, current) : [];
    if (current && (differences.length || current.problems.length)) {
      if (!dto.offline) throw new AppError('SALE_PRICES_CHANGED', { differences, problems: current.problems, rev: shop!.catalogueRev });
      // Offline this is no fault of anyone: the price changed after the terminal last synced.
      // A line the backend could not price at all (off sale, unknown) is named by that reason.
      for (const p of current.problems) flags.push({ code: p.code, lineId: p.lineId });
      for (const d of differences) {
        if (current.problems.some((p) => p.lineId === d.lineId)) continue;
        flags.push({ code: d.reason, ...(d.lineId ? { lineId: d.lineId } : {}), detail: { submitted: d.submitted ?? null, current: d.current ?? null } });
      }
    }

    // 9. Buyer details above the threshold (TAX-04)
    const threshold = (await this.settings.all(shopId)).find((s) => s.key === 'tax.buyer_details_threshold')!.value as number;
    if (result.totals.total > threshold && !dto.buyer) wrong('BUYER_DETAILS_REQUIRED', { code: 'buyer_details_missing', detail: { threshold } });

    // 10. Things a cashier may not do alone. Last, because an online approval is used up here.
    await this.checkApprovals(ctx, dto, cart, result, employeeId, flags);

    // 11. Store it. Inserts only: no row that another sale needs is locked, so two terminals
    //     of one shop never wait for each other.
    const names = await this.namesFor(shopId, cart);
    const store = (invoiceRepeat: boolean) =>
      this.db.transaction(async (tx) => {
        const t = result.totals;
        const all = invoiceRepeat ? [...flags, { code: 'invoice_repeat', detail: { invoiceNo: dto.invoiceNo } }] : flags;
        await tx.insert(sales).values({
          id, shopId, terminalId: terminal.id, shiftId: shift.id, employeeId, salespersonId,
          invoiceNo: dto.invoiceNo, fiscalYear: number.fiscalYear, serial: number.serial, invoiceRepeat,
          soldAt, offline: dto.offline, priceRev: dto.priceRev, engine: result.engine, pricesIncludeVat: result.pricesIncludeVat,
          gross: t.gross, promotionDiscount: t.promotionDiscount, manualDiscount: t.manualDiscount, orderDiscount: t.orderDiscount,
          orderPromotionDiscount: t.orderPromotionDiscount, orderManualDiscount: t.orderManualDiscount, orderPromotionId: t.orderPromotionId,
          amount: t.amount, base: t.base, sd: t.sd, vat: t.vat, total: t.total, vatSummary: t.byVat, orderDiscountGiven: cart.discount ?? null,
          buyerName: dto.buyer?.name ?? null, buyerBin: dto.buyer?.bin ?? null, note: dto.note ?? null, approvals: dto.approvals,
          flagged: all.length > 0, flags: all, requestHash,
        });
        await tx.insert(saleLines).values(
          result.lines.map((l, i) => {
            const line = cart.lines.find((c) => c.id === l.id);
            const name = names.get(l.variantId ?? '');
            return {
              shopId, saleId: id, lineNo: i + 1, lineId: l.id, variantId: l.variantId, productId: name?.productId ?? null,
              name: line?.open?.name ?? name?.name ?? '(unknown item)', nameBn: name?.nameBn ?? null, variantName: name?.variantName ?? '',
              open: Boolean(line?.open), packBarcodeId: line?.packBarcodeId ?? null, discountGiven: line?.discount ?? null,
              quantity: l.quantity, price: l.price, per: l.per, priceChanged: l.priceChanged, gross: l.gross,
              promotionId: l.promotionId, promotionDiscount: l.promotionDiscount, manualDiscount: l.manualDiscount, orderDiscount: l.orderDiscount, amount: l.amount,
              vatItemId: l.vatItemId, vatRate: l.vatRate, sdRate: l.sdRate, exempt: l.exempt, base: l.base, sd: l.sd, vat: l.vat, total: l.total,
            };
          }),
        );
        if (dto.payments.length) await tx.insert(salePayments).values(dto.payments.map((p) => ({ ...p, shopId, saleId: id, shiftId: shift.id })));
        // STOCK (chapter 8): deduct the lines of this sale here, inside this transaction.
        await this.audit.record({ ...ctx, employeeId: employeeId ?? undefined }, {
          action: 'sale.create', entity: 'sale', entityId: id,
          after: { invoiceNo: dto.invoiceNo, total: t.total, offline: dto.offline, flags: all.map((f) => f.code) },
        }, tx);
      });

    try {
      await store(false);
    } catch (e) {
      const index = uniqueViolation(e);
      if (index === 'sales_pkey') {
        // The same sale arrived twice at the same moment and the other request won.
        const first = await this.repeatOf(shopId, id, requestHash);
        if (first) return first;
        throw e;
      }
      if (index !== 'sales_shop_invoice') throw e;
      // Another sale already has this number.
      if (!dto.offline) throw new AppError('INVOICE_NUMBER_TAKEN', { invoiceNo: dto.invoiceNo });
      await store(true);
    }
    return this.get(shopId, id);
  }
```

```ts
  // The stored sale, if this exact request was stored before. Another body under the same id is refused.
  private async repeatOf(shopId: string, id: string, requestHash: string) {
    const [existing] = await this.db.select({ shopId: sales.shopId, requestHash: sales.requestHash }).from(sales).where(eq(sales.id, id));
    if (!existing) return null;
    if (existing.shopId !== shopId || existing.requestHash !== requestHash) throw new AppError('IDEMPOTENCY_KEY_REUSED');
    return this.get(shopId, id);
  }
```

What to notice:

- **`wrong()`** is the table from the top of this chapter in four lines. Online it throws. Offline it adds a flag and the code carries on.
- **Step 1 comes before every check.** A repeat is answered with the stored sale even if the shift has since closed or the cashier has gone home. The first attempt may have succeeded without the terminal hearing the answer (OFF-16); the retry must then get the same answer, not a new refusal.
- **`requestHash`** tells "the same sale again" from "another sale under this id". The second is a bug in the sender and is refused.
- **Step 2 is the only business check that refuses an offline sale.** An unknown shift means the terminal sent things in the wrong order. Refusing is not dropping: the terminal still holds the sale and sends it again after the shift.
- **Step 11 takes no lock.** It inserts rows, nothing else. Two terminals of one shop never wait for each other; chapter 3's `CatalogueWriter`, which queues changes per shop, is deliberately not used. The unique index does the work a lock would do.
- **`store(true)`**: the one way a number can exist twice. An offline sale arrives carrying a number another sale already has. Online that is refused. Offline the invoice was printed, so the sale is stored with `invoiceRepeat` set (which takes it out of the unique index) and flagged. Two transactions, because the failed insert ended the first.
- **`// STOCK (chapter 8)`** marks where stock will be deducted, inside the same transaction.

---

## 5.9 What a cashier may not do alone

**Why.** Two things need more than a cashier's role: a discount above the role's limits (`DISCOUNT_OVER_LIMIT`) and a typed price (`PRICE_CHANGE`). Either the employee has the permission, or a manager lends it for this one sale.

How a manager lends it differs by mode:

- **Online:** the manager types a PIN, the terminal calls `POST /pin/authorise` (chapter 2) and gets an `authorisationId`, valid for a short time and for one use. The sale carries it; storing the sale uses it up.
- **Offline:** the terminal checked the manager's PIN against its own copy of the staff list. The sale carries `approvedBy`, and the backend checks afterwards that this person really holds the permission. If not, the sale is flagged `approval_missing`.

**The code to understand:** `checkApprovals()` in `sale.service.ts`.

```ts
  // A discount above the cashier's limits needs DISCOUNT_OVER_LIMIT, a typed price PRICE_CHANGE:
  // held by the cashier, or lent by a manager for this one sale.
  private async checkApprovals(ctx: RequestContext, dto: SaleDto, cart: Cart, result: PricingResult, employeeId: string | null, flags: SaleFlag[]) {
    const grants = employeeId ? await this.pins.grants(employeeId) : null;
    if (!grants) return; // unknown employee: already flagged, and there are no limits to measure against
    const needed: ('DISCOUNT_OVER_LIMIT' | 'PRICE_CHANGE')[] = [];
    const overLimit = checkDiscountLimits(cart, result, grants.discountLimits);
    if (overLimit.length) needed.push('DISCOUNT_OVER_LIMIT');
    if (result.lines.some((l) => l.priceChanged)) needed.push('PRICE_CHANGE');

    for (const permission of needed) {
      const code = permissionCode(ctx.client, permission);
      if (grants.permissions.includes(code)) continue;
      const approval = dto.approvals.find((a) => a.permission === permission);
      const detail = { permission: code, ...(permission === 'DISCOUNT_OVER_LIMIT' ? { overLimit } : {}) };
      if (!dto.offline) {
        if (!approval?.authorisationId || !(await this.pins.consume(ctx.shopId!, approval.authorisationId, code))) throw new AppError('APPROVAL_REQUIRED', detail);
      } else {
        const approver = approval?.approvedBy ? await this.actor.grantsOf(ctx.shopId!, approval.approvedBy) : null;
        if (!approver?.permissions.includes(code)) flags.push({ code: 'approval_missing', detail });
      }
    }
  }
```

What to notice: the limits themselves are measured by `checkDiscountLimits` from `packages/pricing`, the function the terminal uses to decide whether to ask for a manager in the first place. Both sides ask the same question of the same code.

---

## 5.10 Flagged sales and the number sequence

**Why.** Two lists for the manager.

**Flagged sales.** `GET /sales?flagged=open` is the list OFF-08 asks for. Reviewing one stores who looked and a note. The sale itself does not change, and the first note stands.

**The sequence.** TAX-05 wants each terminal's numbers to arrive with no gap and no repeat, and any break listed. A gap right after an outage is normal: those sales are still on the terminal, and the gap closes when it syncs. A gap that stays, or any repeat, needs a person.

**The code to understand:** `sequences()` in `sale.service.ts`.

```ts
  // TAX-05: each terminal's numbers must arrive with no gap and no repeat. This lists, per
  // terminal and fiscal year, the last number received, the gaps and the repeats.
  // A gap right after an outage is normal - those sales are still on the terminal - and closes
  // when it syncs. A gap that stays, or any repeat, is something the manager must look at.
  async sequences(shopId: string) {
    const groups = await this.db
      .select({
        terminalId: sales.terminalId, terminalCode: terminals.code, fiscalYear: sales.fiscalYear,
        sales: count(), first: sql<number>`min(${sales.serial})`.mapWith(Number), last: sql<number>`max(${sales.serial})`.mapWith(Number),
      })
      .from(sales).innerJoin(terminals, eq(terminals.id, sales.terminalId))
      .where(eq(sales.shopId, shopId))
      .groupBy(sales.terminalId, terminals.code, sales.fiscalYear)
      .orderBy(terminals.code, sales.fiscalYear);
    // A gap is where a serial is not its predecessor plus one. lag() looks one row back.
    const gaps = (await this.db.execute(sql`
      select terminal_id, fiscal_year, previous + 1 as "from", serial - 1 as "to" from (
        select distinct terminal_id, fiscal_year, serial,
               coalesce(lag(serial) over (partition by terminal_id, fiscal_year order by serial), 0) as previous
        from (select distinct terminal_id, fiscal_year, serial from sales where shop_id = ${shopId}) s
      ) t where serial - previous > 1 order by 1, 2, 3`)).rows as { terminal_id: string; fiscal_year: string; from: number; to: number }[];
    const repeats = (await this.db.execute(sql`
      select terminal_id, fiscal_year, serial, count(*)::int as times from sales where shop_id = ${shopId}
      group by 1, 2, 3 having count(*) > 1 order by 1, 2, 3`)).rows as { terminal_id: string; fiscal_year: string; serial: number; times: number }[];
    const mine = <T extends { terminal_id: string; fiscal_year: string }>(rows: T[], g: { terminalId: string; fiscalYear: string }) =>
      rows.filter((r) => r.terminal_id === g.terminalId && r.fiscal_year === g.fiscalYear);
    return groups.map((g) => ({
      ...g,
      gaps: mine(gaps, g).map((r) => ({ from: Number(r.from), to: Number(r.to) })),
      repeats: mine(repeats, g).map((r) => ({ serial: r.serial, times: r.times })),
    }));
  }
```

What to notice: the gaps are found by the database, not by loading every serial into memory. `lag(serial)` gives each row the serial before it; wherever the two are more than one apart, the numbers in between are missing.

The same answer gives a terminal the last number the backend has from it (`last`), which a reinstalled terminal needs to continue its sequence (TAX-14, used in chapter 10).

**Written the same way in this file:** `get`, `byInvoiceNo`, `list`, `review`. `view()` removes `requestHash` before a sale leaves the backend.

---

## 5.11 The routes

**Why.** Every writing route of this chapter is `PUT` with an id the terminal chose: `PUT /sales/<id>`. Earlier chapters used `POST` with an `Idempotency-Key` header. Here the thing itself has an id before the request is made, so the id is the key. "Put this sale there" means the same however often it is said.

**The file to understand:** `src/v1/sales/sales.controller.ts`.

```ts
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { AppError } from '../../common/app-error.js';
import { Ctx, type RequestContext, RequirePermission } from '../../common/request-context.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { listSalesDto, reviewDto, type SaleDto, saleDto } from './sale/dto/sale.dto.js';
import { SaleService } from './sale/sale.service.js';
import { type CashMovementDto, cashMovementDto, type CloseShiftDto, closeShiftDto, listShiftsDto, type OpenShiftDto, openShiftDto } from './shift/dto/shift.dto.js';
import { ShiftService } from './shift/shift.service.js';

const shop = (ctx: RequestContext) => {
  if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
  return ctx.shopId;
};
const Id = (name = 'id') => Param(name, ParseUUIDPipe);

// The writing routes are PUT with an id the terminal made up: PUT /sales/<id>.
// "Put this sale there" can be said any number of times and means the same thing, which is
// exactly what a terminal on a bad connection needs. So none of them needs an Idempotency-Key.
//
// None has @RequirePermission either. Who acted is in the body, because an offline record is
// uploaded later by whoever is at the terminal then; ActorService checks it (see actor.ts).
@Controller()
export class SalesController {
  constructor(
    private readonly shifts: ShiftService,
    private readonly sales: SaleService,
  ) {}

  // ----- shifts -----
  @Get('shifts')
  listShifts(@Ctx() ctx: RequestContext, @Query(new ZodPipe(listShiftsDto)) q: z.infer<typeof listShiftsDto>) {
    return this.shifts.list(shop(ctx), q);
  }
  @Get('shifts/current')
  currentShift(@Ctx() ctx: RequestContext) {
    return this.shifts.current(ctx);
  }
  @Get('shifts/:id')
  getShift(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.shifts.summary(shop(ctx), id);
  }
  @Put('shifts/:id')
  openShift(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(openShiftDto)) dto: OpenShiftDto) {
    return this.shifts.open(ctx, id, dto);
  }
  @Put('shifts/:id/close')
  closeShift(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(closeShiftDto)) dto: CloseShiftDto) {
    return this.shifts.close(ctx, id, dto);
  }
  @Put('shifts/:id/movements/:movementId')
  cashMovement(@Ctx() ctx: RequestContext, @Id() id: string, @Id('movementId') movementId: string, @Body(new ZodPipe(cashMovementDto)) dto: CashMovementDto) {
    return this.shifts.move(ctx, id, movementId, dto);
  }

  // ----- sales -----
  @Get('sales')
  listSales(@Ctx() ctx: RequestContext, @Query(new ZodPipe(listSalesDto)) q: z.infer<typeof listSalesDto>) {
    return this.sales.list(shop(ctx), q);
  }
  @Get('sales/sequences')
  sequences(@Ctx() ctx: RequestContext) {
    return this.sales.sequences(shop(ctx));
  }
  @Get('sales/by-invoice/:invoiceNo')
  byInvoiceNo(@Ctx() ctx: RequestContext, @Param('invoiceNo') invoiceNo: string) {
    return this.sales.byInvoiceNo(shop(ctx), invoiceNo);
  }
  @Get('sales/:id')
  getSale(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.sales.get(shop(ctx), id);
  }
  @Put('sales/:id')
  submitSale(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(saleDto)) dto: SaleDto) {
    return this.sales.submit(ctx, id, dto);
  }
  @Post('sales/:id/review') @HttpCode(200) @RequirePermission('REPORTS_VIEW')
  review(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(reviewDto)) dto: z.infer<typeof reviewDto>) {
    return this.sales.review(ctx, id, dto.note);
  }
}
```

**Written around it**

| File | Worth noticing |
| --- | --- |
| `v1.module.ts` | `ActorService`, `ShiftService`, `SaleService` and the controller registered |
| `test/global-setup.ts` | The five new tables are emptied before a test run |

---

## 5.12 A terminal in one file

**Why.** There is no app yet, and a sale cannot be typed into `curl`: it has to be priced first. `scripts/sell-demo.ts` is a terminal in about a hundred lines. It signs in as the seeded cashier, syncs the catalogue, opens a shift, and sells: once normally, once twice over, once with a stale price online, once with a stale price offline.

**The file to understand:** `scripts/sell-demo.ts`. Read it top to bottom; it is the whole conversation between a terminal and the backend, chapters 2 to 5, in order.

```ts
// A terminal in one file: it syncs, opens a shift, prices and numbers sales itself, and hands
// them to the backend. Run it and read the output next to chapter 5.
//   pnpm sell:demo            (the backend must be running, on a seeded database)
import { buildPriceData, type Cart, priceCart } from '@positive/pricing';
import { randomUUID } from 'node:crypto';
import { env } from '../src/config/env.js';
import { fiscalYearOf, formatInvoiceNo } from '../src/v1/sales/sale/invoice-number.js';

const api = `http://localhost:${env.PORT}/v1`;
const taka = (poisha: number) => (poisha / 100).toFixed(2);
async function call(method: string, path: string, headers: Record<string, string>, body?: unknown) {
  const res = await fetch(api + path, { method, headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID(), ...headers }, body: body ? JSON.stringify(body) : undefined });
  return (await res.json()) as any;
}

// ----- sign in: the owner's account in the back office, the seeded counter terminal, the cashier's PIN -----
const signIn = await call('POST', '/auth/sign-in', {}, { login: 'owner@positive.test', password: 'owner-password' });
const shop = signIn.data.shops.find((s: any) => s.code === 'DH01');
const web = { authorization: `Bearer ${signIn.data.token}`, 'x-shop-id': shop.id };
const pos = { ...web, 'x-device-type': 'counter', 'x-terminal-serial': 'TEST-D3PRO-0001' };
const pin = await call('POST', '/pin/check', pos, { pin: '2222' });
const cashier = { ...pos, 'x-employee-token': pin.data.employeeToken };
const employeeId = pin.data.employee.id;
console.log(`Signed in at shop ${shop.code} as ${pin.data.employee.name}`);

// ----- something to sell -----
let demo = (await call('GET', '/products?search=Demo%20soap', web)).data.items[0];
if (!demo) {
  const category = (await call('POST', '/categories', web, { name: 'Demo' })).data ?? (await call('GET', '/categories', web)).data.find((c: any) => c.name === 'Demo');
  const unitId = (await call('GET', '/units', web)).data.find((u: any) => u.symbol === 'pc').id;
  demo = (await call('POST', '/products', web, { name: 'Demo soap', categoryId: category.id, unitId, variants: [{ price: 5500, isDefault: true }] })).data;
}
demo = (await call('GET', `/products/${demo.id}`, web)).data;
const variant = demo.variants[0];

// ----- the terminal's local copy of the catalogue -----
const rows: Record<string, Map<string, any>> = {};
let cursor = '', rev = 0;
async function sync() {
  for (;;) {
    const { data } = await call('GET', `/catalogue/changes${cursor ? `?cursor=${cursor}` : ''}`, pos);
    for (const [kind, list] of Object.entries(data)) if (Array.isArray(list)) for (const row of list) (rows[kind] ??= new Map()).set(row.id, row);
    cursor = data.cursor; rev = data.rev;
    if (data.done) break;
  }
}
const settings = Object.fromEntries((await call('GET', '/settings', pos)).data.map((s: any) => [s.key, s.value]));
const all = (kind: string) => [...(rows[kind]?.values() ?? [])];
const price = (cart: Cart) => priceCart(cart, buildPriceData(
  { vatItems: all('vatItems'), categories: all('categories'), products: all('products'), variants: all('variants'), barcodes: all('barcodes'), promotions: all('promotions'), promotionItems: all('promotionItems') },
  { regime: settings['tax.regime'], pricesIncludeVat: settings['tax.prices_include_vat'] },
));
await sync();
console.log(`Synced the catalogue to revision ${rev}`);

// ----- the shift, and where the terminal's invoice numbers stand -----
const terminal = (await call('GET', '/terminals', web)).data.find((t: any) => t.serial === 'TEST-D3PRO-0001');
let shift = (await call('GET', '/shifts/current', pos)).data;
if (!shift) shift = (await call('PUT', `/shifts/${randomUUID()}`, cashier, { employeeId, openedAt: new Date().toISOString(), openingFloat: 50000 })).data;
const fy = fiscalYearOf(new Date());
let serial = (await call('GET', '/sales/sequences', pos)).data.find((s: any) => s.terminalId === terminal.id && s.fiscalYear === fy)?.last ?? 0;
console.log(`Shift ${shift.id.slice(0, 8)} is open with a float of ${taka(shift.openingFloat)}; last invoice serial ${serial}\n`);

// ----- selling -----
function build(quantity: number, over: { offline?: boolean; at?: string } = {}) {
  const cart: Cart = { at: over.at ?? new Date().toISOString(), lines: [{ id: 'L1', variantId: variant.id, quantity }] };
  const result = price(cart);
  const total = result.totals.total;
  const tendered = Math.ceil(total / 10000) * 10000;
  return {
    id: randomUUID(),
    body: { shiftId: shift.id, employeeId, offline: over.offline ?? false, invoiceNo: formatInvoiceNo(shop.code, terminal.code, fy, serial + 1), priceRev: rev, cart, result, payments: [{ method: 'cash', amount: total, tendered, change: tendered - total }] },
  };
}
async function send(label: string, sale: ReturnType<typeof build>, headers: Record<string, string> = cashier) {
  const r = await call('PUT', `/sales/${sale.id}`, headers, sale.body);
  if (r.ok) {
    if (!r.data.invoiceRepeat) serial = Math.max(serial, r.data.serial);
    console.log(`${label}\n   stored  ${r.data.invoiceNo}  total ${taka(r.data.total)}  VAT ${taka(r.data.vat)}  ${r.data.flagged ? 'FLAGGED: ' + r.data.flags.map((f: any) => f.code).join(', ') : 'not flagged'}`);
  } else {
    console.log(`${label}\n   refused ${r.error} (${r.code}): ${r.message}${r.details?.differences ? '\n           ' + JSON.stringify(r.details.differences) : ''}`);
  }
  return r;
}

const first = build(2000);
await send('1. Two bars of soap, online', first);
await send('2. The same sale sent again', first);

const newPrice = variant.price + 500;
await call('PATCH', `/variants/${variant.id}`, web, { version: variant.version, price: newPrice });
const stale = build(1000);
await send(`3. The price went up to ${taka(newPrice)}; the terminal has not heard yet`, stale);
await send('4. The same thing, but the sale was made offline ten minutes ago', build(1000, { offline: true, at: new Date(Date.now() - 600_000).toISOString() }), pos);
await sync();
await send('5. After a sync, online again', build(1000));

const summary = (await call('GET', `/shifts/${shift.id}`, pos)).data;
console.log(`\nShift so far: ${summary.sales} sales, ${taka(summary.total)} sold, ${taka(summary.expectedCash)} expected in the drawer`);
const sequence = (await call('GET', '/sales/sequences', pos)).data.find((s: any) => s.terminalId === terminal.id && s.fiscalYear === fy);
console.log(`Invoice numbers of ${terminal.code}: 1 to ${sequence.last}, gaps ${JSON.stringify(sequence.gaps)}, repeats ${JSON.stringify(sequence.repeats)}`);
console.log(`Flagged and waiting for the manager: ${(await call('GET', '/sales?flagged=open', web)).data.total}`);
```

**Check.** With the backend running (`pnpm dev`) on a migrated, seeded database:

```bash
pnpm sell:demo
# Signed in at shop DH01 as Karim (cashier)
# Synced the catalogue to revision 10
# Shift e6f93ccb is open with a float of 500.00; last invoice serial 0
#
# 1. Two bars of soap, online
#    stored  DH01-T1-2627-000001  total 110.00  VAT 14.35  not flagged
# 2. The same sale sent again
#    stored  DH01-T1-2627-000001  total 110.00  VAT 14.35  not flagged
# 3. The price went up to 60.00; the terminal has not heard yet
#    refused SALE_PRICES_CHANGED (170004): Prices have changed. Review the sale before taking payment.
#            [{"lineId":"L1","reason":"price_changed","submitted":5500,"current":6000}]
# 4. The same thing, but the sale was made offline ten minutes ago
#    stored  DH01-T1-2627-000002  total 55.00  VAT 7.17  FLAGGED: price_changed
# 5. After a sync, online again
#    stored  DH01-T1-2627-000003  total 60.00  VAT 7.83  not flagged
#
# Shift so far: 3 sales, 225.00 sold, 725.00 expected in the drawer
# Invoice numbers of T1: 1 to 3, gaps [], repeats []
# Flagged and waiting for the manager: 1
```

Your revision number and shift id will differ. Lines 3 and 4 are the chapter in two lines: the same out-of-date sale, refused online, stored and flagged offline. Line 3 did not use up a number: the refused sale and the offline one both carry 000002. Run it again and the numbers go on from 000004, in the same shift.

---

## 5.13 The tests

**The file to understand:** `test/sales.e2e-spec.ts`. Its `Terminal` class is chapter 4's, grown by a shift, an invoice counter and `sale()`, which builds a complete sale the way the app will.

**What the 30 tests cover**

| Group | Tests |
| --- | --- |
| Shifts | Open with a float, repeat changes nothing; one open shift per terminal; refused under another name, without a terminal, with nonsense; cash in, out and drawer recorded once each, and who may not |
| A sale, online | Stored exactly as priced and numbered; read by id and invoice number, own shop only; counts in its shift; sent again; out-of-date price refused and the number reused; does not add up, payments do not settle; invoice number rules; right employee, open shift, right clock; a sale of nothing |
| What a cashier may not do alone | Over-limit discount needs a manager, once; typed price; a manager asks nobody; buyer details above the threshold |
| Many at once | 24 sales from two terminals at the same moment; one sale sent five times at once |
| A sale made offline | Stored at its price with the change listed; uploaded again; off-sale item and wrong arithmetic flagged; offline approval; kept whoever it names and whatever number it carries; still needs its shift |
| A whole shift offline | Shift, movement, sale and close uploaded in order; a sale arriving after the close still lands in its shift |
| The sequence | Last number, a gap that closes, repeats |
| Flagged sales | Listed, reviewed once, by someone allowed to |
| Closing | Counted against expected; closed shift takes nothing online; a new shift opens and the numbers go on |

**Check for the whole chapter**

```bash
pnpm --filter @positive/pricing test                          # 69 tests
cd apps/backend
pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e     # 10 unit tests, 103 end-to-end tests
```

---

## Mistakes found while building

| What went wrong | How it showed | Fix |
| --- | --- | --- |
| An offline sale of an item since taken off sale was flagged `line_missing` | The test read the flag and it said nothing useful to a manager | The backend's own reason (`off_sale`, `not_found`) is used for such a line, and the comparison's is skipped |
| An offline cart the engine refuses outright would have been answered with an error, and so dropped | Reading `submit()` again with "never dropped" in mind | Offline, that failure is caught and the sale is stored with the flag `cannot_reprice` |
| A number sent under a made-up terminal code counted as a repeat on the sending terminal | The sequence test found two repeats, not one | Correct as it is: the sale is stored under the terminal that sent it, flagged `invoice_number_invalid`. The test now says so |

## Routes added in this chapter

Reading needs a shop only. The `PUT` routes need a terminal; who acted is in the body.

| Route | Notes |
| --- | --- |
| `PUT /v1/shifts/:id` | Open. `{ employeeId, openedAt, openingFloat, offline? }`. Needs `SELL` |
| `PUT /v1/shifts/:id/movements/:movementId` | `{ employeeId, at, type: in/out/drawer, amount, reason, offline? }`. Needs `OPEN_DRAWER` |
| `PUT /v1/shifts/:id/close` | `{ employeeId, closedAt, countedCash, note?, offline? }`. Needs `SHIFT_CLOSE` |
| `GET /v1/shifts/current` | The calling terminal's open shift, or null |
| `GET /v1/shifts/:id` | The shift with its summary: sales, cash expected, difference, movements |
| `GET /v1/shifts?terminalId=&state=&page=&pageSize=` | History |
| `PUT /v1/sales/:id` | Hand over a sale. Needs `SELL`; `DISCOUNT_OVER_LIMIT` and `PRICE_CHANGE` when used |
| `GET /v1/sales/:id`, `GET /v1/sales/by-invoice/:invoiceNo` | With lines and payments |
| `GET /v1/sales?shiftId=&terminalId=&flagged=&offline=&from=&to=&page=&pageSize=` | `flagged=open` is the manager's list |
| `POST /v1/sales/:id/review` | `{ note }`. Needs `REPORTS_VIEW` |
| `GET /v1/sales/sequences` | Per terminal and fiscal year: last number, gaps, repeats |

## Versions pinned in this chapter

No new packages.

## Alternatives rejected

| Instead of | I considered | Why not |
| --- | --- | --- |
| The terminal makes the sale; the backend checks it | The backend creates the sale and returns it | A shop must sell offline, and a sale made offline exists before the backend hears of it. One way of making a sale, online and offline, is the requirement (section 10) |
| `PUT /sales/<id>` with the terminal's id | `POST /sales` with an `Idempotency-Key` | The requirements make the sale's own id its duplicate-protection key. Two keys for one thing would be one too many |
| Refuse online, flag offline | Refuse both | A refused offline sale is a printed invoice with no record. Flag both: then nothing stops a wrong sale while it can still be stopped |
| Arithmetic redone from the sale's own numbers | Only comparing with a fresh pricing | For an offline sale prices may have changed since, so a fresh pricing cannot tell "old prices" from "wrong sums". The requirements ask for both checks |
| A unique index on the invoice number | A counter row per terminal, locked for each sale | The terminal already issues the number; the backend only has to refuse a duplicate, and an index does that without making anything wait |
| Storing a repeated offline number, marked | Refusing it | The invoice is in the customer's hand. The manager needs to see both |
| Shift totals worked out when asked | Totals stored when the shift closes | A sale uploaded after the close would make the stored totals wrong |
| Who acted in the body, checked by `ActorService` | `@RequirePermission` on the routes | The guard knows who is at the terminal *now*; an offline record was made by whoever was there *then* |
| No foreign keys from sale lines to the catalogue | Foreign keys | A foreign key can refuse an insert, and an offline sale must never be refused for what it names |
| Fiscal year from the date in Dhaka | From the server's date | A server in another time zone would put the first hours of 1 July in the old year |
| Invoice number helpers in the backend | A shared package now | Only the backend uses them so far. They move to a package in chapter 10, when the app has to format the same number |

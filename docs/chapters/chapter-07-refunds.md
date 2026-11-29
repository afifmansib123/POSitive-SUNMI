# Chapter 7: Refunds, voids and exchanges

Goods come back. A refund gives the customer exactly what the sale recorded for those goods, as a credit note with its own number; an exchange turns that credit into part of the payment of a new sale; and an invoice number that was issued and never used is reported void, so the sequence has no hole.

Tag `ch07`. 19 new end-to-end tests (142 in all), 1 new unit test in the backend (14), 6 new tests in `packages/pricing` (79).

**How to read this chapter.** As before: each step says why, gives the commands in order, shows one file in full, then lists the files written the same way so you can open and compare them, and ends with a check.

```bash
git diff --stat ch06 ch07
git show ch07:apps/backend/src/v1/sales/refund/refund.service.ts
```

All paths below are inside `apps/backend/` unless they start with `packages/`.

**The rule of this chapter** is one paragraph of the requirements (section 6.4, "Refund rule"): a refund is calculated from the values recorded on the original sale and is never re-priced; a refund of a line returns exactly those values for the returned quantity, the last unit taking any rounding remainder, so that refunds of all units add up to the amount paid; the backend rejects a refund that exceeds what is left. Chapter 5 stored every number of every line for this day.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| Whole sale or chosen lines and quantities, from recorded values, never re-priced (POS-120, POS-121, the refund rule) | 7.1, 7.5 |
| A refund over the remaining quantity or amount is rejected | 7.5 |
| Credit note linked to the invoice, with its own sequence (TAX-06) | 7.2, 7.3 |
| Refund method per payment; through the provider where it allows, otherwise cash or a recorded route; status and retry (POS-122 to POS-125, PAY-07) | 7.6 |
| Stock back or written off (POS-122) | 7.3 (acted on in chapter 8) |
| Fee on a refunded payment follows the method's setting (PAY-12) | 7.6 |
| Exchange: credit note for the returned lines, new invoice for the new ones, only the difference paid or refunded (POS-130, TAX-12) | 7.7 |
| A voided number stays in the books marked void (POS-127, TAX-05) | 7.8 |
| A refund made offline uploads after the sale it belongs to (section 6.4, second paragraph) | 7.5 |

**Two decisions, agreed with the owner before building**

- **The printed credit note number** is the terminal's own sequence, marked CN: `DH01-T1-2627-CN000012`.
- **Void.** The backend stores only finished sales, so there is no stored unpaid sale to cancel. A void is an invoice number the terminal issued and then did not use; it is reported with a reason and counts as accounted for.

**Left for later, on purpose.** Buyer details added after the sale (TAX-11) and the back-office number sequence it needs (TAX-13): the requirements themselves list TAX-11 as a question for the VAT consultant, and its numbers are the first the backend would issue itself. Replacing the expected fee of a refund with the provider's actual one in reconciliation. Store credit as a refund route (chapter 18). Return at another branch (chapter 20).

| Step | What it does | The file to understand |
| --- | --- | --- |
| 7.1 | The refund arithmetic | `packages/pricing/src/refund.ts` |
| 7.2 | Error codes and credit note numbers | `sale/invoice-number.ts` |
| 7.3 | The models | `refund.schema.ts` |
| 7.4 | A manager's go-ahead, online and offline | `ActorService.allowed` |
| 7.5 | Receiving a refund | `RefundService.submit` |
| 7.6 | The routes the money takes back | `preparePayments`, `sendPending` |
| 7.7 | Exchange | `SalePaymentService`, the exchange part |
| 7.8 | Voids, and one report for both sequences | `void.service.ts`, `sequence.ts` |
| 7.9 | The routes, the demo, the tests | `refunds.e2e-spec.ts` |

---

## 7.1 The refund arithmetic

**Why.** Three bars of soap were sold for ৳119.00 together. One comes back. A third of 119.00 is 39.666..., which cannot be paid. Whatever rule is chosen must make three single returns add up to exactly 119.00, and must give the same result whether the bars come back one by one or all at once. And the VAT of each refund must add up to the VAT of the sale, because the VAT report subtracts one from the other.

The rule that does all of that: think of the line as a running total. "Worth of the first *n* units" is the line's amounts times *n* over the quantity, rounded down, except at the full quantity where it is the recorded amount itself. A refund is the difference between two such running totals.

It lives in the shared package because the terminal computes the refund (it prints the credit note, perhaps offline) and the backend must arrive at the same poisha.

**The file to understand:** `packages/pricing/src/refund.ts`.

```ts
// Refunds are calculated from what the sale RECORDED, never by pricing again (requirements, 6.4).
// Prices, promotions and VAT rates may all have changed since the sale; none of that matters here.

// The numbers a sale line recorded (PricedLine), as far as a refund needs them.
export interface RecordedLine {
  quantity: number; // thousandths sold
  gross: number;
  promotionDiscount: number;
  manualDiscount: number;
  orderDiscount: number;
  amount: number;
  base: number;
  sd: number;
  vat: number;
  total: number;
}
export type RefundAmounts = Omit<RecordedLine, 'quantity'>;

// The share of `value` that belongs to `part` out of `whole`, rounded DOWN.
function shareOf(value: number, part: number, whole: number): number {
  return Number((BigInt(value) * BigInt(part)) / BigInt(whole));
}

// What a line is worth up to and including its first `quantity` thousandths.
// Every amount is its share rounded down, except at the full quantity, where it is the recorded
// amount itself. So whatever is lost to rounding on the way is carried by the last unit.
function upTo(line: RecordedLine, quantity: number, pricesIncludeVat: boolean): RefundAmounts {
  if (quantity === line.quantity) { const { quantity: _, ...all } = line; return all; }
  const share = (value: number) => shareOf(value, quantity, line.quantity);
  // Three amounts are shared out; the others follow from them, so that for every partial refund
  // too base + sd + vat = total and gross - discounts = amount.
  const total = share(line.total);
  const vat = share(line.vat);
  const sd = share(line.sd);
  const base = total - sd - vat;
  const amount = pricesIncludeVat ? total : base;
  const promotionDiscount = share(line.promotionDiscount);
  const manualDiscount = share(line.manualDiscount);
  const orderDiscount = share(line.orderDiscount);
  return { gross: amount + promotionDiscount + manualDiscount + orderDiscount, promotionDiscount, manualDiscount, orderDiscount, amount, base, sd, vat, total };
}

// What to give back for `quantity` of a line of which `alreadyReturned` has been returned before.
//
// It is the difference between two running totals: the line's worth up to (alreadyReturned +
// quantity) minus its worth up to alreadyReturned. Because of that, it does not matter how a
// return is split up: three bars at once, or one today and two tomorrow, add up to the same
// poisha, and returning everything gives back exactly what was paid.
export function refundLine(line: RecordedLine, alreadyReturned: number, quantity: number, pricesIncludeVat: boolean): RefundAmounts {
  for (const n of [alreadyReturned, quantity]) if (!Number.isSafeInteger(n) || n < 0) throw new RangeError('quantities are whole thousandths, zero or more');
  if (quantity === 0) throw new RangeError('nothing to return');
  if (alreadyReturned + quantity > line.quantity) throw new RangeError('more than was sold');
  const after = upTo(line, alreadyReturned + quantity, pricesIncludeVat);
  const before = alreadyReturned === 0 ? null : upTo(line, alreadyReturned, pricesIncludeVat);
  if (!before) return after;
  const out = {} as RefundAmounts;
  for (const k of Object.keys(after) as (keyof RefundAmounts)[]) out[k] = after[k] - before[k];
  return out;
}

// The totals of a refund: sums of its lines, like the totals of a sale.
export function refundTotals(lines: RefundAmounts[]): RefundAmounts {
  const sum = (k: keyof RefundAmounts) => lines.reduce((a, l) => a + l[k], 0);
  return {
    gross: sum('gross'), promotionDiscount: sum('promotionDiscount'), manualDiscount: sum('manualDiscount'), orderDiscount: sum('orderDiscount'),
    amount: sum('amount'), base: sum('base'), sd: sum('sd'), vat: sum('vat'), total: sum('total'),
  };
}
```

What to notice: only `total`, `vat`, `sd` and the three discounts are shared out. `base`, `amount` and `gross` are worked out from them, so every single refund adds up by itself (`base + sd + vat = total`), not only the sum of them.

**Written around it:** `src/index.ts` exports it; `test/refund.spec.ts` has six tests. The last one prices 2,000 random carts and returns every line in random pieces.

**Check**

```bash
pnpm --filter @positive/pricing test
#      Tests  79 passed (79)
```

---

## 7.2 Error codes and credit note numbers

**The code to understand:** the second half of `src/v1/sales/sale/invoice-number.ts`.

```ts
// ----- credit notes (TAX-06) -----
// A credit note has its own sequence per terminal and fiscal year, under the same rule.
// It is told apart from an invoice by the letters CN before the serial: DH01-T1-2627-CN000012.

export function formatCreditNoteNo(shopCode: string, terminalCode: string, fiscalYear: string, serial: number): string {
  return `${shopCode}-${terminalCode}-${fiscalYear}-CN${String(serial).padStart(6, '0')}`;
}

export const CREDIT_NOTE_NO_PATTERN = /^([A-Za-z0-9]{1,12})-([A-Za-z0-9]{1,4})-(\d{4})-CN(\d{6,9})$/;

export function parseCreditNoteNo(creditNoteNo: string) {
  const m = CREDIT_NOTE_NO_PATTERN.exec(creditNoteNo);
  if (!m) return null;
  return { shopCode: m[1]!, terminalCode: m[2]!, fiscalYear: m[3]!, serial: Number(m[4]) };
}

export function creditNoteNoFits(creditNoteNo: string, shopCode: string, terminalCode: string, at: Date): boolean {
  const p = parseCreditNoteNo(creditNoteNo);
  return Boolean(p && p.serial >= 1 && p.shopCode === shopCode && p.terminalCode === terminalCode && p.fiscalYear === fiscalYearOf(at));
}
```

Neither kind of number passes for the other: `parseInvoiceNo` refuses a CN number and `parseCreditNoteNo` refuses a plain one. A unit test in `invoice-number.spec.ts` pins that.

**Also changed:** eight entries in `packages/error-codes/src/index.ts`, range 19xxxx.

```ts
  // 19xxxx refunds, voids, exchanges
  SALE_NOT_FOUND: { code: '190001', http: 404, en: 'This sale is not known here yet. Sync the sale first.', bn: 'এই বিক্রয়টি এখনও এখানে নেই। আগে বিক্রয়টি সিঙ্ক করুন।' },
  REFUND_EXCEEDS_SALE: { code: '190002', http: 409, en: 'More is being returned than is left of this sale.', bn: 'এই বিক্রয়ের অবশিষ্টের চেয়ে বেশি ফেরত দেওয়া হচ্ছে।' },
  REFUND_DOES_NOT_ADD_UP: { code: '190003', http: 422, en: 'The amounts of this refund are not those recorded on the sale.', bn: 'এই রিফান্ডের হিসাব বিক্রয়ে নথিভুক্ত হিসাবের সাথে মিলছে না।' },
  REFUND_PAYMENT_MISMATCH: { code: '190004', http: 422, en: 'What is paid back does not equal the refund.', bn: 'ফেরত দেওয়া টাকা রিফান্ডের সমান নয়।' },
  CREDIT_NOTE_NUMBER_INVALID: { code: '190005', http: 422, en: 'The credit note number does not belong to this terminal and date.', bn: 'ক্রেডিট নোট নম্বরটি এই টার্মিনাল ও তারিখের নয়।' },
  CREDIT_NOTE_NUMBER_TAKEN: { code: '190006', http: 409, en: 'This credit note number was already used.', bn: 'এই ক্রেডিট নোট নম্বর ইতিমধ্যে ব্যবহৃত।' },
  REFUND_PAYMENT_NOT_PENDING: { code: '190007', http: 409, en: 'This refund payment is not waiting to be sent.', bn: 'এই রিফান্ড পেমেন্টটি পাঠানোর অপেক্ষায় নেই।' },
  EXCHANGE_CREDIT_INVALID: { code: '190008', http: 409, en: 'The exchange credit does not belong to this sale or was already used.', bn: 'এক্সচেঞ্জ ক্রেডিটটি এই বিক্রয়ের নয় বা ইতিমধ্যে ব্যবহৃত।' },
```

---

## 7.3 The models

**Why.** A refund is a document of its own. The sale it belongs to is not touched: chapter 5's rule, a stored sale is never updated, still holds. "How much of this sale has come back" is always the sum of its refunds.

**The file to understand:** `src/v1/sales/refund/schemas/refund.schema.ts`.

```ts
import { bigint, boolean, index, integer, jsonb, pgTable, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type { RefundAmounts } from '@positive/pricing';
import { employees } from '../../../organization/employee/schemas/employee.schema.js';
import { shops } from '../../../organization/shop/schemas/shop.schema.js';
import { terminals } from '../../../organization/terminal/schemas/terminal.schema.js';
import { type SaleApproval, type SaleFlag, saleLines, sales } from '../../sale/schemas/sale.schema.js';
import { shifts } from '../../shift/schemas/shift.schema.js';

// A refund is a document of its own, the credit note. The sale it belongs to is not touched:
// "how much of this sale has come back" is always the sum of its refunds.
//
// Like a sale it is made on the terminal: its id and its number come from there, it may have
// been made offline, and once stored it is never edited.
export const refunds = pgTable(
  'refunds',
  {
    id: uuid().primaryKey(),
    shopId: uuid().notNull().references(() => shops.id),
    terminalId: uuid().notNull().references(() => terminals.id),
    shiftId: uuid().notNull().references(() => shifts.id),
    employeeId: uuid().references(() => employees.id),
    saleId: uuid().notNull().references(() => sales.id),
    // refund: goods back, money back.  exchange: goods back, the credit goes towards a new sale.
    kind: varchar({ length: 12 }).notNull().default('refund'),

    creditNoteNo: varchar({ length: 34 }).notNull(), // DH01-T1-2627-CN000012
    fiscalYear: varchar({ length: 4 }).notNull(),
    serial: integer().notNull(),
    numberRepeat: boolean().notNull().default(false),

    refundedAt: timestamp({ withTimezone: true }).notNull(), // the terminal's clock
    receivedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    offline: boolean().notNull().default(false),
    reason: varchar({ length: 200 }).notNull(),

    amount: bigint({ mode: 'number' }).notNull(),
    base: bigint({ mode: 'number' }).notNull(),
    sd: bigint({ mode: 'number' }).notNull(),
    vat: bigint({ mode: 'number' }).notNull(),
    total: bigint({ mode: 'number' }).notNull(), // what goes back to the customer

    approvals: jsonb().$type<SaleApproval[]>().notNull().default([]),
    flagged: boolean().notNull().default(false),
    flags: jsonb().$type<SaleFlag[]>().notNull().default([]),
    reviewedBy: uuid().references(() => employees.id),
    reviewedAt: timestamp({ withTimezone: true }),
    reviewNote: varchar({ length: 200 }),
    requestHash: varchar({ length: 64 }).notNull(),
  },
  (t) => [
    uniqueIndex('refunds_shop_number').on(t.shopId, t.creditNoteNo).where(sql`not ${t.numberRepeat}`),
    index('refunds_sequence').on(t.terminalId, t.fiscalYear, t.serial),
    index('refunds_sale').on(t.saleId),
    index('refunds_shift').on(t.shiftId),
  ],
);

// One returned line: which line of the sale, how much of it, and every amount given back.
export const refundLines = pgTable(
  'refund_lines',
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: uuid().notNull().references(() => shops.id),
    refundId: uuid().notNull().references(() => refunds.id),
    saleId: uuid().notNull().references(() => sales.id),
    // Empty only when an offline refund named a line the sale does not have.
    saleLineId: uuid().references(() => saleLines.id),
    lineNo: integer().notNull(),
    lineId: varchar({ length: 40 }).notNull(), // the terminal's id of the sale line
    quantity: integer().notNull(), // thousandths returned
    // The goods: back on the shelf, or written off as damaged (stock, chapter 8).
    stock: varchar({ length: 10 }).notNull().default('restock'),
    amounts: jsonb().$type<RefundAmounts>().notNull(), // gross, the three discounts, amount, base, sd, vat, total
    vat: bigint({ mode: 'number' }).notNull(),
    total: bigint({ mode: 'number' }).notNull(),
  },
  (t) => [index('refund_lines_refund').on(t.refundId), index('refund_lines_sale_line').on(t.saleLineId)],
);

// How the money went back. One row per route.
//   cash, record, card_manual   done at the counter
//   qr_dynamic, card_integrated sent to the provider; `status` says whether it got through
//   exchange                    not paid out: a credit towards the new sale of an exchange
export const refundPayments = pgTable(
  'refund_payments',
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: uuid().notNull().references(() => shops.id),
    refundId: uuid().notNull().references(() => refunds.id),
    shiftId: uuid().notNull().references(() => shifts.id),
    methodId: uuid(),
    method: varchar({ length: 20 }).notNull(),
    methodName: varchar({ length: 60 }).notNull(),
    amount: bigint({ mode: 'number' }).notNull(),
    rounding: integer().notNull().default(0), // cash only, as on a sale
    reference: varchar({ length: 80 }),
    originalPaymentId: uuid(), // the payment of the sale this gives back
    // done | pending (the provider did not answer; try again) | failed
    status: varchar({ length: 10 }).notNull().default('done'),
    providerRefundRef: varchar({ length: 100 }),
    attempts: integer().notNull().default(0),
    // PAY-12: the part of the provider's fee expected back, when the method returns its fee on a refund.
    feeReturned: bigint({ mode: 'number' }).notNull().default(0),
    // exchange only: the new sale this credit is for, and when that sale took it.
    exchangeSaleId: uuid(),
    usedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index('refund_payments_refund').on(t.refundId), index('refund_payments_shift').on(t.shiftId, t.method), index('refund_payments_original').on(t.originalPaymentId)],
);

// An invoice number the terminal issued and then did not use: the card was declined after the
// number was taken, the customer walked away. TAX-05: a number is never skipped, so the
// terminal reports it, with a reason, and it stays in the books marked void.
export const voids = pgTable(
  'voids',
  {
    id: uuid().primaryKey(),
    shopId: uuid().notNull().references(() => shops.id),
    terminalId: uuid().notNull().references(() => terminals.id),
    employeeId: uuid().references(() => employees.id),
    invoiceNo: varchar({ length: 32 }).notNull(),
    fiscalYear: varchar({ length: 4 }).notNull(),
    serial: integer().notNull(),
    reason: varchar({ length: 200 }).notNull(),
    total: bigint({ mode: 'number' }).notNull().default(0), // what the abandoned sale would have been
    voidedAt: timestamp({ withTimezone: true }).notNull(),
    receivedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    offline: boolean().notNull().default(false),
    flags: jsonb().$type<SaleFlag[]>().notNull().default([]),
  },
  (t) => [uniqueIndex('voids_shop_invoice').on(t.shopId, t.invoiceNo), index('voids_sequence').on(t.terminalId, t.fiscalYear, t.serial)],
);
```

**Commands**

```bash
mkdir -p src/v1/sales/refund/schemas src/v1/sales/refund/dto
# write the schema, add it to src/db/schema.ts, then:
pnpm db:generate --name refunds
pnpm db:migrate
```

No hand-written part this time: four new tables, nothing existing changes.

---

## 7.4 A manager's go-ahead, online and offline

**Why.** A cashier may not refund (the `REFUND` permission), and nobody but a manager may void. Chapter 5 already had "a manager lends a permission for one sale"; here the same idea is needed twice more, so it moves into `ActorService` as one method.

**The code to understand:** `allowed()` in `src/v1/sales/actor.ts`.

```ts
  // The same question for things a manager can lend their permission to (refund, void):
  // allowed when the employee holds the permission, or when the request carries a manager's go-ahead.
  //   online:  an authorisationId from POST /pin/authorise, used up here. Without one: APPROVAL_REQUIRED.
  //   offline: the name of the manager whose PIN the terminal checked. If that person does not
  //            hold the permission, the problem 'approval_missing' is returned for the caller to record.
  async allowed(
    ctx: RequestContext,
    body: { employeeId: string; offline: boolean; approvals?: { permission: string; authorisationId?: string; approvedBy?: string }[] },
    permission: string,
  ): Promise<string[]> {
    const code = permissionCode(ctx.client, permission);
    const approval = body.approvals?.find((a) => a.permission === permission);
    if (!body.offline) {
      if (ctx.employeeId !== body.employeeId) throw new AppError('NO_PERMISSION', { permission: code });
      const { permissions } = await this.pins.grants(body.employeeId);
      if (permissions.includes(code)) return [];
      if (approval?.authorisationId && (await this.pins.consume(ctx.shopId!, approval.authorisationId, code))) return [];
      throw new AppError('APPROVAL_REQUIRED', { permission: code });
    }
    const grants = await this.grantsOf(ctx.shopId!, body.employeeId);
    if (!grants) return ['employee_unknown'];
    if (grants.permissions.includes(code)) return [];
    const approver = approval?.approvedBy ? await this.grantsOf(ctx.shopId!, approval.approvedBy) : null;
    return approver?.permissions.includes(code) ? [] : ['approval_missing'];
  }
```

---

## 7.5 Receiving a refund

**Why.** It is chapter 5's `submit()` again: an id from the terminal, a repeat answered with what is stored, `wrong()` that refuses online and flags offline. One thing is new and it is the heart of this step.

A sale stands alone. A refund depends on what has **already** been returned of its sale, and two refunds of the same line can arrive in the same instant. If each counted first and stored afterwards, both would see "one bar left" and both would give it back. So counting and storing happen as one step, with the sale's row locked for that moment. The lock is on one sale, not on the shop: refunds of other sales, and all selling, carry on.

**The code to understand:** `submit()` and `checkAndStore()` in `src/v1/sales/refund/refund.service.ts`.

```ts
  // PUT /refunds/:id - the terminal hands over a refund it made: a credit note.
  //
  // It is chapter 5's submit() again, with one new difficulty. A sale stands alone; a refund
  // depends on what has ALREADY been returned of its sale, and two refunds of the same line can
  // arrive at the same moment. So the part that counts and stores runs with the sale's row locked.
  async submit(ctx: RequestContext, id: string, dto: RefundDto) {
    const terminal = await this.actor.terminal(ctx);
    const shopId = ctx.shopId!;
    const requestHash = createHash('sha256').update(JSON.stringify(dto)).digest('hex');
    const repeat = await this.repeatOf(shopId, id, requestHash);
    if (repeat) return repeat;
    try {
      return await this.checkAndStore(ctx, id, dto, terminal, requestHash);
    } catch (e) {
      // The same refund may have been sent twice at the same moment. While this request was still
      // checking, the other one stored it - and then a check here can fail BECAUSE it is stored
      // (its payment is used, its goods are returned). So before refusing, look once more.
      const stored = await this.repeatOf(shopId, id, requestHash).catch(() => null);
      if (stored) return stored;
      throw e;
    }
  }

  private async checkAndStore(ctx: RequestContext, id: string, dto: RefundDto, terminal: Terminal, requestHash: string) {
    const shopId = ctx.shopId!;

    const flags: SaleFlag[] = [];
    // The same choice as for a sale: refuse while it can still be stopped, record once it has happened.
    const wrongInto = (list: SaleFlag[]) => (error: ErrorKey, flag: SaleFlag) => {
      if (!dto.offline) throw new AppError(error, flag.detail ?? { reason: flag.code });
      list.push(flag);
    };
    const wrong = wrongInto(flags);
    const refundedAt = new Date(dto.refundedAt);

    // 1. The sale and the shift. Both are uploaded before a refund that names them; if one is
    //    missing the order was wrong, and the terminal tries again after sending it.
    const [sale] = await this.db.select().from(sales).where(and(eq(sales.id, dto.saleId), eq(sales.shopId, shopId)));
    if (!sale) throw new AppError('SALE_NOT_FOUND');
    const [shift] = await this.db.select().from(shifts).where(and(eq(shifts.id, dto.shiftId), eq(shifts.shopId, shopId), eq(shifts.terminalId, terminal.id)));
    if (!shift) throw new AppError('SHIFT_NOT_FOUND');
    if (!dto.offline && shift.closedAt) throw new AppError('SHIFT_CLOSED');
    if (!dto.offline && Math.abs(refundedAt.getTime() - Date.now()) > MAX_CLOCK_SKEW_MS) throw new AppError('PRICING_CLOCK_SKEW', { serverTime: new Date().toISOString() });

    // 2. The credit note number: this shop, this terminal, the fiscal year of the refund
    const [shop] = await this.db.select().from(shops).where(eq(shops.id, shopId));
    const number = parseCreditNoteNo(dto.creditNoteNo);
    if (!number) throw new AppError('VALIDATION', [{ path: 'creditNoteNo', message: 'not a credit note number' }]);
    if (!creditNoteNoFits(dto.creditNoteNo, shop!.code, terminal.code, refundedAt)) {
      wrong('CREDIT_NOTE_NUMBER_INVALID', { code: 'credit_note_number_invalid', detail: { creditNoteNo: dto.creditNoteNo, expected: `${shop!.code}-${terminal.code}-${fiscalYearOf(refundedAt)}-CN` } });
    }

    // 3. The totals are the sums of the lines, and the money going back is the total.
    const sums = refundTotals(dto.lines.map((l) => l.amounts));
    for (const k of ['amount', 'base', 'sd', 'vat', 'total'] as const) {
      if (sums[k] !== dto.totals[k]) { wrong('REFUND_DOES_NOT_ADD_UP', { code: 'does_not_add_up', detail: { field: `totals.${k}`, expected: sums[k], actual: dto.totals[k] } }); break; }
    }
    const paidBack = dto.payments.reduce((a, p) => a + p.amount, 0);
    if (paidBack !== dto.totals.total) wrong('REFUND_PAYMENT_MISMATCH', { code: 'payment_mismatch', detail: { total: dto.totals.total, paidBack } });
    const payments = await this.preparePayments(shopId, sale.id, dto, wrong);

    // 4. May this employee refund? Last of the checks, because an online approval is used up here.
    for (const code of await this.actor.allowed(ctx, dto, 'REFUND')) flags.push({ code, detail: { employeeId: dto.employeeId } });
    const employeeId = flags.some((f) => f.code === 'employee_unknown') ? null : dto.employeeId;

    // 5. Count what is left of the sale, and store - as one step.
    const store = (numberRepeat: boolean) =>
      this.db.transaction(async (tx) => {
        const found: SaleFlag[] = numberRepeat ? [{ code: 'credit_note_repeat', detail: { creditNoteNo: dto.creditNoteNo } }] : [];
        const wrongHere = wrongInto(found);
        // Lock the SALE's row until this transaction ends. A second refund of the same sale waits
        // here, and then counts with this one included. Refunds of other sales are not held up.
        await tx.execute(sql`select 1 from sales where id = ${sale.id} for update`);
        const sold = await tx.select().from(saleLines).where(eq(saleLines.saleId, sale.id));
        const returned = new Map(
          (await tx.select({ saleLineId: refundLines.saleLineId, quantity: sql<number>`sum(${refundLines.quantity})::int` }).from(refundLines).where(eq(refundLines.saleId, sale.id)).groupBy(refundLines.saleLineId))
            .map((r) => [r.saleLineId, r.quantity]),
        );

        const lines = dto.lines.map((l, i) => {
          const line = sold.find((s) => s.lineId === l.lineId);
          if (!line) wrongHere('REFUND_DOES_NOT_ADD_UP', { code: 'line_unknown', lineId: l.lineId });
          else {
            const before = returned.get(line.id) ?? 0;
            if (before + l.quantity > line.quantity) {
              wrongHere('REFUND_EXCEEDS_SALE', { code: 'over_refund', lineId: l.lineId, detail: { lineId: l.lineId, sold: line.quantity, returnedBefore: before, returning: l.quantity } });
            } else {
              // The amounts are not negotiable: they follow from what the sale recorded.
              const expected = refundLine(line, before, l.quantity, sale.pricesIncludeVat);
              if (!same(expected, l.amounts)) wrongHere('REFUND_DOES_NOT_ADD_UP', { code: 'does_not_add_up', lineId: l.lineId, detail: { lineId: l.lineId, expected, actual: l.amounts } });
            }
          }
          return { shopId, refundId: id, saleId: sale.id, saleLineId: line?.id ?? null, lineNo: i + 1, lineId: l.lineId, quantity: l.quantity, stock: l.stock, amounts: l.amounts, vat: l.amounts.vat, total: l.amounts.total };
        });

        // A payment of the sale cannot give back more than it took.
        for (const p of payments.filter((x) => x.originalPaymentId)) {
          const [{ back }] = (await tx.select({ back: sql<number>`coalesce(sum(${refundPayments.amount}), 0)::bigint`.mapWith(Number) }).from(refundPayments).where(eq(refundPayments.originalPaymentId, p.originalPaymentId!))) as [{ back: number }];
          if (back + p.amount > p.originalAmount!) wrongHere('REFUND_EXCEEDS_SALE', { code: 'over_refund_payment', detail: { originalPaymentId: p.originalPaymentId, paid: p.originalAmount, returnedBefore: back, returning: p.amount } });
        }

        const all = [...flags, ...found];
        await tx.insert(refunds).values({
          id, shopId, terminalId: terminal.id, shiftId: shift.id, employeeId, saleId: sale.id, kind: dto.kind,
          creditNoteNo: dto.creditNoteNo, fiscalYear: number.fiscalYear, serial: number.serial, numberRepeat,
          refundedAt, offline: dto.offline, reason: dto.reason, ...dto.totals,
          approvals: dto.approvals, flagged: all.length > 0, flags: all, requestHash,
        });
        await tx.insert(refundLines).values(lines);
        if (payments.length) await tx.insert(refundPayments).values(payments.map((p) => ({ ...p, originalAmount: undefined, shopId, refundId: id, shiftId: shift.id })));
        // STOCK (chapter 8): put the lines marked 'restock' back, write off the others, inside this transaction.
        await this.audit.record({ ...ctx, employeeId: employeeId ?? undefined }, {
          action: 'refund.create', entity: 'refund', entityId: id,
          after: { creditNoteNo: dto.creditNoteNo, invoiceNo: sale.invoiceNo, total: dto.totals.total, reason: dto.reason, offline: dto.offline, flags: all.map((f) => f.code) },
        }, tx);
      });

    try {
      await store(false);
    } catch (e) {
      const index = uniqueViolation(e);
      if (index === 'refunds_pkey') {
        const first = await this.repeatOf(shopId, id, requestHash);
        if (first) return first;
        throw e;
      }
      if (index !== 'refunds_shop_number') throw e;
      if (!dto.offline) throw new AppError('CREDIT_NOTE_NUMBER_TAKEN', { creditNoteNo: dto.creditNoteNo });
      await store(true);
    }

    // 6. The credit note exists. Now send what goes back through the provider. If the provider
    //    does not answer, the refund stands and that payment stays 'pending' until it is retried.
    await this.sendPending(shopId, id);
    return this.get(shopId, id);
  }
```

What to notice:

- **`select 1 from sales where id = ... for update`** is the lock. The second of two refunds waits on that line until the first has stored, and then counts with the first one included.
- **The amounts are not negotiable.** The backend calls `refundLine` with the sale's stored line and what was returned before, and the terminal's amounts must be identical. A terminal cannot refund more per unit than was paid, by any route.
- **`wrongInto`**: inside the transaction the flags go into a fresh list, because the transaction may run a second time (the repeated-number case) and must not record each problem twice.
- **`submit()` looks twice.** The same refund can arrive twice at the same moment (a retry on a bad line). While one copy is still checking, the other stores it; the first copy's check then fails *because* the refund exists: "nothing left to return". So before refusing, `submit()` looks once more whether this very refund is stored, and answers with it. `SaleService.submit` got the same shape in this chapter.
- **Offline, an over-refund is stored and flagged `over_refund`.** The cash has left the drawer; refusing the record would hide it.
- **`SALE_NOT_FOUND` is refused in both modes**, like an unknown shift in chapter 5: the terminal sent things in the wrong order and sends the refund again after the sale.

**Written around it**

| File | Worth noticing |
| --- | --- |
| `sales/refund/dto/refund.dto.ts` | A line carries the amounts the terminal computed. A payment names either a method or, in an exchange, the new sale. The same line twice is refused |
| `sales/sale/sale.service.ts` | `view()` now adds `returned` to each line and `refunded` to the sale. A terminal needs them to compute the next refund |
| `sales/shift/shift.service.ts` | `refunds`, `refundTotal`, `refundsByMethod`, `cashRefunds`. Cash expected in the drawer goes down by the cash refunds |

---

## 7.6 The routes the money takes back

**Why.** PAY-07: QR and card payments go back through the provider where it allows; otherwise by cash or a recorded route. Each refund may use several routes.

Going back through the provider has a problem that paying in did not: **the refund is already a fact** (the goods are on the counter, the credit note has a number) when the provider is asked. If the provider does not answer, the refund is not undone. Its payment stays `pending` and is sent again later.

**The code to understand:** `preparePayments()` and `sendPending()` in `refund.service.ts`.

```ts
  // Check each route the money takes back, and turn it into the row to store.
  private async preparePayments(shopId: string, saleId: string, dto: RefundDto, wrong: (error: ErrorKey, flag: SaleFlag) => void) {
    const methodIds = [...new Set(dto.payments.flatMap((p) => (p.methodId ? [p.methodId] : [])))];
    const methods = methodIds.length ? await this.db.select().from(paymentMethods).where(and(eq(paymentMethods.shopId, shopId), inArray(paymentMethods.id, methodIds))) : [];
    const originals = await this.db.select().from(salePayments).where(eq(salePayments.saleId, saleId));
    const unit = (await this.settings.all(shopId)).find((s) => s.key === 'payment.cash_rounding_unit')!.value as number;

    return dto.payments.map((p, i) => {
      const base = { amount: p.amount, rounding: p.rounding, reference: p.reference ?? null, originalPaymentId: null as string | null, originalAmount: null as number | null, feeReturned: 0, status: 'done', exchangeSaleId: null as string | null };
      if (p.exchangeSaleId) {
        // Not paid out: a credit that the new sale of an exchange will take up.
        if (dto.kind !== 'exchange') wrong('REFUND_PAYMENT_MISMATCH', { code: 'payment_mismatch', detail: { payment: i + 1, reason: 'only an exchange has an exchange credit' } });
        return { ...base, methodId: null, method: 'exchange', methodName: 'Exchange', exchangeSaleId: p.exchangeSaleId };
      }
      const method = methods.find((m) => m.id === p.methodId);
      const where = { payment: i + 1, method: method?.name ?? p.methodId };
      if (!method || method.deletedAt || !method.enabled) wrong('PAYMENT_METHOD_INVALID', { code: 'payment_method_invalid', detail: where });
      const type = method?.type ?? 'unknown';

      if (type === 'cash') {
        if (p.rounding !== cashRounding(p.amount, unit)) wrong('REFUND_PAYMENT_MISMATCH', { code: 'payment_mismatch', detail: { ...where, rounding: cashRounding(p.amount, unit), roundingUnit: unit } });
      } else if (p.rounding !== 0) wrong('REFUND_PAYMENT_MISMATCH', { code: 'payment_mismatch', detail: { ...where, reason: 'only cash is rounded' } });
      if ((type === 'card_manual' || (type === 'record' && method!.requiresReference)) && !p.reference) wrong('PAYMENT_DETAILS_MISSING', { code: 'payment_details_missing', detail: { ...where, missing: 'reference' } });

      // Which payment of the sale this gives back. Needed when it goes back through the provider.
      const original = p.originalPaymentId ? originals.find((o) => o.id === p.originalPaymentId) : undefined;
      if (p.originalPaymentId && !original) wrong('REFUND_PAYMENT_MISMATCH', { code: 'payment_mismatch', detail: { ...where, reason: 'not a payment of this sale' } });
      let status = 'done';
      if (method && PROVIDER_TYPES.includes(method.type)) {
        if (dto.offline) wrong('PAYMENT_NEEDS_CONNECTION', { code: 'payment_needs_connection', detail: where });
        else if (!original?.providerPaymentId || original.methodId !== method.id) throw new AppError('REFUND_PAYMENT_MISMATCH', { ...where, reason: 'name the payment of the sale that this method collected' });
        else status = 'pending'; // sent after the refund is stored
      }
      // PAY-12: does this method give its fee back on a refund? Then that share is expected back.
      const feeReturned = original && method?.feeReturnedOnRefund ? expectedFee(p.amount, original.feeRate) : 0;
      return { ...base, methodId: method?.id ?? null, method: type, methodName: method?.name ?? '(unknown method)', originalPaymentId: original?.id ?? null, originalAmount: original?.amount ?? null, feeReturned, status };
    });
  }
```

```ts
  // Try every pending provider refund of one refund. Safe to call any number of times: the
  // provider is given the payment row's id as its key, so it pays back once whatever happens.
  private async sendPending(shopId: string, refundId: string, only?: string) {
    const pending = await this.db.select().from(refundPayments).where(and(eq(refundPayments.refundId, refundId), eq(refundPayments.status, 'pending'), only ? eq(refundPayments.id, only) : undefined));
    for (const p of pending) {
      const [original] = await this.db.select().from(salePayments).where(eq(salePayments.id, p.originalPaymentId!));
      const sent = await this.provider.refund(shopId, original!.providerPaymentId!, p.amount, p.id).catch(() => null);
      await this.db
        .update(refundPayments)
        .set(sent ? { status: 'done', providerRefundRef: sent.refundRef, attempts: p.attempts + 1 } : { attempts: p.attempts + 1 })
        .where(and(eq(refundPayments.id, p.id), eq(refundPayments.status, 'pending')));
    }
  }
```

What to notice:

- **The key.** `provider.refund(ref, amount, key)` is given the id of our payment row. Asked twice with the same key the provider refunds once. Without that, a retry after a lost answer would pay the customer twice. The adapter's interface gained this third argument in this chapter.
- **A payment cannot give back more than it took.** That is checked inside the locked transaction, like the quantities.
- **`feeReturned`** (PAY-12): if the method was set up with "the provider returns its fee on a refund", the share of the fee expected back is stored with the refund.
- **Cash is rounded** exactly as on a sale: ৳39.66 goes back as ৳40.00, and the 34 poisha are recorded.

---

## 7.7 Exchange

**Why.** TAX-12: an exchange issues a credit note for the returned lines and a new invoice for the new lines, and only the difference is paid or refunded. So an exchange is not a third kind of document. It is a refund and a sale, joined by one thing: the refund's money is not paid out but carried into the sale.

The joint works like the provider payment of chapter 6: first the credit exists, then exactly one sale takes it.

1. The refund is stored with `kind: 'exchange'` and a payment `{ exchangeSaleId, amount }`: "this much is a credit for sale X".
2. The new sale X is stored with a payment `{ exchangeRefundId, amount }`: "this much is settled by that credit".

**The code to understand:** the exchange part of `src/v1/payments/sale-payment.service.ts`.

```ts
      if (p.exchangeRefundId) {
        // Chapter 7: the credit of a refund that was made as the first half of an exchange.
        // It must have been made for exactly this sale and this amount, and not be used yet.
        const [credit] = await this.db.select({ id: refundPayments.id }).from(refundPayments).where(and(
          eq(refundPayments.shopId, shopId), eq(refundPayments.refundId, p.exchangeRefundId), eq(refundPayments.method, 'exchange'),
          eq(refundPayments.exchangeSaleId, sale.id), eq(refundPayments.amount, p.amount), isNull(refundPayments.usedAt),
        ));
        if (credit) credits.push(credit.id);
        else wrong('EXCHANGE_CREDIT_INVALID', { code: 'exchange_credit_invalid', detail: { payment: i + 1, exchangeRefundId: p.exchangeRefundId } });
        rows.push({ ...NO_DETAILS, methodId: null, method: 'exchange', methodName: 'Exchange', amount: p.amount, reference: p.exchangeRefundId, net: p.amount });
        continue;
```

```ts
  // Inside the sale's transaction: the exchange credit is used up by this sale, and by no other.
  async useCredit(tx: Tx, refundPaymentId: string) {
    const [used] = await tx.update(refundPayments).set({ usedAt: new Date() }).where(and(eq(refundPayments.id, refundPaymentId), isNull(refundPayments.usedAt))).returning({ id: refundPayments.id });
    if (!used) throw new AppError('EXCHANGE_CREDIT_INVALID');
  }
```

What to notice: the credit is for one sale id, one amount, one use. If the returned goods are worth more than the new ones, the refund simply has two payments: the credit, and cash for the rest.

---

## 7.8 Voids, and one report for both sequences

**The file to understand:** `src/v1/sales/refund/void.service.ts`. Its first comment is the definition of a void in this system.

```ts
import { Injectable } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { shops } from '../../organization/shop/schemas/shop.schema.js';
import { AuditService } from '../../platform/audit/audit.service.js';
import { ActorService } from '../actor.js';
import { invoiceNoFits, parseInvoiceNo } from '../sale/invoice-number.js';
import { type SaleFlag, sales } from '../sale/schemas/sale.schema.js';
import type { VoidDto } from './dto/refund.dto.js';
import { voids } from './schemas/refund.schema.js';

// What "void" means here. The backend only ever stores FINISHED sales, so there is no stored
// unpaid sale to cancel. What can happen is that a terminal takes its next invoice number at
// settlement and the sale then does not complete. The number is used up (TAX-05: never reused,
// never skipped), so the terminal reports it: "number N was issued and not used, because ...".
// In the sequence report the number then counts as accounted for, not as a gap.
@Injectable()
export class VoidService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly actor: ActorService,
    private readonly audit: AuditService,
  ) {}

  // PUT /voids/:id
  async report(ctx: RequestContext, id: string, dto: VoidDto) {
    const terminal = await this.actor.terminal(ctx);
    const shopId = ctx.shopId!;
    const [existing] = await this.db.select().from(voids).where(eq(voids.id, id));
    if (existing) {
      if (existing.shopId !== shopId) throw new AppError('NOT_FOUND');
      return existing;
    }
    const flags: SaleFlag[] = [];
    const number = parseInvoiceNo(dto.invoiceNo);
    if (!number) throw new AppError('VALIDATION', [{ path: 'invoiceNo', message: 'not an invoice number' }]);
    const [shop] = await this.db.select().from(shops).where(eq(shops.id, shopId));
    if (!invoiceNoFits(dto.invoiceNo, shop!.code, terminal.code, new Date(dto.voidedAt))) {
      if (!dto.offline) throw new AppError('INVOICE_NUMBER_INVALID', { invoiceNo: dto.invoiceNo });
      flags.push({ code: 'invoice_number_invalid' });
    }
    // A number that became a sale cannot also be void.
    const [sold] = await this.db.select({ id: sales.id }).from(sales).where(and(eq(sales.shopId, shopId), eq(sales.invoiceNo, dto.invoiceNo)));
    if (sold) {
      if (!dto.offline) throw new AppError('INVOICE_NUMBER_TAKEN', { invoiceNo: dto.invoiceNo, saleId: sold.id });
      flags.push({ code: 'number_was_sold', detail: { saleId: sold.id } });
    }
    for (const code of await this.actor.allowed(ctx, dto, 'VOID')) flags.push({ code });

    const [row] = await this.db
      .insert(voids)
      .values({
        id, shopId, terminalId: terminal.id, employeeId: flags.some((f) => f.code === 'employee_unknown') ? null : dto.employeeId,
        invoiceNo: dto.invoiceNo, fiscalYear: number.fiscalYear, serial: number.serial, reason: dto.reason, total: dto.total,
        voidedAt: new Date(dto.voidedAt), offline: dto.offline, flags,
      })
      .onConflictDoNothing() // the same id again, or this number already reported void: one fact, stored once
      .returning();
    if (!row) return (await this.db.select().from(voids).where(and(eq(voids.shopId, shopId), eq(voids.invoiceNo, dto.invoiceNo))))[0]!;
    await this.audit.record(ctx, { action: 'invoice.void', entity: 'void', entityId: id, after: { invoiceNo: dto.invoiceNo, reason: dto.reason, flags: flags.map((f) => f.code) } });
    return row;
  }

  list(shopId: string) {
    return this.db.select().from(voids).where(eq(voids.shopId, shopId)).orderBy(desc(voids.voidedAt)).limit(200);
  }
}
```

`src/v1/sales/sequence.ts`: chapter 5's gap report, moved out of `SaleService` so that invoices and credit notes share it. For invoices the numbers reported void are part of the sequence.

```ts
import { sql } from 'drizzle-orm';
import type { Db } from '../../db/db.module.js';

export interface SequenceReport {
  terminalId: string;
  terminalCode: string;
  fiscalYear: string;
  documents: number; // sales, or credit notes
  first: number;
  last: number; // the last number received from this terminal (TAX-14)
  gaps: { from: number; to: number }[];
  repeats: { serial: number; times: number }[];
  voided: number[]; // invoices only: numbers reported as issued and not used
}

// TAX-05 and TAX-06: each terminal's numbers must arrive with no gap and no repeat.
// One report serves both sequences: invoices (sales, with the numbers reported void counting as
// accounted for) and credit notes (refunds).
// A gap right after an outage is normal - those documents are still on the terminal - and
// closes when it syncs. A gap that stays, or any repeat, is something the manager must look at.
export async function sequenceReport(db: Db, shopId: string, kind: 'invoices' | 'creditNotes'): Promise<SequenceReport[]> {
  // Every number we know of, whatever it turned into.
  const numbers = kind === 'invoices'
    ? sql`(select terminal_id, fiscal_year, serial, false as void from sales where shop_id = ${shopId}
           union all select terminal_id, fiscal_year, serial, true from voids where shop_id = ${shopId})`
    : sql`(select terminal_id, fiscal_year, serial, false as void from refunds where shop_id = ${shopId})`;

  const groups = (await db.execute(sql`
    select n.terminal_id, t.code as terminal_code, n.fiscal_year,
           count(*) filter (where not n.void)::int as documents, min(n.serial) as first, max(n.serial) as last,
           coalesce(array_agg(n.serial order by n.serial) filter (where n.void), '{}') as voided
    from ${numbers} n join terminals t on t.id = n.terminal_id
    group by 1, 2, 3 order by 2, 3`)).rows as { terminal_id: string; terminal_code: string; fiscal_year: string; documents: number; first: number; last: number; voided: number[] }[];
  // A gap is where a serial is not its predecessor plus one. lag() looks one row back.
  const gaps = (await db.execute(sql`
    select terminal_id, fiscal_year, previous + 1 as "from", serial - 1 as "to" from (
      select terminal_id, fiscal_year, serial, coalesce(lag(serial) over (partition by terminal_id, fiscal_year order by serial), 0) as previous
      from (select distinct terminal_id, fiscal_year, serial from ${numbers} d) s
    ) g where serial - previous > 1 order by 1, 2, 3`)).rows as { terminal_id: string; fiscal_year: string; from: number; to: number }[];
  const repeats = (await db.execute(sql`
    select terminal_id, fiscal_year, serial, count(*)::int as times from ${numbers} r
    group by 1, 2, 3 having count(*) > 1 order by 1, 2, 3`)).rows as { terminal_id: string; fiscal_year: string; serial: number; times: number }[];

  const of = <T extends { terminal_id: string; fiscal_year: string }>(rows: T[], g: { terminal_id: string; fiscal_year: string }) =>
    rows.filter((r) => r.terminal_id === g.terminal_id && r.fiscal_year === g.fiscal_year);
  return groups.map((g) => ({
    terminalId: g.terminal_id, terminalCode: g.terminal_code, fiscalYear: g.fiscal_year,
    documents: g.documents, first: Number(g.first), last: Number(g.last),
    gaps: of(gaps, g).map((r) => ({ from: Number(r.from), to: Number(r.to) })),
    repeats: of(repeats, g).map((r) => ({ serial: r.serial, times: r.times })),
    voided: g.voided.map(Number),
  }));
}
```

**Also changed:** `SaleService.submit` refuses a sale that arrives with a number reported void (`INVOICE_NUMBER_TAKEN`; offline it is stored and flagged `number_was_voided`).

---

## 7.9 The routes, the demo, the tests

**The file to understand:** `src/v1/sales/refund/refunds.controller.ts`.

```ts
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { AppError } from '../../../common/app-error.js';
import { Ctx, type RequestContext, RequirePermission } from '../../../common/request-context.js';
import { ZodPipe } from '../../../common/zod.pipe.js';
import { reviewDto } from '../sale/dto/sale.dto.js';
import { listRefundsDto, type RefundDto, refundDto, type VoidDto, voidDto } from './dto/refund.dto.js';
import { RefundService } from './refund.service.js';
import { VoidService } from './void.service.js';

const shop = (ctx: RequestContext) => {
  if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
  return ctx.shopId;
};
const Id = (name = 'id') => Param(name, ParseUUIDPipe);

// Like sales: PUT with the terminal's own id, who acted in the body.
@Controller()
export class RefundsController {
  constructor(
    private readonly refunds: RefundService,
    private readonly voids: VoidService,
  ) {}

  @Get('refunds')
  list(@Ctx() ctx: RequestContext, @Query(new ZodPipe(listRefundsDto)) q: z.infer<typeof listRefundsDto>) {
    return this.refunds.list(shop(ctx), q);
  }
  @Get('refunds/sequences')
  sequences(@Ctx() ctx: RequestContext) {
    return this.refunds.sequences(shop(ctx));
  }
  @Get('refunds/:id')
  get(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.refunds.get(shop(ctx), id);
  }
  @Put('refunds/:id')
  submit(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(refundDto)) dto: RefundDto) {
    return this.refunds.submit(ctx, id, dto);
  }
  // Send a refund that is waiting for the provider once more.
  @Post('refunds/:id/payments/:paymentId/retry') @HttpCode(200) @RequirePermission('REFUND')
  retry(@Ctx() ctx: RequestContext, @Id() id: string, @Id('paymentId') paymentId: string) {
    return this.refunds.retry(ctx, id, paymentId);
  }
  @Post('refunds/:id/review') @HttpCode(200) @RequirePermission('REPORTS_VIEW')
  review(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(reviewDto)) dto: z.infer<typeof reviewDto>) {
    return this.refunds.review(ctx, id, dto.note);
  }

  @Get('voids')
  listVoids(@Ctx() ctx: RequestContext) {
    return this.voids.list(shop(ctx));
  }
  @Put('voids/:id')
  reportVoid(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(voidDto)) dto: VoidDto) {
    return this.voids.report(ctx, id, dto);
  }
}
```

`scripts/sell-demo.ts` gained a step 7: the manager signs in with PIN 1111 and refunds one bar of the first sale. With the backend running:

```bash
pnpm sell:demo
# ...
# 7. One bar of DH01-T1-2627-000011 comes back
#    credit note DH01-T1-2627-CN000001  70.00 back in cash, VAT 9.13
#
# Shift so far: 14 sales, 1455.00 sold, 1 refunds, 70.00 back, 1685.00 expected in the drawer
```

Your numbers depend on how often the demo ran before.

**What the 19 tests in `test/refunds.e2e-spec.ts` cover**

| Group | Tests |
| --- | --- |
| From what the sale recorded | One bar back with its share of every amount; the last unit takes the remainder and all refunds are exactly the sale; nothing more than was sold; never re-priced after a price change and a promotion; two refunds of the last unit at once, one stored |
| Sent twice at once | One refund sent three times at the same moment is stored once and all three get it back |
| What a refund must be | A cashier asks a manager, once; the amounts the sale dictates, to the poisha; a credit note number of this terminal, used once, with its sequence report |
| The routes back | Reference for a recorded method, several routes; through the provider with the fee that comes back; provider down, the refund stands, retried, paid back once |
| Made offline | Stored as it happened with what was wrong listed; flagged refunds reviewed |
| Exchange | Credit note, new invoice, the difference paid; the rest refunded when more comes back |
| Void | Reported with a reason, accounted for in the sequence, the number cannot be sold |
| Closed shift | Takes no refund made now |

**Check for the whole chapter**

```bash
pnpm --filter @positive/pricing test                          # 79 tests
cd apps/backend
pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e     # 14 unit tests, 142 end-to-end tests
```

---

## Mistakes found while building

| What went wrong | How it showed | Fix |
| --- | --- | --- |
| I expected one bar's `gross` to be 40.00 and its share of the order discount 0.34 | The test: the engine gives 39.99 and 0.33 | The engine is right by its own rule: discounts are shared rounded down and `gross` follows from them, so no part can ever be negative. Sharing `gross` directly could make a discount share negative. The expectation was corrected and the reason is in step 7.1 |
| Flags found inside the transaction would have been recorded twice when the transaction runs again | Reading `store(true)` | A fresh list per run (`wrongInto`) |
| A sale or refund sent twice at the same moment could be refused: the slower copy's check failed because the faster copy had already stored it (its payment used, its goods returned) | One run in about ten of the whole suite failed, in the test that sends a QR-paid sale twice at once. It had been there since chapter 6 | `submit()` looks for the stored document once more before refusing. A new test sends one refund three times at once, five rounds; the suite then ran eight times in a row |
| A test of mine left a hole in the credit note sequence when the second of two racing refunds happened to win | A later test, which expects no gaps, failed once in a few runs | The test now does what a terminal does: it uses the skipped number for its next credit note. The suite then ran twelve times in a row |
| Two imports in `sale.service.ts` were unused since chapter 5 | Lint | Removed |

## Routes added in this chapter

| Route | Notes |
| --- | --- |
| `PUT /v1/refunds/:id` | Hand over a refund. Needs `REFUND`, or a manager's approval |
| `GET /v1/refunds/:id`, `GET /v1/refunds?saleId=&shiftId=&flagged=&pending=` | `pending=true`: money still to be sent through the provider |
| `POST /v1/refunds/:id/payments/:paymentId/retry` | `REFUND`. Send a pending provider refund again |
| `POST /v1/refunds/:id/review` | `REPORTS_VIEW` |
| `GET /v1/refunds/sequences` | Credit note numbers per terminal: last, gaps, repeats |
| `PUT /v1/voids/:id`, `GET /v1/voids` | Report a number as issued and not used. Needs `VOID`, or a manager's approval |
| `GET /v1/sales/:id` | Lines now carry `returned`; the sale carries `refunded` |
| `GET /v1/sales/sequences` | Now also `voided` |
| `PUT /v1/sales/:id` | A payment may be `{ exchangeRefundId, amount }` |
| `GET /v1/shifts/:id` | Now also refunds and cash refunds |

Changed without a new route: `PUT /v1/sales/:id` and `PUT /v1/refunds/:id` now answer a repeat that raced with its first copy with the stored document instead of an error.

## Versions pinned in this chapter

No new packages.

## Alternatives rejected

| Instead of | I considered | Why not |
| --- | --- | --- |
| Refund from recorded values | Pricing the returned goods again | Prices and promotions change between sale and return; the customer gets back what they paid, nothing else (the requirements' refund rule) |
| Running totals rounded down, remainder on the last unit | Rounding each unit's share half up | Three shares of 39.67 are 119.01: more than was paid |
| Sharing out total, VAT, duty and discounts, deriving the rest | Sharing out every amount separately | Each amount would round on its own and a single refund would no longer add up |
| A refund as its own document | A "refunded quantity" column on the sale line | A stored sale is never updated, and a credit note needs its own number, date and reason anyway |
| Locking the one sale while counting and storing | No lock, or a lock on the shop | Without one, two refunds of the same unit both pass. A shop lock would make all refunds queue |
| The backend recomputes the amounts | Trusting the terminal's amounts if they add up | "Adds up" is not enough here: the amounts must be the sale's |
| Storing the refund and retrying the provider | Refusing the refund when the provider is down | The goods are back and the customer is waiting. The debt is recorded and paid when the line returns |
| A repeat-safe key on provider refunds | Retrying blindly | A lost answer followed by a retry pays the customer twice |
| Exchange as a refund plus a sale joined by a credit | A special exchange document | TAX-12 asks for exactly those two documents, and both already exist |
| A void as a reported unused number | A stored unpaid sale that is cancelled | The backend never holds unpaid sales; the only trace an abandoned sale leaves is its number |
| CN inside the terminal's number | A separate series with another prefix | The number still says shop, terminal and year, and cannot be mistaken for an invoice |

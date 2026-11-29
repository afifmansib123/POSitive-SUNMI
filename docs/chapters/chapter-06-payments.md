# Chapter 6: Payments

Until now a sale could be paid in one way: cash, to the poisha. This chapter gives a shop its own list of payment methods, lets several of them settle one sale, rounds cash to the coin in use, records the provider's fee on every non-cash payment, puts a payment provider behind one small interface, and compares each day's payments with the provider's own records.

Tag `ch06`. 20 new end-to-end tests (123 in all), 3 new unit tests in the backend (13), 4 new tests in `packages/pricing` (73).

**How to read this chapter.** As before: each step says why, gives the commands in order, shows one file in full, then lists the files written the same way so you can open and compare them, and ends with a check.

```bash
git diff --stat ch05 ch06
git show ch06:apps/backend/src/v1/payments/sale-payment.service.ts
```

All paths below are inside `apps/backend/` unless they start with `packages/`.

**Where Bangladesh stands, and what that means for the code** (requirements, section 8). A shop in the pilot can start with three ways to pay that need nothing from anybody: cash, the shop's printed Bangla QR code (the customer pays it, the cashier writes down the reference), and the bank's own card terminal (the cashier types the approval code). Two better ways need a signed provider that does not exist yet: a QR code for the exact amount, and a card terminal driven by the POS. So this chapter builds the first three completely, and builds the last two against a **test provider**, behind the interface a real provider will later implement.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| Enabled methods in order on the payment screen (POS-090) | 6.3, 6.4 |
| Cash: change, cash rounding rule; cash counted at shift close (POS-091, PAY-01) | 6.1, 6.7 |
| Record-only methods; the printed Bangla QR with its reference (POS-094, PAY-04) | 6.7 |
| Card fallback: approval code and last four digits typed by the cashier (PAY-05a) | 6.7 |
| Several methods on one sale (POS-100, PAY-06) | 6.7 |
| One payment adapter with five operations; a provider plugs in behind it (section 8) | 6.5 |
| Dynamic QR: a code for the exact amount, the result returns by itself (POS-095, PAY-02) | 6.6 |
| Status check before retry or cancel, so nobody is charged twice (PAY-03) | 6.6 |
| Every method runs against a sandbox in the test environment (PAY-09) | 6.5 |
| Fee rate per method with no default, zero allowed; gross, fee and net stored; shift shows them (PAY-10, POS-170 to POS-176) | 6.3, 6.7 |
| Fee on a refunded payment: a setting per method (PAY-12) | 6.3 (used in chapter 7) |
| Daily comparison with the provider's records, from the adapter or an uploaded statement; actual fee replaces expected (PAY-08) | 6.8 |
| What needs the provider waits for the connection (OFF-02) | 6.7 |

Not in this chapter: refunds through the provider (chapter 7), store credit (with customers, chapter 18), a real Bangla QR provider and card acquirer (the owner has to name them; each is then one class, step 6.5), statement files in Excel (the browser turns them into CSV, back-office chapter).

**One request changed shape.** In chapter 5 a payment was `{ method: 'cash', amount, tendered, change }`. A payment now names its method by id: `{ methodId, amount, ... }`. That is the point of the chapter, so chapter 5's test file and `sell-demo.ts` were changed in the two places that build a payment; no expectation about what a sale does was changed.

| Step | What it does | The file to understand |
| --- | --- | --- |
| 6.1 | Cash rounding and fees, as arithmetic | `packages/pricing/src/payment.ts` |
| 6.2 | Error codes, permissions, one setting, one environment variable | `packages/error-codes/src/index.ts` |
| 6.3 | The models | `payment-method.schema.ts`, the migration |
| 6.4 | Payment methods | `payment-method.service.ts` |
| 6.5 | The payment adapter | `payment-provider.ts`, `test-provider.ts` |
| 6.6 | Payments the provider collects | `provider-payment.service.ts` |
| 6.7 | Checking the payments of a sale | `sale-payment.service.ts` |
| 6.8 | Reconciliation | `reconciliation.service.ts` |
| 6.9 | The routes | `payments.controller.ts` |
| 6.10 | The demo and the tests | `payments.e2e-spec.ts` |

---

## 6.1 Cash rounding and fees, as arithmetic

**Why.** A sale can total ৳41.37. Nobody has 37 poisha. The shop works in whole taka, so the customer hands over ৳41.00. Two rules follow, and both are easy to get wrong:

- **The sale does not change.** The invoice says 41.37, VAT is computed on 41.37. Rounding belongs to the *payment*: it records "−0.37".
- **The terminal and the backend must round alike**, or every rounded sale is refused. So the function lives in the shared package, next to the pricing engine but in its own file: it is a rule of paying, not of pricing.

The fee of a provider is the same kind of thing: one multiplication that both sides must do identically.

**The file to understand:** `packages/pricing/src/payment.ts`.

```ts
import { mulDiv } from './money.js';

// Rules of paying, not of pricing. The total of a sale is never touched by anything in this file.

// Cash cannot be handed over in every amount: the smallest coin in use decides.
// `unit` is that coin in poisha: 100 = whole taka, 500 = 5 taka, 1 = no rounding.
// Half a unit rounds up: 41.50 becomes 42.00, 41.49 becomes 41.00.
export function roundCash(amount: number, unit: number): number {
  if (!Number.isSafeInteger(unit) || unit < 1) throw new RangeError('the rounding unit must be a whole number of poisha, 1 or more');
  return mulDiv(amount, 1, unit) * unit;
}

// What rounding does to a cash payment that settles `amount` of a sale:
//   +63  the customer hands over 0.63 more than the amount
//   -37  the customer hands over 0.37 less
// The sale's total stays what it was; this difference is recorded on the payment.
export function cashRounding(amount: number, unit: number): number {
  return roundCash(amount, unit) - amount;
}

// The provider's fee on a payment. feeRate is basis points: 150 = 1.5%. Zero is a normal value.
export function expectedFee(amount: number, feeRate: number): number {
  return mulDiv(amount, feeRate, 10_000);
}
```

**Written around it:** `src/index.ts` exports the three functions; `test/payment.spec.ts` has four tests.

**Check**

```bash
pnpm --filter @positive/pricing test
#      Tests  73 passed (73)
pnpm --filter @positive/pricing build && cd packages/pricing
node -e "import('./dist/index.js').then(m => console.log(m.roundCash(4137, 100), m.cashRounding(4137, 100), m.cashRounding(8274, 100), m.expectedFee(25000, 180)))"
# 4100 -37 26 450
```

41.37 is paid as 41.00; 82.74 as 83.00; 1.8% of 250.00 is 4.50.

---

## 6.2 Error codes, permissions, one setting, one environment variable

**The code to understand:** ten entries in `packages/error-codes/src/index.ts`, range 18xxxx.

```ts
  // 18xxxx payments
  PAYMENT_METHOD_NAME_TAKEN: { code: '180001', http: 409, en: 'A payment method with this name already exists.', bn: 'এই নামে একটি পেমেন্ট পদ্ধতি ইতিমধ্যে আছে।' },
  PAYMENT_METHOD_SYSTEM: { code: '180002', http: 409, en: 'Cash cannot be deleted or switched off.', bn: 'নগদ মুছে ফেলা বা বন্ধ করা যাবে না।' },
  PAYMENT_METHOD_INVALID: { code: '180003', http: 422, en: 'This payment method is not available in this shop.', bn: 'এই পেমেন্ট পদ্ধতিটি এই দোকানে চালু নেই।' },
  PAYMENT_DETAILS_MISSING: { code: '180004', http: 422, en: 'This payment needs its reference or approval details.', bn: 'এই পেমেন্টের রেফারেন্স বা অনুমোদনের তথ্য প্রয়োজন।' },
  PAYMENT_NOT_PAID: { code: '180005', http: 409, en: 'This payment has not been paid.', bn: 'এই পেমেন্টটি এখনও পরিশোধ হয়নি।' },
  PAYMENT_ALREADY_USED: { code: '180006', http: 409, en: 'This payment already belongs to a sale.', bn: 'এই পেমেন্টটি ইতিমধ্যে একটি বিক্রয়ের সাথে যুক্ত।' },
  PAYMENT_ALREADY_PAID: { code: '180007', http: 409, en: 'The customer has already paid. Complete the sale.', bn: 'ক্রেতা ইতিমধ্যে পরিশোধ করেছেন। বিক্রয়টি সম্পন্ন করুন।' },
  PAYMENT_NEEDS_CONNECTION: { code: '180008', http: 409, en: 'This payment method needs a connection.', bn: 'এই পেমেন্ট পদ্ধতির জন্য সংযোগ প্রয়োজন।' },
  PAYMENT_PROVIDER_UNAVAILABLE: { code: '180009', http: 503, en: 'The payment provider is not answering. Use another method.', bn: 'পেমেন্ট প্রোভাইডার সাড়া দিচ্ছে না। অন্য পদ্ধতি ব্যবহার করুন।' },
  STATEMENT_INVALID: { code: '180010', http: 422, en: 'The statement file could not be read.', bn: 'স্টেটমেন্ট ফাইলটি পড়া যায়নি।' },
```

**Also changed**

| File | What |
| --- | --- |
| `identity/permission/permissions.ts` | `PAYMENTS_EDIT` and `RECONCILE`, back office only |
| `platform/settings/settings.registry.ts` | `payment.cash_rounding_unit`: 1, 25, 50, 100 or 500 poisha. Default 100, whole taka |
| `platform/push/push.service.ts` | One more action, `payment.updated` |
| `config/env.ts`, `.env.example` | `PAYMENT_PROVIDER`: `test` or `none`. Default `none`: a backend that is told nothing has no provider. `.env.example` sets `test` |

**Commands.** Your own `.env` was made from the old example, so add the line by hand:

```bash
echo "PAYMENT_PROVIDER=test" >> apps/backend/.env
```

---

## 6.3 The models

**Why.** Three new tables and a wider `sale_payments`.

**The file to understand:** `src/v1/payments/method/schemas/payment-method.schema.ts`. The comment on the five types is the map of this chapter.

```ts
import { bigint, boolean, index, integer, pgTable, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { baseColumns } from '../../../../db/columns.js';
import { shops } from '../../../organization/shop/schemas/shop.schema.js';

// The TYPE of a method decides what a payment by it must carry and what stands behind it.
//   cash             tendered and change; counted in the drawer
//   record           the cashier writes down that it happened: bank transfer, the printed Bangla QR
//   card_manual      keyed on the bank's own card terminal; approval code and last four digits typed in
//   qr_dynamic       a QR code for the exact amount, from the payment provider
//   card_integrated  the amount is sent to the card terminal through the acquirer
// The first three work with no connection. The last two need the provider.
export const METHOD_TYPES = ['cash', 'record', 'card_manual', 'qr_dynamic', 'card_integrated'] as const;
export type MethodType = (typeof METHOD_TYPES)[number];
export const PROVIDER_TYPES: readonly MethodType[] = ['qr_dynamic', 'card_integrated'];

// A way of paying that this shop accepts. A shop names its own: "bKash (printed QR)", "City Bank card".
// It travels to the terminals in the catalogue feed, so it has rev and deletedAt.
export const paymentMethods = pgTable(
  'payment_methods',
  {
    ...baseColumns,
    shopId: uuid().notNull().references(() => shops.id),
    type: varchar({ length: 16 }).$type<MethodType>().notNull(),
    name: varchar({ length: 60 }).notNull(),
    nameBn: varchar({ length: 60 }),
    enabled: boolean().notNull().default(true),
    sortOrder: integer().notNull().default(0), // the order of the buttons on the payment screen
    // The provider's fee in basis points (150 = 1.5%), from the shop's contract. There is no
    // built-in default: whoever adds a method must enter it, and 0 is a normal value.
    feeRate: integer().notNull(),
    // Does the provider give its fee back when a payment is refunded? (Used by refunds, chapter 7.)
    feeReturnedOnRefund: boolean().notNull().default(false),
    requiresReference: boolean().notNull().default(false), // record methods: must the cashier type a reference?
    isSystem: boolean().notNull().default(false), // cash
    rev: bigint({ mode: 'number' }).notNull(),
    deletedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    uniqueIndex('payment_methods_shop_name').on(t.shopId, sql`lower(${t.name})`).where(sql`${t.deletedAt} is null`),
    index('payment_methods_shop_rev').on(t.shopId, t.rev, t.id),
  ],
);

export type PaymentMethod = typeof paymentMethods.$inferSelect;
```

What to notice: `feeRate` is `notNull` with **no default**. The requirements ask for exactly that (PAY-10): the rule on fees changed twice in four months of 2026, so the system must not pretend to know a rate. Whoever adds a method types it in, and zero is a normal answer.

**Written the same way**

| File | Worth noticing |
| --- | --- |
| `payments/provider/schemas/provider-payment.schema.ts` | Our record of a payment we asked the provider to collect. It exists *before* its sale. `saleId` ties it to one sale; `attachedAt` says a sale used it |
| `payments/reconciliation/schemas/reconciliation.schema.ts` | One method, one day. The six kinds of difference are listed in its comment |
| `sales/sale/schemas/sale.schema.ts` | `salePayments` got 13 columns. Read its new comment: `amount`, `rounding`, and gross / fee / net |

**Commands**

```bash
mkdir -p src/v1/payments/method/schemas src/v1/payments/provider/schemas src/v1/payments/reconciliation/schemas
# write the three schema files, add them to src/db/schema.ts, widen salePayments, then:
pnpm db:generate --name payments
```

**The migration has a part written by hand**, like chapter 4's. Shops that exist need their cash method; payments stored by chapter 5 need to point at it.

```sql
-- Written by hand: what a new shop now starts with, for the shops that already exist.
-- Every shop gets its cash method, stamped with the shop's next catalogue revision ...
INSERT INTO "payment_methods" ("shop_id", "type", "name", "name_bn", "fee_rate", "is_system", "sort_order", "rev")
SELECT "id", 'cash', 'Cash', 'নগদ', 0, true, 1, "catalogue_rev" + 1 FROM "shops";--> statement-breakpoint
UPDATE "shops" SET "catalogue_rev" = "catalogue_rev" + 1;--> statement-breakpoint
-- ... the payments stored so far were all cash: point them at it, and their net is their amount ...
UPDATE "sale_payments" p SET "method_id" = m."id", "net" = p."amount"
FROM "payment_methods" m WHERE m."shop_id" = p."shop_id" AND m."type" = 'cash';--> statement-breakpoint
-- ... and the shop manager gets the two new permissions.
UPDATE "roles" SET "permissions" = "permissions" || '["WEB_PAYMENTS_EDIT", "WEB_RECONCILE"]'::jsonb
WHERE "key" = 'shop_manager' AND NOT "permissions" ? 'WEB_RECONCILE';
```

**Check**

```bash
pnpm db:migrate
docker exec positive-sunmi-postgres-1 psql -U positive -d positive_dev -c "select name, type, fee_rate from payment_methods" -c "select method_name, amount, net from sale_payments limit 3"
```

The first query shows one method per shop: `Cash`, type `cash`, fee rate 0. The second shows the payments of chapter 5's demo, each now named `Cash` with `net` equal to `amount`.

---

## 6.4 Payment methods

**Why.** Each shop has its own list: "bKash (printed QR)", "City Bank card". A terminal must hold that list to sell with no connection, and must hear when a method is switched off. That is the catalogue's problem already solved, so methods go through `CatalogueWriter` and arrive in the same feed as products.

**The file to understand:** `src/v1/payments/method/payment-method.service.ts`.

```ts
import { Injectable } from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { env } from '../../../config/env.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { CatalogueWriter, uniqueViolation } from '../../catalogue/catalogue-writer.js';
import { AuditService } from '../../platform/audit/audit.service.js';
import { type MethodType, paymentMethods, PROVIDER_TYPES } from './schemas/payment-method.schema.js';

export interface PaymentMethodInput {
  type: Exclude<MethodType, 'cash'>;
  name: string;
  nameBn?: string | null;
  enabled: boolean;
  sortOrder?: number;
  feeRate: number;
  feeReturnedOnRefund: boolean;
  requiresReference: boolean;
}
type Patch = Partial<Omit<PaymentMethodInput, 'type'>> & { version: number };

@Injectable()
export class PaymentMethodService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly writer: CatalogueWriter,
    private readonly audit: AuditService,
  ) {}

  private live(shopId: string) {
    return and(eq(paymentMethods.shopId, shopId), isNull(paymentMethods.deletedAt));
  }

  list(shopId: string) {
    return this.db.select().from(paymentMethods).where(this.live(shopId)).orderBy(paymentMethods.sortOrder, paymentMethods.name);
  }

  // Payment methods are part of what a terminal must hold to sell, so they go through the
  // catalogue writer: same revision counter, same feed, same push as products and promotions.
  async create(ctx: RequestContext, dto: PaymentMethodInput) {
    // A method that needs a provider cannot exist where no provider is configured.
    if (PROVIDER_TYPES.includes(dto.type) && env.PAYMENT_PROVIDER === 'none') throw new AppError('PAYMENT_PROVIDER_UNAVAILABLE');
    try {
      return await this.writer.write(ctx.shopId!, async (tx, rev) => {
        const [{ last }] = (await tx.select({ last: sql<number>`coalesce(max(${paymentMethods.sortOrder}), 0)::int` }).from(paymentMethods).where(this.live(ctx.shopId!))) as [{ last: number }];
        const [method] = await tx.insert(paymentMethods).values({ ...dto, sortOrder: dto.sortOrder ?? last + 1, shopId: ctx.shopId!, rev }).returning();
        await this.audit.record(ctx, { action: 'payment_method.create', entity: 'payment_method', entityId: method!.id, after: method }, tx);
        return method!;
      });
    } catch (e) {
      if (uniqueViolation(e) === 'payment_methods_shop_name') throw new AppError('PAYMENT_METHOD_NAME_TAKEN');
      throw e;
    }
  }

  // The type never changes: payments already taken by this method were checked by its rules.
  // A new fee rate applies to payments from now on; each payment keeps the rate it was taken at.
  async update(ctx: RequestContext, id: string, dto: Patch) {
    const { version, ...patch } = dto;
    try {
      return await this.writer.write(ctx.shopId!, async (tx, rev) => {
        const mine = and(eq(paymentMethods.id, id), this.live(ctx.shopId!));
        const [before] = await tx.select().from(paymentMethods).where(mine);
        if (!before) throw new AppError('NOT_FOUND');
        // Cash can be renamed and moved in the list. Nothing else about it can change.
        if (before.isSystem && (patch.enabled === false || (patch.feeRate ?? 0) !== 0 || patch.requiresReference || patch.feeReturnedOnRefund)) throw new AppError('PAYMENT_METHOD_SYSTEM');
        const [after] = await tx
          .update(paymentMethods)
          .set({ ...patch, rev, version: sql`${paymentMethods.version} + 1`, updatedAt: new Date() })
          .where(and(mine, eq(paymentMethods.version, version)))
          .returning();
        if (!after) throw new AppError('VERSION_CONFLICT');
        await this.audit.record(ctx, { action: 'payment_method.update', entity: 'payment_method', entityId: id, before, after }, tx);
        return after;
      });
    } catch (e) {
      if (uniqueViolation(e) === 'payment_methods_shop_name') throw new AppError('PAYMENT_METHOD_NAME_TAKEN');
      throw e;
    }
  }

  // Deleting hides the method from the terminals. Payments taken by it keep its name and type.
  async remove(ctx: RequestContext, id: string) {
    return this.writer.write(ctx.shopId!, async (tx, rev) => {
      const mine = and(eq(paymentMethods.id, id), this.live(ctx.shopId!));
      const [method] = await tx.select().from(paymentMethods).where(mine);
      if (!method) throw new AppError('NOT_FOUND');
      if (method.isSystem) throw new AppError('PAYMENT_METHOD_SYSTEM');
      await tx.update(paymentMethods).set({ deletedAt: new Date(), rev }).where(mine);
      await this.audit.record(ctx, { action: 'payment_method.delete', entity: 'payment_method', entityId: id, before: method }, tx);
      return { deleted: true };
    });
  }
}
```

What to notice:

- The **type never changes** after creation, and cash can only be renamed and moved. A shop has exactly one cash method, made with the shop.
- A **new fee rate does not reach back.** Step 6.7 copies the rate onto each payment at the moment of the sale.

**Written around it**

| File | Worth noticing |
| --- | --- |
| `payments/method/payment-method.defaults.ts` | `insertDefaultPaymentMethods`, called in `ShopService.create` and `seed.ts` |
| `catalogue/sync/catalogue-sync.service.ts` | One more kind in `KINDS`: `paymentMethods`. Chapter 4 made old cursors tolerant of new kinds, so no terminal reloads |

---

## 6.5 The payment adapter

**Why.** The requirements describe it in one sentence: payments run through one adapter with five operations, and a provider plugs in behind it, so the selling screens do not change when a provider is added. In code, an adapter is an interface.

**The file to understand:** `src/v1/payments/provider/payment-provider.ts`.

```ts
// The payment adapter (requirements, section 8).
//
// Everything the backend ever asks of a payment provider is one of these five operations.
// A real provider (the Bangla QR provider, the card acquirer) is one class that implements
// this interface; nothing outside this folder knows which class it is talking to.

export type ProviderStatus = 'pending' | 'paid' | 'cancelled' | 'failed' | 'expired';

export interface ProviderCreated {
  ref: string; // the provider's id for this payment
  display?: string; // what to show the customer: for a QR method, the text of the code
  expiresAt?: Date;
}
export interface ProviderState {
  status: ProviderStatus;
  paidAt?: Date;
}
export interface SettlementRecord {
  reference: string;
  amount: number; // poisha
  fee: number; // what the provider really charged
  paidAt?: Date;
}

export interface PaymentProvider {
  readonly name: string;
  // 1. Ask the provider to collect `amount`. `reference` is ours (the sale's id) and comes back in its records.
  create(input: { amount: number; reference: string; methodType: string }): Promise<ProviderCreated>;
  // 2. What happened to it? Asked before any retry or cancel, so nobody is charged twice (PAY-03).
  status(ref: string): Promise<ProviderState>;
  // 3. Stop a payment that has not been paid. Answers with where it stands afterwards.
  cancel(ref: string): Promise<ProviderState>;
  // 4. Give money back (used by refunds, chapter 7).
  refund(ref: string, amount: number): Promise<{ refundRef: string }>;
  // 5. The provider's own list of what it collected on one day (a calendar day in Dhaka, YYYY-MM-DD).
  settlementRecords(day: string): Promise<SettlementRecord[]>;
}

// How the provider is handed to the services that use it. null: no provider is configured.
export const PAYMENT_PROVIDER = Symbol('PAYMENT_PROVIDER');
```

`src/v1/payments/provider/test-provider.ts` is the one implementation so far. It plays the outside world: it hands out codes, remembers who paid, and keeps its own records with its own fee.

```ts
import { expectedFee } from '@positive/pricing';
import { randomUUID } from 'node:crypto';
import type { PaymentProvider, ProviderCreated, ProviderState, SettlementRecord } from './payment-provider.js';

const dhakaDay = (at: Date) => new Date(at.getTime() + 6 * 3_600_000).toISOString().slice(0, 10);

// A payment provider that lives inside the backend. It plays the part of the outside world in
// development and in the test environment (PAY-09): it hands out codes, remembers who "paid",
// and keeps its own records with its own fee, exactly like a real provider would.
// It is NOT a database table on purpose: a real provider's memory is not ours either.
//
// The three members at the bottom are what a real provider does not have: the "customer pays"
// button and two switches for trying out bad days.
export class TestProvider implements PaymentProvider {
  readonly name = 'test';
  private payments = new Map<string, { amount: number; reference: string; status: ProviderState['status']; expiresAt: Date; paidAt?: Date; fee?: number }>();

  async create(input: { amount: number; reference: string; methodType: string }): Promise<ProviderCreated> {
    this.answer();
    const ref = `TEST-${randomUUID().slice(0, 13).toUpperCase()}`;
    const expiresAt = new Date(Date.now() + 5 * 60_000);
    this.payments.set(ref, { amount: input.amount, reference: input.reference, status: 'pending', expiresAt });
    return { ref, display: `TESTQR|${ref}|${(input.amount / 100).toFixed(2)}|BDT`, expiresAt };
  }

  async status(ref: string): Promise<ProviderState> {
    this.answer();
    const p = this.payments.get(ref);
    if (!p) return { status: 'failed' };
    if (p.status === 'pending' && p.expiresAt < new Date()) p.status = 'expired';
    return { status: p.status, ...(p.paidAt ? { paidAt: p.paidAt } : {}) };
  }

  async cancel(ref: string): Promise<ProviderState> {
    this.answer();
    const p = this.payments.get(ref);
    if (p?.status === 'pending') p.status = 'cancelled'; // a paid payment cannot be cancelled, only refunded
    return this.status(ref);
  }

  async refund(ref: string, _amount: number) {
    this.answer();
    return { refundRef: `${ref}-R${Date.now()}` };
  }

  async settlementRecords(day: string): Promise<SettlementRecord[]> {
    this.answer();
    return [...this.payments.entries()]
      .filter(([, p]) => p.status === 'paid' && dhakaDay(p.paidAt!) === day)
      .map(([ref, p]) => ({ reference: ref, amount: p.amount, fee: p.fee!, paidAt: p.paidAt! }));
  }

  // ----- only a test provider has these -----
  feeRate = 150; // what this provider charges, in basis points. A real one tells us in its records
  down = false; // true: every call fails, as when the provider or the line is down

  // The customer scans the code and pays.
  pay(ref: string): boolean {
    const p = this.payments.get(ref);
    if (!p || p.status !== 'pending' || p.expiresAt < new Date()) return false;
    p.status = 'paid';
    p.paidAt = new Date();
    p.fee = expectedFee(p.amount, this.feeRate);
    return true;
  }

  private answer() {
    if (this.down) throw new Error('test provider is down');
  }
}
```

What to notice:

- The test provider keeps its state in memory, **not in our database**. A real provider's memory is not ours either; code that could peek into the provider's state would not work against a real one.
- `feeRate`, `down` and `pay()` are the things a real provider does not offer: the fee it "really" charges, a switch for a bad day, and the customer's thumb.
- **Adding the real provider** is: one class implementing `PaymentProvider`, one more value for `PAYMENT_PROVIDER` in `env.ts`, one line in `v1.module.ts` (step 6.9), and a small controller for its notification that calls `ProviderPaymentService.notified`.

---

## 6.6 Payments the provider collects

**Why.** With cash, the sale and the payment happen together on the terminal. With a dynamic QR the order is different, and the code has to respect it:

1. The terminal asks for a code: "collect ৳500.00 for sale X". A row is stored, status `pending`.
2. The customer pays with their own phone. We are not part of that.
3. The provider tells us, or we ask. The row becomes `paid`.
4. Only now the terminal sends the sale, naming the payment.

Between 1 and 3 things go wrong: the customer walks away, the notification is lost, the cashier presses cancel just as the customer pays. PAY-03 has one rule for all of it: **ask the provider before doing anything**.

**The file to understand:** `src/v1/payments/provider/provider-payment.service.ts`.

```ts
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import type { Tx } from '../../catalogue/catalogue-writer.js';
import { PushService } from '../../platform/push/push.service.js';
import { ActorService } from '../../sales/actor.js';
import { paymentMethods, PROVIDER_TYPES } from '../method/schemas/payment-method.schema.js';
import { PAYMENT_PROVIDER, type PaymentProvider } from './payment-provider.js';
import { type ProviderPayment, providerPayments } from './schemas/provider-payment.schema.js';

// Payments that are collected by the provider: the customer pays FIRST, the sale is stored after.
//
//   terminal: PUT /payments/<id>      "collect 415.00 for sale <saleId>"   -> a code to show
//   customer: pays the code
//   provider: tells us (a notification), or we ask (GET /payments/<id>)    -> status paid
//   terminal: PUT /sales/<saleId> with providerPaymentId                   -> the sale is stored
@Injectable()
export class ProviderPaymentService {
  constructor(
    @InjectDb() private readonly db: Db,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider | null,
    private readonly actor: ActorService,
    private readonly push: PushService,
  ) {}

  // Every call to the provider goes through here: no provider, or one that does not answer,
  // is the same thing to a cashier - "use another method".
  private async ask<T>(call: (p: PaymentProvider) => Promise<T>): Promise<T> {
    if (!this.provider) throw new AppError('PAYMENT_PROVIDER_UNAVAILABLE');
    try {
      return await call(this.provider);
    } catch {
      throw new AppError('PAYMENT_PROVIDER_UNAVAILABLE');
    }
  }

  private async find(shopId: string, id: string) {
    const [payment] = await this.db.select().from(providerPayments).where(and(eq(providerPayments.id, id), eq(providerPayments.shopId, shopId)));
    if (!payment) throw new AppError('NOT_FOUND');
    return payment;
  }

  async create(ctx: RequestContext, id: string, dto: { methodId: string; saleId: string; amount: number; employeeId: string }) {
    const terminal = await this.actor.terminal(ctx);
    const [existing] = await this.db.select().from(providerPayments).where(eq(providerPayments.id, id));
    if (existing) {
      if (existing.shopId !== ctx.shopId) throw new AppError('NOT_FOUND');
      return existing; // the same request again: the same code, not a second one
    }
    await this.actor.check(ctx, { employeeId: dto.employeeId, offline: false }, 'SELL');
    const [method] = await this.db.select().from(paymentMethods).where(and(eq(paymentMethods.id, dto.methodId), eq(paymentMethods.shopId, ctx.shopId!), isNull(paymentMethods.deletedAt)));
    if (!method || !method.enabled || !PROVIDER_TYPES.includes(method.type)) throw new AppError('PAYMENT_METHOD_INVALID');

    const created = await this.ask((p) => p.create({ amount: dto.amount, reference: dto.saleId, methodType: method.type }));
    const [payment] = await this.db
      .insert(providerPayments)
      .values({
        id, shopId: ctx.shopId!, terminalId: terminal.id, methodId: method.id, employeeId: dto.employeeId, saleId: dto.saleId, amount: dto.amount,
        providerRef: created.ref, display: created.display ?? null, expiresAt: created.expiresAt ?? null,
      })
      .onConflictDoNothing({ target: providerPayments.id })
      .returning();
    return payment ?? this.find(ctx.shopId!, id);
  }

  // Bring our row up to date with the provider's word. Only a pending payment can change.
  private async refresh(payment: ProviderPayment): Promise<ProviderPayment> {
    if (payment.status !== 'pending') return payment;
    const state = await this.ask((p) => p.status(payment.providerRef));
    if (state.status === 'pending') return payment;
    const [updated] = await this.db
      .update(providerPayments)
      .set({ status: state.status, paidAt: state.paidAt ?? null })
      .where(and(eq(providerPayments.id, payment.id), eq(providerPayments.status, 'pending')))
      .returning();
    if (!updated) return this.find(payment.shopId, payment.id); // another request got there first
    // "The result returns to the POS by itself": the terminal showing the code is told at once.
    this.push.publish(payment.shopId, 'payment.updated', { id: payment.id, saleId: payment.saleId, status: updated.status });
    return updated;
  }

  // GET /payments/:id - also the status check of PAY-03.
  async get(shopId: string, id: string) {
    return this.refresh(await this.find(shopId, id));
  }

  // The provider told us something changed about one of its references.
  // A real provider's notification endpoint calls this; so does the test provider's "pay" button.
  async notified(providerRef: string) {
    const [payment] = await this.db.select().from(providerPayments).where(eq(providerPayments.providerRef, providerRef));
    return payment ? this.refresh(payment) : null;
  }

  // Cancel asks for the status FIRST. If the customer paid in the meantime the answer is
  // "already paid": the cashier completes the sale instead of taking the money a second time.
  async cancel(shopId: string, id: string) {
    const payment = await this.refresh(await this.find(shopId, id));
    if (payment.status === 'paid') throw new AppError('PAYMENT_ALREADY_PAID');
    if (payment.status !== 'pending') return payment;
    const state = await this.ask((p) => p.cancel(payment.providerRef));
    if (state.status === 'paid') {
      await this.refresh(payment);
      throw new AppError('PAYMENT_ALREADY_PAID');
    }
    const [cancelled] = await this.db.update(providerPayments).set({ status: 'cancelled' }).where(and(eq(providerPayments.id, id), eq(providerPayments.status, 'pending'))).returning();
    return cancelled ?? this.find(shopId, id);
  }

  // ----- used when a sale is stored -----

  // Is this payment good for settling `amount` of this sale by this method?
  async usableFor(shopId: string, id: string, sale: { id: string; methodId: string; amount: number }) {
    const [row] = await this.db.select().from(providerPayments).where(and(eq(providerPayments.id, id), eq(providerPayments.shopId, shopId)));
    if (!row || row.saleId !== sale.id || row.methodId !== sale.methodId || row.amount !== sale.amount) throw new AppError('PAYMENT_NOT_PAID', { reason: 'not this sale\'s payment' });
    const payment = await this.refresh(row);
    if (payment.status !== 'paid') throw new AppError('PAYMENT_NOT_PAID', { status: payment.status });
    if (payment.attachedAt) throw new AppError('PAYMENT_ALREADY_USED');
    return payment;
  }

  // Inside the sale's transaction: mark it used. One UPDATE checks and marks together, so of two
  // sales that try to use one payment only the first succeeds; the other is rolled back.
  async attach(tx: Tx, id: string) {
    const [attached] = await tx.update(providerPayments).set({ attachedAt: new Date() }).where(and(eq(providerPayments.id, id), isNull(providerPayments.attachedAt), eq(providerPayments.status, 'paid'))).returning({ id: providerPayments.id });
    if (!attached) throw new AppError('PAYMENT_ALREADY_USED');
  }
}
```

What to notice:

- **`refresh()`** is the only place a status changes, and only on the provider's word. It updates `where status = 'pending'`, so two requests learning the same news change the row once and push once.
- **`cancel()`** refreshes first. If the customer has paid, the cashier gets `PAYMENT_ALREADY_PAID` and completes the sale; the money is never taken a second time.
- **`usableFor()` and `attach()`** are for step 6.7. A payment settles only the sale it was created for, for its exact amount, once. `attach` is one `UPDATE ... where attached_at is null` inside the sale's transaction: of two sales racing for one payment, the database lets one through.
- **`ask()`**: no provider configured and a provider that does not answer are the same to a cashier. Both become `PAYMENT_PROVIDER_UNAVAILABLE`, "use another method".

---

## 6.7 Checking the payments of a sale

**Why.** Chapter 5's step 7 checked that cash added up. Now each payment is checked by the rules of its method's type, and turned into the row to store, with the fee fixed at this moment.

It plugs into chapter 5 through `wrong()`: an online sale with a bad payment is refused, an offline one is stored and flagged. Nothing about that had to be written again.

**The file to understand:** `src/v1/payments/sale-payment.service.ts`.

```ts
import { Injectable } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import type { ErrorKey } from '@positive/error-codes';
import { cashRounding, expectedFee } from '@positive/pricing';
import { AppError } from '../../common/app-error.js';
import { type Db, InjectDb } from '../../db/db.module.js';
import { SettingsService } from '../platform/settings/settings.service.js';
import type { SaleFlag } from '../sales/sale/schemas/sale.schema.js';
import { paymentMethods, PROVIDER_TYPES } from './method/schemas/payment-method.schema.js';
import { ProviderPaymentService } from './provider/provider-payment.service.js';

export interface PaymentInput {
  methodId: string;
  amount: number;
  tendered?: number;
  change?: number;
  rounding: number;
  reference?: string;
  approvalCode?: string;
  last4?: string;
  providerPaymentId?: string;
}

// Checks the payments of a sale against the shop's methods, and turns them into the rows to store.
// `wrong` is the sale's own: it refuses an online sale and flags an offline one (chapter 5).
@Injectable()
export class SalePaymentService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly settings: SettingsService,
    private readonly provider: ProviderPaymentService,
  ) {}

  async prepare(shopId: string, sale: { id: string; offline: boolean }, payments: PaymentInput[], wrong: (error: ErrorKey, flag: SaleFlag) => void) {
    if (!payments.length) return { rows: [], attach: [] as string[] };
    const methods = await this.db.select().from(paymentMethods).where(and(eq(paymentMethods.shopId, shopId), inArray(paymentMethods.id, [...new Set(payments.map((p) => p.methodId))])));
    const unit = (await this.settings.all(shopId)).find((s) => s.key === 'payment.cash_rounding_unit')!.value as number;
    const attach: string[] = [];

    const rows = [];
    for (const [i, p] of payments.entries()) {
      const method = methods.find((m) => m.id === p.methodId);
      const where = { payment: i + 1, method: method?.name ?? p.methodId };
      if (!method || method.deletedAt || !method.enabled) wrong('PAYMENT_METHOD_INVALID', { code: 'payment_method_invalid', detail: where });
      const type = method?.type ?? 'unknown';

      if (type === 'cash') {
        // The drawer receives tendered - change. That must be the amount, cash-rounded.
        const rounding = cashRounding(p.amount, unit);
        if (p.tendered === undefined || p.change === undefined || p.rounding !== rounding || p.tendered - p.change !== p.amount + rounding) {
          wrong('SALE_PAYMENT_MISMATCH', { code: 'payment_mismatch', detail: { ...where, amount: p.amount, rounding, roundingUnit: unit } });
        }
      } else {
        if (p.rounding !== 0 || p.tendered !== undefined || p.change !== undefined) wrong('SALE_PAYMENT_MISMATCH', { code: 'payment_mismatch', detail: { ...where, reason: 'only cash is rounded, tendered and given change' } });
        if (type === 'record' && method!.requiresReference && !p.reference) wrong('PAYMENT_DETAILS_MISSING', { code: 'payment_details_missing', detail: { ...where, missing: 'reference' } });
        if (type === 'card_manual' && (!p.approvalCode || !p.last4)) wrong('PAYMENT_DETAILS_MISSING', { code: 'payment_details_missing', detail: { ...where, missing: 'approvalCode, last4' } });
        if (method && PROVIDER_TYPES.includes(method.type)) {
          // The provider collected this money, so the backend must have seen it happen. That cannot be offline.
          if (sale.offline) wrong('PAYMENT_NEEDS_CONNECTION', { code: 'payment_needs_connection', detail: where });
          else if (!p.providerPaymentId) throw new AppError('PAYMENT_NOT_PAID', where);
          else {
            await this.provider.usableFor(shopId, p.providerPaymentId, { id: sale.id, methodId: method.id, amount: p.amount });
            attach.push(p.providerPaymentId);
          }
        }
      }

      // The fee is fixed now, from the rate of this moment: a later change of the rate does not reach back.
      const feeRate = method?.feeRate ?? 0;
      const fee = expectedFee(p.amount, feeRate);
      rows.push({
        methodId: method?.id ?? null, method: type, methodName: method?.name ?? '(unknown method)',
        amount: p.amount, tendered: p.tendered ?? null, change: p.change ?? null, rounding: p.rounding,
        reference: p.reference ?? null, approvalCode: p.approvalCode ?? null, last4: p.last4 ?? null, providerPaymentId: p.providerPaymentId ?? null,
        feeRate, expectedFee: fee, net: p.amount - fee,
      });
    }
    return { rows, attach };
  }
}
```

What to notice:

- **Cash:** the drawer receives `tendered − change`, and that must equal `amount + rounding`, where `rounding` is what `cashRounding` says for the shop's unit. The backend does not accept the terminal's rounding; it computes its own and compares.
- **Mixed payments** need no special code. The amounts must add up to the total (that check stayed in `SaleService`); each payment is then judged alone. Only the cash part is rounded.
- **A provider payment in an offline sale** is flagged `payment_needs_connection`. It cannot have happened: the backend would have seen it.
- **An unknown method offline** is still stored, as type `unknown` with the name `(unknown method)`. That is why `sale_payments.method_id` has no foreign key.

**Changed around it**

| File | What changed |
| --- | --- |
| `sales/sale/dto/sale.dto.ts` | `payment` is no longer `z.literal('cash')`: it has `methodId` and the optional fields of every type |
| `sales/sale/sale.service.ts` | Step 7 calls `salePayments.prepare(...)`; the transaction stores its rows and calls `providerPayments.attach` |
| `sales/shift/shift.service.ts` | `byMethod` now gives gross, fee and net per method; the fee is the actual one once known. Cash expected in the drawer is `amount + rounding` of the cash payments |

The changed part of the shift summary:

```ts
    // Per method: what was taken (gross), the provider's fee (the actual one once known, the
    // expected one until then) and what reaches the bank (net). PAY-10.
    const byMethod = await this.db
      .select({
        methodId: salePayments.methodId, method: salePayments.method, name: salePayments.methodName, payments: count(),
        gross: n(salePayments.amount), fee: n(sql`coalesce(${salePayments.actualFee}, ${salePayments.expectedFee})`), net: n(salePayments.net),
        rounding: n(salePayments.rounding),
      })
      .from(salePayments)
      .where(eq(salePayments.shiftId, id))
      .groupBy(salePayments.methodId, salePayments.method, salePayments.methodName)
      .orderBy(salePayments.method, salePayments.methodName);
    const movements = await this.db.select().from(shiftCashMovements).where(eq(shiftCashMovements.shiftId, id)).orderBy(shiftCashMovements.at);

    // What the cash sales put in the drawer: their amounts, as cash rounding changed them.
    const cash = byMethod.filter((m) => m.method === 'cash');
    const cashSales = cash.reduce((a, m) => a + m.gross + m.rounding, 0);
```

---

## 6.8 Reconciliation

**Why.** A recorded payment is the cashier's word. "bKash, ৳250, reference TXN8841" is true only if bKash says so too. Once a day somebody compares (PAY-08): our payments of one method against the provider's list. The list comes through the adapter when the provider has an interface for it, and otherwise as a statement file the manager uploads.

Two things happen to a payment that matches: the provider's **actual fee replaces the expected one**, and it is marked settled. Everything that does not match is listed; nothing is corrected silently.

**The file to understand:** `src/v1/payments/reconciliation/reconciliation.service.ts`.

```ts
import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gte, isNull, lt } from 'drizzle-orm';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { AuditService } from '../../platform/audit/audit.service.js';
import { salePayments, sales } from '../../sales/sale/schemas/sale.schema.js';
import { paymentMethods } from '../method/schemas/payment-method.schema.js';
import { PAYMENT_PROVIDER, type PaymentProvider, type SettlementRecord } from '../provider/payment-provider.js';
import { providerPayments } from '../provider/schemas/provider-payment.schema.js';
import { type ReconciliationDifference, reconciliations } from './schemas/reconciliation.schema.js';
import { parseStatement } from './statement.js';

const key = (reference: string) => reference.trim().toUpperCase();

@Injectable()
export class ReconciliationService {
  constructor(
    @InjectDb() private readonly db: Db,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider | null,
    private readonly audit: AuditService,
  ) {}

  // Compare one method's payments of one day with the provider's records (PAY-08).
  //   csv given     the provider's statement, uploaded in the back office
  //   csv absent    the records are fetched from the provider through the adapter
  // Matching is by reference: what the cashier typed (record), the approval code (card),
  // or the provider's own id (dynamic QR, integrated card).
  async run(ctx: RequestContext, dto: { methodId: string; day: string; csv?: string }) {
    const shopId = ctx.shopId!;
    const [method] = await this.db.select().from(paymentMethods).where(and(eq(paymentMethods.id, dto.methodId), eq(paymentMethods.shopId, shopId)));
    if (!method) throw new AppError('NOT_FOUND');
    if (method.type === 'cash') throw new AppError('VALIDATION', [{ path: 'methodId', message: 'cash is counted at shift close, not reconciled' }]);

    // The day is a calendar day in Dhaka.
    const from = new Date(`${dto.day}T00:00:00+06:00`);
    const to = new Date(from.getTime() + 86_400_000);

    // Our side
    const ours = await this.db
      .select({ payment: salePayments, invoiceNo: sales.invoiceNo, providerRef: providerPayments.providerRef })
      .from(salePayments)
      .innerJoin(sales, eq(sales.id, salePayments.saleId))
      .leftJoin(providerPayments, eq(providerPayments.id, salePayments.providerPaymentId))
      .where(and(eq(salePayments.shopId, shopId), eq(salePayments.methodId, method.id), gte(sales.soldAt, from), lt(sales.soldAt, to)))
      .orderBy(sales.soldAt, sales.serial, salePayments.id); // differences come out in the order of the day
    const referenceOf = (o: (typeof ours)[number]) => o.providerRef ?? o.payment.reference ?? o.payment.approvalCode ?? '';
    const unattached = await this.db.select().from(providerPayments).where(and(
      eq(providerPayments.shopId, shopId), eq(providerPayments.methodId, method.id), eq(providerPayments.status, 'paid'),
      isNull(providerPayments.attachedAt), gte(providerPayments.paidAt, from), lt(providerPayments.paidAt, to),
    ));

    // Their side
    let records: SettlementRecord[];
    if (dto.csv !== undefined) records = parseStatement(dto.csv);
    else {
      if (!this.provider) throw new AppError('PAYMENT_PROVIDER_UNAVAILABLE');
      const all = await this.provider.settlementRecords(dto.day).catch(() => { throw new AppError('PAYMENT_PROVIDER_UNAVAILABLE'); });
      // The provider's list covers everything it collected; keep what belongs to this shop and method.
      const mine = new Set([...ours.map(referenceOf), ...unattached.map((u) => u.providerRef)].map(key));
      records = all.filter((r) => mine.has(key(r.reference)));
    }

    // Match. A reference that appears twice on one side cannot be matched safely: it is listed instead.
    const differences: ReconciliationDifference[] = [];
    const group = <T>(items: T[], ref: (t: T) => string) => {
      const map = new Map<string, T[]>();
      for (const item of items) map.set(key(ref(item)), [...(map.get(key(ref(item))) ?? []), item]);
      return map;
    };
    const posByRef = group(ours, referenceOf);
    const providerByRef = group(records, (r) => r.reference);
    const settle: { id: string; fee: number; net: number }[] = [];

    for (const [ref, list] of posByRef) {
      const theirs = providerByRef.get(ref) ?? [];
      const o = list[0]!;
      if (list.length > 1 || theirs.length > 1) {
        differences.push({ type: 'duplicate', reference: ref, invoiceNo: list.map((l) => l.invoiceNo).join(', '), pos: list.length, provider: theirs.length });
      } else if (!theirs.length) {
        differences.push({ type: 'not_at_provider', reference: ref, invoiceNo: o.invoiceNo, pos: o.payment.amount });
      } else if (theirs[0]!.amount !== o.payment.amount) {
        differences.push({ type: 'amount_differs', reference: ref, invoiceNo: o.invoiceNo, pos: o.payment.amount, provider: theirs[0]!.amount });
      } else {
        // Matched. The provider's fee replaces the expected one; a difference is listed, not hidden.
        const fee = theirs[0]!.fee;
        settle.push({ id: o.payment.id, fee, net: o.payment.amount - fee });
        if (fee !== o.payment.expectedFee) differences.push({ type: 'fee_differs', reference: ref, invoiceNo: o.invoiceNo, pos: o.payment.expectedFee, provider: fee });
      }
    }
    for (const [ref, theirs] of providerByRef) {
      if (posByRef.has(ref)) continue;
      const paidNoSale = unattached.find((u) => key(u.providerRef) === ref);
      if (paidNoSale) continue; // listed below, with its better name
      differences.push(theirs.length > 1 ? { type: 'duplicate', reference: ref, pos: 0, provider: theirs.length } : { type: 'not_at_pos', reference: ref, provider: theirs[0]!.amount });
    }
    for (const u of unattached) differences.push({ type: 'paid_without_sale', reference: u.providerRef, provider: u.amount });

    const sum = <T>(items: T[], pick: (t: T) => number) => items.reduce((a, t) => a + pick(t), 0);
    return this.db.transaction(async (tx) => {
      // Doing a day again starts it clean: yesterday's upload of the same day is undone first.
      const [old] = await tx.delete(reconciliations).where(and(eq(reconciliations.shopId, shopId), eq(reconciliations.methodId, method.id), eq(reconciliations.day, dto.day))).returning({ id: reconciliations.id });
      if (old) {
        const before = await tx.select({ id: salePayments.id, amount: salePayments.amount, expectedFee: salePayments.expectedFee }).from(salePayments).where(eq(salePayments.reconciliationId, old.id));
        for (const p of before) await tx.update(salePayments).set({ actualFee: null, settledAt: null, reconciliationId: null, net: p.amount - p.expectedFee }).where(eq(salePayments.id, p.id));
      }
      const [reconciliation] = await tx.insert(reconciliations).values({
        shopId, methodId: method.id, day: dto.day, source: dto.csv !== undefined ? 'file' : 'provider', createdBy: ctx.employeeId ?? null,
        posPayments: ours.length, providerRecords: records.length, matched: settle.length,
        posGross: sum(ours, (o) => o.payment.amount), providerGross: sum(records, (r) => r.amount),
        expectedFee: sum(ours, (o) => o.payment.expectedFee), actualFee: sum(records, (r) => r.fee), differences,
      }).returning();
      for (const s of settle) await tx.update(salePayments).set({ actualFee: s.fee, net: s.net, settledAt: new Date(), reconciliationId: reconciliation!.id }).where(eq(salePayments.id, s.id));
      await this.audit.record(ctx, { action: 'reconciliation.run', entity: 'reconciliation', entityId: reconciliation!.id, after: { method: method.name, day: dto.day, matched: settle.length, differences: differences.length } }, tx);
      return { ...reconciliation!, methodName: method.name };
    });
  }

  list(shopId: string, q: { day?: string; methodId?: string }) {
    return this.db
      .select()
      .from(reconciliations)
      .where(and(eq(reconciliations.shopId, shopId), q.day ? eq(reconciliations.day, q.day) : undefined, q.methodId ? eq(reconciliations.methodId, q.methodId) : undefined))
      .orderBy(desc(reconciliations.day), reconciliations.methodId)
      .limit(200);
  }
}
```

What to notice:

- **Matching is by reference**, compared without regard to capital letters and spaces at the ends. A reference that appears twice on either side is not guessed at: it is listed as `duplicate` and left unsettled.
- **The day is a day in Dhaka**, like the fiscal year in chapter 5.
- **`paid_without_sale`**: the customer paid a code and no sale was ever stored (the terminal died, the cashier gave up). The shop holds money it has no invoice for. Only this comparison can find that.
- **Doing a day again** undoes the earlier run first, so a corrected statement can simply be uploaded.

**Written around it**

| File | Worth noticing |
| --- | --- |
| `payments/reconciliation/statement.ts` | Reads the CSV. `poisha()` reads "450.00" as text and never as a floating-point number: `0.07 * 100` is `7.000000000000001`. A cell in quotes may hold a comma: `"1,200.50"` |
| `payments/reconciliation/statement.spec.ts` | Three unit tests, among them the two cases above |

---

## 6.9 The routes

**The file to understand:** `src/v1/payments/payments.controller.ts`.

```ts
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { AppError } from '../../common/app-error.js';
import { Ctx, Idempotent, type RequestContext, RequirePermission } from '../../common/request-context.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { PaymentMethodService } from './method/payment-method.service.js';
import { METHOD_TYPES } from './method/schemas/payment-method.schema.js';
import { PAYMENT_PROVIDER, type PaymentProvider } from './provider/payment-provider.js';
import { ProviderPaymentService } from './provider/provider-payment.service.js';
import { TestProvider } from './provider/test-provider.js';
import { ReconciliationService } from './reconciliation/reconciliation.service.js';

const rate = z.number().int().min(0).max(10_000);
const methodFields = {
  name: z.string().trim().min(1).max(60),
  nameBn: z.string().trim().max(60).nullish(),
  enabled: z.boolean(),
  sortOrder: z.number().int().min(1).max(999),
  feeRate: rate, // no default on purpose (PAY-10): it must be entered, and 0 is allowed
  feeReturnedOnRefund: z.boolean(),
  requiresReference: z.boolean(),
};
const createMethodDto = z.object({
  ...methodFields,
  type: z.enum(METHOD_TYPES).exclude(['cash']), // a shop has exactly one cash method, made with the shop
  enabled: z.boolean().default(true),
  sortOrder: methodFields.sortOrder.optional(),
  feeReturnedOnRefund: z.boolean().default(false),
  requiresReference: z.boolean().default(false),
});
const updateMethodDto = z.object(methodFields).partial().extend({ version: z.number().int().min(1) });

const createPaymentDto = z.object({ methodId: z.uuid(), saleId: z.uuid(), amount: z.number().int().min(1).max(9_999_999_999), employeeId: z.uuid() });
const day = z.iso.date(); // YYYY-MM-DD
const reconcileDto = z.object({ methodId: z.uuid(), day, csv: z.string().max(5_000_000).optional() });
const listReconciliationsDto = z.object({ day: day.optional(), methodId: z.uuid().optional() });
const testControlDto = z.object({ down: z.boolean().optional(), feeRate: rate.optional() });

const shop = (ctx: RequestContext) => {
  if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
  return ctx.shopId;
};
const Id = () => Param('id', ParseUUIDPipe);

@Controller()
export class PaymentsController {
  constructor(
    private readonly methods: PaymentMethodService,
    private readonly payments: ProviderPaymentService,
    private readonly reconciliation: ReconciliationService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider | null,
  ) {}

  // ----- methods -----
  @Get('payment-methods')
  listMethods(@Ctx() ctx: RequestContext) {
    return this.methods.list(shop(ctx));
  }
  @Post('payment-methods') @Idempotent() @RequirePermission('PAYMENTS_EDIT')
  createMethod(@Ctx() ctx: RequestContext, @Body(new ZodPipe(createMethodDto)) dto: z.infer<typeof createMethodDto>) {
    return this.methods.create(ctx, dto);
  }
  @Patch('payment-methods/:id') @RequirePermission('PAYMENTS_EDIT')
  updateMethod(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(updateMethodDto)) dto: z.infer<typeof updateMethodDto>) {
    return this.methods.update(ctx, id, dto);
  }
  @Delete('payment-methods/:id') @RequirePermission('PAYMENTS_EDIT')
  removeMethod(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.methods.remove(ctx, id);
  }

  // ----- payments collected by the provider -----
  @Put('payments/:id')
  createPayment(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(createPaymentDto)) dto: z.infer<typeof createPaymentDto>) {
    return this.payments.create(ctx, id, dto);
  }
  @Get('payments/:id')
  getPayment(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.payments.get(shop(ctx), id);
  }
  @Post('payments/:id/cancel') @HttpCode(200)
  cancelPayment(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.payments.cancel(shop(ctx), id);
  }

  // ----- reconciliation -----
  @Post('reconciliations') @HttpCode(200) @RequirePermission('RECONCILE')
  reconcile(@Ctx() ctx: RequestContext, @Body(new ZodPipe(reconcileDto)) dto: z.infer<typeof reconcileDto>) {
    return this.reconciliation.run(ctx, dto);
  }
  @Get('reconciliations') @RequirePermission('RECONCILE')
  listReconciliations(@Ctx() ctx: RequestContext, @Query(new ZodPipe(listReconciliationsDto)) q: z.infer<typeof listReconciliationsDto>) {
    return this.reconciliation.list(shop(ctx), q);
  }

  // ----- the test provider's buttons. They answer 404 when another provider is configured. -----
  private test(): TestProvider {
    if (!(this.provider instanceof TestProvider)) throw new AppError('NOT_FOUND');
    return this.provider;
  }
  // The customer scans the code and pays. A real provider would now send us its notification.
  @Post('payments/:id/test-pay') @HttpCode(200)
  async testPay(@Ctx() ctx: RequestContext, @Id() id: string) {
    const test = this.test();
    const payment = await this.payments.get(shop(ctx), id);
    test.pay(payment.providerRef);
    return this.payments.notified(payment.providerRef);
  }
  @Post('payments/test-provider') @HttpCode(200)
  testControl(@Ctx() ctx: RequestContext, @Body(new ZodPipe(testControlDto)) dto: z.infer<typeof testControlDto>) {
    shop(ctx);
    const test = this.test();
    if (dto.down !== undefined) test.down = dto.down;
    if (dto.feeRate !== undefined) test.feeRate = dto.feeRate;
    return { down: test.down, feeRate: test.feeRate };
  }
}
```

What to notice: the last two routes are the test provider's buttons. `test()` answers `NOT_FOUND` unless the configured provider *is* the test provider, so they do not exist where a real one runs.

**Written around it:** `v1.module.ts`. The line that decides which provider the backend talks to:

```ts
    // The one place that decides which provider the backend talks to. A real provider is one more line here.
    { provide: PAYMENT_PROVIDER, useFactory: () => (env.PAYMENT_PROVIDER === 'test' ? new TestProvider() : null) },
```

---

## 6.10 The demo and the tests

`scripts/sell-demo.ts` now rounds its cash payments and ends with a mixed payment. With the backend running:

```bash
pnpm sell:demo
# ...
# 6. Three bars: 100.00 by card, the rest in cash
#    stored  DH01-T1-2627-000010  total 210.00  VAT 27.39  not flagged
#    Demo card    100.00  fee 1.80  net 98.20
#    Cash         110.00  fee 0.00  net 110.00
#
# Shift so far: 10 sales, 945.00 sold, 1345.00 expected in the drawer
#    Demo card   1 payments  gross 100.00  fee 1.80  net 98.20
#    Cash       10 payments  gross 845.00  fee 0.00  net 845.00
```

Your invoice numbers and totals depend on how often you ran the demo before.

**The file to understand:** `test/payments.e2e-spec.ts`.

**What the 20 tests cover**

| Group | Tests |
| --- | --- |
| Setup | A new shop can take cash and nothing else; the terminal gets the method through the feed |
| Payment methods | Added with a fee and no default; cash can be renamed and moved, nothing else |
| Cash rounding | Rounds what is handed over, never the sale; the exact amount or another rounding is refused; follows the setting (5 taka, none) |
| Payments the cashier records | Reference and approval details; several methods on one sale; a method that is off, deleted or another shop's; the fee rate of the moment; gross, fee, net in the shift; offline they are stored, and what is flagged |
| Collected by the provider | Code, repeat, not paid yet, paid with a push, sale stored; only its own sale, once, for its amount; cancel asks first; needs provider and connection |
| Reconciliation | A statement with every kind of difference; done again it replaces; through the adapter with a fee that differs and a payment without a sale; what cannot be reconciled |

**Check for the whole chapter**

```bash
pnpm --filter @positive/pricing test                          # 73 tests
cd apps/backend
pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e     # 13 unit tests, 123 end-to-end tests
```

---

## Mistakes found while building

| What went wrong | How it showed | Fix |
| --- | --- | --- |
| The statement reader split lines at every comma | Its unit test: `"1,200.5"` in quotes became two cells | A small cell reader that respects quotes |
| The order of differences depended on the order the database returned rows | The reconciliation test's expectations were in another order | The day's payments are read in the order of the day |
| An offline payment flagged for its missing reference showed up in reconciliation with an empty reference | The test's counts were one higher than written | Correct as it is: the payment exists and the provider does not know it. The test now expects it |

## Routes added in this chapter

| Route | Notes |
| --- | --- |
| `GET /v1/payment-methods` | Everyone in the shop |
| `POST /v1/payment-methods`, `PATCH /:id`, `DELETE /:id` | `PAYMENTS_EDIT`. `feeRate` is required; cash cannot be switched off or deleted |
| `PUT /v1/payments/:id` | Ask the provider to collect: `{ methodId, saleId, amount, employeeId }`. Terminal, online, `SELL` |
| `GET /v1/payments/:id` | Its status, checked with the provider while pending |
| `POST /v1/payments/:id/cancel` | `PAYMENT_ALREADY_PAID` if the customer paid meanwhile |
| `POST /v1/reconciliations` | `RECONCILE`. `{ methodId, day, csv? }`; without `csv` the records come from the provider |
| `GET /v1/reconciliations?day=&methodId=` | `RECONCILE` |
| `POST /v1/payments/:id/test-pay`, `POST /v1/payments/test-provider` | Only with `PAYMENT_PROVIDER=test`: the customer pays; switch the provider off, change its fee |
| `PUT /v1/sales/:id` | A payment is now `{ methodId, amount, tendered?, change?, rounding?, reference?, approvalCode?, last4?, providerPaymentId? }` |
| `GET /v1/shifts/:id` | `byMethod` has gross, fee, net and rounding per method |
| `GET /v1/catalogue/changes` | Now also returns `paymentMethods` |

## Versions pinned in this chapter

No new packages.

## Alternatives rejected

| Instead of | I considered | Why not |
| --- | --- | --- |
| Rounding recorded on the cash payment | Rounding the sale's total | The invoice and the VAT must be exact. And with a mixed payment only the cash part is rounded, which a rounded total cannot express |
| The rounding function in the shared package | Each side rounding in its own code | A one-poisha disagreement would refuse or flag every rounded sale |
| Methods as rows per shop, typed | A fixed list of methods in code | Shops name their own (a bank, a wallet), with their own fee from their own contract |
| No default fee rate | A default of 1% | The rule changed twice in 2026. A wrong default silently produces wrong net amounts; a required field cannot |
| The fee copied onto each payment | Reading the method's rate when reporting | A changed rate would rewrite the past |
| Methods in the catalogue feed | A separate sync for them | The feed already delivers changes and deletions to offline terminals, in order |
| One interface with five operations | Calling a provider's SDK where needed | The requirements name the five operations. A second provider would otherwise mean changes all over the selling code |
| A test provider with its own memory | Faking provider answers from our own tables | Code written against that could read state a real provider never shares |
| Customer pays first, then the sale is stored | Storing the sale as "awaiting payment" | Chapter 5's rule holds: a stored sale is a finished, numbered invoice. A pending QR code is not a sale yet |
| Asking the provider before cancelling | Cancelling locally | The customer may have paid a second ago; PAY-03 exists for this |
| A payment tied to one sale id | Any paid payment settling any sale | A paid ৳500 code could be reused for another ৳500 sale |
| Listing differences | Correcting our records to match the statement | Each difference is a question for a person: a typo, a missing payment, or theft |
| CSV read by a few lines of our own | A CSV library | Three columns, one quoting rule. Excel files are converted in the browser, in the back-office chapter |

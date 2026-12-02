# Chapter 35: Customers and store credit (backend and back office)

Until now a sale knew a buyer only as a name and a BIN typed for one tax invoice. This chapter gives the shop customers: a name, a mobile number, a code for a card, what they bought, and the store credit the shop owes them. Store credit is the part with rules: it is given only by a credit note or by a manager's hand, it is spent as a payment of a sale, and the balance is the backend's, so it can never be spent twice and never without a connection.

Tag `ch35`. Two tables and two columns (migration `0012_customers_store_credit`), nine routes and four that take more, three pages, a report, and a payment method type.

This chapter is the backend and the back office. The till's half (attach a customer to a sale, pay with store credit, refund to store credit, the slip) is the next chapter, and needs a device. Nothing on a terminal changes here: the app only offers methods of the types it knows (`payment.ts`), so a store credit method that arrives in its feed is not shown.

**How to read this chapter.** No device; Docker and Google Chrome.

```bash
git diff --stat ch34 ch35
git show ch35:apps/backend/src/v1/customers/store-credit.service.ts
```

Paths in steps 35.2 to 35.5 are inside `apps/backend/`, in 35.6 and 35.7 inside `apps/web/`, unless they start with another top folder.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| Customers: list, search, add and edit, detail, purchase history, store credit balance (POS-150 to POS-154, WS-070); export | 35.2, 35.5, 35.6 |
| A customer on the sale (POS-056): the backend's half, `customerId` on a sale | 35.4 |
| Bangladesh mobile format (LOC-07) | 35.1 |
| The store credit ledger: a balance per customer with every issue and use, the document it came from and the employee; each entry records its shop; a manual adjustment with a reason and a manager's permission; total outstanding credit in reports (WS-081) | 35.2, 35.3, 35.5, 35.6 |
| Store credit only online, because the balance is held by the backend; issued only by a refund or an adjustment, never sold | 35.3, 35.4 |
| A refund to store credit instead of money, which needs a customer on the sale (POS-132, PAY-07): the backend's half | 35.4 |
| AC-27: refund to store credit, spend part on a new sale; the balance is right in the answer a receipt is printed from and in the ledger; refused while offline | 35.4, 35.7 |
| Customers a shop already had (opening data) | 35.5, 35.6 |

Not in this chapter, and why:

- **The till.** Attaching a customer, paying with credit, the store credit slip on 80 and 58 mm: next chapter, on a device.
- **One customer record for both shops.** A customer belongs to the shop that wrote them down (`customers.shop_id`). The owner's second shop arrives in a later chapter; then the lookup widens to the shops of one owner. No row has to change for that: an entry of the ledger already records its own shop.
- **Printing a customer card.** The code exists (`C0000123`) and a scan of it will find the customer; nothing prints a card.

| Step | What it does | The file to understand |
| --- | --- | --- |
| 35.1 | A phone number and a card code, written one way | `packages/documents/src/customer.ts` |
| 35.2 | Two tables, two columns, two permissions | `src/v1/customers/schemas/customer.schema.ts` |
| 35.3 | The one place store credit changes | `src/v1/customers/store-credit.service.ts` |
| 35.4 | A sale spends it, a credit note gives it | `src/v1/sales/sale/sale.service.ts`, `src/v1/payments/sale-payment.service.ts` |
| 35.5 | Customers, the ledger, the report | `src/v1/customers/customer.service.ts` |
| 35.6 | The pages | `src/app/(office)/customers/CustomerView.tsx` |
| 35.7 | Checked in a browser | `e2e/12-customers.spec.ts` |

---

## 35.1 A phone number and a card code, written one way

**Why.** A customer is found by phone, and people type one number five ways. If the till stores `+8801712…` and the back office `01712…`, the same person is two customers. So the form a number is stored in is decided once, in the package both sides import, as invoice numbers are. The same file says what a customer card's code looks like, so that a scan can later be told from a barcode.

```bash
pnpm --filter @positive/documents test
```

**The file** (`packages/documents/src/customer.ts`):

```ts
// What identifies a customer, written one way on both sides (chapter 35).

// LOC-07: a Bangladesh mobile number is stored as its eleven digits, 01712345678.
// People type it with the country code, with spaces, with a dash; all of those are the same number.
//   +880 1712-345678, 8801712345678, 01712 345 678  ->  01712345678
// Anything that is not a mobile number gives null.
export function normalisePhone(typed: string): string | null {
  let digits = typed.replace(/[\s\-().]/g, '');
  if (digits.startsWith('+')) digits = digits.slice(1);
  if (!/^\d+$/.test(digits)) return null;
  if (digits.startsWith('880')) digits = digits.slice(2);
  else if (digits.startsWith('1') && digits.length === 10) digits = `0${digits}`;
  return /^01[3-9]\d{8}$/.test(digits) ? digits : null;
}

// The code on a customer's card: C and seven digits, C0000123. A shop numbers its customers
// from 1. It cannot be taken for a product's barcode (those are digits only) or for an invoice
// number (those have dashes), so a scan can be tried as each in turn.
export const CUSTOMER_CODE_PATTERN = /^C(\d{7})$/;
export function formatCustomerCode(serial: number): string {
  return `C${String(serial).padStart(7, '0')}`;
}
export function isCustomerCode(scan: string): boolean {
  return CUSTOMER_CODE_PATTERN.test(scan);
}
```

**What to notice**

- `normalisePhone` gives the stored form or `null`. It never guesses: ten digits that start with 1 are a mobile number without its zero; anything else that does not fit is refused.
- The code starts with a letter. Product barcodes are digits only and document numbers have dashes, so the three cannot be mistaken for each other whatever order a scan is tried in.

**Written around it**

| File | What to notice |
| --- | --- |
| `packages/documents/test/customer.spec.ts` | Seven ways to type one number; eight things that are no mobile number; codes that are not codes |
| `packages/error-codes/src/index.ts` | Six new errors, `21xxxx`, each in English and Bangla: `CUSTOMER_PHONE_TAKEN`, `CUSTOMER_NOT_FOUND`, `CUSTOMER_HAS_CREDIT`, `STORE_CREDIT_INSUFFICIENT`, `STORE_CREDIT_NEEDS_CUSTOMER`, `STORE_CREDIT_METHOD_EXISTS` |

**Check**

```text
 ✓ test/customer.spec.ts > a mobile number is stored one way > however it was typed 1ms
 ✓ test/customer.spec.ts > a mobile number is stored one way > what is not a Bangladesh mobile number is refused 0ms
 ✓ test/customer.spec.ts > the code on a customer card > is C and seven digits 0ms
 ✓ test/customer.spec.ts > the code on a customer card > is not a barcode, an invoice number or a credit note number 0ms
 Test Files  1 passed (1)
      Tests  4 passed (4)
```

## 35.2 Two tables, two columns, two permissions

**Why.** A customer needs a row; store credit needs a ledger that is never edited; a sale needs to say whom it was made to; and a shop needs a counter for card codes.

```bash
cd apps/backend
pnpm db:generate --name customers_store_credit
# then, by hand, at the end of the generated file: the permissions for roles that exist
pnpm db:migrate
```

**The tables** (`src/v1/customers/schemas/customer.schema.ts`):

```ts
import { bigint, index, pgTable, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { baseColumns } from '../../../db/columns.js';
import { shops } from '../../organization/shop/schemas/shop.schema.js';

// A customer the shop knows by name and phone (POS-150, WS-070).
//
// phone          eleven digits, 01712345678 (normalisePhone). One customer per phone.
// code           what a customer card carries: C0000123, numbered by the shop.
// creditBalance  the store credit this customer holds, in poisha. It is never written alone:
//                every change is one UPDATE here and one row in store_credit_entries, in the
//                same transaction (StoreCreditService.change). So the balance is always the
//                sum of the entries, and reading it costs nothing.
// shopId         the shop that wrote the customer down. Chapter 37 lets a second shop of the
//                same owner use the record; until then a customer belongs to one shop.
export const customers = pgTable(
  'customers',
  {
    ...baseColumns,
    shopId: uuid().notNull().references(() => shops.id),
    code: varchar({ length: 12 }).notNull(),
    name: varchar({ length: 120 }).notNull(),
    phone: varchar({ length: 11 }).notNull(),
    note: varchar({ length: 300 }),
    creditBalance: bigint({ mode: 'number' }).notNull().default(0),
    deletedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    uniqueIndex('customers_shop_phone').on(t.shopId, t.phone).where(sql`${t.deletedAt} is null`),
    uniqueIndex('customers_shop_code').on(t.shopId, t.code),
    index('customers_shop_name').on(t.shopId, sql`lower(${t.name})`),
  ],
);

// The store credit ledger (WS-081): every issue and every use, never changed afterwards.
//   refund      credit given instead of money, by a credit note        amount > 0, refundId
//   sale        credit spent as a payment of a sale                    amount < 0, saleId
//   adjustment  a manager put it right by hand, with a reason          either sign, reason
// Credit is never sold: there is no entry type for buying it.
export const STORE_CREDIT_TYPES = ['refund', 'sale', 'adjustment'] as const;
export const storeCreditEntries = pgTable(
  'store_credit_entries',
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: uuid().notNull().references(() => shops.id), // the shop where it happened
    customerId: uuid().notNull().references(() => customers.id),
    type: varchar({ length: 12 }).$type<(typeof STORE_CREDIT_TYPES)[number]>().notNull(),
    amount: bigint({ mode: 'number' }).notNull(), // + issued, - used
    balanceAfter: bigint({ mode: 'number' }).notNull(), // what the UPDATE on the customer gave back
    saleId: uuid(),
    refundId: uuid(),
    employeeId: uuid(), // who was at the till; for an adjustment in the back office, who was signed in there
    accountId: uuid(), // an adjustment by an owner, who is no employee
    reason: varchar({ length: 200 }),
    at: timestamp({ withTimezone: true }).notNull(), // when it happened (the terminal's clock for a sale or refund)
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('store_credit_customer').on(t.customerId, t.createdAt),
    index('store_credit_shop_at').on(t.shopId, t.at),
    // A sale or a refund moves a customer's credit once. A repeat of the document cannot do it again.
    uniqueIndex('store_credit_sale').on(t.saleId).where(sql`${t.saleId} is not null`),
    uniqueIndex('store_credit_refund').on(t.refundId).where(sql`${t.refundId} is not null`),
  ],
);

export type Customer = typeof customers.$inferSelect;
export type StoreCreditEntry = typeof storeCreditEntries.$inferSelect;
```

**What to notice**

- **`creditBalance` is on the customer, and the ledger beside it.** The balance could be added up from the entries each time. It is stored because spending must be decided by ONE statement (35.3), and a statement can only test a value that is in a row. The rule that keeps the two the same is that neither is ever written without the other.
- **`balanceAfter` on every entry** is what that statement gave back. A slip prints it; an auditor reads down the column.
- **Two unique indexes on the ledger**, on `saleId` and on `refundId`: one document moves a customer's credit once. If a sale were ever stored twice, the second would fail here instead of taking the credit again.
- **An entry has no `version` and no `updatedAt`.** Nothing edits it.
- `phone` is unique per shop among customers who are not deleted, so a number is free again when its customer is taken off the list.

**Written around it**

| File | What to notice |
| --- | --- |
| `src/v1/sales/sale/schemas/sale.schema.ts` | `customerId` on a sale, beside `buyerName` and not instead of it: the buyer is what a tax invoice must say, the customer is whom the shop knows. An index on `(customerId, soldAt)` only for sales that have one |
| `src/v1/organization/shop/schemas/shop.schema.ts` | `customerSeq`, beside `barcodeSeq` |
| `src/v1/payments/method/schemas/payment-method.schema.ts` | A sixth method type, `store_credit`, and a unique index: one such method per shop, or none |
| `src/v1/identity/permission/permissions.ts` | `CUSTOMERS_EDIT` on all three clients, `STORE_CREDIT_ADJUST` in the back office only. The default cashier gets `POS_CUSTOMERS_EDIT` and `HANDHELD_CUSTOMERS_EDIT` |
| `drizzle/0012_customers_store_credit.sql` | Generated; then, marked "Written by hand", two UPDATEs that give the shop manager and the cashier of every shop that exists the new permissions. Nothing else needs data: no customer exists yet, and a shop adds its store credit method itself |
| `src/db/schema.ts` | One more line; customers come before sales, which point at them |

**Check.** The migration on the development database, which has two shops with their roles. The number is how many permissions a role holds; before:

```text
 cashier      |                  5
 floor_staff  |                  3
 shop_manager |                 32
 stock_keeper |                  2
```

```bash
pnpm db:migrate
docker exec positive-sunmi-postgres-1 psql -U positive -d positive_dev -tc "select key, jsonb_array_length(permissions), permissions ? 'POS_CUSTOMERS_EDIT' as pos_cust, permissions ? 'WEB_STORE_CREDIT_ADJUST' as web_adj from roles order by key" -c '\dt customers' -c '\dt store_credit_entries'
```

```text
 cashier      |                  7 | t        | f
 floor_staff  |                  3 | f        | f
 shop_manager |                 36 | t        | t
 stock_keeper |                  2 | f        | f

 public | customers | table | positive

 public | store_credit_entries | table | positive
```

Run a second time, `pnpm db:migrate` changes nothing.

## 35.3 The one place store credit changes

**Why.** Two tills can spend the same 10.00 at the same moment. If each read the balance, saw 10.00 and wrote 0.00, the customer would have bought 20.00 of goods with 10.00. The design rules of this project say how such a thing is prevented: never read and then write; change it in one statement.

**The file** (`src/v1/customers/store-credit.service.ts`):

```ts
import { Injectable } from '@nestjs/common';
import { and, eq, gte, isNull, sql } from 'drizzle-orm';
import { AppError } from '../../common/app-error.js';
import type { Tx } from '../catalogue/catalogue-writer.js';
import { customers, storeCreditEntries, type StoreCreditEntry } from './schemas/customer.schema.js';

export interface CreditChange {
  shopId: string;
  customerId: string;
  type: StoreCreditEntry['type'];
  amount: number; // + issued, - used
  at: Date;
  saleId?: string;
  refundId?: string;
  employeeId?: string | null;
  accountId?: string | null;
  reason?: string | null;
  // A sale that was already paid offline is stored as sold: its credit is taken even if the
  // balance does not cover it, and the sale is flagged. Everything else stops at zero.
  mayGoBelowZero?: boolean;
}

// The one place a customer's store credit changes.
//
// It runs inside the transaction of the document that causes it (a sale, a credit note) and
// does two things: ONE statement that changes the balance and says what it became, and one
// ledger row carrying that figure. The balance is never read and then written: two sales
// spending the same credit at the same moment both run "balance = balance - x where
// balance >= x", the second waits for the first, and then finds the balance as the first
// left it.
//
// The row that is locked is the CUSTOMER's, and only until the transaction ends. Sales that
// use no store credit never come here, so nothing a shop sells waits in line for this.
// It must be the LAST thing a transaction locks (after the sale's row and the stock rows).
@Injectable()
export class StoreCreditService {
  async change(tx: Tx, c: CreditChange): Promise<number> {
    const [after] = await tx
      .update(customers)
      .set({ creditBalance: sql`${customers.creditBalance} + ${c.amount}` })
      .where(and(
        eq(customers.id, c.customerId), eq(customers.shopId, c.shopId),
        // Spending needs a customer who is still on the list and a balance that covers it.
        // Credit that is GIVEN (a credit note that arrives late) is never turned away.
        c.amount < 0 && !c.mayGoBelowZero ? and(isNull(customers.deletedAt), gte(customers.creditBalance, -c.amount)) : undefined,
      ))
      .returning({ balance: customers.creditBalance });
    if (!after) {
      const [customer] = await tx.select({ balance: customers.creditBalance }).from(customers).where(and(eq(customers.id, c.customerId), eq(customers.shopId, c.shopId), isNull(customers.deletedAt)));
      if (!customer) throw new AppError('CUSTOMER_NOT_FOUND');
      throw new AppError('STORE_CREDIT_INSUFFICIENT', { balance: customer.balance, wanted: -c.amount });
    }
    await tx.insert(storeCreditEntries).values({
      shopId: c.shopId, customerId: c.customerId, type: c.type, amount: c.amount, balanceAfter: after.balance, at: c.at,
      saleId: c.saleId ?? null, refundId: c.refundId ?? null, employeeId: c.employeeId ?? null, accountId: c.accountId ?? null, reason: c.reason ?? null,
    });
    return after.balance;
  }
}
```

**What to notice**

- **`balance = balance + amount where balance >= -amount`.** The database runs the test and the change as one step. Of two sales that arrive together the second waits at this row until the first has committed, and then tests the balance the first left. No code above this line has to be careful.
- **It takes a `tx`, never `this.db`.** It can only run inside the transaction of the sale or credit note that causes it: if that document is not stored, the credit did not move.
- **The lock is the customer's row.** A sale without store credit never comes here. "No lock that makes a whole shop's sales wait" still holds: the only sales that can wait for each other are two that spend the same customer's credit.
- **It is the last row a transaction takes**, after the sale's row (a refund) and the stock rows. Everyone takes rows in the same order, so no two transactions can wait for each other in a circle.
- **Giving is never turned away.** A credit note that arrives late for a customer since taken off the list still gives its credit: the shop still owes it. Spending needs a customer who is on the list.
- `mayGoBelowZero` is for one case only, in 35.4.

## 35.4 A sale spends it, a credit note gives it

**Why.** Store credit is not a document of its own. It is a way of paying a sale and a way of giving a refund, so it lives in the two places that already check payments, as one more method type.

**In the sale's payments** (`src/v1/payments/sale-payment.service.ts`, inside `prepare`):

```ts
        if (type === 'store_credit') {
          // Chapter 35. The credit is the customer's, so there must be one; and the balance is
          // the backend's, so this cannot be decided offline. Whether the balance covers it is
          // not asked here: it is settled by the one UPDATE inside the sale's transaction.
          if (!sale.customerId) wrong('STORE_CREDIT_NEEDS_CUSTOMER', { code: 'store_credit_no_customer', detail: where });
          else {
            if (sale.offline) wrong('PAYMENT_NEEDS_CONNECTION', { code: 'payment_needs_connection', detail: where });
            storeCredit += p.amount;
          }
        }
```

**In the sale's transaction** (`src/v1/sales/sale/sale.service.ts`, inside `store`):

```ts
        // Store credit (chapter 35): taken here, with the sale, or not at all. Online the one
        // statement in change() refuses when the balance does not cover it, and the whole sale
        // is undone. A sale that was already paid offline is stored as sold: the credit is taken
        // even below zero, and the manager is told. The customer's row is the last one locked.
        if (payments.storeCredit) {
          const balance = await this.storeCredit.change(tx, { shopId, customerId: customerId!, type: 'sale', amount: -payments.storeCredit, at: soldAt, saleId: id, employeeId, mayGoBelowZero: dto.offline });
          if (balance < 0) all.push({ code: 'store_credit_overdrawn', detail: { balance } });
        }
```

**What to notice**

- **`prepare` does not ask whether the balance is enough.** Asking there would be reading and then writing. It only adds up what the sale wants to spend; the UPDATE in the transaction decides, and when it refuses, the whole sale is undone: no stock moved, no number used.
- **`wrong()` again.** Online, store credit without a customer refuses the sale. Offline is where chapter 5's rule bites: a sale that arrives saying `offline: true` was paid hours ago. It is stored as sold, flagged `payment_needs_connection`, and the credit is taken even below zero (`store_credit_overdrawn`), because that is what happened. The till will not let a cashier do this (next chapter); the backend must still have an answer for a terminal that did.
- **It is always the credit of the customer on the sale.** A payment does not name whose credit it spends, so there is nothing to forge.

**Written around it**

| File | What to notice |
| --- | --- |
| `sale.service.ts`, before "4. The clock" | The customer must be one of this shop and on the list. Unknown: refused online (`CUSTOMER_NOT_FOUND`); offline the sale is stored without a customer and flagged `customer_unknown` |
| `sale.service.ts`, `view` | A sale that has a customer is answered with `customer` and, if it spent credit, `storeCredit: { used, balanceAfter }`: what the receipt prints. Two more queries, asked only when there is a customer |
| `sale.service.ts`, `list` and `dto/sale.dto.ts` | `GET /sales?customerId=`: what one customer bought |
| `src/v1/sales/refund/refund.service.ts`, `preparePayments` | A refund by a `store_credit` method needs a customer on the SALE (POS-132). Giving needs no balance, so an offline credit note may do it |
| `refund.service.ts`, in the transaction | After the stock: the credit is given, in the credit note's own transaction. `creditOf` adds `customer` and `storeCredit: { issued, balanceAfter }` to the answer |
| `src/v1/payments/method/payment-method.service.ts` | `plain()`: a store credit method has no fee, returns no fee and asks for no reference. A second one is `STORE_CREDIT_METHOD_EXISTS`, from the unique index |

**Check.** The part of the backend's test file that is AC-27 (`test/customers.e2e-spec.ts`); the whole file is in 35.5.

```text
✓ test/customers.e2e-spec.ts > AC-27: a refund to store credit, and part of it spent > one bar back as store credit: nothing leaves the drawer, the answer and the ledger say 40.00 66ms
✓ test/customers.e2e-spec.ts > AC-27: a refund to store credit, and part of it spent > store credit for a sale that has no customer: refused; already done offline, it is stored and nothing is issued 50ms
✓ test/customers.e2e-spec.ts > AC-27: a refund to store credit, and part of it spent > 30.00 of it spent on tea, the rest in cash: the sale says 10.00 is left, and so does the ledger 38ms
✓ test/customers.e2e-spec.ts > AC-27: a refund to store credit, and part of it spent > more than the customer has: refused, and nothing of the sale is stored 27ms
✓ test/customers.e2e-spec.ts > AC-27: a refund to store credit, and part of it spent > store credit without a customer on the sale: refused; and it is always the credit of the customer on the sale 27ms
✓ test/customers.e2e-spec.ts > AC-27: a refund to store credit, and part of it spent > offline it cannot be checked: a sale that arrives paid that way is stored as sold, flagged, and the credit is taken 32ms
✓ test/customers.e2e-spec.ts > the same credit cannot be spent twice > two sales at the same moment, each for all of it: one is stored, one is refused 33ms
✓ test/customers.e2e-spec.ts > the same credit cannot be spent twice > one sale sent twice takes its credit once 39ms
```

The two sales "at the same moment" are sent with `Promise.all`: one is stored, one gets `STORE_CREDIT_INSUFFICIENT`, the balance ends at zero.

## 35.5 Customers, the ledger, the report

**Why.** Everything a person does with a customer that is not selling: find, add, change, take off the list, read what they bought and what the shop owes them, put a balance right, bring in an old list.

**The routes** (`src/v1/customers/customers.controller.ts`):

```ts
import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import { AppError } from '../../common/app-error.js';
import { Ctx, Idempotent, type RequestContext, RequirePermission } from '../../common/request-context.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { type AdjustCreditDto, adjustCreditDto, type CustomerDto, customerDto, type ImportCustomersDto, importCustomersDto, type ListCustomersDto, listCustomersDto, pageDto, type UpdateCustomerDto, updateCustomerDto } from './customer.dto.js';
import { CustomerService } from './customer.service.js';

const shop = (ctx: RequestContext) => {
  if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
  return ctx.shopId;
};
const Id = () => Param('id', ParseUUIDPipe);

// Reading needs a shop only: whoever sells may look a customer up. Adding and changing one
// needs CUSTOMERS_EDIT, which a cashier has. Changing a balance by hand needs
// STORE_CREDIT_ADJUST, which exists in the back office only and which a cashier has not.
// What a customer bought is GET /sales?customerId=.
@Controller('customers')
export class CustomersController {
  constructor(private readonly customers: CustomerService) {}

  @Get()
  list(@Ctx() ctx: RequestContext, @Query(new ZodPipe(listCustomersDto)) q: ListCustomersDto) {
    return this.customers.list(shop(ctx), q);
  }
  @Post() @Idempotent() @RequirePermission('CUSTOMERS_EDIT')
  create(@Ctx() ctx: RequestContext, @Body(new ZodPipe(customerDto)) dto: CustomerDto) {
    return this.customers.create(ctx, dto);
  }
  @Post('import') @Idempotent() @RequirePermission('CUSTOMERS_EDIT')
  import(@Ctx() ctx: RequestContext, @Body(new ZodPipe(importCustomersDto)) dto: ImportCustomersDto) {
    return this.customers.import(ctx, dto);
  }
  @Get(':id')
  get(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.customers.get(shop(ctx), id);
  }
  @Patch(':id') @RequirePermission('CUSTOMERS_EDIT')
  update(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(updateCustomerDto)) dto: UpdateCustomerDto) {
    return this.customers.update(ctx, id, dto);
  }
  @Delete(':id') @RequirePermission('CUSTOMERS_EDIT')
  remove(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.customers.remove(ctx, id);
  }

  @Get(':id/credit')
  ledger(@Ctx() ctx: RequestContext, @Id() id: string, @Query(new ZodPipe(pageDto)) q: z.infer<typeof pageDto>) {
    return this.customers.ledger(shop(ctx), id, q);
  }
  @Post(':id/credit') @Idempotent() @RequirePermission('STORE_CREDIT_ADJUST')
  adjust(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(adjustCreditDto)) dto: AdjustCreditDto) {
    return this.customers.adjust(ctx, id, dto);
  }
}
```

**Written around it**

| File | What to notice |
| --- | --- |
| `src/v1/customers/customer.service.ts`, `matching` | One search box, three ways: a piece of the name, a piece of the phone (typed any way: it goes through `normalisePhone` first), or the card code |
| the same, `list` | Each row carries `purchases` and `spent`, added up from the sales when asked. See "Mistakes": the subquery names its outer table in full |
| the same, `create` and `codes` | The code comes from `shops.customer_seq + 1` in one statement, inside the creating transaction: two tills adding a customer at once get different codes. A phone that is taken answers with whose it is, so a page can lead there |
| the same, `update` | The version rule. `code` and `creditBalance` are not fields of an edit: zod drops them |
| the same, `remove` | One UPDATE with `where credit_balance = 0`: a customer who holds credit stays (`CUSTOMER_HAS_CREDIT`), and credit arriving at that moment cannot slip past |
| the same, `ledger` | Newest first; each entry with its invoice or credit note number, its shop, and who did it (an employee, or the account of an owner) |
| the same, `adjust` | `StoreCreditService.change` and the audit record in one transaction. Below zero is refused by the same statement that refuses a sale |
| the same, `import` | Rows are judged one by one: no name or no mobile number is reported by its row number, a known phone is skipped, the rest go in with codes in the order of the file. The shop's row is locked first, so the same file sent twice at once adds each customer once |
| `src/v1/customers/customer.dto.ts` | The phone is a zod `transform`: it arrives as typed and leaves as eleven digits, or the request is refused |
| `src/v1/reports/report.service.ts`, `storeCredit` | It only reads: what is owed NOW is the sum of the balances; what was given, spent and adjusted in the range is the ledger. `GET /reports/store-credit` |
| `src/v1/v1.module.ts` | One controller, two services |

**Check.** `pnpm test:e2e test/customers.e2e-spec.ts`:

```text
✓ test/customers.e2e-spec.ts > setup > a shop, a till, a manager, a cashier and someone from the floor 254ms
✓ test/customers.e2e-spec.ts > setup > store credit is a payment method the shop adds: one, without a fee, and it reaches the till 43ms
✓ test/customers.e2e-spec.ts > customers > a cashier adds a customer at the till: the phone is stored one way, the shop gives the code 15ms
✓ test/customers.e2e-spec.ts > customers > one customer per phone, however the number is typed; what is no mobile number is refused 31ms
✓ test/customers.e2e-spec.ts > customers > someone who may not add customers can still look one up 7ms
✓ test/customers.e2e-spec.ts > customers > found by a piece of the name, a piece of the phone, the phone typed any way, or the code on the card 29ms
✓ test/customers.e2e-spec.ts > customers > an edit carries the version it loaded; what it does not send stays 33ms
✓ test/customers.e2e-spec.ts > customers > the customers a shop already had come in from a file: bad rows are reported, known phones skipped 20ms
✓ test/customers.e2e-spec.ts > customers > a customer taken off the list is gone from it, and the phone is free again 26ms
✓ test/customers.e2e-spec.ts > a sale to a customer > names the customer, and is found again under them 66ms
✓ test/customers.e2e-spec.ts > a sale to a customer > a customer the backend does not know: refused while the cashier waits, stored without one when already sold 49ms
✓ test/customers.e2e-spec.ts > AC-27: a refund to store credit, and part of it spent > one bar back as store credit: nothing leaves the drawer, the answer and the ledger say 40.00 66ms
✓ test/customers.e2e-spec.ts > AC-27: a refund to store credit, and part of it spent > store credit for a sale that has no customer: refused; already done offline, it is stored and nothing is issued 50ms
✓ test/customers.e2e-spec.ts > AC-27: a refund to store credit, and part of it spent > 30.00 of it spent on tea, the rest in cash: the sale says 10.00 is left, and so does the ledger 38ms
✓ test/customers.e2e-spec.ts > AC-27: a refund to store credit, and part of it spent > more than the customer has: refused, and nothing of the sale is stored 27ms
✓ test/customers.e2e-spec.ts > AC-27: a refund to store credit, and part of it spent > store credit without a customer on the sale: refused; and it is always the credit of the customer on the sale 27ms
✓ test/customers.e2e-spec.ts > AC-27: a refund to store credit, and part of it spent > offline it cannot be checked: a sale that arrives paid that way is stored as sold, flagged, and the credit is taken 32ms
✓ test/customers.e2e-spec.ts > the balance by hand > with a reason, by someone who may: an entry in the ledger like any other 11ms
✓ test/customers.e2e-spec.ts > the balance by hand > not without a reason, not of nothing, not below zero, not at the till 30ms
✓ test/customers.e2e-spec.ts > the same credit cannot be spent twice > two sales at the same moment, each for all of it: one is stored, one is refused 33ms
✓ test/customers.e2e-spec.ts > the same credit cannot be spent twice > one sale sent twice takes its credit once 39ms
✓ test/customers.e2e-spec.ts > what the shop owes > a customer who holds credit stays on the list 13ms
✓ test/customers.e2e-spec.ts > what the shop owes > the report: what is outstanding now, what was given, spent and adjusted 14ms
✓ test/customers.e2e-spec.ts > what the shop owes > the customer page: what she bought and what came back, on her page and in the list 11ms
✓ test/customers.e2e-spec.ts > what the shop owes > store credit is a line of the payments report, and no money in the drawer 4ms
Test Files  1 passed (1)
Tests  25 passed (25)
```

## 35.6 The pages

**Why.** The back office is where a manager reads the ledger and puts a balance right (WS-081), and where the list is searched, exported and brought in (WS-070).

**One customer** (`src/app/(office)/customers/CustomerView.tsx`):

```tsx
'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, ApiError, explain } from '@/lib/api';
import { adjustment, checkCustomer } from '@/lib/customers';
import { allPages, type Cell, type Table } from '@/lib/export';
import type { Paged } from '@/lib/types';
import type { Word } from '@/lib/words';
import { Button, Field, Notice, Pick, Remove } from '@/ui/bits';
import { ExportButton, ReportTable, Tiles } from '@/ui/Report';
import { useWords } from '@/ui/Words';
import type { SaleRow } from '../sales/types';
import type { CreditEntry, CustomerDetail, Ledger } from './types';

const M = (money: number): Cell => ({ money });
const TYPE: Record<CreditEntry['type'], Word> = { refund: 'cuType_refund', sale: 'cuType_sale', adjustment: 'cuType_adjustment' };

// One customer. Three things can be done here, each by itself: change who they are, take them
// off the list, and put their store credit right by hand. The page is drawn from what the
// backend holds and fetched again after each; nothing is added up here.
export function CustomerView({ customer: c, ledger, sales }: { customer: CustomerDetail; ledger: Ledger; sales: Paged<SaleRow> }) {
  const { t, can, money, when, lang } = useWords();
  const router = useRouter();
  const edit = can('CUSTOMERS_EDIT');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ at: 'customer' | 'credit'; bad: boolean; text: string; conflict?: boolean } | null>(null);
  const act = async (at: 'customer' | 'credit', change: () => Promise<unknown>, then: () => void = () => router.refresh()) => {
    setBusy(true);
    setSaid(null);
    try {
      await change();
      setSaid({ at, bad: false, text: t('saved') });
      then();
    } catch (e) {
      setSaid({ at, bad: true, text: explain(e, lang), conflict: e instanceof ApiError && e.key === 'VERSION_CONFLICT' });
    }
    setBusy(false);
  };
  const saidAt = (at: 'customer' | 'credit') => (said?.at === at ? (
    <Notice id={`${at}-said`} bad={said.bad}>{said.text} {said.conflict ? <Button id={`${at}-reload`} kind="quiet" onClick={() => { setSaid(null); router.refresh(); }}>{t('reload')}</Button> : null}</Notice>
  ) : null);

  const entries = (rows: CreditEntry[]): Table => ({
    id: 'ledger', title: t('cuLedger'), head: [t('rWhen'), t('cuWhat'), t('cuDocument'), t('cuShop'), t('cuBy'), t('rReason'), t('rAmount'), t('cuBalance')],
    rows: rows.map((e) => [
      { when: e.at }, t(TYPE[e.type]),
      e.saleId && e.invoiceNo ? { text: e.invoiceNo, href: `/sales/${e.saleId}` } : e.refundId && e.creditNoteNo ? { text: e.creditNoteNo, href: `/sales/returns/${e.refundId}` } : null,
      e.shopCode, e.by, e.reason, M(e.amount), M(e.balanceAfter),
    ]),
  });
  const bought = (rows: SaleRow[]): Table => ({
    id: 'purchases', title: t('cuBought'), head: [t('rNumber'), t('rWhen'), t('deviceCode'), t('rTotal'), t('rVatCol')],
    rows: rows.map((s) => [{ text: s.invoiceNo, href: `/sales/${s.id}` }, { when: s.soldAt }, s.terminalCode, M(s.total), M(s.vat)]),
  });
  // every entry and every purchase, not only the fifty newest that the page shows
  const exported = async () => [
    entries((await allPages<CreditEntry>((path) => api<Ledger>('GET', path), `/customers/${c.id}/credit`, 100))),
    bought(await allPages<SaleRow>((path) => api('GET', path), `/sales?customerId=${c.id}`, 100)),
  ];
  return (
    <>
      <div className="bar">
        <Link href="/customers" data-testid="back">{t('cuBack')}</Link>
        <span className="grow" />
        <ExportButton fileName={`${c.code}.xlsx`} more={exported} />
      </div>
      <section className="card">
        <h2 data-testid="customer-name">{c.name}</h2>
        <CustomerForm key={c.version} c={c} edit={edit} busy={busy}
          onSave={(patch) => void act('customer', () => api('PATCH', `/customers/${c.id}`, { ...patch, version: c.version }))}
          onRemove={() => void act('customer', () => api('DELETE', `/customers/${c.id}`), () => router.push('/customers'))} />
        {saidAt('customer')}
      </section>
      <Tiles tiles={[
        { id: 'credit', label: t('cuCredit'), value: `${c.creditBalance < 0 ? '-' : ''}${money(Math.abs(c.creditBalance))}` },
        { id: 'purchases', label: t('cuPurchases'), value: String(c.purchases), note: c.lastSoldAt ? t('cuLast', { when: when(c.lastSoldAt) }) : undefined },
        { id: 'spent', label: t('cuSpent'), value: money(c.spent) },
        { id: 'returned', label: t('rRefunded'), value: money(c.refunded) },
      ]} />
      {can('STORE_CREDIT_ADJUST') ? (
        <section className="card">
          <h2>{t('cuAdjust')}</h2>
          <p className="muted">{t('cuAdjustIntro')}</p>
          <AdjustForm key={ledger.total} busy={busy} onAdjust={(body) => void act('credit', () => api('POST', `/customers/${c.id}/credit`, body))} />
          {saidAt('credit')}
        </section>
      ) : null}
      <ReportTable table={entries(ledger.items)} empty={t('cuNoEntries')} />
      {ledger.total > ledger.items.length ? <p className="muted" data-testid="ledger-more">{t('cuShowing', { n: ledger.items.length, total: ledger.total })}</p> : null}
      <ReportTable table={bought(sales.items)} empty={t('cuNoPurchases')} />
      {sales.total > sales.items.length ? <p className="muted" data-testid="purchases-more">{t('cuShowing', { n: sales.items.length, total: sales.total })}</p> : null}
    </>
  );
}

function CustomerForm({ c, edit, busy, onSave, onRemove }: { c: CustomerDetail; edit: boolean; busy: boolean; onSave: (patch: object) => void; onRemove: () => void }) {
  const { t } = useWords();
  const [f, setF] = useState({ name: c.name, phone: c.phone, note: c.note ?? '' });
  const [problems, setProblems] = useState<ReturnType<typeof checkCustomer>>({});
  const save = () => {
    const found = checkCustomer(f);
    setProblems(found);
    // an emptied note is taken away (null)
    if (!found.name && !found.phone) onSave({ name: f.name.trim(), phone: f.phone, note: f.note.trim() || null });
  };
  return (
    <div className="grid">
      <div className="field short"><span>{t('cuCode')}</span><output data-testid="customer-code">{c.code}</output></div>
      <Field id="customer-name-field" label={t('cuName')} value={f.name} onChange={(v) => setF({ ...f, name: v })} error={problems.name ? t(problems.name) : null} disabled={!edit || busy} />
      <Field id="customer-phone" label={t('phone')} value={f.phone} onChange={(v) => setF({ ...f, phone: v })} hint={t('cuPhoneHint')} error={problems.phone ? t(problems.phone) : null} disabled={!edit || busy} />
      <Field id="customer-note" label={t('colNote')} value={f.note} onChange={(v) => setF({ ...f, note: v })} disabled={!edit || busy} width="long" />
      {edit ? (
        <div className="field actions">
          <Button id="customer-save" disabled={busy} onClick={save}>{t('save')}</Button>
          <Remove id="customer-remove" disabled={busy} onConfirm={onRemove} />
        </div>
      ) : null}
    </div>
  );
}

function AdjustForm({ busy, onAdjust }: { busy: boolean; onAdjust: (body: { amount: number; reason: string }) => void }) {
  const { t } = useWords();
  const [f, setF] = useState({ direction: 'give' as 'give' | 'take', amount: '', reason: '' });
  const [problems, setProblems] = useState<{ amount?: Word; reason?: Word }>({});
  const go = () => {
    const amount = adjustment(f.direction, f.amount);
    const found = { ...(amount === null ? { amount: 'cuBadAmount' as const } : {}), ...(f.reason.trim() ? {} : { reason: 'cuNeedReason' as const }) };
    setProblems(found);
    if (amount !== null && f.reason.trim()) onAdjust({ amount, reason: f.reason.trim() });
  };
  return (
    <div className="grid">
      <Pick id="credit-direction" label={t('cuDirection')} value={f.direction} onChange={(v) => setF({ ...f, direction: v as 'give' | 'take' })} options={[{ value: 'give', label: t('cuGive') }, { value: 'take', label: t('cuTake') }]} disabled={busy} />
      <Field id="credit-amount" label={t('rAmount')} value={f.amount} onChange={(v) => setF({ ...f, amount: v })} error={problems.amount ? t(problems.amount) : null} disabled={busy} numeric width="short" />
      <Field id="credit-reason" label={t('rReason')} value={f.reason} onChange={(v) => setF({ ...f, reason: v })} error={problems.reason ? t(problems.reason) : null} disabled={busy} width="long" />
      <div className="field actions"><Button id="credit-adjust" kind="main" disabled={busy} onClick={go}>{t('cuAdjustDo')}</Button></div>
    </div>
  );
}
```

**What to notice**

- **Nothing is added up here.** The four tiles, the ledger and the purchases are what the backend answered. After each change the page is fetched again (`router.refresh()`): the balance on the screen is the one the UPDATE gave back.
- **Three things, each saved by itself**, and what happened is said where it happened (`customer-said`, `credit-said`). An edit that lost to someone else's offers to load what is there now.
- **The two tables are the file.** The page shows the fifty newest of each; "Download as Excel" fetches all of them into the same columns (`allPages`, chapter 27).
- `can('STORE_CREDIT_ADJUST')` only decides whether the form is drawn. The backend decides again.

**Written around it**

| File | What to notice |
| --- | --- |
| `src/app/(office)/customers/page.tsx`, `Customers.tsx` | The list. The search is a plain form and lives in the address. A new customer leads to their page; a phone that is taken says whose, as a link. "Customers from a file" reads Excel or CSV in the browser (`readFile`, chapter 23) and sends rows |
| `src/app/(office)/customers/[id]/page.tsx` | Three loads on the server: the customer, the ledger, the purchases |
| `src/lib/customers.ts`, `test/customers.test.ts` | What is worked out before asking the backend, as functions with tests: `checkCustomer`, `customerRows` (columns by the words of the first row, in English or Bangla), `adjustment` (typed taka into signed poisha, through `parseMoney`; no float) |
| `src/app/(office)/reports/credit/page.tsx`, `Reports.tsx` `StoreCreditReport`, `tabs.ts` | The eighth report. Its words say which figure is "now" and which is "in these days" |
| `src/app/(office)/shop/payments/PaymentMethods.tsx` | "Store credit" among the kinds a shop can add; for it the fee and the two ticks are not drawn and `feeRate: 0` is sent |
| `src/app/(office)/sales/Documents.tsx`, `types.ts` | A sale and a return name their customer, as a link, and say what happened to the credit |
| `src/ui/Frame.tsx`, `src/lib/words.ts`, `src/lib/types.ts` | "Customers" in the menu; 62 words, each in English and Bangla; the new method type |

## 35.7 Checked in a browser

```bash
cd apps/web && pnpm typecheck && pnpm test && pnpm test:browser
```

The figures were written down before the checks ran, at the top of `e2e/credit.ts`: three bars of soap to Amina for 120.00 in cash; one comes back as 40.00 of store credit; two more bars for 80.00, 30.00 of it from her credit. She holds 10.00, bought twice for 200.00, and 40.00 came back.

The new checks (`e2e/12-customers.spec.ts`), as they printed on the MacBook Air in Google Chrome, in the full run with the 66 of chapters 23 to 31:

```text
✓  19 e2e/12-customers.spec.ts:26:1 › the customer list: added, found by name, phone and card code, and as a file (1.6s)
✓  20 e2e/12-customers.spec.ts:87:1 › one customer: changed, changed by two people at once, and taken off the list (1.1s)
✓  21 e2e/12-customers.spec.ts:134:1 › AC-27 in the back office: the ledger of what a return gave and a sale spent, and a balance put right by hand (1.6s)
✓  22 e2e/12-customers.spec.ts:204:1 › customers a shop already had, from a file (690ms)
✓  23 e2e/12-customers.spec.ts:228:1 › the store credit report, and the method a shop adds to give store credit (1.3s)
✓  24 e2e/12-customers.spec.ts:273:1 › a shop adds its store credit method in the back office (536ms)
✓  25 e2e/12-customers.spec.ts:286:1 › customers for someone who may not change them; in Bangla, and on a phone (1.1s)
```

The whole finishing run:

```text
== typecheck
== lint
apps/web lint: Found 0 warnings and 0 errors.
apps/backend lint: Found 8 warnings and 0 errors.
== documents
      Tests  38 passed (38)
== pricing
      Tests  82 passed (82)
== web unit
      Tests  37 passed (37)
== e2e 1
 Test Files  17 passed (17)
      Tests  339 passed (339)
== e2e 2
 Test Files  17 passed (17)
      Tests  339 passed (339)
== e2e 3
 Test Files  17 passed (17)
      Tests  339 passed (339)
== backend unit
      Tests  19 passed (19)
== browser
REHEARSAL rows: 26667
REHEARSAL file read in the browser: 0.5 s
REHEARSAL checked: 5.7 s
REHEARSAL imported: 38.5 s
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
  73 passed (3.8m)
== finished
```

**What was looked at by eye.** Screenshots of the production build: the list with two customers, Amina's page with the adjustment form saying what it lacks, the store credit report, and her page at 390 pixels.

**What was staged or not done.** The customers and sales of the checks are the scripted day's, not a shop's. The file brought in is four lines written in the check, not a shop's real list (hand test 41). Nothing here ran on a device: the till's half is the next chapter.

## Routes added

| Route | Permission | What it does |
| --- | --- | --- |
| `GET /customers?q=&credit=true` | a shop | The list, searched; each row with purchases and spent |
| `POST /customers` | `CUSTOMERS_EDIT` | Add one; the shop gives the code |
| `POST /customers/import` | `CUSTOMERS_EDIT` | Up to 2,000 rows of name, phone, note |
| `GET /customers/:id` | a shop | One customer with what they bought |
| `PATCH /customers/:id` | `CUSTOMERS_EDIT` | Name, phone, note; with the version |
| `DELETE /customers/:id` | `CUSTOMERS_EDIT` | Off the list, unless they hold credit |
| `GET /customers/:id/credit` | a shop | The ledger, newest first |
| `POST /customers/:id/credit` | `STORE_CREDIT_ADJUST` | An adjustment by hand, with a reason |
| `GET /reports/store-credit` | `REPORTS_VIEW` | What is owed now; what moved in the range |

Four routes take more: `PUT /sales/:id` (`customerId`; a payment by a store credit method), `PUT /refunds/:id` (a route by a store credit method), `GET /sales` (`customerId`), `POST /payment-methods` (type `store_credit`).

## Mistakes found while building

- **A subquery that counted nothing.** The list's "purchases" was written `where s.customer_id = ${customers.id}`. Inside a subquery Drizzle writes that column as a bare `"id"`, which there is the SALE's id: every customer had bought nothing. The backend test that compares the list with the customer's own page caught it on its first run. The outer table is now written out, `"customers"."id"`, with a comment.
- **A second way to make a file.** The first draft had the backend answer the list as CSV. The back office already makes every file from the tables on the page (chapter 27), so that was a second way of doing one thing, and it was the one with the bug above. It was taken out before the commit; the list answers `purchases` and `spent` and the page's own button makes the file.
- **Two expectations of mine that were wrong.** A refused body is 400 here, not 422. And the payments report said two refunds by store credit, 80.00, where I had written one: the offline credit note that named store credit for a sale without a customer IS in the books as sent, flagged, and gave nothing. The report was right; the test now says why.
- **Two passing checks had to change, and each was said first.** Both pin what the default cashier may do: `back-office.e2e-spec.ts` compared the cashier's permissions at a till with an exact list of three, and the browser check of the roles page (`e2e/6-setup.spec.ts`) expected the cashier to hold 5 of all permissions. The cashier now may add a customer at the till, on the counter and on the handheld. One entry was added to the list and the 5 became 7; nothing else in either check changed. The second was found only by the full finishing run, which is what that run is for.
- **A list read before its page arrived**, again (chapter 30's lesson): two browser checks read a row's cells at the click that leads to the page. The helper `cells` now waits for its one row.

## Versions pinned in this chapter

None. No package was added.

## Alternatives rejected

- **Adding the balance up from the ledger at every sale.** Then spending is "read, then write", and two tills can spend the same credit. A stored balance changed by one conditional UPDATE cannot be overdrawn.
- **A lock taken before the sale's transaction** (an advisory lock per customer). It would work, and it is a second thing to get right. The row lock of the UPDATE is already there.
- **Seeding a store credit method for every shop**, like cash. A shop that gives no store credit should not have the button, and every other method is added by the shop. So it is a type a shop adds once.
- **Giving store credit to a customer named on the refund** when the sale had none. POS-132 says the sale must have the customer; otherwise any credit note could be turned into credit for anyone.
- **A separate "store credit" document with its own number.** Credit moves because of a sale or a credit note, and those have numbers. The ledger points at them.
- **`SELL` as the right to add a customer at the till.** Shorter, but a shop could then not let floor staff sell without also letting them write customers down.

## Left open

- **The till's half**: next chapter.
- **Both shops, one customer** (see "Not in this chapter").
- **Does credit expire?** The requirements do not say. It does not.
- **May a cashier take a customer off the list?** `CUSTOMERS_EDIT` is one right for add, change and delete. If the owner wants deleting to be a manager's, it becomes a second permission.
- **A balance below zero** can only come from a terminal that sold with store credit offline, which the app will not do. It is flagged on the sale and shown as it is; nothing chases it.

## The prompt that builds this chapter

```text
Read HANDOFF.md, CLAUDE.md and docs/chapters/chapter-06, -07 and -27 (payments, refunds, reports and Excel in the back office).

Build chapter 35: customers and store credit, backend and back office. Nothing in apps/pos changes.

Shared packages
- packages/documents/src/customer.ts: normalisePhone (a Bangladesh mobile number however typed -> 01XXXXXXXXX or null), formatCustomerCode (C + 7 digits), isCustomerCode; tests.
- packages/error-codes: CUSTOMER_PHONE_TAKEN, CUSTOMER_NOT_FOUND, CUSTOMER_HAS_CREDIT, STORE_CREDIT_INSUFFICIENT, STORE_CREDIT_NEEDS_CUSTOMER, STORE_CREDIT_METHOD_EXISTS, English and Bangla.

Backend, domain src/v1/customers
- Tables customers (baseColumns, shopId, code, name, phone, note, creditBalance, deletedAt; phone unique per shop among the living) and store_credit_entries (type refund|sale|adjustment, signed amount, balanceAfter, saleId, refundId, employeeId, accountId, reason, at; unique on saleId and on refundId). shops.customerSeq. sales.customerId. Method type store_credit, one per shop by a unique index. Generated migration; by hand at its end the new permissions for existing shop_manager and cashier roles. Test it on the development database.
- StoreCreditService.change(tx, ...): ONE update of the balance (for spending: where balance >= amount) and one ledger row with what the update returned. Never read then write. It runs inside the caller's transaction and locks the customer's row last.
- A sale: customerId (unknown: refused online, stored without and flagged offline). A payment by a store_credit method needs the customer and a connection (wrong()); the credit is taken inside the sale's transaction; insufficient undoes the sale. An offline sale that arrives paid that way is stored, flagged, and takes the credit even below zero. The answer carries customer and storeCredit {used, balanceAfter}. GET /sales?customerId=.
- A refund: a route by a store_credit method needs a customer on the SALE; the credit is given inside the credit note's transaction; the answer carries storeCredit {issued, balanceAfter}.
- CustomerService and CustomersController: list with search (name, phone any way, code) and purchases/spent per row, create (code from the shop's counter in the creating transaction), update by version, remove (one UPDATE where the balance is zero), get, ledger, adjust (permission STORE_CREDIT_ADJUST, WEB only), import (rows judged one by one).
- Permissions CUSTOMERS_EDIT (POS, HANDHELD, WEB; the default cashier gets the first two) and STORE_CREDIT_ADJUST (WEB).
- GET /reports/store-credit: outstanding now, issued/used/adjusted in the range, holders. It only reads.
- test/customers.e2e-spec.ts: every outcome above, AC-27, two sales at the same moment for the same credit (exactly one stored), one sale sent twice (credit taken once). Days in the report test come from yesterday to tomorrow, never "today".

Back office
- /customers (search in the address, add, import a file, Excel of every match), /customers/[id] (edit, remove, tiles, adjust by hand, ledger, purchases, Excel), /reports/credit, "Store credit" among the method kinds without fee fields, the customer and the credit on a sale's and a return's page. Words in English and Bangla. Pure functions in src/lib/customers.ts with unit tests.
- e2e/credit.ts: a small day worked out by hand; e2e/12-customers.spec.ts against it, including read-only, Bangla and 390 pixels.

Do not: add up a balance from the ledger to decide a sale; take any lock a sale without store credit could wait for; let a payment name whose credit it spends; add a second way to export; change a passing test without saying why first.

Finish as CLAUDE.md says: typecheck, lint, unit tests, the backend's e2e three times, the browser checks, the chapter document from a template with scripts/chapter-doc.py, HANDOFF.md, one commit `ch35: ...` in the owner's name, tag, no push.
```

## Hand tests waiting for the owner (all chapters so far)

Carried forward from chapter 34 and added to. By the owner's word these are done together, in a chapter of their own, the last before the payment gateways; none is waited for before then.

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

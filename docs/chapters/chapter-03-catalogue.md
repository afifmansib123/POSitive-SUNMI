# Chapter 3: Catalogue and terminal sync

Products, variants, barcodes and packs, categories, units, search, batch price changes, and the "what changed?" feed that keeps every terminal's local copy of the catalogue current. Backend only; the back-office pages come in a later chapter.

Tag `ch03`. 24 new end-to-end tests (50 in all) and 4 new unit tests (7 in all).

**How to read this chapter.** As in chapter 2: each step says why, gives the commands in order, shows one file in full, then lists the files written the same way so you can open and compare them, and ends with a check.

```bash
git diff --stat ch02 ch03      # every file this chapter added or changed
git show ch03:apps/backend/src/v1/catalogue/catalogue-writer.ts    # one file as this chapter left it
```

All paths below are inside `apps/backend/` unless they start with `packages/`.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| Whole catalogue on sale, tested at 20,000 products (POS-022) | 3.12 |
| Several barcodes per product: unit, inner pack, carton, on one stock record (POS-024, WS-013) | 3.3, 3.7 |
| Barcodes of 5 to 14 digits, scanned or generated (WS-012) | 3.5 |
| Names in Bangla and English; search finds either (LOC-02, POS-027) | 3.9 |
| Variants with price, cost and barcode; piece or weight pricing (WS-011) | 3.3, 3.6 |
| Categories and units: create, edit, sort, delete (WS-017, WS-018) | 3.4 |
| Batch price change, on and off sale; delete and version rules (WS-022 to WS-025) | 3.8, 3.10 |
| After the first load only changes are fetched (POS-004, OFF-03) | 3.2, 3.11 |
| Price and product changes pushed to devices | 3.2 |

Not in this chapter: VAT per category (pricing chapter), stock (stock chapter), Excel import and pictures (back-office chapter), the owner's shared catalogue (second-shop chapter; `sourceId` on products is its hook).

| Step | What it does | The file to understand |
| --- | --- | --- |
| 3.1 | New error codes | `packages/error-codes/src/index.ts` |
| 3.2 | The revision counter | `catalogue-writer.ts` |
| 3.3 | The models | `product.schema.ts` |
| 3.4 | Units and categories | `unit.defaults.ts`, `category.service.ts` |
| 3.5 | Barcode rules | `barcode.ts` |
| 3.6 | What a product may look like | `product.dto.ts` |
| 3.7 | Creating products | `product.service.ts`, first half |
| 3.8 | Editing products, variants and barcodes | `updateVariant` |
| 3.9 | Finding products | `product-search.ts` |
| 3.10 | Batch tools | `batchPrice` |
| 3.11 | Sync to terminals | `catalogue-sync.service.ts` |
| 3.12 | Pilot-size data | `scripts/seed-catalogue.ts` |
| 3.13 | The tests | `catalogue.e2e-spec.ts` |

**Terminal set-up for the checks.** Start the backend (`pnpm dev` in `apps/backend`), then in a second terminal:

```bash
TOKEN=$(curl -s -X POST localhost:3000/v1/auth/sign-in -H 'content-type: application/json' \
  -d '{"login":"owner@positive.test","password":"owner-password"}' \
  | node -pe 'JSON.parse(require("fs").readFileSync(0)).data.token')
SHOP=$(curl -s localhost:3000/v1/auth/me -H "authorization: Bearer $TOKEN" \
  | node -pe 'JSON.parse(require("fs").readFileSync(0)).data.shops[0].id')
WEB=(-H "authorization: Bearer $TOKEN" -H "x-shop-id: $SHOP" -H "content-type: application/json")
J='JSON.parse(require("fs").readFileSync(0)).data'
```

`$J` is a shortcut used below to pick one value out of an answer: `... | node -pe "$J.id"`.

---

## 3.1 New error codes

**Why.** Each rule a manager can break in the catalogue gets its own code and its own sentence in both languages.

**The code to understand:** eight entries added to `packages/error-codes/src/index.ts`, in a new number range (15xxxx) for the catalogue.

```ts
  // 15xxxx catalogue
  CATEGORY_NAME_TAKEN: { code: '150001', http: 409, en: 'A category with this name already exists.', bn: 'এই নামে একটি ক্যাটাগরি ইতিমধ্যে আছে।' },
  CATEGORY_HAS_PRODUCTS: { code: '150002', http: 409, en: 'Move or delete the products in this category first.', bn: 'আগে এই ক্যাটাগরির পণ্যগুলো সরান বা মুছুন।' },
  UNIT_NAME_TAKEN: { code: '150003', http: 409, en: 'A unit with this name already exists.', bn: 'এই নামে একটি একক ইতিমধ্যে আছে।' },
  UNIT_IN_USE: { code: '150004', http: 409, en: 'Products still use this unit.', bn: 'পণ্যে এখনও এই একক ব্যবহৃত হচ্ছে।' },
  BARCODE_TAKEN: { code: '150005', http: 409, en: 'This barcode already belongs to another product.', bn: 'এই বারকোড ইতিমধ্যে অন্য পণ্যের।' },
  SHORT_CODE_TAKEN: { code: '150006', http: 409, en: 'This short code is already used.', bn: 'এই শর্ট কোড ইতিমধ্যে ব্যবহৃত।' },
  VARIANT_LAST: { code: '150007', http: 409, en: 'A product must keep at least one variant.', bn: 'একটি পণ্যে অন্তত একটি ভ্যারিয়েন্ট থাকতে হবে।' },
  VARIANT_IS_DEFAULT: { code: '150008', http: 409, en: 'Make another variant the default first.', bn: 'আগে অন্য একটি ভ্যারিয়েন্টকে ডিফল্ট করুন।' },
```

**Also changed:** `platform/push/push.service.ts` got one more action in its `PushAction` type, `'catalogue.changed'`.

---

## 3.2 The revision counter

**Why.** This is the idea the whole chapter hangs on. A terminal holds a copy of the catalogue, because scanning must work with no connection. It needs to ask "what changed since I last looked?" and never miss anything.

Timestamps cannot answer that safely: two changes saved at nearly the same moment can finish in a different order than their timestamps say, and a terminal that asked in between would skip one for ever. So each shop has a counter, `catalogueRev`. Every change raises it by 1 and stamps the rows it touched. The UPDATE that raises it also locks the shop's row until the change is saved, so changes of one shop are saved one after another, in counter order.

GPOS tells devices "clear your cache and reload"; with 20,000 products that is a full download after every price change. This is the replacement.

**The code to understand**

Two columns added to `organization/shop/schemas/shop.schema.ts`:

```ts
  // Raised by 1 on every change to the catalogue. Terminals ask "what changed after rev N?"
  catalogueRev: bigint({ mode: 'number' }).notNull().default(0),
  // Counter for barcodes the shop generates itself.
  barcodeSeq: integer().notNull().default(0),
```

`src/v1/catalogue/catalogue-writer.ts`: every change to the catalogue goes through `write()`. You hand it a function; it opens the transaction, raises the counter, calls your function with the transaction and the new revision, and pushes to the devices after the change is saved.

```ts
import { Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { type Db, InjectDb } from '../../db/db.module.js';
import { shops } from '../organization/shop/schemas/shop.schema.js';
import { PushService } from '../platform/push/push.service.js';

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

// Every change to the catalogue goes through write().
//
// It opens a transaction and raises the shop's catalogueRev by 1. That UPDATE also locks the
// shop row until the transaction ends, so catalogue changes of one shop happen one after another
// and their revs are in the order they were saved. The change stamps each row it touches with
// this rev. A terminal that has everything up to rev 41 asks for "rev > 41" and can never miss
// a row, because no change can finish later with a smaller rev.
@Injectable()
export class CatalogueWriter {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly push: PushService,
  ) {}

  async write<T>(shopId: string, change: (tx: Tx, rev: number) => Promise<T>): Promise<T> {
    let rev = 0;
    const result = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(shops)
        .set({ catalogueRev: sql`${shops.catalogueRev} + 1` })
        .where(eq(shops.id, shopId))
        .returning({ rev: shops.catalogueRev });
      rev = row!.rev;
      return change(tx, rev);
    });
    // Only after the change is saved: tell the shop's devices to fetch what is new.
    this.push.publish(shopId, 'catalogue.changed', { rev });
    return result;
  }
}

// Postgres error code 23505 = a unique index refused the row.
export function uniqueViolation(e: unknown): string | undefined {
  const err = ((e as { cause?: unknown }).cause ?? e) as { code?: string; constraint?: string };
  return err.code === '23505' ? err.constraint : undefined;
}
```

---

## 3.3 The models

**Why.** Three tables carry the retail model: a product is what it is, a variant is what you sell, a barcode is what the scanner reads and how much one scan sells. A carton is not a second product and not a second stock record: it is one more barcode on the same variant, with quantity 24.

**The file to understand:** `src/v1/catalogue/product/schemas/product.schema.ts`. Three things to notice: `rev` and `deletedAt` on every table; the partial unique indexes (`.where(... is null)`), which let a deleted row give its barcode or name back; and `variants_one_default`, where the database itself guarantees one default variant per product.

```ts
import { bigint, boolean, index, integer, pgTable, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { baseColumns } from '../../../../db/columns.js';
import { shops } from '../../../organization/shop/schemas/shop.schema.js';
import { categories } from '../../category/schemas/category.schema.js';
import { units } from '../../unit/schemas/unit.schema.js';

// Three tables, one idea:
//   product  what it is            "Miniket Rice"
//   variant  what you can sell     "5 kg bag" at ৳450, "25 kg sack" at ৳2,150
//   barcode  what the scanner reads, and how many base units that scan sells
//
// Each row carries `rev`: the catalogue revision in which it last changed (see catalogue-rev.ts).
// Rows are never removed, only marked with deletedAt, so a terminal can be told "this is gone".

export const products = pgTable(
  'products',
  {
    ...baseColumns,
    shopId: uuid().notNull().references(() => shops.id),
    categoryId: uuid().notNull().references(() => categories.id),
    unitId: uuid().notNull().references(() => units.id),
    name: varchar({ length: 120 }).notNull(),
    nameBn: varchar({ length: 120 }),
    // piece: quantity is counted. weight: quantity comes from the scale or a label barcode.
    priceMethod: varchar({ length: 8 }).notNull().default('piece'),
    brand: varchar({ length: 60 }),
    supplierItemCode: varchar({ length: 40 }),
    // A few characters the cashier can key instead of scanning, e.g. "ONION"
    shortCode: varchar({ length: 12 }),
    imageUrl: varchar({ length: 300 }),
    status: varchar({ length: 10 }).notNull().default('on_sale'), // on_sale | off_sale
    // Set when the product was pushed from the owner's shared catalogue (second-shop chapter).
    sourceId: uuid(),
    rev: bigint({ mode: 'number' }).notNull(),
    deletedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    uniqueIndex('products_shop_short_code').on(t.shopId, sql`upper(${t.shortCode})`).where(sql`${t.deletedAt} is null`),
    index('products_shop_rev').on(t.shopId, t.rev, t.id),
    index('products_shop_category').on(t.shopId, t.categoryId),
  ],
);

export const variants = pgTable(
  'variants',
  {
    ...baseColumns,
    shopId: uuid().notNull().references(() => shops.id),
    productId: uuid().notNull().references(() => products.id),
    // Empty for a product with a single variant.
    name: varchar({ length: 60 }).notNull().default(''),
    // Money is whole poisha: ৳450.00 is 45000.
    price: bigint({ mode: 'number' }).notNull(),
    cost: bigint({ mode: 'number' }),
    // Exactly one variant per product is the default: the one a tap on the product card adds.
    isDefault: boolean().notNull().default(false),
    status: varchar({ length: 10 }).notNull().default('on_sale'),
    rev: bigint({ mode: 'number' }).notNull(),
    deletedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    // The database itself refuses a second default variant on one product.
    uniqueIndex('variants_one_default').on(t.productId).where(sql`${t.isDefault} and ${t.deletedAt} is null`),
    index('variants_shop_rev').on(t.shopId, t.rev, t.id),
    index('variants_product').on(t.productId),
  ],
);

export const barcodes = pgTable(
  'barcodes',
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: uuid().notNull().references(() => shops.id),
    variantId: uuid().notNull().references(() => variants.id),
    // 5 to 14 digits: a manufacturer barcode, or one the shop generated.
    code: varchar({ length: 14 }).notNull(),
    // How much of the variant one scan sells, in thousandths of its unit.
    // 1000 = one piece. A carton of 24 has its own barcode with quantity 24000.
    quantity: integer().notNull().default(1000),
    // Optional price for the whole pack; without it the pack costs quantity x variant price.
    packPrice: bigint({ mode: 'number' }),
    rev: bigint({ mode: 'number' }).notNull(),
    deletedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // One code, one meaning, per shop. A deleted barcode frees its code.
    uniqueIndex('barcodes_shop_code').on(t.shopId, t.code).where(sql`${t.deletedAt} is null`),
    index('barcodes_shop_rev').on(t.shopId, t.rev, t.id),
    index('barcodes_variant').on(t.variantId),
  ],
);

export type Product = typeof products.$inferSelect;
export type Variant = typeof variants.$inferSelect;
export type Barcode = typeof barcodes.$inferSelect;
```

**Written the same way**

| File | Table | Worth noticing |
| --- | --- | --- |
| `catalogue/unit/schemas/unit.schema.ts` | `units` | `allowsDecimal`; `gramsPerUnit` for weight units, so a scale reading can be converted later |
| `catalogue/category/schemas/category.schema.ts` | `categories` | `sortOrder`; the name is unique in any letter case through an index on `lower(name)` |

**Commands**

```bash
pnpm db:generate --name catalogue && pnpm db:migrate
```

**Check**

```bash
docker compose exec postgres psql -U positive -d positive_dev -c '\d barcodes'
# columns id, shop_id, variant_id, code, quantity, pack_price, rev, deleted_at, created_at
# index "barcodes_shop_code" UNIQUE (shop_id, code) WHERE deleted_at IS NULL
```

---

## 3.4 Units and categories

**Why.** The two lists a product points at. A new shop must be able to sell on day one, so it starts with five units.

**The files to understand**

`src/v1/catalogue/unit/unit.defaults.ts`: the starting units, and the function that gives them to a new shop. It is called from `ShopService.create` and from `seed.ts`, inside their transactions.

```ts
import { sql } from 'drizzle-orm';
import type { Tx } from '../catalogue-writer.js';
import { units } from './schemas/unit.schema.js';

export interface UnitInput {
  name: string;
  nameBn?: string | null;
  symbol: string;
  allowsDecimal: boolean;
  gramsPerUnit?: number | null;
}

// The units every new shop starts with.
export const DEFAULT_UNITS: UnitInput[] = [
  { name: 'Piece', nameBn: 'পিস', symbol: 'pc', allowsDecimal: false },
  { name: 'Kilogram', nameBn: 'কেজি', symbol: 'kg', allowsDecimal: true, gramsPerUnit: 1000 },
  { name: 'Gram', nameBn: 'গ্রাম', symbol: 'g', allowsDecimal: true, gramsPerUnit: 1 },
  { name: 'Litre', nameBn: 'লিটার', symbol: 'l', allowsDecimal: true },
  { name: 'Dozen', nameBn: 'ডজন', symbol: 'dz', allowsDecimal: false },
];

// Called while a shop is being created, inside that transaction. The shop's first revision is 1.
export async function insertDefaultUnits(tx: Tx, shopId: string) {
  await tx.insert(units).values(DEFAULT_UNITS.map((u) => ({ ...u, shopId, rev: 1 })));
  await tx.execute(sql`update shops set catalogue_rev = 1 where id = ${shopId}`);
}
```

`src/v1/catalogue/category/category.service.ts`: this is the pattern every catalogue service follows. Each change is `this.writer.write(shopId, async (tx, rev) => { ... })`: do the work with `tx`, stamp the rows with `rev`, record the audit entry with `tx`. Deleting never removes a row; it sets `deletedAt` and `rev`. A unique-index error from the database is turned into a named error.

```ts
import { Injectable } from '@nestjs/common';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { AuditService } from '../../platform/audit/audit.service.js';
import { CatalogueWriter, uniqueViolation } from '../catalogue-writer.js';
import { products } from '../product/schemas/product.schema.js';
import { categories } from './schemas/category.schema.js';

interface CategoryInput {
  name: string;
  nameBn?: string | null;
}

@Injectable()
export class CategoryService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly writer: CatalogueWriter,
    private readonly audit: AuditService,
  ) {}

  private live(shopId: string) {
    return and(eq(categories.shopId, shopId), isNull(categories.deletedAt));
  }

  list(shopId: string) {
    return this.db.select().from(categories).where(this.live(shopId)).orderBy(categories.sortOrder, categories.name);
  }

  async create(ctx: RequestContext, dto: CategoryInput) {
    try {
      return await this.writer.write(ctx.shopId!, async (tx, rev) => {
        // A new category goes to the end of the list.
        const [{ last }] = (await tx
          .select({ last: sql<number>`coalesce(max(${categories.sortOrder}), 0)::int` })
          .from(categories)
          .where(this.live(ctx.shopId!))) as [{ last: number }];
        const [category] = await tx.insert(categories).values({ ...dto, shopId: ctx.shopId!, sortOrder: last + 1, rev }).returning();
        await this.audit.record(ctx, { action: 'category.create', entity: 'category', entityId: category!.id, after: category }, tx);
        return category!;
      });
    } catch (e) {
      if (uniqueViolation(e) === 'categories_shop_name') throw new AppError('CATEGORY_NAME_TAKEN');
      throw e;
    }
  }

  async update(ctx: RequestContext, id: string, dto: Partial<CategoryInput> & { version: number }) {
    const { version, ...patch } = dto;
    try {
      return await this.writer.write(ctx.shopId!, async (tx, rev) => {
        const mine = and(eq(categories.id, id), this.live(ctx.shopId!));
        const [before] = await tx.select().from(categories).where(mine);
        if (!before) throw new AppError('NOT_FOUND');
        const [after] = await tx
          .update(categories)
          .set({ ...patch, rev, version: sql`${categories.version} + 1`, updatedAt: new Date() })
          .where(and(mine, eq(categories.version, version)))
          .returning();
        if (!after) throw new AppError('VERSION_CONFLICT');
        await this.audit.record(ctx, { action: 'category.update', entity: 'category', entityId: id, before, after }, tx);
        return after;
      });
    } catch (e) {
      if (uniqueViolation(e) === 'categories_shop_name') throw new AppError('CATEGORY_NAME_TAKEN');
      throw e;
    }
  }

  // The list of ids in the order the manager dragged them into.
  async reorder(ctx: RequestContext, ids: string[]) {
    return this.writer.write(ctx.shopId!, async (tx, rev) => {
      const found = await tx.select({ id: categories.id }).from(categories).where(and(this.live(ctx.shopId!), inArray(categories.id, ids)));
      if (found.length !== new Set(ids).size) throw new AppError('VALIDATION', [{ path: 'ids', message: 'unknown category' }]);
      for (const [i, id] of ids.entries()) {
        await tx.update(categories).set({ sortOrder: i + 1, rev }).where(eq(categories.id, id));
      }
      return tx.select().from(categories).where(this.live(ctx.shopId!)).orderBy(categories.sortOrder, categories.name);
    });
  }

  async remove(ctx: RequestContext, id: string) {
    return this.writer.write(ctx.shopId!, async (tx, rev) => {
      const mine = and(eq(categories.id, id), this.live(ctx.shopId!));
      const [category] = await tx.select().from(categories).where(mine);
      if (!category) throw new AppError('NOT_FOUND');
      const [used] = await tx.select({ id: products.id }).from(products).where(and(eq(products.categoryId, id), isNull(products.deletedAt))).limit(1);
      if (used) throw new AppError('CATEGORY_HAS_PRODUCTS');
      await tx.update(categories).set({ deletedAt: new Date(), rev }).where(mine);
      await this.audit.record(ctx, { action: 'category.delete', entity: 'category', entityId: id, before: category }, tx);
      return { deleted: true };
    });
  }
}
```

**Written the same way**

| File | Worth noticing |
| --- | --- |
| `catalogue/unit/unit.service.ts` | The same four operations. A unit that a product uses cannot be deleted |
| `catalogue/catalogue.controller.ts` | One controller for the whole catalogue. Reading needs a shop only, so every employee and terminal can read; every changing route needs `PRODUCTS_EDIT`. Later steps add routes to it |

**Check.** The seeded shop of chapter 2 was made before units existed, so start from a clean database.

```bash
docker compose down -v && docker compose up -d
pnpm db:migrate && pnpm seed
```

Run the terminal set-up from the top of this chapter again (the shop id changed), then:

```bash
curl -s localhost:3000/v1/units "${WEB[@]}" | node -pe "$J.map(u=>u.symbol).join(' ')"
# dz g kg l pc
CAT=$(curl -s -X POST localhost:3000/v1/categories "${WEB[@]}" -H "idempotency-key: $(uuidgen)" \
  -d '{"name":"Grocery","nameBn":"মুদি"}' | node -pe "$J.id")
curl -s -X POST localhost:3000/v1/categories "${WEB[@]}" -H "idempotency-key: $(uuidgen)" -d '{"name":"grocery"}'
# CATEGORY_NAME_TAKEN, code 150001: "Grocery" and "grocery" are the same name
curl -s localhost:3000/v1/shops/current "${WEB[@]}" | node -pe "$J.catalogueRev"
# 2: revision 1 was the five units, revision 2 the category
```

---

## 3.5 Barcode rules

**Why.** What counts as a barcode, how the check digit works, and how the shop makes its own codes for goods that have none. These are pure functions: no database, so they are the easiest code in the project to test. The prefix choice matters later: the label scale's weight and price barcodes will use 20 to 28, so generated ones take 29 and can never be confused with them.

**The file to understand:** `src/v1/catalogue/product/barcode.ts`.

```ts
// Barcode rules. Pure functions: no database, easy to test.

// What we accept: 5 to 14 digits. Covers EAN-8, UPC-A, EAN-13, ITF-14 and short in-house codes.
export const BARCODE_PATTERN = /^\d{5,14}$/;

// The last digit of an EAN-13 is a check digit, so a scanner can tell a misread.
// From the left: digits in odd positions count once, in even positions three times.
export function ean13CheckDigit(first12: string): number {
  if (!/^\d{12}$/.test(first12)) throw new Error('ean13CheckDigit needs exactly 12 digits');
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(first12[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10;
}

export function isValidEan13(code: string): boolean {
  return /^\d{13}$/.test(code) && ean13CheckDigit(code.slice(0, 12)) === Number(code[12]);
}

// A barcode the shop prints itself, for goods that have none.
// EAN-13 keeps the prefixes 20-29 for in-store use. We take 29 and leave 20-28 free
// for the weight and price labels a label scale prints.
export const INTERNAL_PREFIX = '29';

export function internalBarcode(sequence: number): string {
  if (!Number.isInteger(sequence) || sequence < 1 || sequence > 9_999_999_999) throw new Error('sequence out of range');
  const first12 = INTERNAL_PREFIX + String(sequence).padStart(10, '0');
  return first12 + ean13CheckDigit(first12);
}
```

**Written with it:** `catalogue/product/barcode.spec.ts`, its unit tests. Compare it with `password.spec.ts` from chapter 2: a unit test needs no database and no app.

**Check**

```bash
pnpm test     # 7 tests: barcode and password
```

---

## 3.6 What a product may look like

**Why.** The rules for what may come in, before anything touches the database. Most are one line. Three look at several variants at once (exactly one default, names that differ, no barcode twice), and those live in `superRefine`. The comment on defaults comes from a bug the tests caught: with a default on the edit rules, renaming a product silently put it back on sale.

**The file to understand:** `src/v1/catalogue/product/dto/product.dto.ts`.

```ts
import { z } from 'zod';
import { BARCODE_PATTERN } from '../barcode.js';

// 99,999,999.99 taka in poisha: the largest amount the system accepts anywhere.
export const MAX_AMOUNT = 9_999_999_999;
const money = z.number().int().min(0).max(MAX_AMOUNT);
const status = z.enum(['on_sale', 'off_sale']);

export const barcodeDto = z.object({
  // Leave out the code to have one generated.
  code: z.string().regex(BARCODE_PATTERN, 'A barcode is 5 to 14 digits').optional(),
  // Thousandths of the unit: 1000 = one piece, 24000 = a carton of 24.
  quantity: z.number().int().min(1).max(100_000_000).default(1000),
  packPrice: money.nullish(),
});

export const variantDto = z.object({
  name: z.string().trim().max(60).default(''),
  price: money,
  cost: money.nullish(),
  isDefault: z.boolean().default(false),
  status: status.default('on_sale'),
  barcodes: z.array(barcodeDto).max(20).default([]),
});

const productFields = {
  name: z.string().trim().min(1).max(120),
  nameBn: z.string().trim().max(120).nullish(),
  categoryId: z.uuid(),
  unitId: z.uuid(),
  priceMethod: z.enum(['piece', 'weight']),
  brand: z.string().trim().max(60).nullish(),
  supplierItemCode: z.string().trim().max(40).nullish(),
  shortCode: z.string().trim().regex(/^[A-Za-z0-9]{1,12}$/, '1 to 12 letters or digits').nullish(),
  imageUrl: z.url().max(300).nullish(),
  status,
};

export const createProductDto = z
  .object({
    ...productFields,
    // Defaults belong to creating only. On an edit, a field that is not sent must stay as it is.
    priceMethod: productFields.priceMethod.default('piece'),
    status: status.default('on_sale'),
    variants: z.array(variantDto).min(1).max(50),
  })
  .superRefine((p, ctx) => {
    // Rules that look at several variants at once.
    if (p.variants.filter((v) => v.isDefault).length !== 1) {
      ctx.addIssue({ code: 'custom', path: ['variants'], message: 'Exactly one variant must be the default' });
    }
    if (p.variants.length > 1) {
      const names = p.variants.map((v) => v.name.toLowerCase());
      if (names.some((n) => n === '') || new Set(names).size !== names.length) {
        ctx.addIssue({ code: 'custom', path: ['variants'], message: 'With several variants each needs its own name' });
      }
    }
    const codes = p.variants.flatMap((v) => v.barcodes.map((b) => b.code)).filter((c): c is string => Boolean(c));
    if (new Set(codes).size !== codes.length) {
      ctx.addIssue({ code: 'custom', path: ['variants'], message: 'The same barcode appears twice' });
    }
  });

// Variants and barcodes have their own routes; this edits the product itself.
export const updateProductDto = z.object(productFields).partial().extend({ version: z.number().int().min(1) });

export const addVariantDto = variantDto.extend({ name: z.string().trim().min(1).max(60) });
export const updateVariantDto = z.object({
  version: z.number().int().min(1),
  name: z.string().trim().max(60).optional(),
  price: money.optional(),
  cost: money.nullish(),
  isDefault: z.literal(true).optional(), // you make a variant the default; the old default steps down by itself
  status: status.optional(),
});

export const batchPriceDto = z.object({
  items: z.array(z.object({ variantId: z.uuid(), price: money })).min(1).max(1000),
});
export const batchStatusDto = z.object({ productIds: z.array(z.uuid()).min(1).max(1000), status });

export const listProductsDto = z.object({
  search: z.string().trim().max(120).optional(),
  categoryId: z.uuid().optional(),
  status: status.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

export type CreateProductDto = z.infer<typeof createProductDto>;
export type UpdateProductDto = z.infer<typeof updateProductDto>;
export type VariantDto = z.infer<typeof variantDto>;
export type BarcodeDto = z.infer<typeof barcodeDto>;
export type UpdateVariantDto = z.infer<typeof updateVariantDto>;
export type ListProductsDto = z.infer<typeof listProductsDto>;
```

---

## 3.7 Creating products

**Why.** One request creates a product, its variants and all their barcodes, or nothing at all. Read `insertBarcodes` closely: it looks for a taken barcode before inserting, so it can say which product has it, and it still relies on the unique index for the case where two managers save at the same moment.

**The file to understand:** `src/v1/catalogue/product/product.service.ts`, from the top to the end of `create`.

```ts
import { Injectable } from '@nestjs/common';
import { and, count, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { shops } from '../../organization/shop/schemas/shop.schema.js';
import { AuditService } from '../../platform/audit/audit.service.js';
import { CatalogueWriter, type Tx, uniqueViolation } from '../catalogue-writer.js';
import { categories } from '../category/schemas/category.schema.js';
import { units } from '../unit/schemas/unit.schema.js';
import { internalBarcode } from './barcode.js';
import type { BarcodeDto, CreateProductDto, ListProductsDto, UpdateProductDto, UpdateVariantDto, VariantDto } from './dto/product.dto.js';
import { productFilter } from './product-search.js';
import { barcodes, products, variants } from './schemas/product.schema.js';

type Reader = Pick<Db, 'select'>;

@Injectable()
export class ProductService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly writer: CatalogueWriter,
    private readonly audit: AuditService,
  ) {}

  // ---------- reading ----------

  // Products with their live variants, each variant with its live barcodes.
  private async assemble(db: Reader, productIds: string[]) {
    if (productIds.length === 0) return [];
    const ps = await db.select().from(products).where(inArray(products.id, productIds));
    const vs = await db.select().from(variants).where(and(inArray(variants.productId, productIds), isNull(variants.deletedAt))).orderBy(desc(variants.isDefault), variants.createdAt, variants.name);
    const bs = vs.length
      ? await db.select().from(barcodes).where(and(inArray(barcodes.variantId, vs.map((v) => v.id)), isNull(barcodes.deletedAt))).orderBy(barcodes.quantity, barcodes.createdAt)
      : [];
    const byId = new Map(ps.map((p) => [p.id, p]));
    return productIds
      .filter((id) => byId.has(id))
      .map((id) => ({
        ...byId.get(id)!,
        variants: vs.filter((v) => v.productId === id).map((v) => ({ ...v, barcodes: bs.filter((b) => b.variantId === v.id) })),
      }));
  }

  async get(shopId: string, id: string, db: Reader = this.db) {
    const [row] = await db.select({ id: products.id }).from(products).where(and(eq(products.id, id), eq(products.shopId, shopId), isNull(products.deletedAt)));
    if (!row) throw new AppError('NOT_FOUND');
    return (await this.assemble(db, [id]))[0]!;
  }

  // ---------- checks shared by create and update ----------

  private async checkCategoryAndUnit(tx: Tx, shopId: string, p: { categoryId?: string; unitId?: string; priceMethod?: string }, current?: { unitId: string; priceMethod: string }) {
    if (p.categoryId) {
      const [c] = await tx.select({ id: categories.id }).from(categories).where(and(eq(categories.id, p.categoryId), eq(categories.shopId, shopId), isNull(categories.deletedAt)));
      if (!c) throw new AppError('VALIDATION', [{ path: 'categoryId', message: 'unknown category' }]);
    }
    const unitId = p.unitId ?? current?.unitId;
    const priceMethod = p.priceMethod ?? current?.priceMethod;
    if (p.unitId || p.priceMethod) {
      const [u] = await tx.select().from(units).where(and(eq(units.id, unitId!), eq(units.shopId, shopId), isNull(units.deletedAt)));
      if (!u) throw new AppError('VALIDATION', [{ path: 'unitId', message: 'unknown unit' }]);
      if (priceMethod === 'weight' && !u.gramsPerUnit) {
        throw new AppError('VALIDATION', [{ path: 'unitId', message: 'a product sold by weight needs a weight unit (g or kg)' }]);
      }
    }
  }

  private async insertBarcodes(tx: Tx, shopId: string, variantId: string, rev: number, list: BarcodeDto[]) {
    if (list.length === 0) return;
    const given = list.map((b) => b.code).filter((c): c is string => Boolean(c));
    if (given.length) {
      // Say WHICH product already has the code; the manager needs to know.
      const [taken] = await tx
        .select({ code: barcodes.code, product: products.name })
        .from(barcodes)
        .innerJoin(variants, eq(variants.id, barcodes.variantId))
        .innerJoin(products, eq(products.id, variants.productId))
        .where(and(eq(barcodes.shopId, shopId), inArray(barcodes.code, given), isNull(barcodes.deletedAt)));
      if (taken) throw new AppError('BARCODE_TAKEN', taken);
    }
    const rows = [];
    for (const b of list) {
      let code = b.code;
      if (!code) {
        const [seq] = await tx.update(shops).set({ barcodeSeq: sql`${shops.barcodeSeq} + 1` }).where(eq(shops.id, shopId)).returning({ n: shops.barcodeSeq });
        code = internalBarcode(seq!.n);
      }
      rows.push({ shopId, variantId, code, quantity: b.quantity, packPrice: b.packPrice ?? null, rev });
    }
    await tx.insert(barcodes).values(rows);
  }

  private async insertVariant(tx: Tx, shopId: string, productId: string, rev: number, v: VariantDto) {
    const [variant] = await tx
      .insert(variants)
      .values({ shopId, productId, name: v.name, price: v.price, cost: v.cost ?? null, isDefault: v.isDefault, status: v.status, rev })
      .returning();
    await this.insertBarcodes(tx, shopId, variant!.id, rev, v.barcodes);
    return variant!;
  }

  private translate(e: unknown): never {
    const constraint = uniqueViolation(e);
    if (constraint === 'barcodes_shop_code') throw new AppError('BARCODE_TAKEN');
    if (constraint === 'products_shop_short_code') throw new AppError('SHORT_CODE_TAKEN');
    throw e;
  }

  // ---------- products ----------

  async create(ctx: RequestContext, dto: CreateProductDto) {
    const shopId = ctx.shopId!;
    const { variants: variantDtos, ...fields } = dto;
    return this.writer
      .write(shopId, async (tx, rev) => {
        await this.checkCategoryAndUnit(tx, shopId, fields);
        const [product] = await tx.insert(products).values({ ...fields, shopId, rev }).returning();
        for (const v of variantDtos) await this.insertVariant(tx, shopId, product!.id, rev, v);
        const view = await this.get(shopId, product!.id, tx);
        await this.audit.record(ctx, { action: 'product.create', entity: 'product', entityId: view.id, after: view }, tx);
        return view;
      })
      .catch((e) => this.translate(e));
  }

  // update, remove, the variant and barcode methods, the batch tools, list and lookup follow: steps 3.8 to 3.10
}
```

**Written around it:** `POST /products` and `GET /products/:id` in `catalogue.controller.ts`.

**Check**

```bash
PC=$(curl -s localhost:3000/v1/units "${WEB[@]}" | node -pe "$J.find(u=>u.symbol==='pc').id")
RES=$(curl -s -X POST localhost:3000/v1/products "${WEB[@]}" -H "idempotency-key: $(uuidgen)" -d "{
  \"name\":\"Lux Soap 100 g\",\"nameBn\":\"লাক্স সাবান\",\"categoryId\":\"$CAT\",\"unitId\":\"$PC\",\"shortCode\":\"LUX\",
  \"variants\":[{\"price\":5500,\"cost\":4800,\"isDefault\":true,
    \"barcodes\":[{\"code\":\"8941100500019\"},{\"quantity\":72000,\"packPrice\":380000}]}]}")
P=$(node -pe "$J.id" <<< "$RES"); V=$(node -pe "$J.variants[0].id" <<< "$RES")
node -pe "$J.variants[0].barcodes.map(b => [b.code, b.quantity, b.packPrice])" <<< "$RES"
# [ [ '8941100500019', 1000, null ],        one bar of soap, the manufacturer's code
#   [ '2900000000018', 72000, 380000 ] ]    a carton of 72 with its own price; the code was generated
```

`$P` and `$V` (the product and its variant) are used in the checks that follow. Send the same body again with a new key: `BARCODE_TAKEN` with details `{"code":"8941100500019","product":"Lux Soap 100 g"}`.

---

## 3.8 Editing products, variants and barcodes

**Why.** Editing is where the rules a manager can hit pile up. One method has two ideas in it: moving the default to another variant (the old default must step down first, or the database refuses), and giving a price change its own audit name so "who changed this price" is one filter.

**The code to understand:** `updateVariant` in `product.service.ts`.

```ts
  async updateVariant(ctx: RequestContext, variantId: string, dto: UpdateVariantDto) {
    const shopId = ctx.shopId!;
    const { version, ...patch } = dto;
    return this.writer.write(shopId, async (tx, rev) => {
      const before = await this.liveVariant(tx, shopId, variantId);
      // The old default steps down first: the database allows only one default per product.
      if (patch.isDefault && !before.isDefault) {
        await tx.update(variants).set({ isDefault: false, rev }).where(and(eq(variants.productId, before.productId), eq(variants.isDefault, true)));
      }
      const [after] = await tx
        .update(variants)
        .set({ ...patch, rev, version: sql`${variants.version} + 1`, updatedAt: new Date() })
        .where(and(eq(variants.id, variantId), eq(variants.version, version)))
        .returning();
      if (!after) throw new AppError('VERSION_CONFLICT');
      // A price change gets its own audit action, so "who changed this price" is one filter.
      const action = patch.price !== undefined && patch.price !== before.price ? 'variant.price' : 'variant.update';
      await this.audit.record(ctx, { action, entity: 'variant', entityId: variantId, before, after }, tx);
      return this.get(shopId, before.productId, tx);
    });
  }
```

**Written the same way,** in the same file. Open the file and read them in this order:

| Method | Worth noticing |
| --- | --- |
| `update` | Only fields that were sent change. The category and unit are checked again if they change |
| `remove` | Product, variants and barcodes are marked deleted with one revision |
| `addVariant` | A second variant with the same name is refused |
| `removeVariant` | The only variant cannot go (`VARIANT_LAST`); the default cannot go until another is the default (`VARIANT_IS_DEFAULT`) |
| `addBarcode`, `removeBarcode` | A removed barcode's code is free again at once |

Their routes are in `catalogue.controller.ts`.

**Check**

```bash
curl -s -X PATCH localhost:3000/v1/variants/$V "${WEB[@]}" -d '{"version":1,"price":5800}' | node -pe "$J.variants[0].price"
# 5800
curl -s -X PATCH localhost:3000/v1/variants/$V "${WEB[@]}" -d '{"version":1,"price":9999}'    # VERSION_CONFLICT
curl -s -X DELETE localhost:3000/v1/variants/$V "${WEB[@]}"                                  # VARIANT_LAST
curl -s "localhost:3000/v1/audit?limit=1" "${WEB[@]}" | node -pe "$J[0].action"               # variant.price
```

---

## 3.9 Finding products

**Why.** One search box in the back office must find a product by part of its English name, part of its Bangla name, its short code, or a barcode typed by a scanner gun.

**The file to understand:** `src/v1/catalogue/product/product-search.ts`. It turns the filters into one WHERE. `exists(...)` is a sub-query: "is there a barcode with this code on any variant of this product?"

```ts
import { and, eq, exists, ilike, isNull, or, type SQL, sql } from 'drizzle-orm';
import type { Db } from '../../../db/db.module.js';
import type { ListProductsDto } from './dto/product.dto.js';
import { barcodes, products, variants } from './schemas/product.schema.js';

// Builds the WHERE of the product list from the filters the manager set.
// One search box finds a product by: part of its English name, part of its Bangla name,
// its short code, or a barcode of any of its variants (so a scanner gun can type into the box).
export function productFilter(db: Db, shopId: string, f: ListProductsDto): SQL {
  const conditions: (SQL | undefined)[] = [eq(products.shopId, shopId), isNull(products.deletedAt)];
  if (f.categoryId) conditions.push(eq(products.categoryId, f.categoryId));
  if (f.status) conditions.push(eq(products.status, f.status));

  if (f.search) {
    // % and _ mean "anything" in LIKE; a search for "50%" must look for the characters themselves.
    const like = `%${f.search.replace(/[\\%_]/g, '\\$&')}%`;
    const hasBarcode = exists(
      db
        .select({ one: sql`1` })
        .from(barcodes)
        .innerJoin(variants, eq(variants.id, barcodes.variantId))
        .where(and(eq(variants.productId, products.id), eq(barcodes.code, f.search), isNull(barcodes.deletedAt))),
    );
    conditions.push(
      or(
        ilike(products.name, like),
        ilike(products.nameBn, like),
        eq(sql`upper(${products.shortCode})`, f.search.toUpperCase()),
        hasBarcode,
      ),
    );
  }
  return and(...conditions)!;
}
```

**Written around it**

| What | Worth noticing |
| --- | --- |
| `list` in `product.service.ts` | Counts the total, selects the ids of one page, then loads those products with `assemble` |
| `lookup` in `product.service.ts` | "What does this barcode sell?": the barcode, its variant, its product, and `sellable` |
| `GET /products`, `GET /catalogue/lookup/:code` | In the controller, `GET /products` is declared before `GET /products/:id` |

**Check**

```bash
curl -s "localhost:3000/v1/products?search=lux" "${WEB[@]}" | node -pe "$J.total"                  # 1
curl -s "localhost:3000/v1/products?search=8941100500019" "${WEB[@]}" | node -pe "$J.items[0].name" # Lux Soap 100 g
curl -s "localhost:3000/v1/products?search=%E0%A6%B2%E0%A6%BE%E0%A6%95%E0%A7%8D%E0%A6%B8" "${WEB[@]}" | node -pe "$J.total"
# 1: that is "লাক্স" encoded for a URL
curl -s localhost:3000/v1/catalogue/lookup/2900000000018 "${WEB[@]}" | node -pe "const d=$J; [d.product.name, d.barcode.quantity, d.sellable]"
# [ 'Lux Soap 100 g', 72000, true ]
```

---

## 3.10 Batch tools

**Why.** A price list from a supplier changes 300 prices at once. Two properties matter: all or nothing (one wrong line must not leave half the shop repriced), and one revision for the whole batch, so terminals fetch it as one change.

**The code to understand:** `batchPrice` in `product.service.ts`.

```ts
  // All prices change, or none: one unknown variant stops the whole batch.
  async batchPrice(ctx: RequestContext, items: { variantId: string; price: number }[]) {
    const shopId = ctx.shopId!;
    return this.writer.write(shopId, async (tx, rev) => {
      const ids = items.map((i) => i.variantId);
      const found = await tx.select().from(variants).where(and(eq(variants.shopId, shopId), inArray(variants.id, ids), isNull(variants.deletedAt)));
      if (found.length !== new Set(ids).size) throw new AppError('VALIDATION', [{ path: 'items', message: 'unknown variant in the list' }]);
      const changes = [];
      for (const item of items) {
        const before = found.find((v) => v.id === item.variantId)!;
        if (before.price === item.price) continue;
        await tx.update(variants).set({ price: item.price, rev, version: sql`${variants.version} + 1`, updatedAt: new Date() }).where(eq(variants.id, item.variantId));
        changes.push({ variantId: item.variantId, before: before.price, after: item.price });
      }
      await this.audit.record(ctx, { action: 'variant.batch_price', entity: 'variant', after: changes }, tx);
      return { changed: changes.length };
    });
  }
```

**Written the same way:** `batchStatus` just below it, which puts many products on or off sale. Routes: `POST /products/batch/price` and `POST /products/batch/status`.

**Check**

```bash
curl -s -X POST localhost:3000/v1/products/batch/price "${WEB[@]}" \
  -d "{\"items\":[{\"variantId\":\"$V\",\"price\":6000},{\"variantId\":\"00000000-0000-4000-8000-000000000000\",\"price\":1}]}"
# VALIDATION: unknown variant in the list. The price is still 5800.
curl -s -X POST localhost:3000/v1/products/batch/price "${WEB[@]}" -d "{\"items\":[{\"variantId\":\"$V\",\"price\":6000}]}"
# {"ok":true,"data":{"changed":1}}
```

---

## 3.11 Sync to terminals

**Why.** The other half of step 3.2. The terminal sends back the cursor it got last time and receives only the rows that changed since, deleted ones included. Three things in this file are worth understanding:

1. **The cursor is a position, not a number.** One import can stamp 20,000 rows with the same rev. "Everything after rev 41" could then not be cut into pages. "Everything after (rev 41, id X)" can.
2. **Parents before children.** A variant is only sent once there are no more products to send, so the terminal can save each row as it arrives.
3. **One snapshot.** All five queries of one answer run in a single read-only transaction, so the answer describes one moment.

**The file to understand:** `src/v1/catalogue/sync/catalogue-sync.service.ts`.

```ts
import { Injectable } from '@nestjs/common';
import { and, eq, gt, or, sql } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { AppError } from '../../../common/app-error.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { categories } from '../category/schemas/category.schema.js';
import { barcodes, products, variants } from '../product/schemas/product.schema.js';
import { units } from '../unit/schemas/unit.schema.js';

// "Give me what changed since I last asked."
//
// The terminal keeps a cursor and sends it back each time. For each kind of row the cursor
// remembers the last row the terminal received, as [rev, id]. Rows come out ordered by
// (rev, id), so "everything after [rev, id]" is exact, even when one change touched 5,000 rows
// that all share one rev.
//
// The order of the kinds matters: a product needs its unit and category, a variant its product,
// a barcode its variant. A later kind is only sent once the earlier kinds have nothing left,
// so the terminal can always save a row the moment it arrives.
const KINDS = [
  { key: 'units', table: units },
  { key: 'categories', table: categories },
  { key: 'products', table: products },
  { key: 'variants', table: variants },
  { key: 'barcodes', table: barcodes },
] as const;

type Kind = (typeof KINDS)[number]['key'];
type Position = [rev: number, id: string];
type Cursor = Record<Kind, Position>;

const START: Position = [0, '00000000-0000-0000-0000-000000000000'];
const UUID = /^[0-9a-f-]{36}$/i;

function decode(cursor?: string): Cursor {
  if (!cursor) return { units: START, categories: START, products: START, variants: START, barcodes: START };
  try {
    const c = JSON.parse(Buffer.from(cursor, 'base64url').toString());
    for (const { key } of KINDS) {
      const [rev, id] = c[key];
      if (!Number.isInteger(rev) || rev < 0 || !UUID.test(id)) throw new Error();
    }
    return c;
  } catch {
    throw new AppError('VALIDATION', [{ path: 'cursor', message: 'not a cursor this server gave out' }]);
  }
}

const encode = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString('base64url');

@Injectable()
export class CatalogueSyncService {
  constructor(@InjectDb() private readonly db: Db) {}

  async changes(shopId: string, cursor: string | undefined, limit: number) {
    const position = decode(cursor);
    const out: Record<Kind, unknown[]> = { units: [], categories: [], products: [], variants: [], barcodes: [] };
    let room = limit;
    let done = true;

    // One snapshot for the whole answer: every query below sees the database at the same moment.
    const rev = await this.db.transaction(
      async (tx) => {
        for (const { key, table } of KINDS) {
          const t = table as PgTable & { shopId: PgColumn; rev: PgColumn; id: PgColumn };
          const [afterRev, afterId] = position[key];
          // One more than we have room for, to learn whether this kind has more.
          const rows = (await tx
            .select()
            .from(t)
            .where(and(eq(t.shopId, shopId), or(gt(t.rev, afterRev), and(eq(t.rev, afterRev), gt(t.id, afterId)))))
            .orderBy(t.rev, t.id)
            .limit(room + 1)) as { rev: number; id: string }[];
          const page = rows.slice(0, room);
          out[key] = page;
          room -= page.length;
          if (page.length) position[key] = [page.at(-1)!.rev, page.at(-1)!.id];
          if (rows.length > page.length) {
            done = false;
            break; // this kind has more: later kinds wait for the next call
          }
        }
        const [shop] = (await tx.execute(sql`select catalogue_rev from shops where id = ${shopId}`)).rows as { catalogue_rev: string }[];
        return Number(shop?.catalogue_rev ?? 0);
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );

    // done: the terminal now has everything up to `rev`. Not done: call again with `cursor`.
    return { ...out, cursor: encode(position), done, rev };
  }
}
```

**Written around it:** `GET /catalogue/changes` in the controller, with `cursor` and `limit` (1 to 5000, default 2000).

**Check.** Run `pnpm push:listen` in a third terminal first.

```bash
curl -s localhost:3000/v1/catalogue/changes "${WEB[@]}" \
  | node -pe "const d=$J; [d.units.length, d.categories.length, d.products.length, d.variants.length, d.barcodes.length, d.done, d.rev]"
# [ 5, 1, 1, 1, 2, true, <rev> ]
CUR=$(curl -s localhost:3000/v1/catalogue/changes "${WEB[@]}" | node -pe "$J.cursor")
curl -s "localhost:3000/v1/catalogue/changes?cursor=$CUR" "${WEB[@]}" | node -pe "$J.variants.length"     # 0: nothing new
curl -s -X POST localhost:3000/v1/products/batch/price "${WEB[@]}" -d "{\"items\":[{\"variantId\":\"$V\",\"price\":6100}]}"
# the push:listen terminal prints: shop/<id> {"action":"catalogue.changed","payload":{"rev":...}}
curl -s "localhost:3000/v1/catalogue/changes?cursor=$CUR" "${WEB[@]}" | node -pe "$J.variants.map(v=>v.price)"   # [ 6100 ]
```

---

## 3.12 Pilot-size data

**Why.** The requirements promise 20,000 products. Find out now what that costs, not in the shop.

**The file to understand:** `scripts/seed-catalogue.ts`. It shows how to insert tens of thousands of rows: in slices of 1,000, inside one transaction and one revision.

**Written with it:** `scripts/sync-timing.ts`, which pulls the whole catalogue the way a terminal does on first start and times it.

**Commands and check**

```bash
pnpm seed:catalogue
# Added 20000 products in about 5 s. Shop DH01 now has about 20000 products, 26667 variants, 36667 barcodes.
pnpm sync:timing
# 42 calls, about 27 MB, 1.3 s on the build machine
curl -s -o /dev/null -w "%{time_total}s\n" "localhost:3000/v1/products?search=Tea%2019999" "${WEB[@]}"
# about 0.2 s. A barcode lookup takes about 0.005 s.
```

What the numbers say:

- **Search and lookup are fine** at pilot size with plain indexes.
- **The first sync is 27 MB.** On the shop's Wi-Fi that is nothing; on a weak mobile connection it is a minute or more. It happens once per terminal. The terminal chapter is to turn on gzip (text like this shrinks roughly tenfold) and drop columns the terminal does not need.
- **After that a price change is one row.**

---

## 3.13 The tests

**The file to understand:** `test/catalogue.e2e-spec.ts`. Like chapter 2's, it reads as a story. The helper `pull()` near the top fetches the catalogue page by page exactly as a terminal will.

`test/global-setup.ts` was extended to empty the five new tables.

**What the 24 tests cover**

| Area | Outcomes |
| --- | --- |
| Set-up | a new shop starts with five units at revision 1 |
| Units | create; name taken in any letter case, on create and on rename; version check |
| Categories | created in order; name taken; reorder; unknown id in a reorder; delete when empty; the name is free again |
| Products | simple product with unit and carton barcodes; generated barcode is valid and never repeats; several variants, default first; ten kinds of bad input, each refused and nothing saved; taken barcode names the product that has it; short code taken |
| Shops apart | another shop sees nothing, may use the same barcode, and cannot use this shop's category |
| Permissions | a cashier on the POS reads and looks up, but cannot create or delete |
| Finding | by English name, Bangla name, short code, barcode; `%` is searched as a character; category and status filters; paging; page size limit; what a barcode sells; unknown and malformed codes |
| Editing | version check on product and variant; an edit changes only what was sent; price change in the audit trail; default moves to another variant; default and last variant protected; a deleted variant's barcode is free again; add and remove a barcode; category and unit in use are protected; a weight product cannot move to a piece unit |
| Batch | prices change all or none, in one revision; off sale and back; unknown product stops the batch |
| Sync | full catalogue in pages of 4, parents before children, nothing twice; then only what changed; deletions arrive as deleted; twenty simultaneous creates get twenty revisions and twenty different barcodes; bad cursor; another shop's feed; devices are told after each change |

**Check for the whole chapter**

```bash
pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e     # 7 unit tests, 50 end-to-end tests
```

---

## Routes added in this chapter

Reading needs a shop only. Changing needs `PRODUCTS_EDIT`.

| Route | Notes |
| --- | --- |
| `GET /v1/catalogue/changes?cursor=&limit=` | The sync feed |
| `GET /v1/catalogue/lookup/:code` | What a barcode sells |
| `GET /v1/units`, `POST`, `PATCH /:id`, `DELETE /:id` | A unit in use cannot be deleted |
| `GET /v1/categories`, `POST`, `PATCH /:id`, `DELETE /:id` | A category with products cannot be deleted |
| `PUT /v1/categories/order` | `{ ids }` in the wanted order |
| `GET /v1/products?search=&categoryId=&status=&page=&pageSize=` | |
| `GET /v1/products/:id` | With variants and their barcodes |
| `POST /v1/products` | Product, variants and barcodes in one request; all or nothing |
| `PATCH /v1/products/:id`, `DELETE /v1/products/:id` | |
| `POST /v1/products/:id/variants`, `PATCH /v1/variants/:id`, `DELETE /v1/variants/:id` | |
| `POST /v1/variants/:id/barcodes`, `DELETE /v1/barcodes/:id` | Leave out the code to have one generated |
| `POST /v1/products/batch/price`, `POST /v1/products/batch/status` | All change or none; one revision |

## Versions pinned in this chapter

No new packages. Everything runs on what chapters 1 and 2 installed.

## Alternatives rejected

| Instead of | I considered | Why not |
| --- | --- | --- |
| A revision counter per shop | Sync by `updatedAt` timestamp | Two changes saved close together can finish in a different order than their timestamps, and a terminal that asked in between misses one for ever. A counter raised under a row lock has no such gap |
| Changes-only feed | GPOS's "clear cache and reload" push | A full reload of 20,000 products after every price change; on a Bangladesh connection that is the shop standing still |
| Cursor as a position (rev, id) per kind of row | One number, "everything after rev N" | One import puts thousands of rows in one rev, and a page cannot be cut inside a rev |
| Marking rows deleted | Removing rows | A terminal can only be told "this is gone" if the row still exists to carry the message. The partial unique indexes give the barcode or name back at once |
| A barcode table with a quantity | Barcode columns on the variant (unit, inner, carton) | Any number of barcodes per variant, each with its own quantity and optional pack price, and one unique index over all of them |
| Quantity in thousandths, as an integer | Decimals | 1.005 kg is 1005; no rounding drift. The same rule the requirements set for all quantities |
| Catalogue changes one at a time per shop | No lock | It is what makes the revision order true. It only affects back-office edits; selling never takes this lock |
| Products belonging to a shop, with `sourceId` for pushed copies | One catalogue owned by the owner, shared live | The requirements describe pushing to each shop as a tracked task, and a shop must keep working alone. `sourceId` is the hook for that chapter |
| `ILIKE` search | Postgres full-text or trigram index | 0.2 s at 20,000 products is enough for a back-office list. The terminal searches its local copy, not this |
| Prefix 29 for generated barcodes | Any free number | 20 to 29 are the in-store range of EAN-13; 20 to 28 stay free for the label scale's weight and price codes |
| One controller for the catalogue | A controller per table | The routes share one permission rule (read: any employee; change: `PRODUCTS_EDIT`) and are easier to see in one place |

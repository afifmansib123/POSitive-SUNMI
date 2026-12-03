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
    // Set when the product is tied to the owner's list (chapter 38): the id of the same product
    // in the shop that keeps the list. Written by a push and by nothing else.
    sourceId: uuid(),
    // Set when an import made the product (chapter 24): the run it came from, so a trial run can be wiped.
    importId: uuid(),
    rev: bigint({ mode: 'number' }).notNull(),
    deletedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    uniqueIndex('products_shop_short_code').on(t.shopId, sql`upper(${t.shortCode})`).where(sql`${t.deletedAt} is null`),
    index('products_shop_rev').on(t.shopId, t.rev, t.id),
    index('products_shop_category').on(t.shopId, t.categoryId),
    index('products_import').on(t.importId).where(sql`${t.importId} is not null`),
    index('products_source').on(t.shopId, t.sourceId).where(sql`${t.sourceId} is not null`),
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
    sourceId: uuid(), // the same variant in the owner's list, as on the product (chapter 38)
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

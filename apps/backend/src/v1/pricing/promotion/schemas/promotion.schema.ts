import { bigint, index, integer, pgTable, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import { baseColumns } from '../../../../db/columns.js';
import { categories } from '../../../catalogue/category/schemas/category.schema.js';
import { products, variants } from '../../../catalogue/product/schemas/product.schema.js';
import { shops } from '../../../organization/shop/schemas/shop.schema.js';

// A promotion is a price cut that applies by itself between two moments.
//   special_price     named variants sell at a fixed price
//   product_percent   named products are x% off
//   category_percent  named categories are x% off
//   order_percent     the whole order is x% off
// There is no status column. Pending, running and finished are read off the two dates,
// so a promotion starts and ends on time on a terminal that has been offline all week.
export const promotions = pgTable(
  'promotions',
  {
    ...baseColumns,
    shopId: uuid().notNull().references(() => shops.id),
    type: varchar({ length: 20 }).notNull(),
    name: varchar({ length: 80 }).notNull(),
    percent: integer(), // whole number 1-99; empty for special_price
    // When two promotions take the same amount off a line, the lower number wins.
    priority: integer().notNull().default(100),
    startsAt: timestamp({ withTimezone: true }).notNull(),
    endsAt: timestamp({ withTimezone: true }), // empty = until someone ends it
    rev: bigint({ mode: 'number' }).notNull(),
    deletedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index('promotions_shop_rev').on(t.shopId, t.rev, t.id), index('promotions_shop_dates').on(t.shopId, t.startsAt, t.endsAt)],
);

// What a promotion covers. Exactly one of the three ids is set, by the promotion's type.
export const promotionItems = pgTable(
  'promotion_items',
  {
    id: uuid().primaryKey().defaultRandom(),
    shopId: uuid().notNull().references(() => shops.id),
    promotionId: uuid().notNull().references(() => promotions.id),
    variantId: uuid().references(() => variants.id),
    productId: uuid().references(() => products.id),
    categoryId: uuid().references(() => categories.id),
    price: bigint({ mode: 'number' }), // special_price only: poisha for one unit
    rev: bigint({ mode: 'number' }).notNull(),
    deletedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    index('promotion_items_shop_rev').on(t.shopId, t.rev, t.id),
    index('promotion_items_promotion').on(t.promotionId),
    index('promotion_items_variant').on(t.variantId),
    index('promotion_items_product').on(t.productId),
    index('promotion_items_category').on(t.categoryId),
  ],
);

export type Promotion = typeof promotions.$inferSelect;

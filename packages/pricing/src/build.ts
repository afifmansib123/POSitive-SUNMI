import type { PriceData, PromotionData, PromotionType, Regime, Status } from './types.js';

// The rows a terminal holds after syncing (chapter 3's feed), or the rows the backend loads.
// Only the columns pricing needs are named; extra columns are ignored.
type Deletable = { deletedAt?: string | Date | null };
export interface CatalogueRows {
  vatItems: (Deletable & { id: string; key: string; rate: number; sdRate: number; exempt: boolean })[];
  categories: (Deletable & { id: string; vatItemId: string | null })[];
  products: (Deletable & { id: string; categoryId: string; status: string })[];
  variants: (Deletable & { id: string; productId: string; price: number; status: string })[];
  barcodes: (Deletable & { id: string; variantId: string; quantity: number; packPrice: number | null })[];
  promotions: (Deletable & { id: string; type: string; priority: number; startsAt: string | Date; endsAt: string | Date | null; percent: number | null })[];
  promotionItems: (Deletable & { promotionId: string; variantId: string | null; productId: string | null; categoryId: string | null; price: number | null })[];
}

const iso = (t: string | Date) => new Date(t).toISOString();

// Turn catalogue rows into the price data the engine reads.
// The terminal and the backend both call this one function, so they cannot disagree about
// what "off sale" means or which promotion covers which product.
export function buildPriceData(rows: CatalogueRows, settings: { regime: Regime; pricesIncludeVat: boolean }): PriceData {
  const live = <T extends Deletable>(xs: T[]) => xs.filter((x) => !x.deletedAt);
  const products = new Map(live(rows.products).map((p) => [p.id, p]));

  const data: PriceData = { settings, vatItems: {}, categories: {}, variants: {}, barcodes: {}, promotions: [] };
  for (const v of live(rows.vatItems)) data.vatItems[v.id] = { id: v.id, key: v.key, rate: v.rate, sdRate: v.sdRate, exempt: v.exempt };
  for (const c of live(rows.categories)) data.categories[c.id] = { vatItemId: c.vatItemId };
  for (const v of live(rows.variants)) {
    const product = products.get(v.productId);
    if (!product) continue; // its product is gone: the variant cannot be sold
    // A variant sells only when it and its product are both on sale.
    const status: Status = v.status === 'on_sale' && product.status === 'on_sale' ? 'on_sale' : 'off_sale';
    data.variants[v.id] = { id: v.id, productId: v.productId, categoryId: product.categoryId, price: v.price, status };
  }
  for (const b of live(rows.barcodes)) data.barcodes[b.id] = { id: b.id, variantId: b.variantId, quantity: b.quantity, packPrice: b.packPrice };

  const items = live(rows.promotionItems);
  for (const p of live(rows.promotions)) {
    const mine = items.filter((i) => i.promotionId === p.id);
    const promotion: PromotionData = {
      id: p.id, type: p.type as PromotionType, priority: p.priority, startsAt: iso(p.startsAt), endsAt: p.endsAt ? iso(p.endsAt) : null,
    };
    if (p.percent !== null) promotion.percent = p.percent;
    if (p.type === 'special_price') promotion.prices = Object.fromEntries(mine.filter((i) => i.variantId && i.price !== null).map((i) => [i.variantId!, i.price!]));
    if (p.type === 'product_percent') promotion.productIds = mine.map((i) => i.productId).filter((id): id is string => Boolean(id)).sort();
    if (p.type === 'category_percent') promotion.categoryIds = mine.map((i) => i.categoryId).filter((id): id is string => Boolean(id)).sort();
    data.promotions.push(promotion);
  }
  data.promotions.sort((a, b) => (a.id < b.id ? -1 : 1));
  return data;
}

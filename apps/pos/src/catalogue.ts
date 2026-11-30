import { buildPriceData, priceCart, type Cart, type CatalogueRows, type PricingResult, type Regime } from '@positive/pricing';
import { one, rows } from './db';

export interface Found {
  barcodeId: string | null;
  variantId: string;
  productId: string;
  name: string;
  nameBn: string | null;
  variantName: string;
  price: number;
  quantity: number; // thousandths one scan sells: 1000, or a pack's
  packPrice: number | null;
  status: string;
  unit: string; // the unit's symbol: pc, kg
  allowsDecimal: number; // 1 when the unit may be sold in fractions (kg), 0 when only whole (pc)
  priceMethod: string; // piece | weight: a weighed item has no quantity until someone weighs it
  gramsPerUnit: number | null; // kg: 1000, g: 1; null for a unit that is not a weight
}
const FOUND = `v.id as variantId, p.id as productId, p.name as name, p.name_bn as nameBn, v.name as variantName, v.price as price,
  case when v.status = 'on_sale' and p.status = 'on_sale' then 'on_sale' else 'off_sale' end as status,
  (select symbol from units where id = p.unit_id) as unit, (select allows_decimal from units where id = p.unit_id) as allowsDecimal,
  p.price_method as priceMethod, (select grams_per_unit from units where id = p.unit_id) as gramsPerUnit`;

// What a scan sells (POS-023: always from the local catalogue, never the backend).
// One index lookup on barcodes.code, then two rows by primary key.
export function byBarcode(code: string): Found | undefined {
  return one<Found>(
    `select b.id as barcodeId, b.quantity as quantity, b.pack_price as packPrice, ${FOUND}
     from barcodes b join variants v on v.id = b.variant_id join products p on p.id = v.product_id where b.code = ?`, [code]);
}

// An item by its id, for a basket that is brought back (a parked sale): the same row a scan
// would have found, with the pack it was scanned as when there was one.
export function byVariant(variantId: string, packBarcodeId?: string): Found | undefined {
  if (packBarcodeId) {
    const pack = one<Found>(
      `select b.id as barcodeId, b.quantity as quantity, b.pack_price as packPrice, ${FOUND}
       from barcodes b join variants v on v.id = b.variant_id join products p on p.id = v.product_id where b.id = ? and v.id = ?`, [packBarcodeId, variantId]);
    if (pack) return pack;
  }
  return one<Found>(`select null as barcodeId, 1000 as quantity, null as packPrice, ${FOUND} from variants v join products p on p.id = v.product_id where v.id = ?`, [variantId]);
}

// A label from the shop's label scale (POS-025): an EAN-13 that says "this item, this many
// grams". Two settings describe it (chapter 21): the two digits such labels start with, and how
// many digits name the item. What is left before the check digit is the weight in grams.
//   21 01234 01250 7   prefix 21, item 01234, 1250 g
// The item's digits are looked up among the barcodes, like any code: the shop gives each
// weighed product the number its scale prints as one more barcode.
// `quantity` of what comes back is the weight, in thousandths of the product's unit.
export type Label = { found: Found; grams: number } | { problem: 'check_digit' | 'unknown_item' | 'not_weighed' | 'no_weight' };
export function byLabel(code: string): Label | null {
  const prefix = setting('scale.weight_label_prefix', '') as string;
  if (!prefix || !/^\d{13}$/.test(code) || !code.startsWith(prefix)) return null;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(code[i]) * (i % 2 === 0 ? 1 : 3);
  if ((10 - (sum % 10)) % 10 !== Number(code[12])) return { problem: 'check_digit' };
  const digits = setting('scale.weight_label_item_digits', 5) as number;
  const found = byBarcode(code.slice(2, 2 + digits));
  if (!found) return { problem: 'unknown_item' };
  if (!found.gramsPerUnit) return { problem: 'not_weighed' };
  const grams = Number(code.slice(2 + digits, 12));
  if (!grams) return { problem: 'no_weight' };
  // Whole-number arithmetic: grams to thousandths of the unit. 1250 g of a kg item is 1250; of a g item, 1,250,000.
  return { found: { ...found, quantity: Math.round((grams * 1000) / found.gramsPerUnit) }, grams };
}

// What the cashier keys instead of scanning: a short code such as ONION.
export function byShortCode(code: string): Found | undefined {
  return one<Found>(
    `select null as barcodeId, 1000 as quantity, null as packPrice, ${FOUND}
     from products p join variants v on v.product_id = p.id and v.is_default = 1 where p.short_code = ?`, [code.toUpperCase()]);
}

// Search by name, in Bangla or English (POS-027).
// The inner query walks the product names and STOPS at the first `limit` matches; only those
// are then joined to their variant and sorted. (A first version sorted every match of the whole
// table before cutting it to thirty: 0.4 seconds a search on a V2s. Measured in bench.ts.)
export function search(text: string, limit = 30): Found[] {
  const like = `%${text.replace(/[%_]/g, '')}%`;
  return rows<Found>(
    `select null as barcodeId, 1000 as quantity, null as packPrice, ${FOUND}
     from (select * from products where name like ? or name_bn like ? limit ?) p
     join variants v on v.product_id = p.id and v.is_default = 1 order by p.name`, [like, like, limit]);
}

const setting = (key: string, fallback?: unknown) => { const r = one<{ value: string }>('select value from settings where key = ?', [key]); return r ? JSON.parse(r.value) : fallback; };
const marks = (n: number) => Array(n).fill('?').join(', ');

// Price a cart from the local database with the shared engine.
// It reads only the rows this cart touches, hands them to buildPriceData and priceCart - the
// same two functions the backend calls in PricingService.price (chapter 4, step 4.13). The
// backend reads those rows from Postgres, the terminal from SQLite; everything after is one code.
export function priceLocally(cart: Cart): PricingResult {
  const variantIds = [...new Set(cart.lines.flatMap((l) => (l.variantId ? [l.variantId] : [])))];
  const barcodeIds = [...new Set(cart.lines.flatMap((l) => (l.packBarcodeId ? [l.packBarcodeId] : [])))];
  const variants = variantIds.length ? rows<CatalogueRows['variants'][number]>(`select id, product_id as productId, price, status from variants where id in (${marks(variantIds.length)})`, variantIds) : [];
  const productIds = [...new Set(variants.map((v) => v.productId))];
  const products = productIds.length ? rows<CatalogueRows['products'][number]>(`select id, category_id as categoryId, status from products where id in (${marks(productIds.length)})`, productIds) : [];
  const categoryIds = [...new Set(products.map((p) => p.categoryId))];
  const categories = categoryIds.length ? rows<CatalogueRows['categories'][number]>(`select id, vat_item_id as vatItemId from categories where id in (${marks(categoryIds.length)})`, categoryIds) : [];
  const barcodes = barcodeIds.length ? rows<CatalogueRows['barcodes'][number]>(`select id, variant_id as variantId, quantity, pack_price as packPrice from barcodes where id in (${marks(barcodeIds.length)})`, barcodeIds) : [];
  const vatItems = rows<any>('select id, key, rate, sd_rate as sdRate, exempt from vat_items').map((v) => ({ ...v, exempt: Boolean(v.exempt) }));
  // Promotions are few; the ones running at the moment of the sale, with all their items.
  const promotions = rows<CatalogueRows['promotions'][number]>(
    'select id, type, priority, starts_at as startsAt, ends_at as endsAt, percent from promotions where starts_at <= ? and (ends_at is null or ends_at > ?)', [cart.at, cart.at]);
  const promotionItems = promotions.length
    ? rows<CatalogueRows['promotionItems'][number]>(`select promotion_id as promotionId, variant_id as variantId, product_id as productId, category_id as categoryId, price from promotion_items where promotion_id in (${marks(promotions.length)})`, promotions.map((p) => p.id))
    : [];
  const data = buildPriceData({ vatItems, categories, products, variants, barcodes, promotions, promotionItems }, { regime: setting('tax.regime') as Regime, pricesIncludeVat: setting('tax.prices_include_vat') as boolean });
  return priceCart(cart, data);
}

// The VAT an item not in the catalogue can carry: the shop's VAT items. `usual` is the one the
// shop's regime gives an item that names none.
export const vatChoices = () => {
  const regime = setting('tax.regime', 'standard') as string;
  return rows<{ id: string; key: string; rate: number; exempt: number }>('select id, key, rate, exempt from vat_items order by exempt, rate desc').map((v) => ({ ...v, usual: v.key === regime }));
};

export const counts = () =>
  Object.fromEntries(['products', 'variants', 'barcodes', 'categories', 'promotions', 'payment_methods', 'stock_levels'].map((t) => [t, one<{ n: number }>(`select count(*) as n from ${t}`)!.n]));

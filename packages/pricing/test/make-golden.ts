// Writes golden/cases.json: carts with the result the engine gives for them today.
//   pnpm --filter @positive/pricing golden
// The file is committed. The package's tests replay it, and the Android app will replay the same
// file, so the terminal and the backend provably price alike. Run this again only when the rules
// change on purpose, and read the diff of cases.json before committing it.
import { writeFileSync } from 'node:fs';
import { priceCart, type Cart, type PriceData, type PromotionData } from '../src/index.js';
import { AT, shop } from './fixtures.js';

const promo = (p: Partial<PromotionData> & Pick<PromotionData, 'id' | 'type'>): PromotionData => ({
  priority: 100, startsAt: '2026-11-01T00:00:00.000Z', endsAt: null, ...p,
});
const promotions: PromotionData[] = [
  promo({ id: 'special', type: 'special_price', prices: { soap: 4500 } }),
  promo({ id: 'cola10', type: 'product_percent', percent: 10, productIds: ['p-cola'] }),
  promo({ id: 'grocery5', type: 'category_percent', percent: 5, categoryIds: ['grocery'] }),
  promo({ id: 'ended', type: 'category_percent', percent: 50, categoryIds: ['grocery'], endsAt: '2026-11-15T00:00:00.000Z' }),
];
const basket: Cart['lines'] = [
  { id: '1', variantId: 'soap', quantity: 3000 },
  { id: '2', variantId: 'cola', quantity: 48000, packBarcodeId: 'cola-carton' },
  { id: '3', variantId: 'onion', quantity: 1005 },
  { id: '4', variantId: 'rice', quantity: 2000 },
  { id: '5', variantId: 'attar', quantity: 1000 },
  { id: '6', quantity: 2000, open: { name: 'Paper bag', price: 500 } },
];

const cases: { name: string; data: PriceData; cart: Cart }[] = [
  { name: 'one item, prices include 15% VAT', data: shop(), cart: { at: AT, lines: [{ id: '1', variantId: 'soap', quantity: 1000 }] } },
  { name: 'mixed basket, standard regime, no promotions', data: shop(), cart: { at: AT, lines: basket } },
  { name: 'mixed basket, trading-stage regime, VAT added on top', data: shop({ regime: 'trading_stage', pricesIncludeVat: false }), cart: { at: AT, lines: basket } },
  { name: 'mixed basket with promotions', data: { ...shop(), promotions }, cart: { at: AT, lines: basket } },
  { name: 'promotions plus a 10% whole-order promotion', data: { ...shop(), promotions: [...promotions, promo({ id: 'order10', type: 'order_percent', percent: 10 })] }, cart: { at: AT, lines: basket } },
  { name: 'cashier discounts on a line and on the order', data: { ...shop(), promotions }, cart: { at: AT, lines: [{ ...basket[0]!, discount: { type: 'percent', value: 10 } }, basket[3]!, { ...basket[4]!, discount: { type: 'amount', value: 3000 } }], discount: { type: 'amount', value: 2500 } } },
  { name: 'price changed at the till', data: { ...shop(), promotions }, cart: { at: AT, lines: [{ id: '1', variantId: 'soap', quantity: 2000, manualPrice: 5000 }, basket[2]!] } },
  { name: 'order discount of 100%', data: shop(), cart: { at: AT, lines: basket, discount: { type: 'percent', value: 100 } } },
  { name: 'three lines that do not divide evenly', data: shop(), cart: { at: AT, lines: [{ id: '1', variantId: 'soap', quantity: 1000, manualPrice: 3333 }, { id: '2', variantId: 'cola', quantity: 1000, manualPrice: 3333 }, { id: '3', variantId: 'onion', quantity: 1000, manualPrice: 3334 }], discount: { type: 'percent', value: 10 } } },
  { name: 'an unknown item and an off-sale item among good ones', data: shop(), cart: { at: AT, lines: [{ id: 'x', variantId: 'gone', quantity: 1000 }, { id: 'y', variantId: 'old', quantity: 1000 }, basket[0]!] } },
  { name: 'a sale before the promotions start', data: { ...shop(), promotions }, cart: { at: '2026-10-31T23:59:59.999Z', lines: basket } },
  { name: 'large quantities and prices', data: (() => { const d = shop(); d.variants.rice!.price = 99_999_999; return d; })(), cart: { at: AT, lines: [{ id: '1', variantId: 'rice', quantity: 99_000 }] } },
];

const out = cases.map((c) => ({ ...c, expected: priceCart(c.cart, c.data) }));
writeFileSync(new URL('../golden/cases.json', import.meta.url), JSON.stringify(out, null, 2) + '\n');
console.log(`wrote ${out.length} cases to golden/cases.json`);

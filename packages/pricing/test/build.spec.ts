import { buildPriceData, priceCart, type CatalogueRows } from '../src/index.js';

const rows = (): CatalogueRows => ({
  vatItems: [{ id: 'std', key: 'standard', rate: 1500, sdRate: 0, exempt: false }, { id: 'gone', key: 'custom_x', rate: 500, sdRate: 0, exempt: false, deletedAt: '2026-11-01T00:00:00Z' }],
  categories: [{ id: 'c1', vatItemId: null }],
  products: [{ id: 'p1', categoryId: 'c1', status: 'on_sale' }, { id: 'p2', categoryId: 'c1', status: 'off_sale' }, { id: 'p3', categoryId: 'c1', status: 'on_sale', deletedAt: new Date() }],
  variants: [
    { id: 'v1', productId: 'p1', price: 1000, status: 'on_sale' },
    { id: 'v1b', productId: 'p1', price: 1200, status: 'off_sale' },
    { id: 'v2', productId: 'p2', price: 2000, status: 'on_sale' },
    { id: 'v3', productId: 'p3', price: 3000, status: 'on_sale' },
    { id: 'v4', productId: 'p1', price: 4000, status: 'on_sale', deletedAt: '2026-11-01T00:00:00Z' },
  ],
  barcodes: [{ id: 'b1', variantId: 'v1', quantity: 12000, packPrice: 11000 }],
  promotions: [
    { id: 'pr1', type: 'special_price', priority: 100, startsAt: new Date('2026-11-01T00:00:00Z'), endsAt: null, percent: null },
    { id: 'pr2', type: 'product_percent', priority: 100, startsAt: '2026-11-01T00:00:00.000Z', endsAt: '2026-12-31T00:00:00.000Z', percent: 10 },
    { id: 'pr3', type: 'order_percent', priority: 100, startsAt: '2026-11-01T00:00:00.000Z', endsAt: null, percent: 5, deletedAt: '2026-11-02T00:00:00Z' },
  ],
  promotionItems: [
    { promotionId: 'pr1', variantId: 'v1', productId: null, categoryId: null, price: 900 },
    { promotionId: 'pr2', variantId: null, productId: 'p1', categoryId: null, price: null },
    { promotionId: 'pr2', variantId: null, productId: 'p2', categoryId: null, price: null, deletedAt: '2026-11-03T00:00:00Z' },
  ],
});

describe('buildPriceData', () => {
  const data = buildPriceData(rows(), { regime: 'standard', pricesIncludeVat: true });
  it('leaves out everything that was deleted', () => {
    expect(Object.keys(data.vatItems)).toEqual(['std']);
    expect(Object.keys(data.variants).sort()).toEqual(['v1', 'v1b', 'v2']); // v3: product deleted; v4: variant deleted
    expect(data.promotions.map((p) => p.id)).toEqual(['pr1', 'pr2']);
    expect(data.promotions[1]!.productIds).toEqual(['p1']);
  });
  it('a variant sells only when it and its product are on sale', () => {
    expect([data.variants.v1!.status, data.variants.v1b!.status, data.variants.v2!.status]).toEqual(['on_sale', 'off_sale', 'off_sale']);
  });
  it('accepts dates as Date objects or as text and gives the engine text', () => {
    expect(data.promotions[0]).toMatchObject({ startsAt: '2026-11-01T00:00:00.000Z', endsAt: null, prices: { v1: 900 } });
  });
  it('produces data the engine can price with', () => {
    const r = priceCart({ at: '2026-12-01T00:00:00.000Z', lines: [{ id: 'a', variantId: 'v1', quantity: 2000 }] }, data);
    // special price 900 takes 200 off 2000; 10% takes 200 too: a tie, and 'pr1' comes first
    expect(r.lines[0]).toMatchObject({ gross: 2000, promotionId: 'pr1', promotionDiscount: 200 });
  });
  it('reads the sale time as a moment, whatever time zone it is written in', () => {
    // pr2 ends 2026-12-31T00:00Z. 05:59 in Dhaka on the 31st is 23:59Z on the 30th: still running.
    const line = { id: 'a', variantId: 'v1', quantity: 1000, manualPrice: undefined };
    const noSpecial = { ...data, promotions: data.promotions.filter((p) => p.id === 'pr2') };
    expect(priceCart({ at: '2026-12-31T05:59:00+06:00', lines: [line] }, noSpecial).lines[0]!.promotionId).toBe('pr2');
    expect(priceCart({ at: '2026-12-31T06:00:00+06:00', lines: [line] }, noSpecial).lines[0]!.promotionId).toBe(null);
  });
});

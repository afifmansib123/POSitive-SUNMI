import { checkDiscountLimits, comparePricing, priceCart, PricingError, verifyResult, type Cart, type DiscountLimits, type PromotionData } from '../src/index.js';
import { AT, shop } from './fixtures.js';

const cart = (lines: Cart['lines'], over: Partial<Cart> = {}): Cart => ({ at: AT, lines, ...over });
const promo = (p: Partial<PromotionData> & Pick<PromotionData, 'id' | 'type'>): PromotionData => ({
  priority: 100, startsAt: '2026-11-01T00:00:00.000Z', endsAt: null, ...p,
});

describe('lines', () => {
  it('prices pieces, and takes 15% VAT out of the label price', () => {
    const r = priceCart(cart([{ id: 'a', variantId: 'soap', quantity: 2000 }]), shop());
    expect(r.lines[0]).toMatchObject({ price: 5500, per: 1000, gross: 11000, amount: 11000, vatRate: 1500, vat: 1435, base: 9565, total: 11000 });
    expect(r.totals).toMatchObject({ gross: 11000, vat: 1435, total: 11000 });
  });
  it('prices a weighed item to the gram', () => {
    const r = priceCart(cart([{ id: 'a', variantId: 'onion', quantity: 1005 }]), shop());
    expect(r.lines[0]!.gross).toBe(12060); // 1.005 kg at 120.00
  });
  it('uses the pack price when a carton barcode was scanned', () => {
    const r = priceCart(cart([{ id: 'a', variantId: 'cola', quantity: 48000, packBarcodeId: 'cola-carton' }]), shop());
    expect(r.lines[0]).toMatchObject({ price: 57600, per: 24000, gross: 115200 }); // 2 cartons; 48 single cans would be 120000
  });
  it('uses the unit price for a pack barcode that has no price of its own', () => {
    const r = priceCart(cart([{ id: 'a', variantId: 'soap', quantity: 6000, packBarcodeId: 'soap-six' }]), shop());
    expect(r.lines[0]).toMatchObject({ price: 5500, per: 1000, gross: 33000 });
  });
  it('flags a pack that does not fit the line and falls back to the unit price', () => {
    const r = priceCart(cart([{ id: 'a', variantId: 'cola', quantity: 25000, packBarcodeId: 'cola-carton' }]), shop());
    expect(r.problems).toEqual([{ lineId: 'a', code: 'pack_mismatch' }]);
    expect(r.lines[0]!.gross).toBe(62500);
  });
  it('leaves out unknown and off-sale items and names them', () => {
    const r = priceCart(cart([{ id: 'a', variantId: 'nope', quantity: 1000 }, { id: 'b', variantId: 'old', quantity: 1000 }, { id: 'c', variantId: 'soap', quantity: 1000 }]), shop());
    expect(r.problems).toEqual([{ lineId: 'a', code: 'not_found' }, { lineId: 'b', code: 'off_sale' }]);
    expect(r.lines.map((l) => l.id)).toEqual(['c']);
    expect(r.totals.total).toBe(5500);
  });
  it('prices an open item at what the cashier typed', () => {
    const r = priceCart(cart([{ id: 'a', quantity: 3000, open: { name: 'Paper bag', price: 500 } }]), shop());
    expect(r.lines[0]).toMatchObject({ variantId: null, gross: 1500, vatRate: 1500, total: 1500 });
  });
  it('uses the price the cashier changed, and marks the line', () => {
    const r = priceCart(cart([{ id: 'a', variantId: 'soap', quantity: 1000, manualPrice: 5000 }]), shop());
    expect(r.lines[0]).toMatchObject({ price: 5000, priceChanged: true, gross: 5000 });
  });
  it('refuses a cart that makes no sense', () => {
    const bad = (lines: Cart['lines'], over: Partial<Cart> = {}) => () => priceCart(cart(lines, over), shop());
    expect(bad([{ id: 'a', variantId: 'soap', quantity: 0 }])).toThrow(PricingError);
    expect(bad([{ id: 'a', variantId: 'soap', quantity: 1.5 }])).toThrow(PricingError);
    expect(bad([{ id: 'a', quantity: 1000 }])).toThrow(PricingError); // neither variant nor open
    expect(bad([{ id: 'a', variantId: 'soap', quantity: 1000 }, { id: 'a', variantId: 'cola', quantity: 1000 }])).toThrow(PricingError);
    expect(bad([{ id: 'a', variantId: 'soap', quantity: 1000, discount: { type: 'percent', value: 101 } }])).toThrow(PricingError);
    expect(bad([{ id: 'a', variantId: 'soap', quantity: 1000 }], { at: 'yesterday' })).toThrow(PricingError);
  });
});

describe('VAT', () => {
  it('follows the regime for categories that name no VAT item', () => {
    const standard = priceCart(cart([{ id: 'a', variantId: 'soap', quantity: 1000 }]), shop());
    const trading = priceCart(cart([{ id: 'a', variantId: 'soap', quantity: 1000 }]), shop({ regime: 'trading_stage' }));
    expect([standard.lines[0]!.vatRate, trading.lines[0]!.vatRate]).toEqual([1500, 750]);
  });
  it('adds VAT on top when prices do not include it', () => {
    const r = priceCart(cart([{ id: 'a', variantId: 'soap', quantity: 2000 }]), shop({ regime: 'trading_stage', pricesIncludeVat: false }));
    expect(r.lines[0]).toMatchObject({ amount: 11000, base: 11000, vat: 825, total: 11825 });
  });
  it('keeps exempt and supplementary-duty categories apart, per line and in the summary', () => {
    const r = priceCart(cart([
      { id: 'a', variantId: 'soap', quantity: 1000 },
      { id: 'b', variantId: 'rice', quantity: 1000 },
      { id: 'c', variantId: 'attar', quantity: 1000 },
    ]), shop());
    expect(r.lines.map((l) => [l.exempt, l.sd, l.vat])).toEqual([[false, 0, 717], [true, 0, 0], [false, 1818, 3000]]);
    expect(r.totals.byVat).toEqual([
      { vatItemId: 'luxury', vatRate: 1500, sdRate: 1000, exempt: false, base: 18182, sd: 1818, vat: 3000 },
      { vatItemId: 'std', vatRate: 1500, sdRate: 0, exempt: false, base: 4783, sd: 0, vat: 717 },
      { vatItemId: 'exempt', vatRate: 0, sdRate: 0, exempt: true, base: 45000, sd: 0, vat: 0 },
    ]);
    expect(r.totals.total).toBe(5500 + 45000 + 23000);
  });
});

describe('promotions', () => {
  const special = promo({ id: 'special', type: 'special_price', prices: { soap: 4500 } });
  const product = promo({ id: 'product', type: 'product_percent', percent: 10, productIds: ['p-soap'] });
  const category = promo({ id: 'category', type: 'category_percent', percent: 20, categoryIds: ['grocery'] });
  const order5 = promo({ id: 'order5', type: 'order_percent', percent: 5 });
  const soap2 = cart([{ id: 'a', variantId: 'soap', quantity: 2000 }]);
  const withPromos = (...promotions: PromotionData[]) => ({ ...shop(), promotions });

  it('applies the one promotion that is best for the customer', () => {
    // 2 soaps = 11000. special price 4500 takes 2000 off, 10% takes 1100, 20% takes 2200
    expect(priceCart(soap2, withPromos(special, product, category)).lines[0]).toMatchObject({ promotionId: 'category', promotionDiscount: 2200, amount: 8800 });
    expect(priceCart(soap2, withPromos(special, product)).lines[0]).toMatchObject({ promotionId: 'special', promotionDiscount: 2000 });
  });
  it('breaks a tie by priority, then by id, so every device picks the same one', () => {
    const a = promo({ id: 'a', type: 'product_percent', percent: 10, productIds: ['p-soap'], priority: 50 });
    const b = promo({ id: 'b', type: 'category_percent', percent: 10, categoryIds: ['grocery'], priority: 10 });
    expect(priceCart(soap2, withPromos(a, b)).lines[0]!.promotionId).toBe('b');
    expect(priceCart(soap2, withPromos({ ...b, priority: 50 }, a)).lines[0]!.promotionId).toBe('a');
  });
  it('ignores a special price that is higher than the list price', () => {
    const dear = promo({ id: 'dear', type: 'special_price', prices: { soap: 6000 } });
    expect(priceCart(soap2, withPromos(dear)).lines[0]).toMatchObject({ promotionId: null, promotionDiscount: 0 });
  });
  it('only applies a promotion while it runs', () => {
    const at = (time: string) => priceCart({ ...soap2, at: time }, withPromos(promo({ id: 'p', type: 'product_percent', percent: 10, productIds: ['p-soap'], startsAt: '2026-12-01T00:00:00.000Z', endsAt: '2026-12-02T00:00:00.000Z' }))).lines[0]!.promotionId;
    expect(at('2026-11-30T23:59:59.999Z')).toBeNull();
    expect(at('2026-12-01T00:00:00.000Z')).toBe('p'); // from the first moment
    expect(at('2026-12-01T23:59:59.999Z')).toBe('p');
    expect(at('2026-12-02T00:00:00.000Z')).toBeNull(); // not at the end moment itself
  });
  it('gives no promotion to a line whose price the cashier set, or to an open item', () => {
    const r = priceCart(cart([
      { id: 'a', variantId: 'soap', quantity: 1000, manualPrice: 5000 },
      { id: 'b', quantity: 1000, open: { name: 'Bag', price: 1000 } },
    ]), withPromos(category, order5));
    expect(r.lines[0]).toMatchObject({ promotionId: null, orderDiscount: 250 }); // the order promotion still applies to the changed line
    expect(r.lines[1]).toMatchObject({ promotionId: null, orderDiscount: 0, amount: 1000 }); // never to the open item
  });
  it('applies the best whole-order promotion after the line promotions', () => {
    const order8 = promo({ id: 'order8', type: 'order_percent', percent: 8 });
    const r = priceCart(soap2, withPromos(product, order5, order8));
    // 11000 - 10% = 9900; 8% of 9900 = 792
    expect(r.totals).toMatchObject({ promotionDiscount: 1100, orderPromotionId: 'order8', orderPromotionDiscount: 792, amount: 9108 });
  });
});

describe('discounts by the cashier', () => {
  it('takes a line discount off what is left after the promotion', () => {
    const data = { ...shop(), promotions: [promo({ id: 'p', type: 'product_percent', percent: 10, productIds: ['p-soap'] })] };
    const percent = priceCart(cart([{ id: 'a', variantId: 'soap', quantity: 2000, discount: { type: 'percent', value: 10 } }]), data);
    expect(percent.lines[0]).toMatchObject({ promotionDiscount: 1100, manualDiscount: 990, amount: 8910 });
    const amount = priceCart(cart([{ id: 'a', variantId: 'soap', quantity: 2000, discount: { type: 'amount', value: 500 } }]), data);
    expect(amount.lines[0]).toMatchObject({ manualDiscount: 500, amount: 9400 });
  });
  it('never takes more than the line is worth', () => {
    const r = priceCart(cart([{ id: 'a', variantId: 'cola', quantity: 1000, discount: { type: 'amount', value: 99999 } }]), shop());
    expect(r.lines[0]).toMatchObject({ manualDiscount: 2500, amount: 0, vat: 0, total: 0 });
  });
  it('spreads an order discount over the lines, remainder on the last', () => {
    const three = cart([
      { id: 'a', quantity: 1000, variantId: 'soap', manualPrice: 3333 },
      { id: 'b', quantity: 1000, variantId: 'cola', manualPrice: 3333 },
      { id: 'c', quantity: 1000, variantId: 'onion', manualPrice: 3334 },
    ], { discount: { type: 'percent', value: 10 } });
    const r = priceCart(three, shop());
    expect(r.lines.map((l) => l.orderDiscount)).toEqual([333, 333, 334]);
    expect(r.totals).toMatchObject({ orderDiscount: 1000, orderManualDiscount: 1000, amount: 9000 });
  });
  it('applies the order promotion first, then the cashier, each on what is left', () => {
    const data = { ...shop(), promotions: [promo({ id: 'o', type: 'order_percent', percent: 10 })] };
    const r = priceCart(cart([{ id: 'a', variantId: 'rice', quantity: 1000 }], { discount: { type: 'amount', value: 500 } }), data);
    expect(r.totals).toMatchObject({ orderPromotionDiscount: 4500, orderManualDiscount: 500, amount: 40000 });
  });
  it('ignores a discount on an open item and says so', () => {
    const r = priceCart(cart([{ id: 'a', quantity: 1000, open: { name: 'Bag', price: 1000 }, discount: { type: 'percent', value: 50 } }]), shop());
    expect(r.problems).toEqual([{ lineId: 'a', code: 'open_discount' }]);
    expect(r.lines[0]!.amount).toBe(1000);
  });
});

describe('role discount limits', () => {
  const limits: DiscountLimits = { itemPercent: 10, itemAmount: 10000, orderPercent: 5, orderAmount: 20000 };
  const check = (c: Cart, l = limits) => checkDiscountLimits(c, priceCart(c, shop()), l);
  it('passes discounts inside the limits', () => {
    expect(check(cart([{ id: 'a', variantId: 'rice', quantity: 1000, discount: { type: 'percent', value: 10 } }], { discount: { type: 'percent', value: 5 } }))).toEqual([]);
    expect(check(cart([{ id: 'a', variantId: 'rice', quantity: 1000, discount: { type: 'amount', value: 10000 } }], { discount: { type: 'amount', value: 20000 } }))).toEqual([]);
  });
  it('names each discount above a limit', () => {
    const v = check(cart([
      { id: 'a', variantId: 'rice', quantity: 1000, discount: { type: 'percent', value: 11 } },
      { id: 'b', variantId: 'rice', quantity: 1000, discount: { type: 'amount', value: 10001 } },
    ], { discount: { type: 'percent', value: 6 } }));
    expect(v).toEqual([
      { scope: 'item', lineId: 'a', kind: 'percent', limit: 10, value: 11 },
      { scope: 'item', lineId: 'b', kind: 'amount', limit: 10000, value: 10001 },
      { scope: 'order', kind: 'percent', limit: 5, value: 6 },
    ]);
  });
  it('treats null as no limit and 0 as no discount at all', () => {
    const c = cart([{ id: 'a', variantId: 'rice', quantity: 1000, discount: { type: 'percent', value: 90 } }]);
    expect(check(c, { itemPercent: null, itemAmount: null, orderPercent: null, orderAmount: null })).toEqual([]);
    expect(check(c, { itemPercent: 0, itemAmount: 0, orderPercent: 0, orderAmount: 0 })).toHaveLength(1);
  });
  it('does not count automatic promotions against the cashier', () => {
    const data = { ...shop(), promotions: [promo({ id: 'p', type: 'category_percent', percent: 50, categoryIds: ['staples'] }), promo({ id: 'o', type: 'order_percent', percent: 20 })] };
    const c = cart([{ id: 'a', variantId: 'rice', quantity: 1000 }]);
    expect(checkDiscountLimits(c, priceCart(c, data), { itemPercent: 0, itemAmount: 0, orderPercent: 0, orderAmount: 0 })).toEqual([]);
  });
});

describe('comparing two results', () => {
  const c = cart([{ id: 'a', variantId: 'soap', quantity: 1000 }, { id: 'b', variantId: 'cola', quantity: 2000 }]);
  const base = priceCart(c, shop());
  const changed = (edit: (d: ReturnType<typeof shop>) => void) => { const d = shop(); edit(d); return comparePricing(base, priceCart(c, d)); };
  it('finds nothing when both priced the same data', () => {
    expect(comparePricing(base, priceCart(c, shop()))).toEqual([]);
  });
  it('says why a line differs', () => {
    expect(changed((d) => { d.variants.soap!.price = 6000; })).toEqual([{ lineId: 'a', reason: 'price_changed', submitted: 5500, current: 6000 }]);
    expect(changed((d) => { d.promotions.push(promo({ id: 'new', type: 'product_percent', percent: 10, productIds: ['p-cola'] })); })).toEqual([{ lineId: 'b', reason: 'promotion_changed', submitted: null, current: 'new' }]);
    expect(changed((d) => { d.settings.regime = 'trading_stage'; }).map((x) => x.reason)).toEqual(['vat_changed', 'vat_changed']);
    expect(changed((d) => { d.variants.cola!.status = 'off_sale'; })).toEqual([{ lineId: 'b', reason: 'line_missing' }]);
  });
  it('catches a result whose own numbers were tampered with', () => {
    const forged = structuredClone(base);
    forged.lines[0]!.total = 1; forged.lines[0]!.amount = 1;
    expect(comparePricing(forged, base)).toEqual([{ lineId: 'a', reason: 'amount_mismatch', submitted: 1, current: 5500 }]);
    const forgedTotal = structuredClone(base);
    forgedTotal.totals.total = 1;
    expect(comparePricing(forgedTotal, base)).toEqual([{ reason: 'total_mismatch', submitted: 1, current: 10500 }]);
  });
});

describe('what must always hold, for 3,000 random carts', () => {
  let seed = 42;
  const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const pick = <T>(xs: T[]): T => xs[rnd(xs.length)]!;

  it('every part adds up, nothing is negative, and the same input always gives the same output', () => {
    const ids = ['soap', 'cola', 'onion', 'rice', 'attar'];
    for (let run = 0; run < 3000; run++) {
      const data = shop({ regime: pick(['standard', 'trading_stage'] as const), pricesIncludeVat: rnd(2) === 0 });
      data.promotions = [
        promo({ id: 's', type: 'special_price', prices: { soap: 1000 + rnd(6000), rice: 30000 + rnd(20000) } }),
        promo({ id: 'p', type: 'product_percent', percent: 1 + rnd(99), productIds: ['p-cola', 'p-attar'] }),
        promo({ id: 'c', type: 'category_percent', percent: 1 + rnd(99), categoryIds: ['grocery'] }),
        ...(rnd(2) ? [promo({ id: 'o', type: 'order_percent', percent: 1 + rnd(99) })] : []),
      ];
      const lines: Cart['lines'] = Array.from({ length: 1 + rnd(8) }, (_, i) => {
        if (rnd(10) === 0) return { id: `l${i}`, quantity: 1000 * (1 + rnd(3)), open: { name: 'x', price: rnd(50000) } };
        return {
          id: `l${i}`, variantId: pick(ids), quantity: rnd(3) === 0 ? 1 + rnd(5000) : 1000 * (1 + rnd(12)),
          ...(rnd(6) === 0 ? { manualPrice: rnd(60000) } : {}),
          ...(rnd(4) === 0 ? { discount: rnd(2) ? { type: 'percent' as const, value: rnd(101) } : { type: 'amount' as const, value: rnd(80000) } } : {}),
        };
      });
      const c: Cart = { at: AT, lines, ...(rnd(3) === 0 ? { discount: rnd(2) ? { type: 'percent', value: rnd(101) } : { type: 'amount', value: rnd(200000) } } : {}) };
      const r = priceCart(c, data);

      for (const l of r.lines) {
        expect(l.amount).toBe(l.gross - l.promotionDiscount - l.manualDiscount - l.orderDiscount);
        expect(l.base + l.sd + l.vat).toBe(l.total);
        if (data.settings.pricesIncludeVat) expect(l.total).toBe(l.amount);
        else expect(l.base).toBe(l.amount);
        for (const v of [l.gross, l.promotionDiscount, l.manualDiscount, l.orderDiscount, l.amount, l.base, l.sd, l.vat, l.total]) {
          expect(Number.isSafeInteger(v) && v >= 0).toBe(true);
        }
      }
      const sum = (k: 'gross' | 'amount' | 'base' | 'sd' | 'vat' | 'total' | 'orderDiscount') => r.lines.reduce((a, l) => a + l[k], 0);
      for (const k of ['gross', 'amount', 'base', 'sd', 'vat', 'total', 'orderDiscount'] as const) expect(r.totals[k]).toBe(sum(k));
      expect(r.totals.orderPromotionDiscount + r.totals.orderManualDiscount).toBe(r.totals.orderDiscount);
      expect(r.totals.byVat.reduce((a, v) => a + v.base + v.sd + v.vat, 0)).toBe(r.totals.total);
      // whatever the engine produces adds up by the independent check, and stops adding up the moment one number is touched
      expect(verifyResult(c, r)).toEqual(r.problems.map((p) => ({ lineId: p.lineId, field: 'line', expected: p.lineId, actual: null })).filter((i) => !r.lines.some((l) => l.id === i.lineId)));
      if (r.lines.length && r.problems.length === 0) {
        const bent = structuredClone(r);
        const victim = bent.lines[rnd(bent.lines.length)]!;
        const field = pick(['gross', 'promotionDiscount', 'manualDiscount', 'orderDiscount', 'amount', 'base', 'vat', 'total'] as const);
        victim[field] += 1;
        expect(verifyResult(c, bent).length).toBeGreaterThan(0);
      }
      // the engine is a pure function of plain data: a copy sent as JSON gives the identical result
      expect(priceCart(JSON.parse(JSON.stringify(c)), JSON.parse(JSON.stringify(data)))).toEqual(r);
    }
  });
});

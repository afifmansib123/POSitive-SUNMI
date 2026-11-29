# Chapter 4: Pricing engine and VAT

One function that turns a cart into numbers: the price of each line, its promotion, its discounts, its VAT, and the totals. The terminal runs it to price a sale; the backend runs the same code to check that sale. Around it: VAT items, automatic promotions, role discount limits, and a route that answers "is what the terminal computed still right?"

Tag `ch04`. A new shared package with 61 tests of its own, and 23 new end-to-end tests (73 in all).

**How to read this chapter.** As before: each step says why, gives the commands in order, shows one file in full, then lists the files written the same way so you can open and compare them, and ends with a check.

```bash
git diff --stat ch03 ch04      # every file this chapter added or changed
git show ch04:packages/pricing/src/engine.ts    # one file as this chapter left it
```

The chapter has two halves. Steps 4.1 to 4.8 build `packages/pricing`, which has no database and no server: you can do all of them with nothing running. Steps 4.9 to 4.14 are in `apps/backend/`.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| The terminal prices every sale; the backend checks it with the same rules (section 6.3, OFF-12 to OFF-14) | 4.1, 4.8, 4.13 |
| Money in whole poisha, quantities in thousandths, no fractions anywhere (section 9) | 4.2 |
| Fixed order: line promotion, line discount, order discounts spread over the lines, VAT per line, totals as sums (section 10, POS-070 to POS-079) | 4.5 |
| A refund gives back exactly what the line recorded | 4.3, 4.5 |
| VAT regime per shop, VAT item per category, exempt goods, supplementary duty (TAX-02) | 4.4, 4.10 |
| Automatic promotions: special price, product %, category %, whole-order %, with priority and a pending, running, finished life (WS-075, WS-077) | 4.5, 4.11 |
| Discount limits of the cashier's role (the four limits of chapter 2) | 4.6 |
| Online: a sale whose prices are out of date is stopped before payment | 4.13 |

Not in this chapter: coupons, multi-buy promotions and customer price lists (after the pilot); cash rounding (a payment rule, chapter 6); saving a sale (chapter 5).

| Step | What it does | The file to understand |
| --- | --- | --- |
| 4.1 | A package both sides share | `packages/pricing/package.json` |
| 4.2 | Arithmetic without fractions | `src/money.ts` |
| 4.3 | What goes in, what comes out | `src/types.ts` |
| 4.4 | VAT of one line | `src/vat.ts` |
| 4.5 | The engine | `src/engine.ts` |
| 4.6 | Limits, and comparing two results | `src/limits.ts` |
| 4.7 | Golden cases | `test/golden.spec.ts` |
| 4.8 | From database rows to price data | `src/build.ts` |
| 4.9 | Wiring the package into the backend | `apps/backend/package.json` |
| 4.10 | VAT items | `vat-item.service.ts`, the migration |
| 4.11 | Promotions | `promotion.service.ts` |
| 4.12 | VAT items and promotions join the feed | `catalogue-sync.service.ts` |
| 4.13 | The price check | `pricing.service.ts` |
| 4.14 | The tests | `pricing.e2e-spec.ts` |

---

## 4.1 A package both sides share

**Why.** The requirements make the terminal the one that prices a sale, because it must sell with no connection. The backend then checks. If the two had their own copy of the rules, they would drift apart in the first month, and every drift is a sale flagged for no reason. So the rules live once, in a package with no database, no HTTP and no Node-only API, that the backend imports now and the Android app imports in chapter 10.

**Commands**

```bash
mkdir -p packages/pricing/src packages/pricing/test packages/pricing/golden
cd packages/pricing
# write package.json, tsconfig.json, tsconfig.build.json, vitest.config.ts (below), then from the repo root:
pnpm install
```

**The file to understand:** `packages/pricing/package.json`. `exports` points at `dist/`, the compiled output, exactly like `packages/error-codes`. `build` compiles `src/` only; the tests are not shipped.

```json
{
  "name": "@positive/pricing",
  "version": "0.0.1",
  "private": true,
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "default": "./dist/index.js"
    }
  },
  "scripts": {
    "build": "tsc -p tsconfig.build.json",
    "dev": "tsc -p tsconfig.build.json --watch --preserveWatchOutput",
    "test": "vitest run",
    "typecheck": "tsc -p tsconfig.json --noEmit",
    "golden": "tsx test/make-golden.ts"
  },
  "devDependencies": {
    "@types/node": "^24.0.0",
    "typescript": "6.0.3",
    "vitest": "^4.1.2",
    "tsx": "4.23.15"
  }
}
```

**Written around it**

| File | Worth noticing |
| --- | --- |
| `tsconfig.json` | Covers `src` and `test`; used by `typecheck` |
| `tsconfig.build.json` | Extends it, `src` only, writes `dist/` |
| `vitest.config.ts` | `globals: true`, so tests use `describe` and `it` without importing them |

---

## 4.2 Arithmetic without fractions

**Why.** `0.1 + 0.2` is `0.30000000000000004` in JavaScript. A till that works that way is one poisha out a few times a day, and nobody can say where. So nothing in this package is ever a fraction:

| What | Stored as | Example |
| --- | --- | --- |
| Money | whole poisha | ৳450.00 is `45000` |
| Quantity | whole thousandths | 1.005 kg is `1005`, one piece is `1000` |
| Rates | basis points | 15% is `1500`, 7.5% is `750` |

Three small functions do all the arithmetic. Everything else in the package calls them.

**The file to understand:** `src/money.ts`.

```ts
// Integer arithmetic for money and quantities. No floats anywhere in this package.
//   money:     whole poisha            45000  = 450.00 taka
//   quantity:  whole thousandths        1005  = 1.005 kg, 1000 = one piece
//   rates:     basis points             1500  = 15%,  750 = 7.5%

// 99,999,999.99 taka: the largest amount the system accepts.
export const MAX_AMOUNT = 9_999_999_999;

function assertWhole(name: string, n: number) {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError(`${name} must be a whole number, zero or more (got ${n})`);
}

// a x b / d, rounded half up, as an exact integer.
// Quantity x price can pass what a JavaScript number holds exactly (100,000 units at
// 99,999,999.99 is 10^18), so the multiplication runs on BigInt.
export function mulDiv(a: number, b: number, d: number): number {
  assertWhole('a', a);
  assertWhole('b', b);
  assertWhole('d', d);
  if (d === 0) throw new RangeError('division by zero');
  const n = BigInt(a) * BigInt(b);
  const divisor = BigInt(d);
  const result = (n * 2n + divisor) / (divisor * 2n);
  if (result > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('amount too large');
  return Number(result);
}

// percent is a whole number: 15 means 15%.
export function percentOf(amount: number, percent: number): number {
  return mulDiv(amount, percent, 100);
}

// Split `total` over lines in proportion to their weights, in whole poisha, so that the parts
// add up to exactly `total` and no line gets more than its own weight.
// Each line first gets its share rounded down; what is left goes to the last line, and only
// if the last line is full does it spill to the one before.
export function allocate(total: number, weights: number[]): number[] {
  assertWhole('total', total);
  weights.forEach((w) => assertWhole('weight', w));
  const sum = weights.reduce((a, b) => a + b, 0);
  if (total > sum) throw new RangeError('cannot allocate more than the lines are worth');
  if (total === 0) return weights.map(() => 0);

  const shares = weights.map((w) => Number((BigInt(total) * BigInt(w)) / BigInt(sum)));
  let left = total - shares.reduce((a, b) => a + b, 0);
  for (let i = weights.length - 1; i >= 0 && left > 0; i--) {
    const room = weights[i]! - shares[i]!;
    const extra = Math.min(room, left);
    shares[i]! += extra;
    left -= extra;
  }
  return shares;
}
```

What to notice:

- `mulDiv` is "multiply, then divide, then round once". Rounding once, at the end, is what keeps results exact. The line `(n * 2n + divisor) / (divisor * 2n)` is round-half-up written in whole numbers.
- `allocate` is how a ৳10 order discount is shared over three lines so the shares add up to exactly ৳10. Every line gets its share rounded down, and the poisha left over go to the last line.

**Check**

```bash
pnpm --filter @positive/pricing build
cd packages/pricing
node -e "import('./dist/index.js').then(m => console.log(m.mulDiv(1250, 12000, 1000), m.percentOf(999, 15), m.allocate(1000, [3333, 3333, 3334])))"
# 15000 150 [ 333, 333, 334 ]
```

1.250 kg at ৳120.00 is ৳150.00; 15% of ৳9.99 is ৳1.50 (1.4985 rounded half up); ৳10.00 over three lines is 3.33 + 3.33 + 3.34.

---

## 4.3 What goes in, what comes out

**Why.** Before any rule is written, decide the shapes. Three of them:

- **Price data**: what the engine needs to know about the shop. On the terminal it comes from the local copy of the catalogue, on the backend from the database.
- **Cart**: what the cashier did. Lines, quantities, a typed price, a discount.
- **Result**: every number of the sale, line by line.

All three are plain data: no classes, no `Date` objects. So a cart and its result can be written to a file, sent over the network, and replayed next year.

**The file to understand:** `src/types.ts`. Read `PricedLine` slowly: it is what a sale line will store in chapter 5, and what a refund reads back in chapter 7.

```ts
// What goes into the engine and what comes out.
// Everything is plain data (no classes, no dates as objects), so a cart and its result can be
// saved as JSON on a terminal, sent to the backend, and replayed years later.

// ---------- price data: the terminal's local copy, or what the backend loads ----------

export type Regime = 'standard' | 'trading_stage';
export type Status = 'on_sale' | 'off_sale';

export interface VatItemData {
  id: string;
  // 'standard', 'trading_stage', 'exempt', or a custom key. The item whose key equals the shop's
  // regime is the default for categories that name no VAT item.
  key: string;
  rate: number; // basis points: 1500 = 15%
  sdRate: number; // supplementary duty, basis points
  exempt: boolean;
}

export interface VariantData {
  id: string;
  productId: string;
  categoryId: string;
  price: number; // poisha for one unit
  status: Status; // off_sale when the variant or its product is off sale
}

export interface BarcodeData {
  id: string;
  variantId: string;
  quantity: number; // thousandths one scan sells
  packPrice: number | null; // price for that quantity, when the pack has its own price
}

export type PromotionType = 'special_price' | 'product_percent' | 'category_percent' | 'order_percent';

export interface PromotionData {
  id: string;
  type: PromotionType;
  priority: number; // lower wins a tie
  startsAt: string; // ISO time; the promotion applies from this moment
  endsAt: string | null; // up to, not including, this moment; null = no end
  percent?: number; // whole number 1-99, for the three percent types
  prices?: Record<string, number>; // special_price: variantId -> price
  productIds?: string[]; // product_percent
  categoryIds?: string[]; // category_percent
}

export interface PriceData {
  settings: { regime: Regime; pricesIncludeVat: boolean };
  vatItems: Record<string, VatItemData>;
  categories: Record<string, { vatItemId: string | null }>;
  variants: Record<string, VariantData>;
  barcodes: Record<string, BarcodeData>;
  promotions: PromotionData[];
}

// ---------- the cart ----------

export interface Discount {
  type: 'percent' | 'amount';
  value: number; // percent: whole number 0-100. amount: poisha
}

export interface CartLine {
  id: string; // made up by the terminal, unique in the cart
  quantity: number; // thousandths
  variantId?: string;
  // Set when a pack barcode was scanned and the line should use the pack's own price.
  packBarcodeId?: string;
  // An item that is not in the catalogue: the cashier typed a name and a price.
  open?: { name: string; price: number; vatItemId?: string };
  manualPrice?: number; // price change at the till, poisha for one unit
  discount?: Discount; // line discount given by the cashier
}

export interface Cart {
  at: string; // ISO time of the sale: decides which promotions are running
  lines: CartLine[];
  discount?: Discount; // order discount given by the cashier
}

// ---------- the result ----------

export type ProblemCode = 'not_found' | 'off_sale' | 'pack_mismatch' | 'vat_missing' | 'open_discount';

export interface Problem {
  lineId: string;
  code: ProblemCode;
}

export interface PricedLine {
  id: string;
  variantId: string | null;
  quantity: number;
  // The list price used: `price` poisha for every `per` thousandths. per is 1000 unless a pack price applied.
  price: number;
  per: number;
  priceChanged: boolean; // the cashier changed the price
  gross: number; // quantity x price, before any discount
  promotionId: string | null;
  promotionDiscount: number;
  manualDiscount: number;
  orderDiscount: number; // this line's share of every order-level discount
  amount: number; // gross minus the three discounts
  vatItemId: string | null;
  vatRate: number;
  sdRate: number;
  exempt: boolean;
  base: number; // value before supplementary duty and VAT
  sd: number;
  vat: number;
  total: number; // base + sd + vat: what the customer pays for this line
}

export interface VatSummary {
  vatItemId: string | null;
  vatRate: number;
  sdRate: number;
  exempt: boolean;
  base: number;
  sd: number;
  vat: number;
}

export interface Totals {
  gross: number;
  promotionDiscount: number;
  manualDiscount: number;
  orderDiscount: number; // the two below, added up
  orderPromotionDiscount: number; // from the automatic whole-order promotion
  orderManualDiscount: number; // from the cashier's order discount
  orderPromotionId: string | null;
  amount: number;
  base: number;
  sd: number;
  vat: number;
  total: number;
  byVat: VatSummary[];
}

export interface PricingResult {
  engine: number; // raised when the rules change, so an old sale can say which rules priced it
  pricesIncludeVat: boolean;
  lines: PricedLine[];
  totals: Totals;
  // Lines that could not be priced (unknown or off-sale item) are left out of `lines` and named here.
  problems: Problem[];
}
```

What to notice:

- A line records its own `promotionDiscount`, `manualDiscount` and `orderDiscount` (its share of the order-level discounts). Because the share is stored on the line, refunding one line never has to work out again what it "would have been".
- `problems` is separate from `lines`. An item that cannot be priced is not priced at zero; it is left out and named.

---

## 4.4 VAT of one line

**Why.** Two questions decide the VAT of a line: is VAT already inside the price, and is there supplementary duty. A shop's shelf prices normally include VAT (the customer pays the label), so the usual direction is *taking VAT out* of an amount, not adding it.

**The file to understand:** `src/vat.ts`.

```ts
import { mulDiv } from './money.js';

export interface TaxSplit {
  base: number;
  sd: number;
  vat: number;
  total: number;
}

// Split one line's amount into value, supplementary duty and VAT.
// Supplementary duty is charged on the value; VAT is charged on value plus duty.
//
// Prices include VAT (the usual case in a shop: the customer pays the label price):
//   the amount already holds all three, so we take them out, VAT first.
//   104.00 at 15% VAT, no duty  ->  VAT 13.57, value 90.43
// VAT is added (prices are before tax):
//   100.00 at 7.5%              ->  VAT 7.50, total 107.50
export function splitTax(amount: number, vatRate: number, sdRate: number, pricesIncludeVat: boolean): TaxSplit {
  if (pricesIncludeVat) {
    const vat = mulDiv(amount, vatRate, 10_000 + vatRate);
    const beforeVat = amount - vat;
    const sd = mulDiv(beforeVat, sdRate, 10_000 + sdRate);
    return { base: beforeVat - sd, sd, vat, total: amount };
  }
  const sd = mulDiv(amount, sdRate, 10_000);
  const vat = mulDiv(amount + sd, vatRate, 10_000);
  return { base: amount, sd, vat, total: amount + sd + vat };
}
```

**Check**

```bash
node -e "import('./dist/index.js').then(m => console.log(m.splitTax(11000, 1500, 0, true), m.splitTax(18000, 1500, 6500, true), m.splitTax(6000, 750, 0, false)))"
# { base: 9565, sd: 0, vat: 1435, total: 11000 }
# { base: 9486, sd: 6166, vat: 2348, total: 18000 }
# { base: 6000, sd: 0, vat: 450, total: 6450 }
```

Line one: ৳110.00 with 15% inside holds ৳14.35 VAT. Line two: cigarettes at ৳180.00 with 15% VAT and 65% supplementary duty. Line three: ৳60.00 before tax at 7.5% becomes ৳64.50. In every case `base + sd + vat` is exactly `total`.

---

## 4.5 The engine

**Why.** This is the chapter. One function, `priceCart(cart, data)`, with a fixed order of steps. The order is not a detail: "10% off, then ৳50 off" and "৳50 off, then 10% off" are different amounts, so it is decided once, here, and written at the top of the file.

Four rules to hold on to while reading:

1. **One automatic promotion per line**, the one that takes the most off. Ties go to the lower `priority`, then the lower `id`, so two devices can never pick differently.
2. **No promotion on a price the cashier typed.** A changed price is already a decision by a person.
3. **Order-level discounts are spread over the lines** with `allocate`, so each line knows its share.
4. **Totals are sums of lines.** Nothing is computed from a total. That is what makes a partial refund exact.

**The file to understand:** `src/engine.ts`.

```ts
import { allocate, MAX_AMOUNT, mulDiv, percentOf } from './money.js';
import type {
  Cart, CartLine, Discount, PriceData, PricedLine, PricingResult, Problem, PromotionData, Totals, VatItemData, VatSummary,
} from './types.js';
import { splitTax } from './vat.js';

export const ENGINE_VERSION = 1;

export class PricingError extends Error {}

// ---------- the order of calculation ----------
//
// For each line:
//   1. gross              quantity x list price (or the pack price, or the price the cashier typed)
//   2. promotion          the ONE automatic promotion that is best for the customer
//   3. manual discount    what the cashier gave on this line, on what is left
// For the order:
//   4. order promotion    the best whole-order percentage, spread over the lines
//   5. manual discount    what the cashier gave on the order, on what is left, spread over the lines
// For each line again:
//   6. tax                value, supplementary duty and VAT of what the line now costs
// Totals are the sums of the lines. Nothing is ever recomputed from a total, so a refund of
// any line can give back exactly what that line recorded.

// Times are compared as moments, not as text: "12:00+06:00" and "06:00Z" are the same moment.
function isRunning(p: PromotionData, at: number): boolean {
  return Date.parse(p.startsAt) <= at && (p.endsAt === null || at < Date.parse(p.endsAt));
}

function discountOn(amount: number, d: Discount | undefined): number {
  if (!d) return 0;
  return d.type === 'percent' ? percentOf(amount, d.value) : Math.min(d.value, amount);
}

function validate(cart: Cart) {
  const seen = new Set<string>();
  const checkDiscount = (d: Discount | undefined, where: string) => {
    if (!d) return;
    if (!Number.isSafeInteger(d.value) || d.value < 0) throw new PricingError(`${where}: discount must be a whole number, zero or more`);
    if (d.type === 'percent' && d.value > 100) throw new PricingError(`${where}: a percentage discount cannot be more than 100`);
  };
  if (Number.isNaN(Date.parse(cart.at))) throw new PricingError('cart.at is not a time');
  for (const line of cart.lines) {
    if (seen.has(line.id)) throw new PricingError(`line id ${line.id} is used twice`);
    seen.add(line.id);
    if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0) throw new PricingError(`line ${line.id}: quantity must be a whole number above zero`);
    if (Boolean(line.variantId) === Boolean(line.open)) throw new PricingError(`line ${line.id}: give either variantId or open`);
    for (const price of [line.manualPrice, line.open?.price]) {
      if (price !== undefined && (!Number.isSafeInteger(price) || price < 0 || price > MAX_AMOUNT)) throw new PricingError(`line ${line.id}: price out of range`);
    }
    checkDiscount(line.discount, `line ${line.id}`);
  }
  checkDiscount(cart.discount, 'order');
}

// A draft is a line on its way through the steps above.
interface Draft {
  line: CartLine;
  price: number;
  per: number;
  priceChanged: boolean;
  gross: number;
  promotionId: string | null;
  promotionDiscount: number;
  manualDiscount: number;
  orderDiscount: number;
  vat: VatItemData;
  open: boolean;
}

function vatFor(data: PriceData, categoryId: string | undefined, explicitId: string | undefined): VatItemData | undefined {
  const id = explicitId ?? (categoryId ? data.categories[categoryId]?.vatItemId : null);
  if (id) return data.vatItems[id];
  // No VAT item named: the shop's regime decides.
  return Object.values(data.vatItems).find((v) => v.key === data.settings.regime);
}

// The best automatic promotion for one line: the one that takes the most off.
// Equal savings: the lower priority number wins, then the lower id, so every device picks the same one.
function bestLinePromotion(running: PromotionData[], variantId: string, productId: string, categoryId: string, quantity: number, listGross: number) {
  let best: { id: string; discount: number; priority: number } | null = null;
  for (const p of running) {
    let discount = 0;
    if (p.type === 'special_price' && p.prices?.[variantId] !== undefined) {
      discount = Math.max(0, listGross - mulDiv(quantity, p.prices[variantId]!, 1000));
    } else if (p.type === 'product_percent' && p.productIds?.includes(productId)) {
      discount = percentOf(listGross, p.percent ?? 0);
    } else if (p.type === 'category_percent' && p.categoryIds?.includes(categoryId)) {
      discount = percentOf(listGross, p.percent ?? 0);
    }
    if (discount <= 0) continue;
    const better =
      !best || discount > best.discount || (discount === best.discount && (p.priority < best.priority || (p.priority === best.priority && p.id < best.id)));
    if (better) best = { id: p.id, discount, priority: p.priority };
  }
  return best;
}

export function priceCart(cart: Cart, data: PriceData): PricingResult {
  validate(cart);
  const at = Date.parse(cart.at);
  const running = data.promotions.filter((p) => isRunning(p, at));
  const problems: Problem[] = [];
  const drafts: Draft[] = [];

  // ----- steps 1 to 3, line by line -----
  for (const line of cart.lines) {
    const problem = (code: Problem['code']) => problems.push({ lineId: line.id, code });

    if (line.open) {
      const vat = vatFor(data, undefined, line.open.vatItemId);
      if (!vat) { problem('vat_missing'); continue; }
      // An open-price item is never discounted: the cashier typed the price they wanted.
      if (line.discount) problem('open_discount');
      drafts.push({
        line, price: line.open.price, per: 1000, priceChanged: false, gross: mulDiv(line.quantity, line.open.price, 1000),
        promotionId: null, promotionDiscount: 0, manualDiscount: 0, orderDiscount: 0, vat, open: true,
      });
      continue;
    }

    const variant = data.variants[line.variantId!];
    if (!variant) { problem('not_found'); continue; }
    if (variant.status !== 'on_sale') { problem('off_sale'); continue; }
    const vat = vatFor(data, variant.categoryId, undefined);
    if (!vat) { problem('vat_missing'); continue; }

    // 1. gross
    let price = variant.price;
    let per = 1000;
    if (line.packBarcodeId) {
      const pack = data.barcodes[line.packBarcodeId];
      const fits = pack && pack.variantId === variant.id && line.quantity % pack.quantity === 0;
      if (!fits) problem('pack_mismatch');
      else if (pack.packPrice !== null) { price = pack.packPrice; per = pack.quantity; }
    }
    const priceChanged = line.manualPrice !== undefined;
    if (priceChanged) { price = line.manualPrice!; per = 1000; }
    const gross = mulDiv(line.quantity, price, per);

    // 2. promotion. Not on a line whose price the cashier set by hand.
    const promotion = priceChanged ? null : bestLinePromotion(running, variant.id, variant.productId, variant.categoryId, line.quantity, gross);
    const promotionDiscount = promotion?.discount ?? 0;

    // 3. manual line discount
    const manualDiscount = discountOn(gross - promotionDiscount, line.discount);

    drafts.push({
      line, price, per, priceChanged, gross, promotionId: promotion?.id ?? null, promotionDiscount, manualDiscount, orderDiscount: 0, vat, open: false,
    });
  }

  // ----- steps 4 and 5: order-level discounts, over every line that is not open-price -----
  const eligible = drafts.filter((d) => !d.open);
  const left = () => eligible.map((d) => d.gross - d.promotionDiscount - d.manualDiscount - d.orderDiscount);
  const spread = (total: number) => {
    allocate(total, left()).forEach((share, i) => { eligible[i]!.orderDiscount += share; });
  };

  // 4. the best whole-order promotion
  const orderPromotion = running
    .filter((p) => p.type === 'order_percent' && (p.percent ?? 0) > 0)
    .sort((a, b) => (b.percent ?? 0) - (a.percent ?? 0) || a.priority - b.priority || (a.id < b.id ? -1 : 1))[0];
  let orderPromotionId: string | null = null;
  let orderPromotionDiscount = 0;
  if (orderPromotion && eligible.length) {
    orderPromotionDiscount = percentOf(left().reduce((a, b) => a + b, 0), orderPromotion.percent!);
    if (orderPromotionDiscount > 0) { spread(orderPromotionDiscount); orderPromotionId = orderPromotion.id; }
  }
  // 5. the cashier's order discount
  const orderManualDiscount = cart.discount && eligible.length ? discountOn(left().reduce((a, b) => a + b, 0), cart.discount) : 0;
  spread(orderManualDiscount);

  // ----- step 6: tax, and the finished lines -----
  const lines: PricedLine[] = drafts.map((d) => {
    const amount = d.gross - d.promotionDiscount - d.manualDiscount - d.orderDiscount;
    const tax = splitTax(amount, d.vat.rate, d.vat.sdRate, data.settings.pricesIncludeVat);
    if (tax.total > MAX_AMOUNT) throw new PricingError(`line ${d.line.id}: amount too large`);
    return {
      id: d.line.id, variantId: d.line.variantId ?? null, quantity: d.line.quantity,
      price: d.price, per: d.per, priceChanged: d.priceChanged, gross: d.gross,
      promotionId: d.promotionId, promotionDiscount: d.promotionDiscount, manualDiscount: d.manualDiscount, orderDiscount: d.orderDiscount,
      amount, vatItemId: d.vat.id, vatRate: d.vat.rate, sdRate: d.vat.sdRate, exempt: d.vat.exempt,
      base: tax.base, sd: tax.sd, vat: tax.vat, total: tax.total,
    };
  });

  // ----- totals: sums of the lines, nothing else -----
  const sum = (pick: (l: PricedLine) => number) => lines.reduce((a, l) => a + pick(l), 0);
  const byVatMap = new Map<string, VatSummary>();
  for (const l of lines) {
    const key = `${l.vatItemId}|${l.vatRate}|${l.sdRate}|${l.exempt}`;
    const s = byVatMap.get(key) ?? { vatItemId: l.vatItemId, vatRate: l.vatRate, sdRate: l.sdRate, exempt: l.exempt, base: 0, sd: 0, vat: 0 };
    s.base += l.base; s.sd += l.sd; s.vat += l.vat;
    byVatMap.set(key, s);
  }
  const totals: Totals = {
    gross: sum((l) => l.gross),
    promotionDiscount: sum((l) => l.promotionDiscount),
    manualDiscount: sum((l) => l.manualDiscount),
    orderDiscount: sum((l) => l.orderDiscount),
    orderPromotionDiscount,
    orderManualDiscount,
    orderPromotionId,
    amount: sum((l) => l.amount),
    base: sum((l) => l.base),
    sd: sum((l) => l.sd),
    vat: sum((l) => l.vat),
    total: sum((l) => l.total),
    byVat: [...byVatMap.values()].sort((a, b) => b.vatRate - a.vatRate || b.sdRate - a.sdRate || String(a.vatItemId).localeCompare(String(b.vatItemId))),
  };
  if (totals.total > MAX_AMOUNT) throw new PricingError('order total too large');

  return { engine: ENGINE_VERSION, pricesIncludeVat: data.settings.pricesIncludeVat, lines, totals, problems };
}
```

What to notice:

- `ENGINE_VERSION`. Every result carries it. If a rule changes one day, old sales still say which rules priced them.
- `isRunning` compares times as moments. A first version compared the ISO text, which goes wrong the day a terminal writes `12:00+06:00` instead of `06:00Z`. A test in `build.spec.ts` now pins this.
- The engine never reads the clock. The time of the sale is `cart.at`, an input. The same cart and the same data give the same result on any device, on any day.

**Check**

```bash
pnpm --filter @positive/pricing test
# Test Files  4 passed (4)
#      Tests  61 passed (61)
```

`test/engine.spec.ts` has one hand-computed case per rule. Its last test builds 3,000 random carts and checks what must always hold: every part adds up, nothing is negative, the same input gives the same output.

---

## 4.6 Limits, and comparing two results

**Why.** Two small questions that are asked *about* a result, kept out of the engine so the engine stays one thing.

- Is a discount above what this cashier's role allows? (Chapter 2 gave every role four limits.) The engine prices whatever it is given; whether it was *allowed* is a separate answer, because a manager's PIN can allow it.
- Do two results differ, and why? The backend uses this to tell a terminal which line is out of date.

**The file to understand:** `src/limits.ts`.

```ts
import type { Cart, PricingResult } from './types.js';

// The four limits of a role (chapter 2). null = no limit; 0 = no discount allowed.
// Percent limits are whole percentages; amount limits are poisha.
export interface DiscountLimits {
  itemPercent: number | null;
  itemAmount: number | null;
  orderPercent: number | null;
  orderAmount: number | null;
}

export interface LimitViolation {
  scope: 'item' | 'order';
  lineId?: string;
  kind: 'percent' | 'amount';
  limit: number;
  value: number;
}

// Which of the cashier's own discounts are above what their role allows.
// Automatic promotions are not the cashier's doing and are never counted.
// A percentage discount is measured against the percent limit, an amount discount against the amount limit.
export function checkDiscountLimits(cart: Cart, result: PricingResult, limits: DiscountLimits): LimitViolation[] {
  const violations: LimitViolation[] = [];
  const over = (limit: number | null, value: number) => limit !== null && value > limit;

  for (const line of cart.lines) {
    const d = line.discount;
    if (!d || d.value === 0) continue;
    const priced = result.lines.find((l) => l.id === line.id);
    if (!priced) continue;
    if (d.type === 'percent' && over(limits.itemPercent, d.value)) {
      violations.push({ scope: 'item', lineId: line.id, kind: 'percent', limit: limits.itemPercent!, value: d.value });
    }
    if (d.type === 'amount' && over(limits.itemAmount, priced.manualDiscount)) {
      violations.push({ scope: 'item', lineId: line.id, kind: 'amount', limit: limits.itemAmount!, value: priced.manualDiscount });
    }
  }

  const d = cart.discount;
  if (d && d.value > 0) {
    if (d.type === 'percent' && over(limits.orderPercent, d.value)) {
      violations.push({ scope: 'order', kind: 'percent', limit: limits.orderPercent!, value: d.value });
    }
    if (d.type === 'amount' && over(limits.orderAmount, result.totals.orderManualDiscount)) {
      violations.push({ scope: 'order', kind: 'amount', limit: limits.orderAmount!, value: result.totals.orderManualDiscount });
    }
  }
  return violations;
}
```

**Written the same way**

| File | Worth noticing |
| --- | --- |
| `src/compare.ts` | Gives the *first* reason a line differs, in a fixed order: price, then promotion, then VAT, then "the numbers do not add up". The last one is what a tampered result gets |
| `src/index.ts` | The only door into the package. Anything not exported here cannot be used from outside |

---

## 4.7 Golden cases

**Why.** The backend runs this TypeScript directly. The Android app will run it inside React Native's JavaScript engine, a different runtime. To *prove* both give the same numbers, twelve carts and their expected results are saved in one JSON file. The package's tests replay the file; the app's tests will replay the same file in chapter 10.

**Commands**

```bash
pnpm --filter @positive/pricing golden
# wrote 12 cases to golden/cases.json
```

Run it again only when a rule changes on purpose, and read the diff of `golden/cases.json` before committing: that diff *is* the change in behaviour.

**The file to understand:** `test/golden.spec.ts`.

```ts
import { readFileSync } from 'node:fs';
import { priceCart, type Cart, type PriceData, type PricingResult } from '../src/index.js';

// The same file will be replayed by the Android app. If this test and that one both pass,
// the terminal and the backend give the same answer for every case in it.
const cases: { name: string; data: PriceData; cart: Cart; expected: PricingResult }[] = JSON.parse(
  readFileSync(new URL('../golden/cases.json', import.meta.url), 'utf8'),
);

describe('golden cases', () => {
  it('has cases', () => expect(cases.length).toBeGreaterThanOrEqual(12));
  it.each(cases.map((c) => [c.name, c] as const))('%s', (_, c) => {
    expect(priceCart(c.cart, c.data)).toEqual(c.expected);
  });
});
```

**Written around it**

| File | Worth noticing |
| --- | --- |
| `test/make-golden.ts` | The twelve carts: a mixed basket under both regimes, promotions, discounts, a 100% discount, three lines that do not divide evenly, an unknown item, a sale one millisecond before a promotion starts, very large amounts |
| `test/fixtures.ts` | The small shop every test prices against |
| `golden/cases.json` | Input and expected output. Committed |

---

## 4.8 From database rows to price data

**Why.** The engine wants `PriceData`. The terminal has rows from the sync feed; the backend has rows from Postgres. They are the same rows. If each side turned rows into `PriceData` its own way, the two could disagree about what "off sale" means, and the shared engine would not help. So that step is shared too.

**The file to understand:** `src/build.ts`.

```ts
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
```

What to notice: deleted rows are dropped here, and a variant is `on_sale` only when its product is too. Neither side can forget either rule.

---

## 4.9 Wiring the package into the backend

**Why.** The backend imports `@positive/pricing` from its `dist/`, so the package must be built before the backend starts. Chapter 2 did that for one package by name; with two, the root gets one script that builds them all.

**Commands**

```bash
# root package.json: add the script  "build:packages": "pnpm --filter \"./packages/*\" build"
# apps/backend/package.json: add the dependency  "@positive/pricing": "workspace:*"
#   and start these scripts with  pnpm -w build:packages &&  : build, start, start:dev, dev, test, test:e2e, typecheck
pnpm install
```

`-w` means "run the script of the workspace root", from wherever you are.

**The code to understand:** six entries added to `packages/error-codes/src/index.ts`, in a new range (16xxxx).

```ts
  // 16xxxx pricing: VAT items, promotions, price check
  VAT_ITEM_NAME_TAKEN: { code: '160001', http: 409, en: 'A VAT item with this name already exists.', bn: 'এই নামে একটি ভ্যাট আইটেম ইতিমধ্যে আছে।' },
  VAT_ITEM_IN_USE: { code: '160002', http: 409, en: 'Categories still use this VAT item.', bn: 'ক্যাটাগরিতে এখনও এই ভ্যাট আইটেম ব্যবহৃত হচ্ছে।' },
  VAT_ITEM_SYSTEM: { code: '160003', http: 409, en: 'A built-in VAT item cannot be deleted.', bn: 'বিল্ট-ইন ভ্যাট আইটেম মুছে ফেলা যাবে না।' },
  PROMOTION_NOT_PENDING: { code: '160004', http: 409, en: 'Only a promotion that has not started can be changed or deleted.', bn: 'শুধু শুরু না হওয়া প্রমোশন পরিবর্তন বা মুছে ফেলা যায়।' },
  PROMOTION_NOT_RUNNING: { code: '160005', http: 409, en: 'Only a running promotion can be ended.', bn: 'শুধু চলমান প্রমোশন শেষ করা যায়।' },
  PRICING_CLOCK_SKEW: { code: '160006', http: 409, en: 'The clock of this device is wrong. Correct the time and try again.', bn: 'এই ডিভাইসের ঘড়ি ভুল। সময় ঠিক করে আবার চেষ্টা করুন।' },
```

**Also changed:** `identity/permission/permissions.ts` got two permissions, both for the back office only: `PROMOTIONS_EDIT` and `TAX_EDIT`. Tax is its own permission on purpose: a wrong VAT rate is a wrong VAT return.

---

## 4.10 VAT items

**Why.** A VAT item is one tax treatment: a rate, an optional supplementary duty rate, or "exempt". A category points at one. A category that points at none follows the shop: the setting `tax.regime` (chapter 2) holds `standard` or `trading_stage`, and the VAT item with that `key` applies. So changing the shop's regime is one setting, not an edit of every category.

Every new shop starts with three items.

**Commands**

```bash
mkdir -p src/v1/pricing/vat-item/schemas src/v1/pricing/promotion/schemas src/v1/pricing/promotion/dto src/v1/pricing/check
# write the two schema files (this step and the next), add them to src/db/schema.ts,
# add vatItemId to the categories schema, then:
pnpm db:generate --name pricing
```

**The files to understand**

`src/v1/pricing/vat-item/schemas/vat-item.schema.ts`. It has `rev` and `deletedAt` like every catalogue table, because terminals need it.

```ts
import { bigint, boolean, index, integer, pgTable, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { baseColumns } from '../../../../db/columns.js';
import { shops } from '../../../organization/shop/schemas/shop.schema.js';

// A VAT item is one tax treatment: "Standard 15%", "Trading stage 7.5%", "Exempt".
// A category points at one, or at none - then the shop's regime setting decides (tax.regime).
// It is part of the catalogue: it carries rev and deletedAt and travels in the sync feed.
export const vatItems = pgTable(
  'vat_items',
  {
    ...baseColumns,
    shopId: uuid().notNull().references(() => shops.id),
    // standard | trading_stage | exempt for the three built-in items, custom_xxxxxxxx for the rest.
    key: varchar({ length: 32 }).notNull(),
    name: varchar({ length: 60 }).notNull(),
    nameBn: varchar({ length: 60 }),
    // Rates are basis points: 1500 = 15%, 750 = 7.5%. Never a fraction.
    rate: integer().notNull(),
    sdRate: integer().notNull().default(0), // supplementary duty
    // Exempt is not the same as 0%: the receipt and the VAT report list exempt sales separately.
    exempt: boolean().notNull().default(false),
    isSystem: boolean().notNull().default(false),
    rev: bigint({ mode: 'number' }).notNull(),
    deletedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    uniqueIndex('vat_items_shop_key').on(t.shopId, t.key),
    uniqueIndex('vat_items_shop_name').on(t.shopId, sql`lower(${t.name})`).where(sql`${t.deletedAt} is null`),
    index('vat_items_shop_rev').on(t.shopId, t.rev, t.id),
  ],
);
```

`src/v1/pricing/vat-item/vat-item.service.ts`. It is `UnitService` from chapter 3 with three rules of its own: an exempt item charges nothing, a built-in item cannot be deleted, an item a category uses cannot be deleted.

```ts
import { Injectable } from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { CatalogueWriter, uniqueViolation } from '../../catalogue/catalogue-writer.js';
import { categories } from '../../catalogue/category/schemas/category.schema.js';
import { AuditService } from '../../platform/audit/audit.service.js';
import { vatItems } from './schemas/vat-item.schema.js';

export interface VatItemInput {
  name: string;
  nameBn?: string | null;
  rate: number;
  sdRate: number;
  exempt: boolean;
}

// An exempt item charges nothing. Refusing the combination here means no report ever has to
// decide what "exempt at 5%" was supposed to mean.
function checkExempt(item: { exempt: boolean; rate: number; sdRate: number }) {
  if (item.exempt && (item.rate !== 0 || item.sdRate !== 0)) {
    throw new AppError('VALIDATION', [{ path: 'rate', message: 'an exempt item has rate 0 and no supplementary duty' }]);
  }
}

@Injectable()
export class VatItemService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly writer: CatalogueWriter,
    private readonly audit: AuditService,
  ) {}

  private live(shopId: string) {
    return and(eq(vatItems.shopId, shopId), isNull(vatItems.deletedAt));
  }

  list(shopId: string) {
    return this.db.select().from(vatItems).where(this.live(shopId)).orderBy(sql`${vatItems.isSystem} desc`, vatItems.name);
  }

  async create(ctx: RequestContext, dto: VatItemInput) {
    checkExempt(dto);
    try {
      return await this.writer.write(ctx.shopId!, async (tx, rev) => {
        const key = `custom_${randomBytes(4).toString('hex')}`;
        const [item] = await tx.insert(vatItems).values({ ...dto, key, shopId: ctx.shopId!, rev }).returning();
        await this.audit.record(ctx, { action: 'vat_item.create', entity: 'vat_item', entityId: item!.id, after: item }, tx);
        return item!;
      });
    } catch (e) {
      if (uniqueViolation(e) === 'vat_items_shop_name') throw new AppError('VAT_ITEM_NAME_TAKEN');
      throw e;
    }
  }

  // The rate of a built-in item can be changed (the government does that), its key and its
  // exempt flag cannot: `exempt` is not in the update DTO.
  async update(ctx: RequestContext, id: string, dto: Partial<Omit<VatItemInput, 'exempt'>> & { version: number }) {
    const { version, ...patch } = dto;
    try {
      return await this.writer.write(ctx.shopId!, async (tx, rev) => {
        const mine = and(eq(vatItems.id, id), this.live(ctx.shopId!));
        const [before] = await tx.select().from(vatItems).where(mine);
        if (!before) throw new AppError('NOT_FOUND');
        checkExempt({ ...before, ...patch });
        const [after] = await tx
          .update(vatItems)
          .set({ ...patch, rev, version: sql`${vatItems.version} + 1`, updatedAt: new Date() })
          .where(and(mine, eq(vatItems.version, version)))
          .returning();
        if (!after) throw new AppError('VERSION_CONFLICT');
        await this.audit.record(ctx, { action: 'vat_item.update', entity: 'vat_item', entityId: id, before, after }, tx);
        return after;
      });
    } catch (e) {
      if (uniqueViolation(e) === 'vat_items_shop_name') throw new AppError('VAT_ITEM_NAME_TAKEN');
      throw e;
    }
  }

  async remove(ctx: RequestContext, id: string) {
    return this.writer.write(ctx.shopId!, async (tx, rev) => {
      const mine = and(eq(vatItems.id, id), this.live(ctx.shopId!));
      const [item] = await tx.select().from(vatItems).where(mine);
      if (!item) throw new AppError('NOT_FOUND');
      if (item.isSystem) throw new AppError('VAT_ITEM_SYSTEM');
      const [used] = await tx.select({ id: categories.id }).from(categories).where(and(eq(categories.vatItemId, id), isNull(categories.deletedAt))).limit(1);
      if (used) throw new AppError('VAT_ITEM_IN_USE');
      await tx.update(vatItems).set({ deletedAt: new Date(), rev }).where(mine);
      await this.audit.record(ctx, { action: 'vat_item.delete', entity: 'vat_item', entityId: id, before: item }, tx);
      return { deleted: true };
    });
  }
}
```

**The migration has a part written by hand.** `drizzle-kit` writes the tables. It cannot know that shops which already exist need the three items a new shop now gets, so the end of `drizzle/0002_pricing.sql` was added by hand:

```sql
-- Written by hand: shops that already exist get what a new shop now starts with.
-- The three built-in VAT items, stamped with the shop's next catalogue revision ...
INSERT INTO "vat_items" ("shop_id", "key", "name", "name_bn", "rate", "exempt", "is_system", "rev")
SELECT s."id", v."key", v."name", v."name_bn", v."rate", v."exempt", true, s."catalogue_rev" + 1
FROM "shops" s
CROSS JOIN (VALUES
	('standard', 'Standard 15%', 'স্ট্যান্ডার্ড ১৫%', 1500, false),
	('trading_stage', 'Trading stage 7.5%', 'ব্যবসায়ী পর্যায় ৭.৫%', 750, false),
	('exempt', 'Exempt', 'অব্যাহতিপ্রাপ্ত', 0, true)
) AS v("key", "name", "name_bn", "rate", "exempt");--> statement-breakpoint
UPDATE "shops" SET "catalogue_rev" = "catalogue_rev" + 1;--> statement-breakpoint
-- ... and the shop manager gets the two new permissions.
UPDATE "roles" SET "permissions" = "permissions" || '["WEB_PROMOTIONS_EDIT", "WEB_TAX_EDIT"]'::jsonb
WHERE "key" = 'shop_manager' AND NOT "permissions" ? 'WEB_TAX_EDIT';
```

The items are stamped with the shop's next revision, and the revision is raised, so terminals that are already in sync receive them as an ordinary change.

**Written the same way**

| File | Worth noticing |
| --- | --- |
| `pricing/vat-item/vat-item.defaults.ts` | The three starting items, and `insertDefaultVatItems`, called next to `insertDefaultUnits` in `ShopService.create` and `seed.ts` |
| `catalogue/category/schemas/category.schema.ts` | One new column, `vatItemId`, nullable |
| `catalogue/category/category.service.ts` | `checkVatItem`: a category may only point at a live VAT item of its own shop |
| `pricing/pricing.controller.ts` | One controller for this domain; later steps add routes to it. `exempt` is in the create DTO and not in the update DTO |

**Check.** Start the backend (`pnpm dev` in `apps/backend`) and do the terminal set-up from chapter 3 (`TOKEN`, `SHOP`, `WEB`, `J`). Then:

```bash
pnpm db:migrate
curl -s localhost:3000/v1/vat-items "${WEB[@]}" | node -pe "$J.map(v=>[v.key, v.rate, v.exempt].join(' ')).join(' | ')"
# exempt 0 true | standard 1500 false | trading_stage 750 false
EX=$(curl -s localhost:3000/v1/vat-items "${WEB[@]}" | node -pe "$J.find(v=>v.key==='exempt').id")
curl -s -X DELETE localhost:3000/v1/vat-items/$EX "${WEB[@]}"
# {"ok":false,"code":"160003","error":"VAT_ITEM_SYSTEM","message":"A built-in VAT item cannot be deleted."}
curl -s -X POST localhost:3000/v1/vat-items "${WEB[@]}" -H "idempotency-key: $(uuidgen)" -d '{"name":"Odd","rate":500,"exempt":true}'
# VALIDATION ... "an exempt item has rate 0 and no supplementary duty"
```

The shop was seeded before VAT items existed; the three items are there because of the hand-written part of the migration.

---

## 4.11 Promotions

**Why.** A promotion is a price cut that applies by itself between two moments. Four kinds for the pilot: a special price for named variants, a percentage off named products, a percentage off named categories, a percentage off the whole order.

Two decisions shape the code:

- **No status column.** Pending, running and finished are read off `startsAt` and `endsAt`. A stored status needs something to flip it at midnight, and a terminal that was offline at midnight would never hear. Dates need nothing: the terminal already has them.
- **Only a pending promotion can be edited.** Once it runs, sales were priced with it. To change a running promotion you end it and make a new one; ending only sets `endsAt` to now.

**The files to understand**

`src/v1/pricing/promotion/dto/promotion.dto.ts`. One shape per type; the field `type` tells zod which one to check against.

```ts
import { z } from 'zod';

const common = {
  name: z.string().trim().min(1).max(80),
  priority: z.number().int().min(1).max(999),
  startsAt: z.iso.datetime({ offset: true }),
  endsAt: z.iso.datetime({ offset: true }).nullish(),
};
const percent = z.number().int().min(1).max(99);
const ids = z.array(z.uuid()).min(1).max(2000);

// One shape per type. The field `type` tells zod which shape to check the rest against,
// so "category_percent without categoryIds" is refused before any code of ours runs.
export const promotionDto = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('special_price'), ...common,
    prices: z.array(z.object({ variantId: z.uuid(), price: z.number().int().min(0).max(9_999_999_999) })).min(1).max(2000),
  }),
  z.object({ type: z.literal('product_percent'), ...common, percent, productIds: ids }),
  z.object({ type: z.literal('category_percent'), ...common, percent, categoryIds: ids }),
  z.object({ type: z.literal('order_percent'), ...common, percent }),
]);
export type PromotionDto = z.infer<typeof promotionDto>;

// Defaults only when creating (chapter 3's rule): an edit must not reset what it did not send.
export const createPromotionDto = z.preprocess(
  (v) => (v && typeof v === 'object' && !('priority' in v) ? { ...v, priority: 100 } : v),
  promotionDto,
);
// An edit sends the whole promotion again, plus the version it was read at.
export const updatePromotionDto = z.intersection(promotionDto, z.object({ version: z.number().int().min(1) }));
export type UpdatePromotionDto = z.infer<typeof updatePromotionDto>;

export const listPromotionsDto = z.object({ status: z.enum(['pending', 'running', 'finished']).optional() });
```

`src/v1/pricing/promotion/promotion.service.ts`.

```ts
import { Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { CatalogueWriter, type Tx } from '../../catalogue/catalogue-writer.js';
import { categories } from '../../catalogue/category/schemas/category.schema.js';
import { products, variants } from '../../catalogue/product/schemas/product.schema.js';
import { AuditService } from '../../platform/audit/audit.service.js';
import type { PromotionDto, UpdatePromotionDto } from './dto/promotion.dto.js';
import { type Promotion, promotionItems, promotions } from './schemas/promotion.schema.js';

export type PromotionStatus = 'pending' | 'running' | 'finished';

// The status is not stored. It is what the two dates say at this moment.
export function promotionStatus(p: { startsAt: Date; endsAt: Date | null }, now = new Date()): PromotionStatus {
  if (now < p.startsAt) return 'pending';
  if (p.endsAt && now >= p.endsAt) return 'finished';
  return 'running';
}

@Injectable()
export class PromotionService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly writer: CatalogueWriter,
    private readonly audit: AuditService,
  ) {}

  private live(shopId: string) {
    return and(eq(promotions.shopId, shopId), isNull(promotions.deletedAt));
  }

  private withStatus = (p: Promotion) => ({ ...p, status: promotionStatus(p) });

  async list(shopId: string, status?: PromotionStatus) {
    const rows = await this.db.select().from(promotions).where(this.live(shopId)).orderBy(desc(promotions.startsAt), promotions.name);
    return rows.map(this.withStatus).filter((p) => !status || p.status === status);
  }

  async get(shopId: string, id: string) {
    const [promotion] = await this.db.select().from(promotions).where(and(eq(promotions.id, id), this.live(shopId)));
    if (!promotion) throw new AppError('NOT_FOUND');
    const items = await this.db.select().from(promotionItems).where(and(eq(promotionItems.promotionId, id), isNull(promotionItems.deletedAt)));
    return { ...this.withStatus(promotion), items };
  }

  // Every id a promotion names must be a live row of this shop, and named once.
  private async checkIds(tx: Tx, shopId: string, table: PgTable, path: string, ids: string[]) {
    const t = table as PgTable & { id: PgColumn; shopId: PgColumn; deletedAt: PgColumn };
    if (new Set(ids).size !== ids.length) throw new AppError('VALIDATION', [{ path, message: 'the same id twice' }]);
    const found = await tx.select({ id: t.id }).from(t).where(and(eq(t.shopId, shopId), isNull(t.deletedAt), inArray(t.id, ids)));
    if (found.length !== ids.length) throw new AppError('VALIDATION', [{ path, message: 'unknown id' }]);
  }

  // Turn the DTO into the two kinds of row, after checking it.
  private async prepare(tx: Tx, shopId: string, dto: PromotionDto) {
    const startsAt = new Date(dto.startsAt);
    const endsAt = dto.endsAt ? new Date(dto.endsAt) : null;
    if (endsAt && endsAt <= startsAt) throw new AppError('VALIDATION', [{ path: 'endsAt', message: 'must be after startsAt' }]);

    let items: { variantId?: string; productId?: string; categoryId?: string; price?: number }[] = [];
    if (dto.type === 'special_price') {
      await this.checkIds(tx, shopId, variants, 'prices', dto.prices.map((p) => p.variantId));
      items = dto.prices;
    } else if (dto.type === 'product_percent') {
      await this.checkIds(tx, shopId, products, 'productIds', dto.productIds);
      items = dto.productIds.map((productId) => ({ productId }));
    } else if (dto.type === 'category_percent') {
      await this.checkIds(tx, shopId, categories, 'categoryIds', dto.categoryIds);
      items = dto.categoryIds.map((categoryId) => ({ categoryId }));
    }
    const row = { type: dto.type, name: dto.name, priority: dto.priority, startsAt, endsAt, percent: dto.type === 'special_price' ? null : dto.percent };
    return { row, items };
  }

  async create(ctx: RequestContext, dto: PromotionDto) {
    const shopId = ctx.shopId!;
    return this.writer.write(shopId, async (tx, rev) => {
      const { row, items } = await this.prepare(tx, shopId, dto);
      const [promotion] = await tx.insert(promotions).values({ ...row, shopId, rev }).returning();
      if (items.length) await tx.insert(promotionItems).values(items.map((i) => ({ ...i, shopId, promotionId: promotion!.id, rev })));
      await this.audit.record(ctx, { action: 'promotion.create', entity: 'promotion', entityId: promotion!.id, after: { ...promotion, items } }, tx);
      return this.withStatus(promotion!);
    });
  }

  // Only a promotion that has not started can be edited: once it runs, sales have been priced
  // with it, and those sales must stay explainable. To change a running one: end it, make a new one.
  async update(ctx: RequestContext, id: string, dto: UpdatePromotionDto) {
    const shopId = ctx.shopId!;
    return this.writer.write(shopId, async (tx, rev) => {
      const mine = and(eq(promotions.id, id), this.live(shopId));
      const [before] = await tx.select().from(promotions).where(mine);
      if (!before) throw new AppError('NOT_FOUND');
      if (promotionStatus(before) !== 'pending') throw new AppError('PROMOTION_NOT_PENDING');
      const { row, items } = await this.prepare(tx, shopId, dto);
      const [after] = await tx
        .update(promotions)
        .set({ ...row, rev, version: sql`${promotions.version} + 1`, updatedAt: new Date() })
        .where(and(mine, eq(promotions.version, dto.version)))
        .returning();
      if (!after) throw new AppError('VERSION_CONFLICT');
      // The old items are marked deleted (so terminals drop them) and the new ones are added.
      await tx.update(promotionItems).set({ deletedAt: new Date(), rev }).where(and(eq(promotionItems.promotionId, id), isNull(promotionItems.deletedAt)));
      if (items.length) await tx.insert(promotionItems).values(items.map((i) => ({ ...i, shopId, promotionId: id, rev })));
      await this.audit.record(ctx, { action: 'promotion.update', entity: 'promotion', entityId: id, before, after: { ...after, items } }, tx);
      return this.withStatus(after);
    });
  }

  // Ending = setting the end to now. Nothing else changes, so old sales still find their promotion.
  async end(ctx: RequestContext, id: string) {
    return this.writer.write(ctx.shopId!, async (tx, rev) => {
      const mine = and(eq(promotions.id, id), this.live(ctx.shopId!));
      const [before] = await tx.select().from(promotions).where(mine);
      if (!before) throw new AppError('NOT_FOUND');
      if (promotionStatus(before) !== 'running') throw new AppError('PROMOTION_NOT_RUNNING');
      const [after] = await tx
        .update(promotions)
        .set({ endsAt: new Date(), rev, version: sql`${promotions.version} + 1`, updatedAt: new Date() })
        .where(mine)
        .returning();
      await this.audit.record(ctx, { action: 'promotion.end', entity: 'promotion', entityId: id, before, after }, tx);
      return this.withStatus(after!);
    });
  }

  async remove(ctx: RequestContext, id: string) {
    return this.writer.write(ctx.shopId!, async (tx, rev) => {
      const mine = and(eq(promotions.id, id), this.live(ctx.shopId!));
      const [promotion] = await tx.select().from(promotions).where(mine);
      if (!promotion) throw new AppError('NOT_FOUND');
      if (promotionStatus(promotion) !== 'pending') throw new AppError('PROMOTION_NOT_PENDING');
      const now = new Date();
      await tx.update(promotions).set({ deletedAt: now, rev }).where(mine);
      await tx.update(promotionItems).set({ deletedAt: now, rev }).where(and(eq(promotionItems.promotionId, id), isNull(promotionItems.deletedAt)));
      await this.audit.record(ctx, { action: 'promotion.delete', entity: 'promotion', entityId: id, before: promotion }, tx);
      return { deleted: true };
    });
  }
}
```

What to notice: everything goes through `CatalogueWriter.write`, the function from chapter 3. To a terminal a promotion is just more catalogue: it arrives through the same feed after the same push.

**Written around it**

| File | Worth noticing |
| --- | --- |
| `pricing/promotion/schemas/promotion.schema.ts` | Two tables. `promotion_items` says what a promotion covers; exactly one of its three ids is set |
| `pricing/pricing.controller.ts` | `POST /promotions/:id/end` answers 200, not 201: it creates nothing |

**Check**

```bash
BOOKS=$(curl -s -X POST localhost:3000/v1/categories "${WEB[@]}" -H "idempotency-key: $(uuidgen)" -d "{\"name\":\"Books\",\"vatItemId\":\"$EX\"}" | node -pe "$J.id")
GRO=$(curl -s -X POST localhost:3000/v1/categories "${WEB[@]}" -H "idempotency-key: $(uuidgen)" -d '{"name":"Grocery"}' | node -pe "$J.id")
PC=$(curl -s localhost:3000/v1/units "${WEB[@]}" | node -pe "$J.find(u=>u.symbol==='pc').id")
mk() { curl -s -X POST localhost:3000/v1/products "${WEB[@]}" -H "idempotency-key: $(uuidgen)" \
  -d "{\"name\":\"$1\",\"categoryId\":\"$2\",\"unitId\":\"$PC\",\"variants\":[{\"price\":$3,\"isDefault\":true}]}" | node -pe "$J.variants[0].id"; }
RICE=$(mk "Rice 1 kg" $GRO 5500); NOVEL=$(mk "Novel" $BOOKS 30000)

PROMO=$(curl -s -X POST localhost:3000/v1/promotions "${WEB[@]}" -H "idempotency-key: $(uuidgen)" \
  -d "{\"type\":\"special_price\",\"name\":\"Rice week\",\"startsAt\":\"$(node -pe 'new Date().toISOString()')\",\"prices\":[{\"variantId\":\"$RICE\",\"price\":5000}]}" | node -pe "$J.id")
curl -s localhost:3000/v1/promotions "${WEB[@]}" | node -pe "$J.map(p=>p.name+': '+p.status).join(', ')"
# Rice week: running
curl -s -X DELETE localhost:3000/v1/promotions/$PROMO "${WEB[@]}"
# {"ok":false,"code":"160004","error":"PROMOTION_NOT_PENDING", ...}
```

If the categories "Books" or "Grocery" exist from chapter 3's checks, use other names. Keep this terminal open; step 4.13 uses `RICE`, `NOVEL` and `PROMO`.

---

## 4.12 VAT items and promotions join the feed

**Why.** A terminal can only price with what it holds. Chapter 3's feed carried five kinds of row; it now carries eight. The order still means "parents first": VAT items before categories (a category points at one), promotions and their items last (they point at variants, products and categories).

**The code to understand:** the changed parts of `src/v1/catalogue/sync/catalogue-sync.service.ts`.

```ts
const KINDS = [
  { key: 'vatItems', table: vatItems },
  { key: 'units', table: units },
  { key: 'categories', table: categories },
  { key: 'products', table: products },
  { key: 'variants', table: variants },
  { key: 'barcodes', table: barcodes },
  { key: 'promotions', table: promotions },
  { key: 'promotionItems', table: promotionItems },
] as const;
```

```ts
const start = () => Object.fromEntries(KINDS.map(({ key }) => [key, START])) as Cursor;
const empty = () => Object.fromEntries(KINDS.map(({ key }) => [key, []])) as unknown as Record<Kind, unknown[]>;

function decode(cursor?: string): Cursor {
  if (!cursor) return start();
  try {
    const c = JSON.parse(Buffer.from(cursor, 'base64url').toString());
    const position = start();
    for (const { key } of KINDS) {
      // A cursor handed out before a kind existed has no entry for it: that kind starts from the beginning.
      if (c[key] === undefined) continue;
      const [rev, id] = c[key];
      if (!Number.isInteger(rev) || rev < 0 || !UUID.test(id)) throw new Error();
      position[key] = [rev, id];
    }
    return position;
```

What to notice: a cursor is something terminals keep. One handed out yesterday has five entries, not eight. `decode` starts the missing kinds from the beginning instead of refusing the cursor, so no terminal has to reload its catalogue because the server learned something new.

**Check**

```bash
curl -s localhost:3000/v1/catalogue/changes "${WEB[@]}" | node -pe "const d=$J; Object.keys(d).filter(k=>Array.isArray(d[k])).map(k=>k+' '+d[k].length).join(', ')"
# vatItems 3, units 5, categories 2, products 2, variants 2, barcodes 0, promotions 1, promotionItems 1
```

---

## 4.13 The price check

**Why.** Before taking payment, an online terminal asks: "here is my cart and what I computed; is it still right?" The backend prices the same cart from its own data and compares. If a price changed five seconds ago and the push has not arrived, the cashier hears about it before the customer pays, not after.

The backend has no pricing rules of its own. `price()` loads the rows the cart touches and hands them to `buildPriceData` and `priceCart`, the two functions the terminal runs. So the two can only disagree when the terminal's *data* is old, which is exactly what the check is for.

**The file to understand:** `src/v1/pricing/check/pricing.service.ts`.

```ts
import { Injectable } from '@nestjs/common';
import { and, eq, gt, inArray, isNull, lte, or } from 'drizzle-orm';
import {
  buildPriceData, type Cart, checkDiscountLimits, comparePricing, type DiscountLimits, priceCart, PricingError, type PricingResult,
} from '@positive/pricing';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { categories } from '../../catalogue/category/schemas/category.schema.js';
import { barcodes, products, variants } from '../../catalogue/product/schemas/product.schema.js';
import { PinService } from '../../identity/pin/pin.service.js';
import { SettingsService } from '../../platform/settings/settings.service.js';
import { promotionItems, promotions } from '../promotion/schemas/promotion.schema.js';
import { vatItems } from '../vat-item/schemas/vat-item.schema.js';
import type { CheckDto } from './pricing.dto.js';

// A terminal whose clock is more than this far from ours may not price online:
// a wrong clock would start promotions early or keep them running after they ended.
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
const NO_LIMITS: DiscountLimits = { itemPercent: null, itemAmount: null, orderPercent: null, orderAmount: null };

@Injectable()
export class PricingService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly settings: SettingsService,
    private readonly pins: PinService,
  ) {}

  // Price a cart with the prices the shop has NOW.
  //
  // The backend does not have its own pricing rules. It loads the rows the cart touches, hands
  // them to buildPriceData and priceCart - the same two functions the terminal runs - and so
  // can only disagree with a terminal when the terminal's DATA is old.
  // Later chapters (sales, refunds) call this too; that is why it takes no request.
  async price(shopId: string, cart: Cart): Promise<PricingResult> {
    const variantIds = [...new Set(cart.lines.flatMap((l) => (l.variantId ? [l.variantId] : [])))];
    const barcodeIds = [...new Set(cart.lines.flatMap((l) => (l.packBarcodeId ? [l.packBarcodeId] : [])))];
    const at = new Date(cart.at);
    const all = await this.settings.all(shopId);
    const setting = (key: string) => all.find((s) => s.key === key)!.value;

    // One snapshot: a price change saved while we read cannot give us half old, half new rows.
    const rows = await this.db.transaction(
      async (tx) => {
        const v = variantIds.length ? await tx.select().from(variants).where(and(eq(variants.shopId, shopId), inArray(variants.id, variantIds))) : [];
        const productIds = [...new Set(v.map((x) => x.productId))];
        const p = productIds.length ? await tx.select().from(products).where(inArray(products.id, productIds)) : [];
        const categoryIds = [...new Set(p.map((x) => x.categoryId))];
        const c = categoryIds.length ? await tx.select().from(categories).where(inArray(categories.id, categoryIds)) : [];
        const b = barcodeIds.length ? await tx.select().from(barcodes).where(and(eq(barcodes.shopId, shopId), inArray(barcodes.id, barcodeIds))) : [];
        const vat = await tx.select().from(vatItems).where(eq(vatItems.shopId, shopId));
        // Only the promotions running at the moment of the sale ...
        const promos = await tx.select().from(promotions).where(and(
          eq(promotions.shopId, shopId), isNull(promotions.deletedAt), lte(promotions.startsAt, at), or(isNull(promotions.endsAt), gt(promotions.endsAt, at)),
        ));
        // ... and of their items only those that name something in this cart.
        const touches = [
          variantIds.length ? inArray(promotionItems.variantId, variantIds) : undefined,
          productIds.length ? inArray(promotionItems.productId, productIds) : undefined,
          categoryIds.length ? inArray(promotionItems.categoryId, categoryIds) : undefined,
        ].filter((x) => x !== undefined);
        const items = promos.length && touches.length
          ? await tx.select().from(promotionItems).where(and(inArray(promotionItems.promotionId, promos.map((x) => x.id)), isNull(promotionItems.deletedAt), or(...touches)))
          : [];
        return { vatItems: vat, categories: c, products: p, variants: v, barcodes: b, promotions: promos, promotionItems: items };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );

    const data = buildPriceData(rows, {
      regime: setting('tax.regime') as 'standard' | 'trading_stage',
      pricesIncludeVat: setting('tax.prices_include_vat') as boolean,
    });
    try {
      return priceCart(cart, data);
    } catch (e) {
      if (e instanceof PricingError) throw new AppError('VALIDATION', [{ path: 'cart', message: e.message }]);
      throw e;
    }
  }

  // The question a terminal asks before it takes payment: "is what I computed still right?"
  async check(ctx: RequestContext, dto: CheckDto) {
    if (Math.abs(Date.parse(dto.cart.at) - Date.now()) > MAX_CLOCK_SKEW_MS) throw new AppError('PRICING_CLOCK_SKEW', { serverTime: new Date().toISOString() });
    const cart = dto.cart as Cart;
    const result = await this.price(ctx.shopId!, cart);
    const differences = dto.submitted ? comparePricing(dto.submitted as PricingResult, result) : [];
    // The limits of the employee who is acting. No employee (the owner in the back office): no limits.
    const limits = ctx.employeeId ? (await this.pins.grants(ctx.employeeId)).discountLimits : NO_LIMITS;
    return {
      // matches: the terminal may take payment for exactly the totals it showed.
      matches: differences.length === 0 && result.problems.length === 0,
      result,
      differences,
      // Discounts above the cashier's limits. The sale then needs a manager's PIN (DISCOUNT_OVER_LIMIT).
      overLimit: checkDiscountLimits(cart, result, limits),
    };
  }
}
```

What to notice:

- `price()` takes a shop and a cart, no request. Chapter 5 calls it when a sale is submitted, chapter 7 never calls it (a refund reads recorded values).
- The clock rule lives in `check()`, not in `price()`. An offline sale uploaded two days later has an old `at` on purpose; only the *online* check refuses a wrong clock.
- `matches` and `overLimit` are two answers. A 12% discount by a cashier limited to 10% is priced correctly and still needs a manager.
- The queries inside the transaction run one after another. A first version ran them with `Promise.all`; one database connection answers one query at a time, and the driver warned about it.

**Written around it**

| File | Worth noticing |
| --- | --- |
| `pricing/check/pricing.dto.ts` | The cart, and the part of a terminal's result that the comparison reads |
| `pricing/pricing.controller.ts` | `POST /pricing/check` has no `@Idempotent()`: it changes nothing, so sending it twice is harmless |
| `v1.module.ts` | Three new services and one controller registered |

**Check.** In the terminal from step 4.11:

```bash
cart() { echo "{\"cart\":{\"at\":\"$(node -pe 'new Date().toISOString()')\",\"lines\":[{\"id\":\"a\",\"variantId\":\"$RICE\",\"quantity\":2000},{\"id\":\"b\",\"variantId\":\"$NOVEL\",\"quantity\":1000}]}}"; }
curl -s -X POST localhost:3000/v1/pricing/check "${WEB[@]}" -d "$(cart)" | node -pe "const l=$J.result.lines[0]; [l.gross, l.promotionDiscount, l.total]"
# [ 11000, 1000, 10000 ]      two bags at 55.00, "Rice week" takes 10.00 off

curl -s -X POST localhost:3000/v1/promotions/$PROMO/end "${WEB[@]}" | node -pe "$J.status"
# finished
curl -s -X POST localhost:3000/v1/pricing/check "${WEB[@]}" -d "$(cart)" \
  | node -pe "const d=$J; JSON.stringify({matches:d.matches, lines:d.result.lines.map(l=>[l.id,l.total,l.vat,l.exempt]), total:d.result.totals.total, vat:d.result.totals.vat})"
# {"matches":true,"lines":[["a",11000,1435,false],["b",30000,0,true]],"total":41000,"vat":1435}

curl -s -X PUT localhost:3000/v1/settings/tax.regime "${WEB[@]}" -d '{"value":"trading_stage","version":0}' | node -pe "$J.value"
curl -s -X POST localhost:3000/v1/pricing/check "${WEB[@]}" -d "$(cart)" | node -pe "const l=$J.result.lines[0]; [l.vatRate, l.total, l.vat]"
# [ 750, 11000, 767 ]         one setting moved every category without its own VAT item to 7.5%
curl -s -X PUT localhost:3000/v1/settings/tax.regime "${WEB[@]}" -d '{"value":"standard","version":1}' | node -pe "$J.value"

curl -s -X POST localhost:3000/v1/pricing/check "${WEB[@]}" -d '{"cart":{"at":"2026-01-01T00:00:00Z","lines":[{"id":"a","quantity":1000,"open":{"name":"Bag","price":500}}]}}'
# {"ok":false,"code":"160006","error":"PRICING_CLOCK_SKEW", ... "details":{"serverTime":"..."}}
```

The rice is ৳110.00 with ৳14.35 VAT inside; the novel is exempt and carries none.

---

## 4.14 The tests

**The file to understand:** `test/pricing.e2e-spec.ts`. Near its top is a class `Terminal`, about thirty lines: it pulls the feed, keeps the rows, and prices carts with `buildPriceData` and `priceCart`. That is a real terminal in miniature, and most tests are a conversation between it and the backend: the terminal prices, the owner changes something, the backend notices, the terminal syncs, they agree again.

`test/global-setup.ts` was extended to empty the three new tables.

**What the 23 tests cover**

| Group | Tests |
| --- | --- |
| Setup | A new shop starts with three VAT items at revision 1 |
| VAT items | Create and refuse nonsense; edit with a version, built-in items keep their key; a category points at an item of its own shop; in-use items cannot be deleted; only `TAX_EDIT` may change them |
| The terminal prices from the feed | VAT items arrive first and promotions last; a six-line basket (pack price, weighed item, exempt, supplementary duty, open item) matches to the poisha; pricing without a submitted result |
| When the terminal is behind | A price change is named with both prices; a VAT item change, a regime change and VAT-on-top are noticed; off-sale, unknown and other-shop items are problems, not prices |
| Promotions | Validation by type; status from the dates; only pending is editable, running can be ended; the terminal learns of a promotion through the feed; the best promotion wins and the time of the sale decides; no promotion on a typed price, order promotion spread over lines |
| Discount limits | Each discount above the cashier's limits is named; the owner has none |
| What the check refuses | A wrong clock, malformed carts, a forged total, missing and extra lines |
| The feed after all of this | A terminal starting from nothing prices identically; a cursor from before this chapter still works |

**Check for the whole chapter**

```bash
pnpm --filter @positive/pricing test                          # 61 tests
cd apps/backend
pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e     # 7 unit tests, 73 end-to-end tests
```

---

## Mistakes found while building

| What went wrong | How it showed | Fix |
| --- | --- | --- |
| Promotion times were compared as text | Reading the engine again: `"…+06:00" <= "…Z"` compares letters, not moments | Compare with `Date.parse`; a test pins it |
| Queries inside one transaction ran with `Promise.all` | The database driver printed a deprecation warning during the tests | Run them one after another |
| A test expected an ended promotion to vanish from a cart made before the end | The test failed | The engine was right: the time of the sale decides. The test now checks both sides of the end |
| Shops that already exist had no VAT items after the migration | Thinking through `pnpm db:migrate` on the seeded shop | The hand-written end of `0002_pricing.sql`, tested on a database with an existing shop |

## Routes added in this chapter

Reading needs a shop only.

| Route | Notes |
| --- | --- |
| `POST /v1/pricing/check` | `{ cart, submitted? }`. Answers `{ matches, result, differences, overLimit }`. `cart.at` must be within 5 minutes of the server's time |
| `GET /v1/vat-items` | |
| `POST /v1/vat-items`, `PATCH /:id`, `DELETE /:id` | `TAX_EDIT`. Built-in and in-use items cannot be deleted |
| `GET /v1/promotions?status=`, `GET /v1/promotions/:id` | Status is pending, running or finished |
| `POST /v1/promotions`, `PATCH /:id`, `DELETE /:id` | `PROMOTIONS_EDIT`. Edit and delete only while pending |
| `POST /v1/promotions/:id/end` | `PROMOTIONS_EDIT`. Only while running |
| `POST /v1/categories`, `PATCH /v1/categories/:id` | Now accept `vatItemId` (or `null`) |
| `GET /v1/catalogue/changes` | Now also returns `vatItems`, `promotions`, `promotionItems` |

## Versions pinned in this chapter

No new packages from outside. `packages/pricing` uses the TypeScript, Vitest and tsx versions already in the workspace and has no runtime dependencies at all, which is what lets it run inside the Android app.

## Alternatives rejected

| Instead of | I considered | Why not |
| --- | --- | --- |
| One shared package | Pricing rules in the backend, re-implemented in the app | Two implementations drift, and each drift flags honest sales. One implementation plus golden cases cannot drift unnoticed |
| The terminal prices, the backend checks | The backend prices, the terminal displays | The shop must sell with no connection (section 6.3). A terminal that cannot price cannot sell offline |
| Integers: poisha, thousandths, basis points | Decimals or a decimal library | Integers are exact, need no dependency, and run the same in every JavaScript engine |
| One best promotion per line | Stacking promotions | Stacking makes the order matter and the receipt hard to explain. "The best one for you" is one sentence |
| Each line stores its share of the order discount | Storing the order discount on the order only | A partial refund would have to work the share out again, and could get a different poisha |
| Totals as sums of lines | VAT computed on the order total | A total-level VAT differs from the sum of line VATs by rounding, and then no single line can be refunded exactly |
| Promotion status read off the dates | A status column changed by a scheduled job | A job can fail or run late, and an offline terminal would never see the change |
| Editing only pending promotions | Editing running ones | Sales priced an hour ago must stay explainable by the promotion as it was |
| The regime setting picks the default VAT item | A VAT item on every category | Changing regime would mean editing every category, and one forgotten category is a wrong VAT return |
| `exempt` as a flag | Exempt as "rate 0" | The VAT report lists exempt sales and zero-rated sales separately |
| Limits checked beside the engine | The engine refusing an over-limit discount | A manager's PIN can allow it, so it is not an error of the cart |
| A tolerant cursor | A new cursor version, forcing a full reload | Every terminal would download the catalogue again for a server-side addition |
| A hand-written data step in the migration | A separate script to run after migrating | A script can be forgotten. The migration cannot |

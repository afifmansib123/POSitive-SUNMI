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

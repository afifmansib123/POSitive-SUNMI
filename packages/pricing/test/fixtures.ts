import type { PriceData } from '../src/index.js';

// A small shop used by the tests. Ids are short on purpose so the tests read easily.
export function shop(over: Partial<PriceData['settings']> = {}): PriceData {
  return {
    settings: { regime: 'standard', pricesIncludeVat: true, ...over },
    vatItems: {
      std: { id: 'std', key: 'standard', rate: 1500, sdRate: 0, exempt: false },
      trade: { id: 'trade', key: 'trading_stage', rate: 750, sdRate: 0, exempt: false },
      exempt: { id: 'exempt', key: 'exempt', rate: 0, sdRate: 0, exempt: true },
      luxury: { id: 'luxury', key: 'custom_luxury', rate: 1500, sdRate: 1000, exempt: false },
    },
    categories: {
      grocery: { vatItemId: null }, // follows the regime
      staples: { vatItemId: 'exempt' },
      perfume: { vatItemId: 'luxury' },
    },
    variants: {
      soap: { id: 'soap', productId: 'p-soap', categoryId: 'grocery', price: 5500, status: 'on_sale' },
      cola: { id: 'cola', productId: 'p-cola', categoryId: 'grocery', price: 2500, status: 'on_sale' },
      onion: { id: 'onion', productId: 'p-onion', categoryId: 'grocery', price: 12000, status: 'on_sale' }, // per kg
      rice: { id: 'rice', productId: 'p-rice', categoryId: 'staples', price: 45000, status: 'on_sale' },
      attar: { id: 'attar', productId: 'p-attar', categoryId: 'perfume', price: 23000, status: 'on_sale' },
      old: { id: 'old', productId: 'p-old', categoryId: 'grocery', price: 1000, status: 'off_sale' },
    },
    barcodes: {
      'cola-carton': { id: 'cola-carton', variantId: 'cola', quantity: 24000, packPrice: 57600 },
      'soap-six': { id: 'soap-six', variantId: 'soap', quantity: 6000, packPrice: null },
    },
    promotions: [],
  };
}

export const AT = '2026-12-01T10:00:00.000Z';

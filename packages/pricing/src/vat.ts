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

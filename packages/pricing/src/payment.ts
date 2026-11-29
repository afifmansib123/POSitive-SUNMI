import { mulDiv } from './money.js';

// Rules of paying, not of pricing. The total of a sale is never touched by anything in this file.

// Cash cannot be handed over in every amount: the smallest coin in use decides.
// `unit` is that coin in poisha: 100 = whole taka, 500 = 5 taka, 1 = no rounding.
// Half a unit rounds up: 41.50 becomes 42.00, 41.49 becomes 41.00.
export function roundCash(amount: number, unit: number): number {
  if (!Number.isSafeInteger(unit) || unit < 1) throw new RangeError('the rounding unit must be a whole number of poisha, 1 or more');
  return mulDiv(amount, 1, unit) * unit;
}

// What rounding does to a cash payment that settles `amount` of a sale:
//   +63  the customer hands over 0.63 more than the amount
//   -37  the customer hands over 0.37 less
// The sale's total stays what it was; this difference is recorded on the payment.
export function cashRounding(amount: number, unit: number): number {
  return roundCash(amount, unit) - amount;
}

// The provider's fee on a payment. feeRate is basis points: 150 = 1.5%. Zero is a normal value.
export function expectedFee(amount: number, feeRate: number): number {
  return mulDiv(amount, feeRate, 10_000);
}

// Refunds are calculated from what the sale RECORDED, never by pricing again (requirements, 6.4).
// Prices, promotions and VAT rates may all have changed since the sale; none of that matters here.

// The numbers a sale line recorded (PricedLine), as far as a refund needs them.
export interface RecordedLine {
  quantity: number; // thousandths sold
  gross: number;
  promotionDiscount: number;
  manualDiscount: number;
  orderDiscount: number;
  amount: number;
  base: number;
  sd: number;
  vat: number;
  total: number;
}
export type RefundAmounts = Omit<RecordedLine, 'quantity'>;

// The share of `value` that belongs to `part` out of `whole`, rounded DOWN.
function shareOf(value: number, part: number, whole: number): number {
  return Number((BigInt(value) * BigInt(part)) / BigInt(whole));
}

// What a line is worth up to and including its first `quantity` thousandths.
// Every amount is its share rounded down, except at the full quantity, where it is the recorded
// amount itself. So whatever is lost to rounding on the way is carried by the last unit.
function upTo(line: RecordedLine, quantity: number, pricesIncludeVat: boolean): RefundAmounts {
  if (quantity === line.quantity) { const { quantity: _, ...all } = line; return all; }
  const share = (value: number) => shareOf(value, quantity, line.quantity);
  // Three amounts are shared out; the others follow from them, so that for every partial refund
  // too base + sd + vat = total and gross - discounts = amount.
  const total = share(line.total);
  const vat = share(line.vat);
  const sd = share(line.sd);
  const base = total - sd - vat;
  const amount = pricesIncludeVat ? total : base;
  const promotionDiscount = share(line.promotionDiscount);
  const manualDiscount = share(line.manualDiscount);
  const orderDiscount = share(line.orderDiscount);
  return { gross: amount + promotionDiscount + manualDiscount + orderDiscount, promotionDiscount, manualDiscount, orderDiscount, amount, base, sd, vat, total };
}

// What to give back for `quantity` of a line of which `alreadyReturned` has been returned before.
//
// It is the difference between two running totals: the line's worth up to (alreadyReturned +
// quantity) minus its worth up to alreadyReturned. Because of that, it does not matter how a
// return is split up: three bars at once, or one today and two tomorrow, add up to the same
// poisha, and returning everything gives back exactly what was paid.
export function refundLine(line: RecordedLine, alreadyReturned: number, quantity: number, pricesIncludeVat: boolean): RefundAmounts {
  for (const n of [alreadyReturned, quantity]) if (!Number.isSafeInteger(n) || n < 0) throw new RangeError('quantities are whole thousandths, zero or more');
  if (quantity === 0) throw new RangeError('nothing to return');
  if (alreadyReturned + quantity > line.quantity) throw new RangeError('more than was sold');
  const after = upTo(line, alreadyReturned + quantity, pricesIncludeVat);
  const before = alreadyReturned === 0 ? null : upTo(line, alreadyReturned, pricesIncludeVat);
  if (!before) return after;
  const out = {} as RefundAmounts;
  for (const k of Object.keys(after) as (keyof RefundAmounts)[]) out[k] = after[k] - before[k];
  return out;
}

// The totals of a refund: sums of its lines, like the totals of a sale.
export function refundTotals(lines: RefundAmounts[]): RefundAmounts {
  const sum = (k: keyof RefundAmounts) => lines.reduce((a, l) => a + l[k], 0);
  return {
    gross: sum('gross'), promotionDiscount: sum('promotionDiscount'), manualDiscount: sum('manualDiscount'), orderDiscount: sum('orderDiscount'),
    amount: sum('amount'), base: sum('base'), sd: sum('sd'), vat: sum('vat'), total: sum('total'),
  };
}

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

// What a person typed, or a cell of a spreadsheet, into whole poisha: "450" -> 45000,
// "1,250.5" -> 125050. Read as text: no floating-point number ever holds the amount. Null when
// the text is not an amount: empty, negative, more than two decimals, or above MAX_AMOUNT.
// Commas are taken only where a separator of thousands (or of lakh: 1,25,000) can stand, so
// "450,00", which is 450 written with a decimal comma, is refused and not read as 45,000.
export function parseMoney(text: string): number | null {
  const m = /^(\d{1,3}(?:,\d{2,3})*,\d{3}|\d+)(?:\.(\d{1,2}))?$/.exec(text.trim());
  const whole = m?.[1]!.replace(/,/g, '');
  if (!m || !whole || whole.length > 10) return null;
  const poisha = Number(whole) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return poisha <= MAX_AMOUNT ? poisha : null;
}

// The same for a quantity, into whole thousandths: "24" -> 24000, "1.25" -> 1250.
export function parseQuantity(text: string): number | null {
  const m = /^(\d{1,9})(?:\.(\d{1,3}))?$/.exec(text.trim());
  return m ? Number(m[1]) * 1000 + Number((m[2] ?? '').padEnd(3, '0')) : null;
}

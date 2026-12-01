import { allocate, mulDiv, parseMoney, parseQuantity, percentOf, splitTax } from '../src/index.js';

describe('mulDiv', () => {
  it('rounds half up', () => {
    expect(mulDiv(1005, 12000, 1000)).toBe(12060); // 1.005 kg at 120.00 per kg
    expect(mulDiv(1, 1, 2)).toBe(1); // 0.5 goes up
    expect(mulDiv(1, 1, 3)).toBe(0); // 0.33 goes down
    expect(mulDiv(333, 999, 1000)).toBe(333); // 332.667
  });
  it('is exact where ordinary numbers are not', () => {
    // 100,000 units at 99,999,999.99: the product is 10^18, far past what a JS number holds exactly
    expect(mulDiv(100_000_000, 9_999_999_999, 1_000_000_000)).toBe(1_000_000_000);
    expect(mulDiv(123_456_789, 987_654_321, 1000)).toBe(121_932_631_112_635);
  });
  it('refuses fractions, negatives and division by zero', () => {
    expect(() => mulDiv(1.5, 1, 1)).toThrow();
    expect(() => mulDiv(-1, 1, 1)).toThrow();
    expect(() => mulDiv(1, 1, 0)).toThrow();
  });
  it('percentOf takes whole percentages', () => {
    expect(percentOf(9999, 10)).toBe(1000); // 999.9
    expect(percentOf(45000, 15)).toBe(6750);
  });
});

describe('allocate', () => {
  it('gives the remainder to the last line', () => {
    expect(allocate(1000, [3333, 3333, 3334])).toEqual([333, 333, 334]);
  });
  it('always adds up exactly and never gives a line more than it is worth', () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let run = 0; run < 2000; run++) {
      const weights = Array.from({ length: 1 + rnd(8) }, () => rnd(5) === 0 ? 0 : rnd(100_000));
      const sum = weights.reduce((a, b) => a + b, 0);
      const total = sum === 0 ? 0 : rnd(sum + 1);
      const shares = allocate(total, weights);
      expect(shares.reduce((a, b) => a + b, 0)).toBe(total);
      shares.forEach((s, i) => { expect(s).toBeGreaterThanOrEqual(0); expect(s).toBeLessThanOrEqual(weights[i]!); });
    }
  });
  it('spills backwards when the last line is already full', () => {
    expect(allocate(10, [9, 1])).toEqual([9, 1]);
    expect(allocate(5, [3, 3, 0])).toEqual([2, 3, 0]);
  });
  it('refuses to allocate more than the lines are worth', () => {
    expect(() => allocate(11, [5, 5])).toThrow();
  });
});

describe('splitTax', () => {
  it('takes VAT out of a price that includes it', () => {
    expect(splitTax(10400, 1500, 0, true)).toEqual({ base: 9043, sd: 0, vat: 1357, total: 10400 });
  });
  it('adds VAT to a price that does not include it', () => {
    expect(splitTax(10000, 750, 0, false)).toEqual({ base: 10000, sd: 0, vat: 750, total: 10750 });
  });
  it('charges VAT on value plus supplementary duty', () => {
    expect(splitTax(10000, 1500, 1000, false)).toEqual({ base: 10000, sd: 1000, vat: 1650, total: 12650 });
    expect(splitTax(23000, 1500, 1000, true)).toEqual({ base: 18182, sd: 1818, vat: 3000, total: 23000 });
  });
  it('leaves an exempt line alone', () => {
    expect(splitTax(5000, 0, 0, true)).toEqual({ base: 5000, sd: 0, vat: 0, total: 5000 });
  });
});

describe('amounts and quantities typed as text (chapter 23)', () => {
  it('reads an amount into whole poisha without a float', () => {
    expect(parseMoney('450')).toBe(45000);
    expect(parseMoney('450.5')).toBe(45050);
    expect(parseMoney(' 1,250.50 ')).toBe(125050);
    expect(parseMoney('0.07')).toBe(7);
    expect(parseMoney('10.37')).toBe(1037); // 10.37 * 100 is 1036.9999999999999 as a float
    expect(parseMoney('99999999.99')).toBe(9_999_999_999);
    expect(parseMoney('1,25,000')).toBe(12_500_000); // lakh grouping
    expect(parseMoney('12,345,678.90')).toBe(1_234_567_890);
  });
  it('refuses what is not an amount', () => {
    for (const bad of ['', ' ', '-5', '4.505', '1e3', 'ten', '12.', '.5', '100000000.00', '8.94011E+12', '450,00', '4,50', ',450', '1,2345', '1,,000']) expect(parseMoney(bad)).toBeNull();
  });
  it('reads a quantity into whole thousandths', () => {
    expect(parseQuantity('24')).toBe(24000);
    expect(parseQuantity('1.25')).toBe(1250);
    expect(parseQuantity('0.005')).toBe(5);
    for (const bad of ['', '-1', '1.2345', 'two', '1,5']) expect(parseQuantity(bad)).toBeNull();
  });
});

import { cashRounding, expectedFee, roundCash } from '../src/index.js';

describe('cash rounding', () => {
  it('rounds to the smallest coin in use, half up', () => {
    expect([4137, 4149, 4150, 4199, 4100].map((a) => roundCash(a, 100))).toEqual([4100, 4100, 4200, 4200, 4100]);
    expect([4137, 4250, 4249, 200, 250].map((a) => roundCash(a, 500))).toEqual([4000, 4500, 4000, 0, 500]);
    expect(roundCash(4137, 1)).toBe(4137); // unit 1: no rounding
    expect(roundCash(0, 100)).toBe(0);
  });
  it('says what the rounding adds or takes away', () => {
    expect([4137, 4163, 4100, 30].map((a) => cashRounding(a, 100))).toEqual([-37, 37, 0, -30]);
    for (let a = 0; a < 3000; a += 7) expect(Math.abs(cashRounding(a, 100))).toBeLessThanOrEqual(50);
  });
  it('refuses a unit that is not a whole positive number', () => {
    expect(() => roundCash(100, 0)).toThrow(RangeError);
    expect(() => roundCash(100, 2.5)).toThrow(RangeError);
  });
});

describe('expected fee', () => {
  it('is the rate applied once, rounded half up; zero is a normal rate', () => {
    expect(expectedFee(100_000, 150)).toBe(1500); // 1.5% of 1,000.00
    expect(expectedFee(4137, 150)).toBe(62); // 62.055 poisha
    expect(expectedFee(4137, 0)).toBe(0);
    expect(expectedFee(33, 150)).toBe(0); // 0.495
    expect(expectedFee(34, 150)).toBe(1); // 0.51
  });
});

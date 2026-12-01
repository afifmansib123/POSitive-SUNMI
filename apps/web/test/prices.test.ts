import { describe, expect, it } from 'vitest';
import { fromDhaka, newPrice, toDhaka } from '../src/lib/prices';

describe('a price changed with many others', () => {
  it('goes up or down by a share of itself, to the poisha', () => {
    expect(newPrice(45000, { up: true, how: 'percent', by: 500, roundTo: 1 })).toBe(47250);
    expect(newPrice(45000, { up: false, how: 'percent', by: 500, roundTo: 1 })).toBe(42750);
    expect(newPrice(8550, { up: true, how: 'percent', by: 250, roundTo: 1 })).toBe(8764); // 85.50 + 2.5% = 87.6375: the share 2.1375 rounds to 2.14
    expect(newPrice(1037, { up: true, how: 'percent', by: 1, roundTo: 1 })).toBe(1037); // a hundredth of a percent of 10.37 is nothing
  });
  it('goes up or down by an amount', () => {
    expect(newPrice(45000, { up: true, how: 'amount', by: 1050, roundTo: 1 })).toBe(46050);
    expect(newPrice(45000, { up: false, how: 'amount', by: 1050, roundTo: 1 })).toBe(43950);
  });
  it('is brought to the nearest coin, a half going up', () => {
    expect(newPrice(8550, { up: true, how: 'percent', by: 250, roundTo: 100 })).toBe(8800); // 87.64 -> 88
    expect(newPrice(8540, { up: true, how: 'amount', by: 9, roundTo: 100 })).toBe(8500); // 85.49 -> 85
    expect(newPrice(8540, { up: true, how: 'amount', by: 10, roundTo: 100 })).toBe(8600); // 85.50 -> 86
    expect(newPrice(47250, { up: true, how: 'amount', by: 0, roundTo: 500 })).toBe(47500); // 472.50 -> 475
    expect(newPrice(47249, { up: true, how: 'amount', by: 0, roundTo: 500 })).toBe(47000);
    expect(newPrice(47250, { up: true, how: 'amount', by: 0, roundTo: 1000 })).toBe(47000);
  });
  it('is not a price when nothing or less is left', () => {
    expect(newPrice(5000, { up: false, how: 'amount', by: 5000, roundTo: 1 })).toBeNull();
    expect(newPrice(5000, { up: false, how: 'amount', by: 9000, roundTo: 1 })).toBeNull();
    expect(newPrice(5000, { up: false, how: 'percent', by: 10_000, roundTo: 1 })).toBeNull();
    expect(newPrice(40, { up: false, how: 'amount', by: 0, roundTo: 100 })).toBeNull(); // 0.40 to the nearest taka is nothing
    expect(newPrice(0, { up: true, how: 'percent', by: 500, roundTo: 1 })).toBeNull();
    expect(newPrice(9_999_999_900, { up: true, how: 'amount', by: 100, roundTo: 1 })).toBeNull(); // more than an amount can be
    expect(newPrice(9_999_999_900, { up: true, how: 'amount', by: 99, roundTo: 1 })).toBe(9_999_999_999);
  });
});

describe('a moment of a promotion', () => {
  it('is typed as the shop reads its clock and sent as that moment in Dhaka', () => {
    expect(fromDhaka('2026-12-05T09:00')).toBe('2026-12-05T09:00:00+06:00');
    expect(new Date(fromDhaka('2026-12-05T02:30')!).toISOString()).toBe('2026-12-04T20:30:00.000Z');
  });
  it('comes back as it was typed', () => {
    for (const text of ['2026-12-05T09:00', '2027-01-01T00:00', '2026-12-31T23:59', '2028-02-29T05:59']) expect(toDhaka(fromDhaka(text)!)).toBe(text);
    expect(toDhaka('2026-12-04T20:30:00.000Z')).toBe('2026-12-05T02:30');
  });
  it('is refused when it is no moment', () => {
    for (const text of ['', '2026-12-05', '2026-12-05 09:00', '2026-02-31T09:00', '2026-13-01T09:00', '2026-12-05T24:30', 'tomorrow']) expect(fromDhaka(text), text).toBeNull();
  });
});

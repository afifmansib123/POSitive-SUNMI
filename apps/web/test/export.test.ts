import { describe, expect, it } from 'vitest';
import { fileCell, fileSheets } from '../src/lib/export';

describe('a cell of a report, written to a file', () => {
  it('money is a number with two decimals, a quantity one with up to three', () => {
    expect(fileCell({ money: 1037 })).toEqual({ value: 10.37, type: Number, format: '0.00' });
    expect(fileCell({ money: -4000 })).toEqual({ value: -40, type: Number, format: '0.00' });
    expect(fileCell({ quantity: 1250 })).toEqual({ value: 1.25, type: Number, format: '0.###' });
    expect(fileCell({ rate: 750 })).toEqual({ value: 0.075, type: Number, format: '0.##%' });
  });
  it('every amount up to the largest comes back to the same poisha', () => {
    for (const poisha of [1, 7, 1037, 45000, 123_456_789, 9_999_999_999]) expect(Math.round((fileCell({ money: poisha }) as { value: number }).value * 100)).toBe(poisha);
  });
  it('a moment is written in the shop\'s time, a link as its text, the rest as it is', () => {
    expect(fileCell({ when: '2026-12-01T18:30:00.000Z' })).toBe('02-12-2026 00:30');
    expect(fileCell({ when: null })).toBeNull();
    expect(fileCell({ text: 'Soap', href: '/stock/1' })).toBe('Soap');
    expect([fileCell('Cash'), fileCell(4), fileCell(null)]).toEqual(['Cash', 4, null]);
  });
});

describe('the tables of a report as the sheets of a file', () => {
  it('a sheet each: the head, the rows, the foot; a name a spreadsheet accepts', () => {
    const [sheet] = fileSheets([{ id: 'x', title: 'Sales by day: 1/12 to 31/12 [all]', head: ['Day', 'Total'], rows: [['2026-12-01', { money: 65600 }]], foot: ['', { money: 65600 }] }]);
    expect(sheet!.sheet).toBe('Sales by day  1 12 to 31 12  al');
    expect(sheet!.data).toEqual([['Day', 'Total'], ['2026-12-01', { value: 656, type: Number, format: '0.00' }], ['', { value: 656, type: Number, format: '0.00' }]]);
  });
});

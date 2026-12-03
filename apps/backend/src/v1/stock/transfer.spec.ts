import { describe, expect, it } from 'vitest';
import { arrived } from './transfer.service.js';

// What arrived of a line, spread over the dated goods it left with.
describe('arrived', () => {
  const A = { batchNo: 'A', expiry: '2027-01-10', quantity: 12000 };
  const B = { batchNo: 'B', expiry: '2027-03-01', quantity: 8000 };
  it('all of it: every batch as it left', () => {
    expect(arrived(20000, [A, B])).toEqual([A, B]);
  });
  it('less: the earliest expiry is filled first, the shortage falls on the last', () => {
    expect(arrived(18000, [A, B])).toEqual([A, { ...B, quantity: 6000 }]);
    expect(arrived(5000, [A, B])).toEqual([{ ...A, quantity: 5000 }]);
  });
  it('goods without a date come after the dated ones', () => {
    // sent 20 = 12 of A + 8 undated; 18 arrived
    expect(arrived(18000, [A])).toEqual([A, { batchNo: null, expiry: null, quantity: 6000 }]);
    expect(arrived(7000, [])).toEqual([{ batchNo: null, expiry: null, quantity: 7000 }]);
  });
  it('nothing arrived: nothing', () => {
    expect(arrived(0, [A, B])).toEqual([]);
  });
});

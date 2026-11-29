import { dhakaDay, rangeOf } from './range.js';

const error = (from?: string, to?: string) => { try { rangeOf(from, to); } catch (e: any) { return e.details[0].path; } };

describe('report ranges', () => {
  it('a day begins at midnight in Dhaka', () => {
    const r = rangeOf('2026-11-29', '2026-11-29');
    expect([r.start.toISOString(), r.end.toISOString(), r.days]).toEqual(['2026-11-28T18:00:00.000Z', '2026-11-29T18:00:00.000Z', 1]);
    expect(dhakaDay(new Date('2026-11-28T18:00:00Z'))).toBe('2026-11-29');
    expect(dhakaDay(new Date('2026-11-28T17:59:59Z'))).toBe('2026-11-28');
  });
  it('both ends are included; a month is its first to its last day', () => {
    expect(rangeOf('2026-11-01', '2026-11-30')).toMatchObject({ from: '2026-11-01', to: '2026-11-30', days: 30 });
    expect(rangeOf('2026-11', '2026-11')).toMatchObject({ from: '2026-11-01', to: '2026-11-30', days: 30 });
    expect(rangeOf('2028-02')).toMatchObject({ from: '2028-02-01', to: '2028-02-29', days: 29 }); // a leap year
    expect(rangeOf('2026-07', '2027-06')).toMatchObject({ from: '2026-07-01', to: '2027-06-30', days: 365 }); // a fiscal year
    expect(rangeOf('2026-11-29')).toMatchObject({ from: '2026-11-29', to: '2026-11-29', days: 1 });
  });
  it('with nothing given it is today, in Dhaka', () => {
    expect(rangeOf(undefined, undefined, new Date('2026-11-29T19:00:00Z'))).toMatchObject({ from: '2026-11-30', to: '2026-11-30' });
  });
  it('refuses what is not a day, a backwards range, and more than a year', () => {
    expect(error('29/11/2026')).toBe('from');
    expect(error('2026-02-30')).toBe('from');
    expect(error('2026-11-01', 'yesterday')).toBe('to');
    expect(error('2026-11-30', '2026-11-01')).toBe('to');
    expect(error('2025-01-01', '2026-12-31')).toBe('to');
  });
});

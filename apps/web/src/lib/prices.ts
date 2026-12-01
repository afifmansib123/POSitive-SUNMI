import { MAX_AMOUNT, mulDiv } from '@positive/pricing';

// Changing many prices at once (WS-022), and the two moments of a promotion.

// What is done to each price: raised or lowered, by a share of itself or by an amount, and then
// brought to the nearest coin the shop wants its prices in.
export interface PriceChange {
  up: boolean;
  how: 'percent' | 'amount';
  by: number; // basis points for a percentage (250 = 2.5%), poisha for an amount
  roundTo: number; // poisha: 1 leaves the price as it comes out, 100 is the nearest whole taka
}
export const ROUND_TO = [1, 100, 500, 1000] as const;

// The price after the change, in whole poisha; null when what comes out is not a price (nothing,
// less than nothing, or more than an amount can be). Whole numbers all the way: the share is taken by the pricing package's
// own mulDiv, which rounds a half up, as every amount in the system is rounded.
export function newPrice(price: number, change: PriceChange): number | null {
  const step = change.how === 'percent' ? mulDiv(price, change.by, 10_000) : change.by;
  const moved = change.up ? price + step : price - step;
  const rounded = Math.floor((moved + Math.floor(change.roundTo / 2)) / change.roundTo) * change.roundTo;
  return rounded > 0 && rounded <= MAX_AMOUNT ? rounded : null;
}

// A promotion starts and ends at a moment of the shop's day, and the shop is in Dhaka, six
// hours ahead of UTC all year. A moment is typed as "2026-12-05T09:00" (what a date-and-time
// field holds) and sent as that moment in Dhaka, whatever zone the browser is set to.
export const fromDhaka = (typed: string): string | null => {
  const text = typed.trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(text)) return null;
  const iso = `${text}:00+06:00`;
  // 31 February is a text of the right shape and no day
  return Number.isNaN(Date.parse(iso)) || toDhaka(iso) !== text ? null : iso;
};
export const toDhaka = (iso: string): string => new Date(new Date(iso).getTime() + 6 * 60 * 60 * 1000).toISOString().slice(0, 16);

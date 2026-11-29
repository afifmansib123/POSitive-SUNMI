import type { PricedLine, PricingResult } from './types.js';

export type DifferenceReason = 'price_changed' | 'promotion_changed' | 'vat_changed' | 'amount_mismatch' | 'line_missing' | 'line_unexpected' | 'total_mismatch';

export interface Difference {
  lineId?: string;
  reason: DifferenceReason;
  submitted?: number | string | null;
  current?: number | string | null;
}

// Compare what a terminal computed with what the backend computes now, and say WHY they differ,
// so the terminal can show the cashier which lines changed.
export function comparePricing(submitted: PricingResult, current: PricingResult): Difference[] {
  const differences: Difference[] = [];
  const mine = new Map(current.lines.map((l) => [l.id, l]));

  for (const s of submitted.lines) {
    const c = mine.get(s.id);
    if (!c) { differences.push({ lineId: s.id, reason: 'line_missing' }); continue; }
    mine.delete(s.id);
    const first = firstDifference(s, c);
    if (first) differences.push({ lineId: s.id, ...first });
  }
  for (const id of mine.keys()) differences.push({ lineId: id, reason: 'line_unexpected' });

  if (differences.length === 0 && submitted.totals.total !== current.totals.total) {
    differences.push({ reason: 'total_mismatch', submitted: submitted.totals.total, current: current.totals.total });
  }
  return differences;
}

function firstDifference(s: PricedLine, c: PricedLine): Omit<Difference, 'lineId'> | null {
  if (s.price !== c.price || s.per !== c.per) return { reason: 'price_changed', submitted: s.price, current: c.price };
  if (s.promotionId !== c.promotionId || s.promotionDiscount !== c.promotionDiscount) {
    return { reason: 'promotion_changed', submitted: s.promotionId, current: c.promotionId };
  }
  if (s.vatRate !== c.vatRate || s.sdRate !== c.sdRate || s.exempt !== c.exempt) return { reason: 'vat_changed', submitted: s.vatRate, current: c.vatRate };
  const same = (['quantity', 'gross', 'manualDiscount', 'orderDiscount', 'amount', 'base', 'sd', 'vat', 'total'] as const).every((k) => s[k] === c[k]);
  return same ? null : { reason: 'amount_mismatch', submitted: s.total, current: c.total };
}

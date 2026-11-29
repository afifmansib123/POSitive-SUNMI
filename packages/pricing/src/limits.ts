import type { Cart, PricingResult } from './types.js';

// The four limits of a role (chapter 2). null = no limit; 0 = no discount allowed.
// Percent limits are whole percentages; amount limits are poisha.
export interface DiscountLimits {
  itemPercent: number | null;
  itemAmount: number | null;
  orderPercent: number | null;
  orderAmount: number | null;
}

export interface LimitViolation {
  scope: 'item' | 'order';
  lineId?: string;
  kind: 'percent' | 'amount';
  limit: number;
  value: number;
}

// Which of the cashier's own discounts are above what their role allows.
// Automatic promotions are not the cashier's doing and are never counted.
// A percentage discount is measured against the percent limit, an amount discount against the amount limit.
export function checkDiscountLimits(cart: Cart, result: PricingResult, limits: DiscountLimits): LimitViolation[] {
  const violations: LimitViolation[] = [];
  const over = (limit: number | null, value: number) => limit !== null && value > limit;

  for (const line of cart.lines) {
    const d = line.discount;
    if (!d || d.value === 0) continue;
    const priced = result.lines.find((l) => l.id === line.id);
    if (!priced) continue;
    if (d.type === 'percent' && over(limits.itemPercent, d.value)) {
      violations.push({ scope: 'item', lineId: line.id, kind: 'percent', limit: limits.itemPercent!, value: d.value });
    }
    if (d.type === 'amount' && over(limits.itemAmount, priced.manualDiscount)) {
      violations.push({ scope: 'item', lineId: line.id, kind: 'amount', limit: limits.itemAmount!, value: priced.manualDiscount });
    }
  }

  const d = cart.discount;
  if (d && d.value > 0) {
    if (d.type === 'percent' && over(limits.orderPercent, d.value)) {
      violations.push({ scope: 'order', kind: 'percent', limit: limits.orderPercent!, value: d.value });
    }
    if (d.type === 'amount' && over(limits.orderAmount, result.totals.orderManualDiscount)) {
      violations.push({ scope: 'order', kind: 'amount', limit: limits.orderAmount!, value: result.totals.orderManualDiscount });
    }
  }
  return violations;
}

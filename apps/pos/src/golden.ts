import { ENGINE_VERSION, priceCart, type Cart, type PriceData, type PricingResult } from '@positive/pricing';
import cases from '@positive/pricing/golden/cases.json';

// Chapter 4 saved twelve carts with the result the pricing engine gives for them
// (packages/pricing/golden/cases.json). The backend's tests replay that file on Node.
// This replays the SAME file inside the app, on the phone's own JavaScript engine (Hermes).
// If both pass, the terminal and the backend price alike - not by hope, by proof.
export interface GoldenReport {
  engine: number;
  cases: number;
  passed: number;
  failed: string[];
  milliseconds: number;
  runtime: string;
}

// Two results are equal when they are the same JSON. Keys are sorted first, so the order in
// which an engine happens to list them does not matter.
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v,
  );
}

export function runGolden(): GoldenReport {
  const list = cases as unknown as { name: string; data: PriceData; cart: Cart; expected: PricingResult }[];
  const started = Date.now();
  const failed: string[] = [];
  for (const c of list) {
    try {
      if (canonical(priceCart(c.cart, c.data)) !== canonical(c.expected)) failed.push(c.name);
    } catch (e) {
      failed.push(`${c.name}: ${(e as Error).message}`);
    }
  }
  const hermes = (globalThis as { HermesInternal?: { getRuntimeProperties?: () => Record<string, string> } }).HermesInternal;
  return {
    engine: ENGINE_VERSION, cases: list.length, passed: list.length - failed.length, failed, milliseconds: Date.now() - started,
    runtime: hermes ? `Hermes ${hermes.getRuntimeProperties?.()['OSS Release Version'] ?? ''}`.trim() : 'not Hermes',
  };
}

import { expectedFee } from '@positive/pricing';
import { randomUUID } from 'node:crypto';
import type { PaymentProvider, ProviderCreated, ProviderState, SettlementRecord } from './payment-provider.js';

const dhakaDay = (at: Date) => new Date(at.getTime() + 6 * 3_600_000).toISOString().slice(0, 10);

// A payment provider that lives inside the backend. It plays the part of the outside world in
// development and in the test environment (PAY-09): it hands out codes, remembers who "paid",
// and keeps its own records with its own fee, exactly like a real provider would.
// It is NOT a database table on purpose: a real provider's memory is not ours either.
//
// The three members at the bottom are what a real provider does not have: the "customer pays"
// button and two switches for trying out bad days.
export class TestProvider implements PaymentProvider {
  readonly name = 'test';
  private payments = new Map<string, { amount: number; reference: string; status: ProviderState['status']; expiresAt: Date; paidAt?: Date; fee?: number }>();

  async create(input: { amount: number; reference: string; methodType: string }): Promise<ProviderCreated> {
    this.answer();
    const ref = `TEST-${randomUUID().slice(0, 13).toUpperCase()}`;
    const expiresAt = new Date(Date.now() + 5 * 60_000);
    this.payments.set(ref, { amount: input.amount, reference: input.reference, status: 'pending', expiresAt });
    return { ref, display: `TESTQR|${ref}|${(input.amount / 100).toFixed(2)}|BDT`, expiresAt };
  }

  async status(ref: string): Promise<ProviderState> {
    this.answer();
    const p = this.payments.get(ref);
    if (!p) return { status: 'failed' };
    if (p.status === 'pending' && p.expiresAt < new Date()) p.status = 'expired';
    return { status: p.status, ...(p.paidAt ? { paidAt: p.paidAt } : {}) };
  }

  async cancel(ref: string): Promise<ProviderState> {
    this.answer();
    const p = this.payments.get(ref);
    if (p?.status === 'pending') p.status = 'cancelled'; // a paid payment cannot be cancelled, only refunded
    return this.status(ref);
  }

  private refunds = new Map<string, { refundRef: string; ref: string; amount: number }>();
  async refund(ref: string, amount: number, key: string) {
    this.answer();
    const done = this.refunds.get(key);
    if (done) return { refundRef: done.refundRef }; // the same request again: nothing is refunded twice
    const p = this.payments.get(ref);
    if (!p || p.status !== 'paid') throw new Error('nothing to refund');
    const refundRef = `${ref}-R${this.refunds.size + 1}`;
    this.refunds.set(key, { refundRef, ref, amount });
    return { refundRef };
  }
  // What this provider has paid back for one of its payments (only a test provider can be asked this).
  refunded(ref: string): number {
    return [...this.refunds.values()].filter((r) => r.ref === ref).reduce((a, r) => a + r.amount, 0);
  }

  async settlementRecords(day: string): Promise<SettlementRecord[]> {
    this.answer();
    return [...this.payments.entries()]
      .filter(([, p]) => p.status === 'paid' && dhakaDay(p.paidAt!) === day)
      .map(([ref, p]) => ({ reference: ref, amount: p.amount, fee: p.fee!, paidAt: p.paidAt! }));
  }

  // ----- only a test provider has these -----
  feeRate = 150; // what this provider charges, in basis points. A real one tells us in its records
  down = false; // true: every call fails, as when the provider or the line is down

  // The customer scans the code and pays.
  pay(ref: string): boolean {
    const p = this.payments.get(ref);
    if (!p || p.status !== 'pending' || p.expiresAt < new Date()) return false;
    p.status = 'paid';
    p.paidAt = new Date();
    p.fee = expectedFee(p.amount, this.feeRate);
    return true;
  }

  private answer() {
    if (this.down) throw new Error('test provider is down');
  }
}

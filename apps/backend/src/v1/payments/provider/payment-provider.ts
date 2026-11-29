// The payment adapter (requirements, section 8).
//
// Everything the backend ever asks of a payment provider is one of these five operations.
// A real provider (the Bangla QR provider, the card acquirer) is one class that implements
// this interface; nothing outside this folder knows which class it is talking to.

export type ProviderStatus = 'pending' | 'paid' | 'cancelled' | 'failed' | 'expired';

export interface ProviderCreated {
  ref: string; // the provider's id for this payment
  display?: string; // what to show the customer: for a QR method, the text of the code
  expiresAt?: Date;
}
export interface ProviderState {
  status: ProviderStatus;
  paidAt?: Date;
}
export interface SettlementRecord {
  reference: string;
  amount: number; // poisha
  fee: number; // what the provider really charged
  paidAt?: Date;
}

export interface PaymentProvider {
  readonly name: string;
  // 1. Ask the provider to collect `amount`. `reference` is ours (the sale's id) and comes back in its records.
  create(input: { amount: number; reference: string; methodType: string }): Promise<ProviderCreated>;
  // 2. What happened to it? Asked before any retry or cancel, so nobody is charged twice (PAY-03).
  status(ref: string): Promise<ProviderState>;
  // 3. Stop a payment that has not been paid. Answers with where it stands afterwards.
  cancel(ref: string): Promise<ProviderState>;
  // 4. Give money back. `key` is ours and makes the call safe to repeat: asked twice with the
  //    same key, the provider refunds once and gives the same answer.
  refund(ref: string, amount: number, key: string): Promise<{ refundRef: string }>;
  // 5. The provider's own list of what it collected on one day (a calendar day in Dhaka, YYYY-MM-DD).
  settlementRecords(day: string): Promise<SettlementRecord[]>;
}

// How the provider is handed to the services that use it. null: no provider is configured.
export const PAYMENT_PROVIDER = Symbol('PAYMENT_PROVIDER');

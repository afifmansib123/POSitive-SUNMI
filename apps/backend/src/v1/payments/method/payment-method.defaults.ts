import type { Tx } from '../../catalogue/catalogue-writer.js';
import { paymentMethods } from './schemas/payment-method.schema.js';

// Every new shop can take cash. Every other method is added by the shop, with the fee from its contract.
// Called while a shop is being created, next to insertDefaultUnits and insertDefaultVatItems.
export async function insertDefaultPaymentMethods(tx: Tx, shopId: string) {
  await tx.insert(paymentMethods).values({ shopId, type: 'cash', name: 'Cash', nameBn: 'নগদ', feeRate: 0, isSystem: true, sortOrder: 1, rev: 1 });
}

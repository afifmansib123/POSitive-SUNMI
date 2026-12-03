// GET /stock-transfers (chapter 39). Money is whole poisha, quantities thousandths.
export type TransferState = 'in_transit' | 'received' | 'cancelled';
export interface TransferShop { id: string; code: string; name: string; nameBn?: string | null }
export interface TransferSummary {
  id: string; number: string; status: TransferState; side: 'from' | 'to';
  fromCode: string; fromName: string; toCode: string; toName: string;
  lines: number; value: number; differenceValue: number; sentAt: string; receivedAt: string | null;
}
export interface TransferLine {
  lineNo: number; variantId: string; name: string | null; nameBn: string | null; variantName: string | null; unit: string | null;
  quantity: number; unitCost: number; batches: { batchNo: string | null; expiry: string | null; quantity: number }[];
  received: number | null; difference: number | null;
}
export interface Transfer {
  id: string; number: string; status: TransferState; side: 'from' | 'to'; note: string | null; receiveNote: string | null;
  from: TransferShop; to: TransferShop; lines: number; value: number; receivedValue: number; differenceValue: number;
  sentAt: string; sentByName: string | null; receivedAt: string | null; receivedByName: string | null; cancelledAt: string | null;
  items: TransferLine[];
}

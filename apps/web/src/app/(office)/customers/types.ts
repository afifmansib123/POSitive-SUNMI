// Customers and their store credit, as the backend answers (chapter 35). Money is whole poisha.
export interface Customer { id: string; version: number; code: string; name: string; phone: string; note: string | null; creditBalance: number }
export interface CustomerRow extends Customer { purchases: number; spent: number }
export interface CustomerDetail extends CustomerRow { refunded: number; lastSoldAt: string | null }
export interface CreditEntry {
  id: string; type: 'refund' | 'sale' | 'adjustment'; amount: number; balanceAfter: number; at: string; reason: string | null;
  saleId: string | null; invoiceNo: string | null; refundId: string | null; creditNoteNo: string | null; shopCode: string | null; shopName: string | null; by: string | null;
  here: boolean; // made in the shop one is in: its document can be opened
}
export interface Ledger { balance: number; items: CreditEntry[]; total: number; page: number; pageSize: number }
export interface ImportAnswer { created: number; skipped: number; problems: { row: number; reason: 'name' | 'phone' }[] }

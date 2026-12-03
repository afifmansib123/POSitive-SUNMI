// A sale and a return as the backend stores them (chapters 5 and 7) and names them for a page
// (chapter 28). Money is whole poisha, quantities whole thousandths, rates basis points.
export interface Flag { code: string }
export interface Party { id: string; code: string; name: string; phone: string }
export interface SaleRow { id: string; invoiceNo: string; soldAt: string; terminalCode: string | null; employeeName: string | null; buyerName: string | null; total: number; vat: number; offline: boolean; flagged: boolean; flags: Flag[]; reviewedAt: string | null }
export interface SaleLine {
  id: string; lineNo: number; name: string; nameBn: string | null; variantName: string; quantity: number; price: number; gross: number;
  promotionDiscount: number; manualDiscount: number; orderDiscount: number; vatRate: number; sdRate: number; exempt: boolean; base: number; sd: number; vat: number; total: number; returned: number;
}
export interface SalePayment { id: string; method: string; methodName: string; amount: number; tendered: number | null; change: number | null; rounding: number; reference: string | null; approvalCode: string | null; last4: string | null; expectedFee: number }
export interface Sale {
  id: string; invoiceNo: string; soldAt: string; offline: boolean; flagged: boolean; flags: Flag[]; reviewedAt: string | null; reviewNote: string | null;
  gross: number; promotionDiscount: number; manualDiscount: number; orderPromotionDiscount: number; orderManualDiscount: number; base: number; sd: number; vat: number; total: number; refunded: number;
  buyerName: string | null; buyerBin: string | null; terminalCode: string | null; terminalName: string | null; employeeName: string | null; staffNo: string | null;
  customer: Party | null; storeCredit: { used: number; balanceAfter: number } | null; // chapter 35
  lines: SaleLine[]; payments: SalePayment[]; creditNotes: { id: string; creditNoteNo: string; refundedAt: string; total: number; reason: string | null; takenBackAt?: { id: string; code: string; name: string } }[];
  shopId: string;
}
export interface RefundRow { otherShopId: string | null; otherShopCode: string | null; otherShopName: string | null; id: string; creditNoteNo: string; saleId: string; invoiceNo: string | null; terminalCode: string | null; refundedAt: string; total: number; vat: number; reason: string | null; offline: boolean; flagged: boolean }
export interface Refund {
  id: string; creditNoteNo: string; saleId: string; invoiceNo: string; kind: string; refundedAt: string; reason: string | null; offline: boolean; flagged: boolean; flags: Flag[];
  base: number; sd: number; vat: number; total: number; terminalCode: string | null; terminalName: string | null; employeeName: string | null;
  lines: { id: string; name: string | null; nameBn: string | null; variantName: string | null; quantity: number; stock: string; vat: number; total: number }[];
  payments: { id: string; method: string; methodName: string; amount: number; rounding: number; reference: string | null; status: string }[];
  customer: Party | null; storeCredit: { issued: number; balanceAfter: number } | null; // chapter 35
  otherShop: { id: string; code: string; name: string; nameBn: string | null } | null; // chapter 40: the shop that sold it, when that is another
}
export interface Difference { type: 'not_at_provider' | 'not_at_pos' | 'amount_differs' | 'fee_differs' | 'duplicate' | 'paid_without_sale'; reference: string; invoiceNo?: string; pos?: number; provider?: number }
export interface Reconciliation {
  id: string; methodId: string; methodName?: string; day: string; source: 'file' | 'provider'; createdAt: string; posPayments: number; providerRecords: number; matched: number;
  posGross: number; providerGross: number; expectedFee: number; actualFee: number; differences: Difference[];
}

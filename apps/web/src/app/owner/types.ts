// GET /owner/view (chapter 37): each shop's figures from its own reports, and their sum.
// Money is whole poisha.
export interface OwnerOverview { sales: number; total: number; refunds: number; refundTotal: number; net: number; netVat: number; netBase: number; cost: number; profit: number; promotions: number; discounts: number; offline: number; flagged: number }
export interface OwnerPayment { method: string; name: string; payments: number; gross: number; fee: number; net: number; refunds: number; refunded: number; feeReturned: number; expected: number }
export interface OwnerVat { salesVat: number; creditNoteVat: number; netVat: number; netSd: number; netBase: number; netTotal: number; byRate: { vatRate: number; sdRate: number; exempt: boolean; base: number; vat: number }[] }
export interface OwnerFigures { overview: OwnerOverview; payments: OwnerPayment[]; vat: OwnerVat; stock: { variants: number; value: number; negative: number } }
export interface OwnerShop extends OwnerFigures { shop: { id: string; code: string; name: string; nameBn: string | null } }
export interface OwnerViewData { from: string; to: string; shops: OwnerShop[]; together: OwnerFigures; transit: OwnerTransit }
// Chapter 39: goods sent from one shop and received by nobody yet; and each thing in every shop.
export interface OwnerTransit { count: number; value: number; items: { id: string; number: string; fromCode: string; fromName: string; toCode: string; toName: string; lines: number; value: number; sentAt: string }[] }
export interface StockAcrossData {
  shops: { id: string; code: string; name: string; nameBn: string | null }[];
  items: { key: string; name: string; variantName: string; unit: string | null; byShop: Record<string, number | null>; inTransit: number; total: number }[];
  total: number; page: number; pageSize: number;
}

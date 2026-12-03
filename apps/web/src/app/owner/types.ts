// GET /owner/view (chapter 37): each shop's figures from its own reports, and their sum.
// Money is whole poisha.
export interface OwnerOverview { sales: number; total: number; refunds: number; refundTotal: number; net: number; netVat: number; netBase: number; cost: number; profit: number; promotions: number; discounts: number; offline: number; flagged: number }
export interface OwnerPayment { method: string; name: string; payments: number; gross: number; fee: number; net: number; refunds: number; refunded: number; feeReturned: number; expected: number }
export interface OwnerVat { salesVat: number; creditNoteVat: number; netVat: number; netSd: number; netBase: number; netTotal: number; byRate: { vatRate: number; sdRate: number; exempt: boolean; base: number; vat: number }[] }
export interface OwnerFigures { overview: OwnerOverview; payments: OwnerPayment[]; vat: OwnerVat; stock: { variants: number; value: number; negative: number } }
export interface OwnerShop extends OwnerFigures { shop: { id: string; code: string; name: string; nameBn: string | null } }
export interface OwnerViewData { from: string; to: string; shops: OwnerShop[]; together: OwnerFigures }

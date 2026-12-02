// What the backend's reports answer (chapter 9), as far as the pages read them. Money is whole
// poisha and quantities whole thousandths, as everywhere.
export interface Overview {
  from: string; to: string; sales: number; total: number; vat: number; sd: number; gross: number; promotions: number; discounts: number; averageSale: number;
  offline: number; flagged: number; refunds: number; refundTotal: number; refundVat: number; net: number; netVat: number; netSd: number; netBase: number; cost: number; profit: number;
  byDay: { day: string; sales: number; total: number; vat: number; refunds: number; refundTotal: number; net: number }[];
  byHour: { hour: number; sales: number; total: number }[];
}
export interface Items {
  from: string; to: string; by: 'item' | 'category';
  rows: { key: string; name: string; variantName: string; quantity: number; gross: number; discount: number; total: number; vat: number; returnedQuantity: number; returnedTotal: number; netTotal: number; netBase: number; cost: number; profit: number }[];
}
export interface Payments {
  from: string; to: string;
  rows: { method: string; name: string; payments: number; gross: number; fee: number; net: number; settled: number; refunds: number; refunded: number; feeReturned: number; refundsPending: number; expected: number; rounding: number }[];
  totals: { gross: number; fee: number; net: number; refunded: number; feeReturned: number; expected: number };
}
// GET /reports/store-credit (chapter 35): `outstanding` and `holders` are as of now, the three movements are of the range.
export interface StoreCredit {
  from: string; to: string; outstanding: number; customers: number;
  issued: { entries: number; amount: number }; used: { entries: number; amount: number }; adjusted: { entries: number; amount: number };
  holders: { id: string; code: string; name: string; phone: string; balance: number }[];
}
interface Part { base: number; sd: number; vat: number; total: number }
export interface Vat {
  from: string; to: string;
  byRate: { vatRate: number; sdRate: number; exempt: boolean; sales: Part; creditNotes: Part; net: Part }[];
  totals: { salesVat: number; creditNoteVat: number; netVat: number; netSd: number; netBase: number; netTotal: number };
  invoices: { type: 'invoice' | 'void'; number: string; at: string; buyer_name: string | null; buyer_bin: string | null; base: number; sd: number; vat: number; total: number; note: string | null }[];
  creditNotes: { number: string; at: string; invoice_no: string; base: number; sd: number; vat: number; total: number; note: string | null }[];
}
interface Broken { terminalCode: string; fiscalYear: string; gaps: number[]; repeats: number[] }
export interface Attention {
  from: string; to: string;
  offline: { sales: number; total: number; flagged: number };
  flags: { document: 'sale' | 'refund'; code: string; documents: number; open: number }[];
  negativeStock: { variantId: string; name: string; quantity: number }[];
  refundsWaitingForProvider: { refunds: number; amount: number };
  sequences: { invoices: Broken[]; creditNotes: Broken[] };
}
export interface DailyClose {
  day: string; open: number; sales: number; total: number; refunds: number; refundTotal: number; expectedCash: number; countedCash: number; difference: number;
  shifts: { id: string; terminalId: string; state: 'open' | 'closed'; openedAt: string; closedAt: string | null; sales: number; total: number; refunds: number; refundTotal: number; expectedCash: number; countedCash: number | null; difference: number | null }[];
  byMethod: { method: string; name: string; payments: number; gross: number; fee: number; net: number }[];
}
export interface StockReport {
  from: string; to: string;
  movements: { type: string; movements: number; quantity: number; value: number }[];
  now: { variants: number; value: number; negative: number };
}

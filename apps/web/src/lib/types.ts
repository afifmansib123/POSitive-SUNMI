// The backend's rows, as far as the back office reads them (chapters 3 and 4).
export interface Barcode { id: string; code: string; quantity: number; packPrice: number | null }
export interface Variant { id: string; version: number; name: string; price: number; cost: number | null; isDefault: boolean; status: Status; barcodes: Barcode[]; stock?: number }
export interface Product {
  id: string; version: number; name: string; nameBn: string | null; categoryId: string; unitId: string; priceMethod: 'piece' | 'weight';
  brand: string | null; supplierItemCode: string | null; shortCode: string | null; status: Status; variants: Variant[];
  sourceId?: string | null; // tied to the owner's list (chapter 38): the next push brings it back to what the list says
}
export type Status = 'on_sale' | 'off_sale';
export interface Category { id: string; version: number; name: string; nameBn: string | null; vatItemId: string | null; sortOrder: number }
export interface Unit { id: string; version: number; name: string; nameBn: string | null; symbol: string; allowsDecimal: boolean; gramsPerUnit: number | null }
export interface VatItem { id: string; name: string; nameBn: string | null; rate: number; exempt: boolean }
export interface Paged<T> { total: number; page: number; pageSize: number; items: T[] }
export interface Access {
  shop: { id: string; code: string; name: string; nameBn: string | null };
  isOwner: boolean;
  employee: { id: string; name: string; staffNo: string } | null;
  permissions: string[];
}
export interface Me { account: { id: string; name: string }; shops: { id: string; code: string; name: string; isOwner: boolean }[] }
export interface Setting { key: string; value: unknown; version: number }

// What POST /products/import and its check answer.
export interface Fault { field: string; problem: string; detail?: string }
export interface ImportResult {
  checkOnly: boolean; rows: number; created: number; updated: number; unchanged: number; failed: number; newProducts: number; stockLines: number; stockValue: number;
  newCategories: string[]; faults: { row: number; name: string; faults: Fault[] }[];
}

// Stock (chapters 8 and 24).
export interface StockRow { variantId: string; productId: string; name: string; nameBn: string | null; variantName: string; unit: string; quantity: number; avgCost: number; value: number; minStock: number | null; soldOut: boolean }
export interface StockList { items: StockRow[]; total: number; value: number; page: number; pageSize: number }
export type MovementType = 'sale' | 'refund' | 'stock_in' | 'stock_out' | 'loss' | 'stocktake' | 'transfer_out' | 'transfer_in';
export interface Movement { id: string; type: MovementType; quantity: number; balanceAfter: number; unitCost: number; documentId: string; note: string | null; at: string }
export interface Batch { id: string; batchNo: string | null; expiry: string | null; remaining: number; unitCost: number }
export type DocumentType = 'in' | 'out' | 'loss' | 'stocktake' | 'opening';
export interface StockDocumentLine { lineNo: number; variantId: string; quantity: number; unitCost: number | null; batchNo: string | null; expiry: string | null; systemQuantity: number | null; difference: number | null; name: string | null; nameBn: string | null; variantName: string | null; unit: string | null }
export interface StockDocument { id: string; type: DocumentType; status: 'held' | 'submitted' | 'wiped'; reason: string | null; lines: number; value: number; createdAt: string; submittedAt: string | null; items: StockDocumentLine[] }
export type StockDocumentSummary = Omit<StockDocument, 'items'>;
export interface ImportRun { id: string; fileName: string | null; createdAt: string; rows: number; created: number; updated: number; unchanged: number; failed: number; openingDate: string | null; stockLines: number; stockValue: number; wipedAt: string | null }

// Staff and the shop itself (chapters 2, 4, 6 and 25).
export interface Employee { id: string; version: number; staffNo: string; name: string; status: 'enabled' | 'disabled' | 'inactive'; roleIds: string[]; login: { phone: string | null; email: string | null } | null }
export interface Role {
  id: string; version: number; key: string; name: string; isSystem: boolean; permissions: string[];
  itemDiscountPercent: number | null; itemDiscountAmount: number | null; orderDiscountPercent: number | null; orderDiscountAmount: number | null;
}
// GET /permissions: every permission, and the clients it exists on (POS, HANDHELD, WEB).
export type PermissionCatalogue = Record<string, string[]>;
export interface Shop { id: string; version: number; code: string; name: string; nameBn: string | null; address: string | null; phone: string | null; bin: string | null }
export interface VatItemRow extends VatItem { version: number; sdRate: number; isSystem: boolean }
export type MethodType = 'cash' | 'record' | 'card_manual' | 'qr_dynamic' | 'card_integrated' | 'store_credit';
export interface PaymentMethod {
  id: string; version: number; type: MethodType; name: string; nameBn: string | null; enabled: boolean; sortOrder: number;
  feeRate: number; feeReturnedOnRefund: boolean; requiresReference: boolean; isSystem: boolean;
}
export interface Terminal { id: string; version: number; code: string; name: string; serial: string; deviceType: 'counter' | 'handheld'; appVersion: string | null }
// A terminal with what it last said about itself and what needs a look (chapter 41).
export type TerminalAlert = 'old' | 'unsent' | 'silent' | 'gap';
export interface TerminalError { id: string; at: string; appVersion: string | null; fatal: boolean; message: string; stack: string | null }
export interface TerminalHealth extends Terminal, TerminalWithStation { lastSeenAt: string | null; waiting: number; waitingSince: string | null; activated: boolean; shiftOpen: boolean; alerts: TerminalAlert[]; errors: TerminalError[] }
export interface TerminalWithStation { stationId: string | null }
// Paper and pictures (chapter 29).
export type PictureUse = 'logo' | 'receipt' | 'display_idle' | 'display_payment';
export interface Picture { id: string; version: number; use: PictureUse; name: string; contentType: string; bytes: number; width: number; height: number; sortOrder: number }
export type TemplateDocument = 'sale' | 'credit_note' | 'shift';
export interface ReceiptTemplate {
  document: TemplateDocument; paper: 58 | 80; own: boolean; version: number; fields: string[];
  logo: boolean; header: string | null; footer: string | null; hidden: string[]; footPictureId: string | null; footQr: string | null;
}
export interface StationRules { sale: { auto: boolean; copies: number }; credit_note: { copies: number }; shift: { copies: number } }
export interface Station { id: string; version: number; name: string; rules: StationRules; terminals: string[] }
export interface DevicesHealth { minAppVersion: string; terminals: TerminalHealth[] }

// Promotions (chapters 4 and 26).
export type PromotionType = 'special_price' | 'product_percent' | 'category_percent' | 'order_percent';
export interface PromotionItem { id: string; variantId: string | null; productId: string | null; categoryId: string | null; price: number | null; name: string | null; nameBn: string | null; variantName: string | null; normalPrice: number | null }
export interface Promotion {
  id: string; version: number; type: PromotionType; name: string; percent: number | null; priority: number; startsAt: string; endsAt: string | null;
  status: 'pending' | 'running' | 'finished'; covers?: number; items?: PromotionItem[];
}

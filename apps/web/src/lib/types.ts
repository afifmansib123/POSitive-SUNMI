// The backend's rows, as far as the back office reads them (chapters 3 and 4).
export interface Barcode { id: string; code: string; quantity: number; packPrice: number | null }
export interface Variant { id: string; version: number; name: string; price: number; cost: number | null; isDefault: boolean; status: Status; barcodes: Barcode[]; stock?: number }
export interface Product {
  id: string; version: number; name: string; nameBn: string | null; categoryId: string; unitId: string; priceMethod: 'piece' | 'weight';
  brand: string | null; supplierItemCode: string | null; shortCode: string | null; status: Status; variants: Variant[];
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
  checkOnly: boolean; rows: number; created: number; updated: number; unchanged: number; failed: number; newProducts: number;
  newCategories: string[]; faults: { row: number; name: string; faults: Fault[] }[];
}

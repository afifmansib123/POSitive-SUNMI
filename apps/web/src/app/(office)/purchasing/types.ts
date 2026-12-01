// Suppliers and purchase orders (chapter 30). Money is whole poisha, quantities whole thousandths.
export interface Supplier { id: string; version: number; name: string; phone: string | null; address: string | null; note: string | null }
export type OrderState = 'draft' | 'sent' | 'received' | 'cancelled';
export interface OrderRow { id: string; number: string; status: OrderState; supplierName: string; createdAt: string; lines: number; arrived: number; value: number }
export interface OrderLine { id: string; lineNo: number; variantId: string; quantity: number; unitCost: number; received: number; name: string; nameBn: string | null; variantName: string; unit: string | null }
export interface Order {
  id: string; version: number; number: string; status: OrderState; supplierId: string; supplierName: string; supplierPhone: string | null; supplierAddress: string | null;
  note: string | null; createdAt: string; sentAt: string | null; value: number; lines: OrderLine[]; receipts: { id: string; createdAt: string; lines: number; value: number }[];
}

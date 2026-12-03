// GET /owner/catalogue and the tasks of /owner/catalogue/pushes (chapter 38).
export interface PushFault { name: string; problem: 'barcode_elsewhere' | 'short_code_taken' | 'two_products' | 'name_taken'; detail?: string }
export interface PushCounts { products: number; handled: number; created: number; linked: number; updated: number; unchanged: number; retired: number; failed: number; faultCount: number; faults: PushFault[] }
export interface PushTask extends PushCounts { id: string; targetShopId: string; prices: boolean; status: 'running' | 'done' | 'failed'; error: string | null; createdAt: string; finishedAt: string | null }
export interface PushCheck extends PushCounts { targetShopId: string; prices: boolean }
export interface ListShop { id: string; code: string; name: string; nameBn: string | null; products: number }
export interface SharedListData { source: ListShop & { rev: number }; shops: (ListShop & { tied: number; last: PushTask | null })[] }

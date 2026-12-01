import { load } from '@/lib/backend';
import type { Category, Paged, Product, Unit } from '@/lib/types';
import { ProductList } from './ProductList';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE_SIZE = 50;

// The product list (WS-010). The filters live in the address, so a search can be bookmarked,
// reloaded and gone back to; the page asks the backend for exactly that page of the list.
export default async function ProductsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const q = await searchParams;
  const one = (key: string) => (typeof q[key] === 'string' ? (q[key] as string).trim() : '');
  const filter = {
    search: one('search').slice(0, 120),
    categoryId: UUID.test(one('categoryId')) ? one('categoryId') : '',
    status: one('status') === 'on_sale' || one('status') === 'off_sale' ? one('status') : '',
    page: Math.min(100_000, Math.max(1, Number.parseInt(one('page') || '1', 10) || 1)),
  };
  const query = new URLSearchParams({ stock: 'true', pageSize: String(PAGE_SIZE), page: String(filter.page) });
  if (filter.search) query.set('search', filter.search);
  if (filter.categoryId) query.set('categoryId', filter.categoryId);
  if (filter.status) query.set('status', filter.status);
  const list = await load<Paged<Product>>(`/products?${query}`);
  const categories = await load<Category[]>('/categories');
  const units = await load<Unit[]>('/units');
  return <ProductList list={list} categories={categories} units={units} filter={filter} />;
}

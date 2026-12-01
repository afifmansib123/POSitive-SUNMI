'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, explain } from '@/lib/api';
import type { Category, Paged, Product, Status, Unit } from '@/lib/types';
import { allPages, type Table } from '@/lib/export';
import { Button, Notice, useReady } from '@/ui/bits';
import { ExportButton } from '@/ui/Report';
import { useWords } from '@/ui/Words';

interface Filter { search: string; categoryId: string; status: string; page: number }

// The list arranges what the page fetched; searching and paging are links and a plain form, so
// they work as addresses. Only the ticks and the two batch buttons need a script (WS-022).
export function ProductList({ list, categories, units, filter }: { list: Paged<Product>; categories: Category[]; units: Unit[]; filter: Filter }) {
  const { t, lang, name, money, quantity, can } = useWords();
  const router = useRouter();
  const [ticked, setTicked] = useState<string[]>([]);
  const [said, setSaid] = useState<{ bad: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const ready = useReady();
  const edit = can('PRODUCTS_EDIT');
  const pages = Math.max(1, Math.ceil(list.total / list.pageSize));
  const category = new Map(categories.map((c) => [c.id, c]));
  const unit = new Map(units.map((u) => [u.id, u]));
  const filtered = Boolean(filter.search || filter.categoryId || filter.status);
  const address = (page: number) => {
    const q = new URLSearchParams();
    if (filter.search) q.set('search', filter.search);
    if (filter.categoryId) q.set('categoryId', filter.categoryId);
    if (filter.status) q.set('status', filter.status);
    if (page > 1) q.set('page', String(page));
    return `/products${q.size ? `?${q}` : ''}`;
  };
  const batch = async (status: Status) => {
    setBusy(true);
    setSaid(null);
    try {
      const { changed } = await api<{ changed: number }>('POST', '/products/batch/status', { productIds: ticked, status });
      setTicked([]);
      setSaid({ bad: false, text: t('changed', { n: changed }) });
      router.refresh();
    } catch (e) {
      setSaid({ bad: true, text: explain(e, lang) });
    }
    setBusy(false);
  };
  const all = list.items.length > 0 && list.items.every((p) => ticked.includes(p.id));
  // The whole list as it is filtered, not the page of it on the screen (WS-021): a row a variant.
  const exported = async (): Promise<Table[]> => {
    const q = new URLSearchParams({ stock: 'true' });
    if (filter.search) q.set('search', filter.search);
    if (filter.categoryId) q.set('categoryId', filter.categoryId);
    if (filter.status) q.set('status', filter.status);
    const products = await allPages<Product>((path) => api('GET', path), `/products?${q}`);
    return [{
      id: 'products', title: t('products'), head: [t('colName'), t('nameBn'), t('colCategory'), t('fVariant'), t('colPrice'), t('cost'), t('colBarcode'), t('colStock'), t('unit'), t('colStatus')],
      rows: products.flatMap((p) => p.variants.map((v) => [p.name, p.nameBn, category.get(p.categoryId)?.name ?? '', v.name, { money: v.price }, v.cost === null ? null : { money: v.cost }, v.barcodes.map((b) => b.code).join(' '), { quantity: v.stock ?? 0 }, unit.get(p.unitId)?.symbol ?? '', t(p.status === 'on_sale' ? 'onSale' : 'offSale')])),
    }];
  };

  return (
    <>
      <div className="bar">
        <form action="/products" method="get" className="filters" role="search">
          <input name="search" data-testid="search" defaultValue={filter.search} placeholder={t('search')} aria-label={t('search')} />
          <select name="categoryId" data-testid="filter-category" defaultValue={filter.categoryId} aria-label={t('category')}>
            <option value="">{t('allCategories')}</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{name(c.name, c.nameBn)}</option>)}
          </select>
          <select name="status" data-testid="filter-status" defaultValue={filter.status} aria-label={t('status')}>
            <option value="">{t('anyStatus')}</option>
            <option value="on_sale">{t('onSale')}</option>
            <option value="off_sale">{t('offSale')}</option>
          </select>
          <button type="submit" data-testid="find">{t('find')}</button>
        </form>
        <span className="grow" />
        {list.total ? <ExportButton fileName="products.xlsx" more={exported} /> : null}
        {edit ? <Link className="button" data-testid="change-prices" href="/products/prices">{t('changePrices')}</Link> : null}
        {edit ? <Link className="button main" data-testid="new-product" href="/products/new">{t('newProduct')}</Link> : null}
      </div>

      {said ? <Notice id="list-said" bad={said.bad}>{said.text}</Notice> : null}
      {edit && ticked.length ? (
        <div className="bar batch" data-testid="batch">
          <strong data-testid="batch-count">{t('selected', { n: ticked.length })}</strong>
          <Button id="batch-on" disabled={busy} onClick={() => batch('on_sale')}>{t('putOnSale')}</Button>
          <Button id="batch-off" disabled={busy} onClick={() => batch('off_sale')}>{t('takeOffSale')}</Button>
        </div>
      ) : null}

      {list.items.length === 0 ? (
        <Notice id="empty" bad={false}>{filtered ? t('nothingFound') : t('noProducts')}</Notice>
      ) : (
        <div className="scroll">
          <table data-testid="products">
            <thead>
              <tr>
                {edit ? <th className="tick"><input type="checkbox" data-testid="tick-all" disabled={!ready} checked={all} aria-label={t('selected', { n: list.items.length })} onChange={() => setTicked(all ? [] : list.items.map((p) => p.id))} /></th> : null}
                <th>{t('colName')}</th><th>{t('colCategory')}</th><th className="num">{t('colPrice')}</th><th className="num">{t('colStock')}</th><th>{t('colBarcode')}</th><th>{t('colStatus')}</th>
              </tr>
            </thead>
            <tbody>
              {list.items.map((p) => {
                const c = category.get(p.categoryId);
                const u = unit.get(p.unitId);
                return (
                  <tr key={p.id} data-testid="product-row">
                    {edit ? <td className="tick"><input type="checkbox" data-testid="tick" disabled={!ready} checked={ticked.includes(p.id)} aria-label={p.name} onChange={() => setTicked(ticked.includes(p.id) ? ticked.filter((id) => id !== p.id) : [...ticked, p.id])} /></td> : null}
                    <td>
                      <Link href={`/products/${p.id}`} data-testid="product-link">{name(p.name, p.nameBn)}</Link>
                      {p.nameBn ? <div className="muted">{name(p.nameBn, p.name)}</div> : null}
                      {p.shortCode ? <span className="tag">{p.shortCode}</span> : null}
                    </td>
                    <td>{c ? name(c.name, c.nameBn) : ''}</td>
                    <td className="num">{p.variants.map((v) => <div key={v.id} className="line">{v.name ? <span className="muted">{v.name} </span> : null}{money(v.price)}</div>)}</td>
                    <td className="num">{p.variants.map((v) => <div key={v.id} className={`line ${(v.stock ?? 0) < 0 ? 'bad' : ''}`} data-testid="stock">{quantity(v.stock ?? 0)} {u?.symbol ?? ''}</div>)}</td>
                    <td>{p.variants.map((v) => <div key={v.id} className="line">{v.barcodes[0]?.code ?? ''}{v.barcodes.length > 1 ? <span className="muted"> {t('more', { n: v.barcodes.length - 1 })}</span> : null}</div>)}</td>
                    <td>
                      <span className={`tag ${p.status === 'on_sale' ? 'good' : 'off'}`} data-testid="status">{t(p.status === 'on_sale' ? 'onSale' : 'offSale')}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div className="bar pager">
        <span data-testid="count">{t('count', { n: list.total })}</span>
        <span className="grow" />
        {filter.page > 1 ? <Link data-testid="previous" href={address(filter.page - 1)}>{t('previous')}</Link> : null}
        <span data-testid="page">{t('pageOf', { page: filter.page, pages })}</span>
        {filter.page < pages ? <Link data-testid="next" href={address(filter.page + 1)}>{t('next')}</Link> : null}
      </div>
    </>
  );
}

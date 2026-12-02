'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { api, ApiError, explain } from '@/lib/api';
import { checkCustomer, customerRows } from '@/lib/customers';
import { allPages, type Cell, type Table } from '@/lib/export';
import { readFile } from '@/lib/sheet';
import type { Paged } from '@/lib/types';
import { Button, Field, Notice, useReady } from '@/ui/bits';
import { ExportButton, ReportTable } from '@/ui/Report';
import { useWords } from '@/ui/Words';
import type { Customer, CustomerRow, ImportAnswer } from './types';

interface Filter { q: string; credit: boolean; page: number }
const M = (money: number): Cell => ({ money });

// The customer list (WS-070). The search is a plain form and lives in the address; the file is
// every customer the search finds, not the page on the screen. Adding one leads to that
// customer's page; a list a shop already had comes in from a file.
export function CustomerList({ list, filter }: { list: Paged<CustomerRow>; filter: Filter }) {
  const { t, can } = useWords();
  const edit = can('CUSTOMERS_EDIT');
  const pages = Math.max(1, Math.ceil(list.total / list.pageSize));
  const query = (page: number) => {
    const q = new URLSearchParams();
    if (filter.q) q.set('q', filter.q);
    if (filter.credit) q.set('credit', 'true');
    if (page > 1) q.set('page', String(page));
    return q.toString();
  };
  const table = (rows: CustomerRow[]): Table => ({
    id: 'customers', title: t('customers'), head: [t('cuCode'), t('cuName'), t('phone'), t('cuCredit'), t('cuPurchases'), t('cuSpent'), t('colNote')],
    rows: rows.map((c) => [c.code, { text: c.name, href: `/customers/${c.id}` }, c.phone, M(c.creditBalance), c.purchases, M(c.spent), c.note]),
  });
  const exported = async () => {
    const q = new URLSearchParams();
    if (filter.q) q.set('q', filter.q);
    if (filter.credit) q.set('credit', 'true');
    return [table(await allPages<CustomerRow>((path) => api('GET', path), `/customers?${q}`, 100))];
  };
  return (
    <>
      <div className="bar">
        <form action="/customers" method="get" className="filters" data-testid="customer-search">
          <input name="q" data-testid="q" defaultValue={filter.q} placeholder={t('cuSearch')} aria-label={t('cuSearch')} key={filter.q} />
          <label className="check"><input type="checkbox" name="credit" value="true" data-testid="only-credit" defaultChecked={filter.credit} key={String(filter.credit)} /> {t('cuOnlyCredit')}</label>
          <button type="submit" data-testid="find">{t('find')}</button>
        </form>
        <span className="grow" />
        {list.total ? <ExportButton fileName="customers.xlsx" more={exported} /> : null}
      </div>
      {edit ? null : <Notice id="read-only" bad={false}>{t('notAllowedHere')}</Notice>}
      <ReportTable table={table(list.items)} empty={t(filter.q || filter.credit ? 'cuNoneFound' : 'cuNone')} />
      <div className="bar pager">
        <span data-testid="count">{t('cuCount', { n: list.total })}</span>
        <span className="grow" />
        {filter.page > 1 ? <Link data-testid="previous" href={`/customers?${query(filter.page - 1)}`}>{t('previous')}</Link> : null}
        <span data-testid="page">{t('pageOf', { page: filter.page, pages })}</span>
        {filter.page < pages ? <Link data-testid="next" href={`/customers?${query(filter.page + 1)}`}>{t('next')}</Link> : null}
      </div>
      {edit ? <NewCustomer /> : null}
      {edit ? <ImportCustomers /> : null}
    </>
  );
}

function NewCustomer() {
  const { t, lang } = useWords();
  const router = useRouter();
  const [f, setF] = useState({ name: '', phone: '', note: '' });
  const [problems, setProblems] = useState<ReturnType<typeof checkCustomer>>({});
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<{ text: string; other?: { id: string; name: string } } | null>(null);
  const add = async () => {
    const found = checkCustomer(f);
    setProblems(found);
    setFailed(null);
    if (found.name || found.phone) return;
    setBusy(true);
    try {
      const made = await api<Customer>('POST', '/customers', { name: f.name.trim(), phone: f.phone, ...(f.note.trim() ? { note: f.note.trim() } : {}) });
      router.push(`/customers/${made.id}`);
    } catch (e) {
      // the phone belongs to somebody already: say who, and lead there
      const d = e instanceof ApiError && e.key === 'CUSTOMER_PHONE_TAKEN' ? (e.details as { customerId?: string; name?: string } | undefined) : undefined;
      setFailed({ text: explain(e, lang), ...(d?.customerId ? { other: { id: d.customerId, name: d.name ?? '' } } : {}) });
      setBusy(false);
    }
  };
  return (
    <section className="card">
      <div className="variant add" data-testid="customer-new">
        <h3>{t('cuNew')}</h3>
        <div className="grid">
          <Field id="new-customer-name" label={t('cuName')} value={f.name} onChange={(v) => setF({ ...f, name: v })} error={problems.name ? t(problems.name) : null} disabled={busy} />
          <Field id="new-customer-phone" label={t('phone')} value={f.phone} onChange={(v) => setF({ ...f, phone: v })} hint={t('cuPhoneHint')} error={problems.phone ? t(problems.phone) : null} disabled={busy} />
          <Field id="new-customer-note" label={t('colNote')} value={f.note} onChange={(v) => setF({ ...f, note: v })} disabled={busy} width="long" />
          <div className="field actions"><Button id="new-customer-add" kind="main" disabled={busy} onClick={() => void add()}>{t('add')}</Button></div>
        </div>
        {failed ? <Notice id="new-customer-said" bad>{failed.text} {failed.other ? <Link data-testid="new-customer-other" href={`/customers/${failed.other.id}`}>{failed.other.name}</Link> : null}</Notice> : null}
      </div>
    </section>
  );
}

function ImportCustomers() {
  const { t, lang } = useWords();
  const router = useRouter();
  const ready = useReady();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ bad: boolean; text: string } | null>(null);
  const choose = async (file?: File) => {
    if (!file) return;
    setBusy(true);
    setSaid(null);
    try {
      const rows = customerRows(await readFile(file));
      if (rows.length === 0) setSaid({ bad: true, text: t('cuFileEmpty') });
      else if (rows.length > 2000) setSaid({ bad: true, text: t('cuFileTooLong', { n: rows.length }) });
      else {
        const done = await api<ImportAnswer>('POST', '/customers/import', { rows });
        const unread = done.problems.length ? ` ${t('cuImportProblems', { rows: done.problems.map((p) => p.row).join(', ') })}` : '';
        setSaid({ bad: done.problems.length > 0, text: `${t('cuImported', { created: done.created, skipped: done.skipped })}${unread}` });
        router.refresh();
      }
    } catch (e) {
      setSaid({ bad: true, text: explain(e, lang) });
    }
    if (input.current) input.current.value = '';
    setBusy(false);
  };
  return (
    <section className="card">
      <h2>{t('cuImport')}</h2>
      <p className="muted">{t('cuImportIntro')}</p>
      <input ref={input} type="file" accept=".xlsx,.csv,.txt" data-testid="customer-file" aria-label={t('chooseFile')} disabled={!ready || busy} onChange={(e) => void choose(e.target.files?.[0])} />
      {said ? <Notice id="customer-import-said" bad={said.bad}>{said.text}</Notice> : null}
    </section>
  );
}

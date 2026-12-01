'use client';

import { ROW_PROBLEMS, type RowProblem } from '@positive/error-codes';
import Link from 'next/link';
import { useRef, useState } from 'react';
import { api, explain } from '@/lib/api';
import { FIELDS, type Field, guess, type ImportRow, type Mapping, MAX_ROWS, readFile, TEMPLATE, toCsv, toRows } from '@/lib/sheet';
import type { Fault, ImportResult, ImportRun } from '@/lib/types';
import type { Word } from '@/lib/words';
import { Button, Notice, Remove, useReady } from '@/ui/bits';
import { useWords } from '@/ui/Words';

// The guided import of the shop's own list, in four steps a manager can see:
//   1. the file            read in the browser; nothing is sent yet
//   2. which column is what  guessed from the titles, corrected by hand
//   3. check               the whole list in ONE request; the backend keeps nothing and says what it would do
//   4. import              the rows that passed, in parts of 500, each safe to send again
// A list may also say what is on the shelf (chapter 24): that is the shop's opening stock, dated
// by a day the manager gives. Every part of one file carries the id of its run, so the run can be
// found afterwards and, while it is still a trial, wiped.
// Every rule about a row is the backend's (ImportService). This page reads the file, shows the
// answers and never judges a cell.

const PART = 500; // rows in one request of the import itself
const SHOWN = 100; // rows left out that are listed on the page; all of them are in the download

const download = (name: string, table: string[][]) => {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([toCsv(table)], { type: 'text/csv;charset=utf-8' }));
  link.download = name;
  link.click();
  URL.revokeObjectURL(link.href);
};

interface Run { id: string; rows: ImportRow[]; keys: string[]; done: number; created: number; updated: number; unchanged: number; failed: number; stockLines: number; stockValue: number; faults: ImportResult['faults']; state: 'going' | 'stopped' | 'finished'; why?: string }
// Today, as the shop's calendar has it (Dhaka).
const today = () => new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString().slice(0, 10);

export function ImportList({ earlier }: { earlier: ImportRun[] }) {
  const { t, lang, money, when } = useWords();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<{ name: string; table: string[][] } | null>(null);
  const [mapping, setMapping] = useState<Mapping>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [checked, setChecked] = useState<{ rows: ImportRow[]; result: ImportResult } | null>(null);
  const [run, setRun] = useState<Run | null>(null);
  const [openingDate, setOpeningDate] = useState(today);
  const [runs, setRuns] = useState(earlier);
  const [wipeSaid, setWipeSaid] = useState<{ id: string; text: string } | null>(null);
  const withStock = mapping.stock !== undefined;
  const ready = useReady();

  const forget = () => { setFile(null); setMapping({}); setProblem(null); setChecked(null); setRun(null); };
  const startOver = () => { forget(); if (input.current) input.current.value = ''; };

  // ----- 1. the file -----
  const choose = async (chosen: File | undefined) => {
    if (!chosen) return;
    forget();
    let table: string[][];
    try { table = await readFile(chosen); } catch { return setProblem(t('fileUnreadable')); }
    if (table.length < 2) return setProblem(t(table.length ? 'fileEmpty' : 'fileUnreadable'));
    if (table.length - 1 > MAX_ROWS) return setProblem(t('fileTooLong'));
    setFile({ name: chosen.name, table });
    setMapping(guess(table[0]!));
  };

  // ----- 2. which column is what -----
  const columns = file?.table[0] ?? [];
  const match = (field: Field, column: string) => { setChecked(null); setProblem(null); setMapping({ ...mapping, [field]: column === '' ? undefined : Number(column) }); };
  const matched = FIELDS.filter((f) => mapping[f.field] !== undefined);

  // ----- 3. check -----
  const check = async () => {
    if (!file) return;
    if (mapping.name === undefined) return setProblem(t('needNameColumn'));
    const used = matched.map((f) => mapping[f.field]);
    if (new Set(used).size !== used.length) return setProblem(t('sameColumnTwice'));
    const rows = toRows(file.table, mapping);
    if (!rows.length) return setProblem(t('fileEmpty'));
    setProblem(null);
    setBusy(t('checking', { n: rows.length }));
    try {
      setChecked({ rows, result: await api<ImportResult>('POST', '/products/import/check', { rows, ...(withStock ? { openingDate } : {}) }) });
    } catch (e) {
      setProblem(explain(e, lang));
    }
    setBusy(null);
  };

  // ----- 4. import -----
  // The rows the check left out are not sent. A part whose answer was lost is sent again under
  // the same key, and answered with what it did the first time.
  const go = async (from: Run) => {
    let now: Run = { ...from, state: 'going', why: undefined };
    setRun(now);
    while (now.done < now.rows.length) {
      const part = now.rows.slice(now.done, now.done + PART);
      try {
        const r = await api<ImportResult>('POST', '/products/import', { rows: part, importId: now.id, fileName: file?.name.slice(0, 200), ...(withStock ? { openingDate } : {}) }, now.keys[now.done / PART]);
        now = { ...now, done: now.done + part.length, created: now.created + r.created, updated: now.updated + r.updated, unchanged: now.unchanged + r.unchanged, failed: now.failed + r.failed, stockLines: now.stockLines + r.stockLines, stockValue: now.stockValue + r.stockValue, faults: [...now.faults, ...r.faults] };
        setRun(now);
      } catch (e) {
        return setRun({ ...now, state: 'stopped', why: explain(e, lang) });
      }
    }
    setRun({ ...now, state: 'finished' });
    setRuns(await api<ImportRun[]>('GET', '/products/imports').catch(() => runs));
  };
  // A trial taken back (WS-030). The backend refuses once anything else has moved its products.
  const wipe = async (id: string) => {
    setWipeSaid(null);
    try {
      await api('DELETE', `/products/imports/${id}`);
      setRuns(await api<ImportRun[]>('GET', '/products/imports'));
    } catch (e) {
      setWipeSaid({ id, text: explain(e, lang) });
    }
  };
  const start = () => {
    if (!checked) return;
    const out = new Set(checked.result.faults.map((f) => f.row));
    const rows = checked.rows.filter((r) => !out.has(r.row));
    void go({ id: crypto.randomUUID(), rows, keys: Array.from({ length: Math.ceil(rows.length / PART) }, () => crypto.randomUUID()), done: 0, created: 0, updated: 0, unchanged: 0, failed: 0, stockLines: 0, stockValue: 0, faults: [], state: 'going' });
  };

  // What is wrong with a row, in words: the cell, the reason, and what the backend added.
  const reason = (f: Fault) => {
    const words = f.problem in ROW_PROBLEMS ? ROW_PROBLEMS[f.problem as RowProblem][lang] : f.problem;
    return f.detail ? `${words} (${f.problem === 'duplicate_row' ? t('earlierRow', { row: f.detail }) : f.detail})` : words;
  };
  const column = (f: Fault) => t((FIELDS.find((x) => x.field === f.field)?.word ?? 'fName') as Word);
  const faultsTable = (faults: ImportResult['faults'], id: string) => (
    <>
      <h3>{t('leftOut')}</h3>
      <div className="scroll">
        <table data-testid={id}>
          <thead><tr><th className="num">{t('colRow')}</th><th>{t('colName')}</th><th>{t('colCell')}</th><th>{t('colReason')}</th></tr></thead>
          <tbody>
            {faults.slice(0, SHOWN).flatMap((row) => row.faults.map((f, i) => (
              <tr key={`${row.row}:${i}`} data-testid="fault"><td className="num">{row.row}</td><td>{row.name}</td><td>{column(f)}</td><td>{reason(f)}</td></tr>
            )))}
          </tbody>
        </table>
      </div>
      <p>
        {faults.length > SHOWN ? <span data-testid={`${id}-more`}>{t('andMore', { n: faults.length - SHOWN })} </span> : null}
        <Button id={`${id}-download`} kind="quiet" onClick={() => download('rows-left-out.csv', [[...columns, t('colRow'), t('colReason')], ...faults.map((row) => [...columns.map((_, i) => file?.table[row.row - 1]?.[i] ?? ''), String(row.row), row.faults.map((f) => `${column(f)}: ${reason(f)}`).join(' | ')])])}>{t('downloadFaults')}</Button>
      </p>
    </>
  );

  const result = checked?.result;
  const good = result ? result.rows - result.failed : 0;
  return (
    <>
      <section className="card">
        <h2>{t('step1')}</h2>
        <p>{t('importIntro')}</p>
        <div className="bar">
          <input ref={input} type="file" accept=".xlsx,.csv,.txt" data-testid="file" aria-label={t('chooseFile')} disabled={!ready || Boolean(busy) || run?.state === 'going'} onChange={(e) => void choose(e.target.files?.[0])} />
          <span className="grow" />
          <Button id="template" kind="quiet" onClick={() => download('product-list.csv', TEMPLATE)}>{t('template')}</Button>
        </div>
        {file ? <p data-testid="file-read">{t('fileRows', { name: file.name, rows: file.table.length - 1, columns: columns.length })}</p> : null}
        {problem && !file ? <Notice id="import-problem" bad>{problem}</Notice> : null}
      </section>

      {file && !run ? (
        <section className="card">
          <h2>{t('step2')}</h2>
          <div className="grid">
            {FIELDS.map((f) => (
              <label className="field" key={f.field}>
                <span>{t(f.word)}</span>
                <select data-testid={`match-${f.field}`} value={mapping[f.field] ?? ''} disabled={Boolean(busy)} onChange={(e) => match(f.field, e.target.value)}>
                  <option value="">{t('notMatched')}</option>
                  {columns.map((title, i) => <option key={i} value={i}>{title || `${i + 1}`}</option>)}
                </select>
              </label>
            ))}
          </div>
          {withStock ? (
            <label className="field">
              <span>{t('openingDay')}</span>
              <input type="date" data-testid="opening-date" value={openingDate} max={today()} disabled={Boolean(busy)} onChange={(e) => { setChecked(null); setOpeningDate(e.target.value || today()); }} />
            </label>
          ) : null}
          {matched.length ? (
            <>
              <h3>{t('firstRows')}</h3>
              <div className="scroll">
                <table data-testid="preview">
                  <thead><tr><th className="num">{t('colRow')}</th>{matched.map((f) => <th key={f.field}>{t(f.word)}</th>)}</tr></thead>
                  <tbody>{file.table.slice(1, 6).map((line, i) => <tr key={i}><td className="num">{i + 2}</td>{matched.map((f) => <td key={f.field}>{line[mapping[f.field]!] ?? ''}</td>)}</tr>)}</tbody>
                </table>
              </div>
            </>
          ) : null}
          {problem ? <Notice id="import-problem" bad>{problem}</Notice> : null}
          {busy ? <Notice id="import-busy" bad={false}>{busy}</Notice> : null}
          <div className="bar"><Button id="check" kind="main" disabled={Boolean(busy)} onClick={check}>{t('check')}</Button></div>
        </section>
      ) : null}

      {result && !run ? (
        <section className="card" data-testid="checked">
          <h2>{t('step3')}</h2>
          <p>{t('checked')}</p>
          <ul className="counts">
            <li data-testid="will-create">{t('willCreate', { n: result.created })}</li>
            <li data-testid="will-update">{t('willUpdate', { n: result.updated })}</li>
            <li data-testid="will-leave">{t('willLeave', { n: result.unchanged })}</li>
            <li data-testid="will-fail" className={result.failed ? 'bad' : ''}>{t('willFail', { n: result.failed })}</li>
            {result.stockLines ? <li data-testid="will-stock">{t('willStock', { n: result.stockLines, value: money(result.stockValue) })}</li> : null}
          </ul>
          {result.newCategories.length ? <p data-testid="new-categories">{t('newCategories', { names: result.newCategories.join(', ') })}</p> : null}
          {result.failed ? faultsTable(result.faults, 'faults') : null}
          <div className="bar">
            {good ? <Button id="import" kind="main" onClick={start}>{t('importNow', { n: good })}</Button> : <Notice id="nothing-to-import" bad>{t('nothingToImport')}</Notice>}
          </div>
        </section>
      ) : null}

      {run ? (
        <section className="card" data-testid="run" data-state={run.state}>
          <h2>{t('step4')}</h2>
          {run.state === 'finished' ? <Notice id="imported" bad={false}>{t('imported')}</Notice> : <p data-testid="progress">{t('importing', { done: run.done, n: run.rows.length })}</p>}
          <progress value={run.done} max={Math.max(1, run.rows.length)} />
          <ul className="counts">
            <li data-testid="did-create">{t('didCreate', { n: run.created })}</li>
            <li data-testid="did-update">{t('didUpdate', { n: run.updated })}</li>
            <li data-testid="did-leave">{t('didLeave', { n: run.unchanged })}</li>
            <li data-testid="did-fail" className={run.failed ? 'bad' : ''}>{t('didFail', { n: run.failed + (result?.failed ?? 0) })}</li>
            {run.stockLines ? <li data-testid="did-stock">{t('didStock', { n: run.stockLines, value: money(run.stockValue) })}</li> : null}
          </ul>
          {run.state === 'stopped' ? (
            <>
              <Notice id="import-stopped" bad>{run.why} {t('importStopped', { done: run.done, n: run.rows.length })}</Notice>
              <div className="bar"><Button id="go-on" kind="main" onClick={() => void go(run)}>{t('goOn')}</Button></div>
            </>
          ) : null}
          {run.faults.length ? faultsTable(run.faults, 'run-faults') : null}
          {run.state === 'finished' ? (
            <div className="bar">
              <Link className="button main" data-testid="see-products" href="/products">{t('seeProducts')}</Link>
              <Button id="another-file" kind="quiet" onClick={startOver}>{t('anotherFile')}</Button>
            </div>
          ) : null}
        </section>
      ) : null}

      {runs.length ? (
        <section className="card" data-testid="earlier">
          <h2>{t('earlierImports')}</h2>
          <p className="muted">{t('wipeIntro')}</p>
          {runs.map((r) => (
            <div className="variant" key={r.id} data-testid="earlier-run" data-file={r.fileName ?? ''} data-wiped={r.wipedAt ? 'yes' : 'no'}>
              <div className="bar">
                <span>
                  <strong>{r.fileName ?? ''}</strong> <span className="muted">{when(r.createdAt)}</span>
                  <div data-testid="earlier-counts">{t('importLine', { rows: r.rows, created: r.created, updated: r.updated, unchanged: r.unchanged, failed: r.failed })}{r.stockLines ? `; ${t('importStock', { value: money(r.stockValue) })}` : ''}</div>
                </span>
                <span className="grow" />
                {r.wipedAt ? <span className="tag off" data-testid="earlier-wiped">{t('wipedOn')} {when(r.wipedAt)}</span> : <Remove id={`wipe-${r.fileName ?? r.id}`} label={t('wipe')} disabled={run?.state === 'going'} onConfirm={() => void wipe(r.id)} />}
              </div>
              {wipeSaid?.id === r.id ? <Notice id="wipe-said" bad>{wipeSaid.text}</Notice> : null}
            </div>
          ))}
        </section>
      ) : null}
    </>
  );
}

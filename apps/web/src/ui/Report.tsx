'use client';

import Link from 'next/link';
import { useState } from 'react';
import { type Cell, download, type Table } from '@/lib/export';
import { Button } from './bits';
import { useWords } from './Words';

// A report on the screen: tables of cells (lib/export.ts), drawn the shop's way. The same tables
// go to the file, through `ExportButton`.
export function ReportTable({ table, empty }: { table: Table; empty?: string }) {
  const { money, quantity, rate, when } = useWords();
  const show = (cell: Cell) => {
    if (cell === null) return '';
    if (typeof cell === 'string' || typeof cell === 'number') return cell;
    if ('money' in cell) return `${cell.money < 0 ? '-' : ''}${money(Math.abs(cell.money))}`;
    if ('quantity' in cell) return quantity(cell.quantity);
    if ('rate' in cell) return rate(cell.rate);
    if ('when' in cell) return cell.when ? when(cell.when) : '';
    return <Link href={cell.href}>{cell.text}</Link>;
  };
  const numeric = (cell: Cell) => typeof cell === 'number' || (cell !== null && typeof cell === 'object' && ('money' in cell || 'quantity' in cell || 'rate' in cell));
  const sample = table.rows[0] ?? table.foot ?? [];
  return (
    <section className="card" data-testid={`report-${table.id}`}>
      <h2>{table.title}</h2>
      {table.rows.length === 0 && !table.foot ? <p className="muted" data-testid={`${table.id}-empty`}>{empty}</p> : (
        <div className="scroll">
          <table>
            <thead><tr>{table.head.map((h, i) => <th key={i} className={numeric(sample[i] ?? null) ? 'num' : ''}>{h}</th>)}</tr></thead>
            <tbody>
              {table.rows.map((row, r) => <tr key={r} data-testid={`${table.id}-row`}>{row.map((cell, i) => <td key={i} className={numeric(cell) ? 'num' : ''}>{show(cell)}</td>)}</tr>)}
            </tbody>
            {table.foot ? <tfoot><tr data-testid={`${table.id}-foot`}>{table.foot.map((cell, i) => <td key={i} className={numeric(cell) ? 'num' : ''}>{show(cell)}</td>)}</tr></tfoot> : null}
          </table>
        </div>
      )}
    </section>
  );
}

// "Download as Excel": the tables as they are on the screen. `more` fetches what the screen
// shows only a part of (every page of a list) at the moment the button is pressed.
export function ExportButton({ fileName, tables, more }: { fileName: string; tables?: Table[]; more?: () => Promise<Table[]> }) {
  const { t } = useWords();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const go = async () => {
    setBusy(true);
    setFailed(false);
    try {
      await download(fileName, more ? await more() : tables ?? []);
    } catch {
      setFailed(true);
    }
    setBusy(false);
  };
  return (
    <>
      <Button id="export" kind="quiet" disabled={busy} onClick={() => void go()}>{t(busy ? 'exporting' : 'exportExcel')}</Button>
      {failed ? <em className="bad" data-testid="export-failed">{t('exportFailed')}</em> : null}
    </>
  );
}

// The few figures a report leads with.
export function Tiles({ tiles }: { tiles: { id: string; label: string; value: string; note?: string }[] }) {
  return (
    <div className="tiles">
      {tiles.map((tile) => (
        <div key={tile.id} className="tile" data-testid={`tile-${tile.id}`}>
          <span>{tile.label}</span>
          <strong>{tile.value}</strong>
          {tile.note ? <em>{tile.note}</em> : null}
        </div>
      ))}
    </div>
  );
}

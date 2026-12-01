import { formatDhaka } from '@positive/documents';

// A table as a report shows it and as a file holds it: built once, used by both (WS-021,
// WS-048, WS-130). A page makes its tables out of these cells; `ReportTable` draws them and
// `download` writes the very same rows to an .xlsx file, so a file never says something else
// than the screen did.
//   'text', 42                 as they are
//   { money: 45000 }           whole poisha: drawn the shop's way, a number 450 with two decimals in the file
//   { quantity: 1250 }         whole thousandths: 1.25
//   { rate: 750 }              basis points: 7.5%
//   { when: '2026-12-01T…' }   a moment, in the shop's time
//   { text, href }             a link on the page, its text in the file
export type Cell = string | number | null | { money: number } | { quantity: number } | { rate: number } | { when: string | null } | { text: string; href: string };
export interface Table { id: string; title: string; head: string[]; rows: Cell[][]; foot?: Cell[] }

type FileCell = string | number | null | { value: number; type: NumberConstructor; format: string };

// One cell for the file. Money and quantities become numbers a spreadsheet can add up; they
// are whole poisha and thousandths divided once, here, at the very end, for a reader outside
// the system. Nothing is computed from the result.
export function fileCell(cell: Cell): FileCell {
  if (cell === null || typeof cell === 'string' || typeof cell === 'number') return cell;
  if ('money' in cell) return { value: cell.money / 100, type: Number, format: '0.00' };
  if ('quantity' in cell) return { value: cell.quantity / 1000, type: Number, format: '0.###' };
  if ('rate' in cell) return { value: cell.rate / 10_000, type: Number, format: '0.##%' };
  if ('when' in cell) return cell.when ? formatDhaka(cell.when, { numerals: 'western' }) : null;
  return cell.text;
}

// Every row of a paged list of the backend, 200 at a time (or as many as that list allows): a file holds the whole list, not the
// page of it that is on the screen.
export async function allPages<T>(get: (path: string) => Promise<{ items: T[]; total: number; pageSize: number }>, path: string, size = 200): Promise<T[]> {
  const all: T[] = [];
  for (let page = 1; ; page++) {
    const got = await get(`${path}${path.includes('?') ? '&' : '?'}pageSize=${size}&page=${page}`);
    all.push(...got.items);
    if (page * got.pageSize >= got.total || got.items.length === 0) return all;
  }
}

// A sheet's name may hold 31 characters and none of these: \ / ? * [ ] :
const sheetName = (title: string) => title.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31);

export const fileSheets = (tables: Table[]) => tables.map((t) => ({
  sheet: sheetName(t.title),
  data: [t.head, ...t.rows.map((r) => r.map(fileCell)), ...(t.foot ? [t.foot.map(fileCell)] : [])],
  stickyRowsCount: 1,
}));

// The tables as one .xlsx file, a sheet each, handed to the browser as a download.
export async function download(fileName: string, tables: Table[]) {
  const { default: writeExcelFile } = await import('write-excel-file/browser');
  const blob = await writeExcelFile(fileSheets(tables) as never).toBlob();
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(link.href);
}

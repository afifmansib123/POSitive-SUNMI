// The shop's own product list, from the file a manager chose to rows of text the backend can
// take (POST /products/import). Nothing here decides whether a row is good: cells are carried as
// the text they hold, and the backend reads them and gives its reasons. No pixels in this file.

// What a column of the file can be matched to: the fields of one row of the import, in the order
// the template has them. `aliases` are column titles that mean the field, compared without
// letter case, spaces or punctuation; the first is the title the template uses.
export const FIELDS = [
  { field: 'name', word: 'fName', aliases: ['name', 'product', 'product name', 'item', 'item name', 'description', 'নাম', 'পণ্যের নাম'] },
  { field: 'nameBn', word: 'fNameBn', aliases: ['name bn', 'bangla name', 'name bangla', 'name (bangla)', 'বাংলা নাম'] },
  { field: 'category', word: 'fCategory', aliases: ['category', 'group', 'department', 'ক্যাটাগরি'] },
  { field: 'unit', word: 'fUnit', aliases: ['unit', 'uom', 'একক'] },
  { field: 'soldBy', word: 'fSoldBy', aliases: ['sold by', 'price method', 'sell by'] },
  { field: 'variant', word: 'fVariant', aliases: ['variant', 'size', 'pack size', 'ভ্যারিয়েন্ট'] },
  { field: 'price', word: 'fPrice', aliases: ['price', 'sale price', 'selling price', 'mrp', 'retail price', 'দাম', 'মূল্য'] },
  { field: 'cost', word: 'fCost', aliases: ['cost', 'purchase price', 'buying price', 'cost price', 'ক্রয়মূল্য'] },
  { field: 'barcodes', word: 'fBarcodes', aliases: ['barcode', 'barcodes', 'ean', 'upc', 'code', 'বারকোড'] },
  { field: 'packBarcode', word: 'fPackBarcode', aliases: ['pack barcode', 'carton barcode', 'case barcode'] },
  { field: 'packQuantity', word: 'fPackQuantity', aliases: ['pack quantity', 'pack qty', 'carton quantity', 'carton qty', 'units per pack'] },
  { field: 'packPrice', word: 'fPackPrice', aliases: ['pack price', 'carton price', 'case price'] },
  { field: 'brand', word: 'fBrand', aliases: ['brand', 'ব্র্যান্ড'] },
  { field: 'supplierItemCode', word: 'fSupplierCode', aliases: ['supplier item code', 'supplier code', 'supplier sku', 'sku'] },
  { field: 'shortCode', word: 'fShortCode', aliases: ['short code', 'plu', 'quick code'] },
  { field: 'status', word: 'fStatus', aliases: ['status', 'on sale'] },
  // Opening stock (chapter 24): what is on the shelf, valued at the row's cost.
  { field: 'stock', word: 'fStock', aliases: ['stock', 'opening stock', 'quantity', 'qty', 'on hand', 'stock quantity', 'স্টক', 'পরিমাণ'] },
  { field: 'batch', word: 'fBatch', aliases: ['batch', 'batch no', 'lot'] },
  { field: 'expiry', word: 'fExpiry', aliases: ['expiry', 'expiry date', 'exp', 'best before', 'মেয়াদ'] },
] as const;
export type Field = (typeof FIELDS)[number]['field'];
export type Mapping = Partial<Record<Field, number>>; // field -> index of the file's column
export type ImportRow = { row: number } & Partial<Record<Field, string>>;

// A file larger than this is not a shop's product list; the backend refuses more in one request.
export const MAX_ROWS = 50_000;

const key = (title: string) => title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

// Which column is which field, guessed from the first row. A column is used once; a field whose
// title is not recognised is left for the manager to match.
export function guess(header: string[]): Mapping {
  const titles = header.map(key);
  const mapping: Mapping = {};
  const used = new Set<number>();
  for (const { field, aliases } of FIELDS) {
    const at = titles.findIndex((t, i) => !used.has(i) && aliases.some((a) => key(a) === t));
    if (at >= 0) { mapping[field] = at; used.add(at); }
  }
  return mapping;
}

// The file's rows as the import takes them. `row` is the line's number in the file as a
// spreadsheet shows it: the titles are row 1, the first product row 2. A line with nothing in
// any matched column is not a row.
export function toRows(table: string[][], mapping: Mapping): ImportRow[] {
  const matched = Object.entries(mapping).filter((e): e is [Field, number] => typeof e[1] === 'number' && e[1] >= 0);
  const rows: ImportRow[] = [];
  table.slice(1).forEach((line, i) => {
    const row: ImportRow = { row: i + 2 };
    let any = false;
    for (const [field, column] of matched) {
      const cell = (line[column] ?? '').trim();
      if (cell) { row[field] = cell; any = true; }
    }
    if (any) rows.push(row);
  });
  return rows;
}

// ---------- CSV ----------

// Text in the form spreadsheets save as CSV: cells divided by a comma (or a semicolon or a tab,
// whichever the first line uses most), a cell in double quotes may hold the divider, a line
// break, and a quote written twice.
export function parseCsv(text: string): string[][] {
  const body = text.replace(/^﻿/, '');
  const first = body.split(/\r?\n/, 1)[0] ?? '';
  const count = (ch: string) => first.split(ch).length - 1;
  const divider = [',', ';', '\t'].reduce((best, ch) => (count(ch) > count(best) ? ch : best), ',');
  const table: string[][] = [];
  let line: string[] = [], cell = '', quoted = false;
  const endCell = () => { line.push(cell.trim()); cell = ''; };
  const endLine = () => { endCell(); if (line.some(Boolean)) table.push(line); line = []; };
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (body[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === divider) endCell();
    else if (ch === '\n') endLine();
    else if (ch !== '\r') cell += ch;
  }
  if (cell || line.length) endLine();
  return table;
}

// And back, for the files the back office hands out: the template, and the rows left out.
export function toCsv(table: string[][]): string {
  const cell = (c: string) => (/[",\r\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c);
  // The mark at the start makes a spreadsheet read the Bangla as Unicode.
  return '﻿' + table.map((line) => line.map(cell).join(',')).join('\r\n') + '\r\n';
}

// ---------- numbers in a spreadsheet ----------

// A number cell of an .xlsx file holds the number as text, and that text is taken as it is: no
// floating-point number is made of a price. Two things a spreadsheet does to that text are
// undone here, because the manager never saw them on the screen:
//   8.941100000017E12        a long number (a barcode) written with an exponent
//   10.369999999999999       10.37 after a formula; a spreadsheet shows 15 digits, not 17
// Both are printed again the way the spreadsheet shows them. Anything else is left alone.
export function plainNumber(text: string): string {
  if (!/[eE]/.test(text) && !/\.\d{10,}$/.test(text)) return text;
  const n = Number(text);
  if (!Number.isFinite(n)) return text;
  const shown = Number(n.toPrecision(15));
  return Math.abs(shown) >= 1e21 ? text : shown.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 10 });
}

// ---------- the file ----------

// A chosen file as rows of text. .xlsx: its first sheet. Anything else is read as CSV text.
export async function readFile(file: File): Promise<string[][]> {
  if (!/\.xlsx$/i.test(file.name)) return parseCsv(await file.text());
  const { readSheet } = await import('read-excel-file/browser');
  const sheet = await readSheet<string>(file, { parseNumber: plainNumber });
  const text = (cell: string | boolean | Date | null) => (cell === null ? '' : cell instanceof Date ? cell.toISOString().slice(0, 10) : String(cell).trim());
  return sheet.map((line) => line.map(text)).filter((line) => line.some(Boolean));
}

// The template a manager can fill in: the titles this page recognises, and rows that show a
// product with a carton, a product in two sizes, and one sold by weight, each with what is on the shelf.
export const TEMPLATE: string[][] = [
  FIELDS.map((f) => f.aliases[0]),
  ['Miniket Rice 5 kg', 'মিনিকেট চাল ৫ কেজি', 'Rice', 'pc', 'piece', '', '450.00', '410.00', '8941100000017', '18941100000014', '4', '1750.00', 'Chashi', 'CH-R5', '', 'on sale', '40', 'LOT-7', '2027-06-30'],
  ['T-shirt', 'টি-শার্ট', 'Clothes', 'pc', 'piece', 'Small', '350.00', '220.00', '8941100000048', '', '', '', '', '', '', 'on sale', '7', '', ''],
  ['T-shirt', 'টি-শার্ট', 'Clothes', 'pc', 'piece', 'Large', '380.00', '240.00', '8941100000055', '', '', '', '', '', '', 'on sale', '3', '', ''],
  ['Onion (loose)', 'পেঁয়াজ (খোলা)', 'Vegetables', 'kg', 'weight', '', '85.50', '70.00', '00123', '', '', '', '', '', 'ONION', 'on sale', '12.5', '', ''],
];

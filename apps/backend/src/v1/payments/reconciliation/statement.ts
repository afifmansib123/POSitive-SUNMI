import { parseMoney } from '@positive/pricing';
import { AppError } from '../../../common/app-error.js';
import type { SettlementRecord } from '../provider/payment-provider.js';

// "450.00" -> 45000. Read as text, never as a floating-point number, by the one function that
// reads amounts (chapter 23). Until then this file had its own, which dropped every comma and so
// read "450,00", 450 written with a decimal comma, as 45,000.00.
const poisha = parseMoney;

// One line of CSV into its cells. A cell in double quotes may contain commas: "1,200.50".
function cells(line: string): string[] {
  const out: string[] = [];
  let cell = '', quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (ch === ',' && !quoted) { out.push(cell.trim()); cell = ''; }
    else cell += ch;
  }
  out.push(cell.trim());
  return out;
}

// A provider's statement as CSV text. The first line names the columns; the order is free and
// extra columns are ignored. Needed: reference, amount. Optional: fee (taken as 0 when absent).
//   reference,amount,fee
//   TXN8841,450.00,6.75
export function parseStatement(csv: string): SettlementRecord[] {
  const lines = csv.replace(/^﻿/, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const bad = (line: number, message: string): never => { throw new AppError('STATEMENT_INVALID', { line, message }); };
  if (lines.length < 1) bad(1, 'the file is empty');
  if (lines.length > 20_001) bad(lines.length, 'more than 20,000 records');
  const header = cells(lines[0]!).map((h) => h.toLowerCase());
  const col = { reference: header.indexOf('reference'), amount: header.indexOf('amount'), fee: header.indexOf('fee') };
  if (col.reference < 0 || col.amount < 0) bad(1, 'the first line must name the columns "reference" and "amount"');

  return lines.slice(1).map((line, i) => {
    const row = cells(line);
    const reference = row[col.reference] ?? '';
    const amount = poisha(row[col.amount] ?? '');
    const fee = col.fee < 0 || !row[col.fee] ? 0 : poisha(row[col.fee]!);
    if (!reference) bad(i + 2, 'no reference');
    if (amount === null) bad(i + 2, 'the amount is not a number like 450.00');
    if (fee === null) bad(i + 2, 'the fee is not a number like 6.75');
    return { reference, amount: amount!, fee: fee! };
  });
}

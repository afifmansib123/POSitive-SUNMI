import { normalisePhone } from '@positive/documents';
import { parseMoney } from './money';

// What the customer pages work out before they ask the backend (chapter 35). The backend
// checks all of it again; this is so a person is told at the field, not after a round trip.

// A name, and a phone that is a Bangladesh mobile number however it was written (LOC-07).
export function checkCustomer(f: { name: string; phone: string }): { name?: 'needAName'; phone?: 'cuBadPhone' } {
  return { ...(f.name.trim() ? {} : { name: 'needAName' as const }), ...(normalisePhone(f.phone) ? {} : { phone: 'cuBadPhone' as const }) };
}

// The rows of a customer file. Its columns are found by the words of the first row; a file
// without such a row is read as name, phone, note. Empty rows are left out.
const HEADS = { name: ['name', 'customer', 'নাম'], phone: ['phone', 'mobile', 'ফোন', 'মোবাইল'], note: ['note', 'notes', 'নোট'] };
export function customerRows(table: string[][]): { name: string; phone: string; note?: string }[] {
  const head = (table[0] ?? []).map((h) => h.trim().toLowerCase());
  const at = (words: string[]) => head.findIndex((h) => words.includes(h));
  const titled = at(HEADS.name) >= 0 && at(HEADS.phone) >= 0;
  const col = titled ? { name: at(HEADS.name), phone: at(HEADS.phone), note: at(HEADS.note) } : { name: 0, phone: 1, note: 2 };
  return (titled ? table.slice(1) : table)
    .filter((row) => row.some((cell) => cell.trim()))
    .map((row) => {
      const note = col.note >= 0 ? (row[col.note] ?? '').trim().slice(0, 300) : '';
      return { name: (row[col.name] ?? '').trim().slice(0, 120), phone: (row[col.phone] ?? '').trim().slice(0, 24), ...(note ? { note } : {}) };
    });
}

// An adjustment of store credit as it is typed: an amount of money, given or taken away.
// Whole poisha, with the sign the backend wants; null when it is no amount, or nothing.
export function adjustment(direction: 'give' | 'take', typed: string): number | null {
  const amount = parseMoney(typed);
  if (amount === null || amount === 0) return null;
  return direction === 'give' ? amount : -amount;
}

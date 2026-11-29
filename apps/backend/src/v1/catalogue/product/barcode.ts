// Barcode rules. Pure functions: no database, easy to test.

// What we accept: 5 to 14 digits. Covers EAN-8, UPC-A, EAN-13, ITF-14 and short in-house codes.
export const BARCODE_PATTERN = /^\d{5,14}$/;

// The last digit of an EAN-13 is a check digit, so a scanner can tell a misread.
// From the left: digits in odd positions count once, in even positions three times.
export function ean13CheckDigit(first12: string): number {
  if (!/^\d{12}$/.test(first12)) throw new Error('ean13CheckDigit needs exactly 12 digits');
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(first12[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10;
}

export function isValidEan13(code: string): boolean {
  return /^\d{13}$/.test(code) && ean13CheckDigit(code.slice(0, 12)) === Number(code[12]);
}

// A barcode the shop prints itself, for goods that have none.
// EAN-13 keeps the prefixes 20-29 for in-store use. We take 29 and leave 20-28 free
// for the weight and price labels a label scale prints.
export const INTERNAL_PREFIX = '29';

export function internalBarcode(sequence: number): string {
  if (!Number.isInteger(sequence) || sequence < 1 || sequence > 9_999_999_999) throw new Error('sequence out of range');
  const first12 = INTERNAL_PREFIX + String(sequence).padStart(10, '0');
  return first12 + ean13CheckDigit(first12);
}

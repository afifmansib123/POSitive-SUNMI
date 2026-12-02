// What identifies a customer, written one way on both sides (chapter 35).

// LOC-07: a Bangladesh mobile number is stored as its eleven digits, 01712345678.
// People type it with the country code, with spaces, with a dash; all of those are the same number.
//   +880 1712-345678, 8801712345678, 01712 345 678  ->  01712345678
// Anything that is not a mobile number gives null.
export function normalisePhone(typed: string): string | null {
  let digits = typed.replace(/[\s\-().]/g, '');
  if (digits.startsWith('+')) digits = digits.slice(1);
  if (!/^\d+$/.test(digits)) return null;
  if (digits.startsWith('880')) digits = digits.slice(2);
  else if (digits.startsWith('1') && digits.length === 10) digits = `0${digits}`;
  return /^01[3-9]\d{8}$/.test(digits) ? digits : null;
}

// The code on a customer's card: C and seven digits, C0000123. A shop numbers its customers
// from 1. It cannot be taken for a product's barcode (those are digits only) or for an invoice
// number (those have dashes), so a scan can be tried as each in turn.
export const CUSTOMER_CODE_PATTERN = /^C(\d{7})$/;
export function formatCustomerCode(serial: number): string {
  return `C${String(serial).padStart(7, '0')}`;
}
export function isCustomerCode(scan: string): boolean {
  return CUSTOMER_CODE_PATTERN.test(scan);
}

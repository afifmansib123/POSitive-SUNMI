// The invoice number: shop code, terminal code, fiscal year, serial.
//   DH01-T2-2627-000123
// The terminal issues it. The backend only reads it and checks that it fits.

const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000; // Bangladesh is UTC+6 all year

// Bangladesh's fiscal year runs July to June. 1 July 2026 to 30 June 2027 is "2627".
export function fiscalYearOf(at: Date): string {
  const local = new Date(at.getTime() + DHAKA_OFFSET_MS);
  const start = local.getUTCMonth() >= 6 ? local.getUTCFullYear() : local.getUTCFullYear() - 1;
  const two = (y: number) => String(y % 100).padStart(2, '0');
  return two(start) + two(start + 1);
}

export function formatInvoiceNo(shopCode: string, terminalCode: string, fiscalYear: string, serial: number): string {
  return `${shopCode}-${terminalCode}-${fiscalYear}-${String(serial).padStart(6, '0')}`;
}

export const INVOICE_NO_PATTERN = /^([A-Za-z0-9]{1,12})-([A-Za-z0-9]{1,4})-(\d{4})-(\d{6,9})$/;

export function parseInvoiceNo(invoiceNo: string) {
  const m = INVOICE_NO_PATTERN.exec(invoiceNo);
  if (!m) return null;
  return { shopCode: m[1]!, terminalCode: m[2]!, fiscalYear: m[3]!, serial: Number(m[4]) };
}

// Does this number belong to this shop, this terminal and the date of the sale?
export function invoiceNoFits(invoiceNo: string, shopCode: string, terminalCode: string, soldAt: Date): boolean {
  const p = parseInvoiceNo(invoiceNo);
  return Boolean(p && p.serial >= 1 && p.shopCode === shopCode && p.terminalCode === terminalCode && p.fiscalYear === fiscalYearOf(soldAt));
}

import { creditNoteNoFits, fiscalYearOf, formatCreditNoteNo, formatInvoiceNo, invoiceNoFits, parseCreditNoteNo, parseInvoiceNo } from './invoice-number.js';

describe('invoice numbers', () => {
  it('the fiscal year turns over at midnight in Dhaka on 1 July', () => {
    expect(fiscalYearOf(new Date('2026-11-29T10:00:00+06:00'))).toBe('2627');
    expect(fiscalYearOf(new Date('2027-06-30T23:59:59+06:00'))).toBe('2627');
    expect(fiscalYearOf(new Date('2027-07-01T00:00:00+06:00'))).toBe('2728');
    // 30 June 20:00 in London is already 1 July in Dhaka
    expect(fiscalYearOf(new Date('2027-06-30T19:00:00Z'))).toBe('2728');
    expect(fiscalYearOf(new Date('2099-12-31T00:00:00Z'))).toBe('9900');
  });

  it('formats and reads back', () => {
    const no = formatInvoiceNo('DH01', 'T2', '2627', 123);
    expect(no).toBe('DH01-T2-2627-000123');
    expect(parseInvoiceNo(no)).toEqual({ shopCode: 'DH01', terminalCode: 'T2', fiscalYear: '2627', serial: 123 });
    expect(formatInvoiceNo('DH01', 'T2', '2627', 1234567)).toBe('DH01-T2-2627-1234567');
    expect(parseInvoiceNo('DH01-T2-2627-123')).toBe(null);
    expect(parseInvoiceNo('DH01/T2/2627/000123')).toBe(null);
  });

  it('fits only its own shop, terminal and fiscal year', () => {
    const at = new Date('2026-11-29T10:00:00+06:00');
    expect(invoiceNoFits('DH01-T2-2627-000123', 'DH01', 'T2', at)).toBe(true);
    expect(invoiceNoFits('DH01-T1-2627-000123', 'DH01', 'T2', at)).toBe(false);
    expect(invoiceNoFits('DH02-T2-2627-000123', 'DH01', 'T2', at)).toBe(false);
    expect(invoiceNoFits('DH01-T2-2526-000123', 'DH01', 'T2', at)).toBe(false);
    expect(invoiceNoFits('DH01-T2-2627-000000', 'DH01', 'T2', at)).toBe(false);
  });

  it('a credit note number is its own sequence, marked CN, and neither kind passes for the other', () => {
    const at = new Date('2026-11-29T10:00:00+06:00');
    const no = formatCreditNoteNo('DH01', 'T2', '2627', 12);
    expect(no).toBe('DH01-T2-2627-CN000012');
    expect(parseCreditNoteNo(no)).toEqual({ shopCode: 'DH01', terminalCode: 'T2', fiscalYear: '2627', serial: 12 });
    expect(creditNoteNoFits(no, 'DH01', 'T2', at)).toBe(true);
    expect(creditNoteNoFits(no, 'DH01', 'T1', at)).toBe(false);
    expect(parseInvoiceNo(no)).toBe(null);
    expect(parseCreditNoteNo('DH01-T2-2627-000012')).toBe(null);
    expect(invoiceNoFits(no, 'DH01', 'T2', at)).toBe(false);
  });
});

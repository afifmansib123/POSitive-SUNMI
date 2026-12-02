import { describe, expect, it } from 'vitest';
import { formatCustomerCode, isCustomerCode, normalisePhone } from '../src/customer.js';

// Chapter 35: a customer is found by phone or by the code on a card.
describe('a mobile number is stored one way', () => {
  it('however it was typed', () => {
    for (const typed of ['01712345678', '+8801712345678', '8801712345678', '+880 1712-345678', '01712 345 678', '1712345678', '(017) 1234-5678']) {
      expect(normalisePhone(typed)).toBe('01712345678');
    }
  });
  it('what is not a Bangladesh mobile number is refused', () => {
    for (const typed of ['', '0171234567', '017123456789', '01212345678', '02-9876543', 'abc', '+44 7700 900123', '0171234567a']) {
      expect(normalisePhone(typed)).toBeNull();
    }
  });
});

describe('the code on a customer card', () => {
  it('is C and seven digits', () => {
    expect(formatCustomerCode(1)).toBe('C0000001');
    expect(formatCustomerCode(1234567)).toBe('C1234567');
    expect(isCustomerCode('C0000123')).toBe(true);
  });
  it('is not a barcode, an invoice number or a credit note number', () => {
    for (const scan of ['8940110000014', 'DH01-T1-2627-000123', 'DH01-T1-2627-CN000012', 'C123', 'c0000123', 'C00001234']) expect(isCustomerCode(scan)).toBe(false);
  });
});

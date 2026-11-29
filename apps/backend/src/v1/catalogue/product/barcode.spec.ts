import { BARCODE_PATTERN, ean13CheckDigit, internalBarcode, isValidEan13 } from './barcode.js';

describe('barcode rules', () => {
  it('computes the EAN-13 check digit', () => {
    expect(ean13CheckDigit('400638133393')).toBe(1);
    expect(() => ean13CheckDigit('12345')).toThrow();
  });
  it('tells a valid EAN-13 from a misread one', () => {
    expect(isValidEan13('4006381333931')).toBe(true);
    expect(isValidEan13('8941100500019')).toBe(true);
    expect(isValidEan13('4006381333932')).toBe(false);
    expect(isValidEan13('400638133393')).toBe(false);
  });
  it('generates in-store barcodes that are valid, start with 29 and never repeat', () => {
    expect(internalBarcode(1)).toBe('2900000000018');
    expect(internalBarcode(42)).toBe('2900000000421');
    const seen = new Set<string>();
    for (let n = 1; n <= 500; n++) {
      const code = internalBarcode(n);
      expect(code).toMatch(/^29\d{11}$/);
      expect(isValidEan13(code)).toBe(true);
      seen.add(code);
    }
    expect(seen.size).toBe(500);
    for (const bad of [0, 1.5, 10_000_000_000]) expect(() => internalBarcode(bad)).toThrow();
  });
  it('accepts 5 to 14 digits and nothing else', () => {
    for (const ok of ['12345', '12345678901234']) expect(BARCODE_PATTERN.test(ok)).toBe(true);
    for (const bad of ['1234', '123456789012345', '12a45', '123 45', '']) expect(BARCODE_PATTERN.test(bad)).toBe(false);
  });
});

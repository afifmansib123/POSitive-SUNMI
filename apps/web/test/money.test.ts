import { describe, expect, it } from 'vitest';
import { moneyText, packCosts, parseMoney, quantityText } from '../src/lib/money';

describe('amounts in a form', () => {
  it('start as the text of the stored amount, and read back to the same poisha', () => {
    for (const poisha of [0, 7, 1037, 45000, 9_999_999_999]) expect(parseMoney(moneyText(poisha))).toBe(poisha);
    expect(moneyText(1037)).toBe('10.37');
    expect(moneyText(null)).toBe('');
  });
  it('write a quantity without needless zeros', () => {
    expect([24000, 1250, 5, 1000].map(quantityText)).toEqual(['24', '1.25', '0.005', '1']);
  });
  it('a pack costs its own price, or quantity x price', () => {
    expect(packCosts(24000, 2500, 57600)).toBe(57600);
    expect(packCosts(24000, 2500, null)).toBe(60000);
    expect(packCosts(1250, 8550, null)).toBe(10688); // 1.25 kg at 85.50: 106.875 rounds half up
  });
});

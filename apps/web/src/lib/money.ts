import { mulDiv, parseMoney, parseQuantity } from '@positive/pricing';

// Amounts and quantities in a form. What is typed stays text until it is sent, and becomes whole
// poisha or thousandths by the shared package's functions: the same ones the backend uses on an
// imported list. No floating-point number holds money here either.
export { parseMoney, parseQuantity };

// 45000 -> "450.00": what an amount field starts with.
export const moneyText = (poisha: number | null | undefined) => (poisha == null ? '' : `${Math.trunc(poisha / 100)}.${String(poisha % 100).padStart(2, '0')}`);

// 24000 -> "24", 1250 -> "1.25": a quantity as it is typed
export const quantityText = (thousandths: number) => {
  const rest = String(thousandths % 1000).padStart(3, '0').replace(/0+$/, '');
  return `${Math.trunc(thousandths / 1000)}${rest ? `.${rest}` : ''}`;
};

// What one scan of a pack costs: its own price if it has one, otherwise quantity x price, worked
// out by the pricing package exactly as the till does (chapter 4).
export const packCosts = (quantity: number, price: number, packPrice: number | null) => packPrice ?? mulDiv(quantity, price, 1000);

export const BARCODE = /^\d{5,14}$/;
export const SHORT_CODE = /^[A-Za-z0-9]{1,12}$/;

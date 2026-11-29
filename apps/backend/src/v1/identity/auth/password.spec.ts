import { hashPassword, pinHmac, verifyPassword } from './password.js';

describe('password', () => {
  it('verifies the right password and refuses a wrong one', async () => {
    const stored = await hashPassword('correct horse');
    expect(await verifyPassword('correct horse', stored)).toBe(true);
    expect(await verifyPassword('wrong horse', stored)).toBe(false);
  });
  it('never stores the same password the same way twice', async () => {
    expect(await hashPassword('same')).not.toBe(await hashPassword('same'));
  });
});

describe('pinHmac', () => {
  it('is the same for the same shop and PIN, and different across shops', () => {
    expect(pinHmac('shop-a', '1234')).toBe(pinHmac('shop-a', '1234'));
    expect(pinHmac('shop-a', '1234')).not.toBe(pinHmac('shop-b', '1234'));
    expect(pinHmac('shop-a', '1234')).not.toContain('1234');
  });
});

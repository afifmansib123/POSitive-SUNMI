import { createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { env } from '../../../config/env.js';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

// Passwords: scrypt with a random salt per password. Stored as "salt:hash" in hex.
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, 32);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [saltHex, hashHex] = stored.split(':');
  if (!saltHex || !hashHex) return false;
  const hash = await scrypt(password, Buffer.from(saltHex, 'hex'), 32);
  return timingSafeEqual(hash, Buffer.from(hashHex, 'hex'));
}

// PINs: a keyed hash, the same every time for the same shop and PIN (see employee.schema.ts).
// Without PIN_PEPPER the value cannot be reversed by trying all 10,000 PINs.
export function pinHmac(shopId: string, pin: string): string {
  return createHmac('sha256', env.PIN_PEPPER).update(`${shopId}:${pin}`).digest('hex');
}

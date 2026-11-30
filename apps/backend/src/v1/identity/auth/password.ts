import { createHmac, pbkdf2Sync, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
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

// ----- the PIN, for a terminal with no connection (OFF-03) -----
// A terminal must check a cashier's PIN when the backend cannot be asked. It may not be given
// PIN_PEPPER: a secret on every device in a shop is not a secret. So each PIN gets a second,
// separate proof that needs no secret to check: PBKDF2 over the PIN with a random salt per
// employee, deliberately slow. The terminal is sent the salt and the result, never the PIN.
//
// What this does and does not protect. A PIN has 10,000 possible values. Whoever takes a
// terminal's database can try all of them against one employee in a matter of minutes; no
// scheme can prevent that for a 4-digit secret that must be checkable offline. The slowness
// only stops it being instant for a whole shop. What actually limits the harm is around it: a
// PIN is useful only at a bound terminal inside the shop, a manager can change a PIN and unbind
// a terminal, and every use leaves a record with the employee's name.
// How slow. The count is set by the slowest device that must do it, not by a wish: on a Sunmi
// V2s one proof at 120,000 rounds took 2.9 seconds (and a hand-written loop over HMAC took 4.1).
// A cashier will not wait three seconds at every sign-in, so: 20,000 rounds, half a second
// there. A computer then tries all 10,000 PINs of one employee in a minute or two instead of
// ten. Both are "minutes": see above for what really protects a PIN. The count travels with
// each proof, so it can be raised later without touching a terminal.
export const PIN_OFFLINE_ITERATIONS = 20_000;
export function pinOffline(pin: string, salt: Buffer = randomBytes(16)) {
  return { pinSalt: salt.toString('hex'), pinVerifier: pbkdf2Sync(pin, salt, PIN_OFFLINE_ITERATIONS, 32, 'sha256').toString('hex') };
}
// Everything stored about a PIN, in one place, so no code path sets one half and forgets the other.
export const pinColumns = (shopId: string, pin: string) => ({ pinHmac: pinHmac(shopId, pin), ...pinOffline(pin) });

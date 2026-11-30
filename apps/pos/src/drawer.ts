import { api } from './api';
import { meta } from './db';
import { openDrawer } from './hardware';
import { upload } from './outbox';
import { cashMovement, closeShift, expectedCash, openShift, type MovementType } from './terminal';

// The cash drawer, as the till uses it.
//
// The one rule: the drawer never opens without a record. On a sale the record is the sale.
// Otherwise it is a cash movement, stored BEFORE the drawer is told to open. Killed between the
// two, there is a record of an opening that did not happen, which a manager can ask about; the
// other order would leave a drawer that opened and nothing that says so.
type Say = (tag: string, value: unknown) => void;

export async function moveCash(say: Say, type: MovementType, amount: number, reason: string) {
  if (!meta('shiftId')) return say('DRAWER', 'no shift is open');
  await cashMovement(type, amount, reason); // recorded ...
  const drawer = await openDrawer(); //         ... then opened
  say('DRAWER', { type, amount, reason, opened: drawer.ok, why: drawer.why, expected: expectedCash() });
}

export async function startShift(say: Say, float: number) {
  if (meta('shiftId')) return say('SHIFT', { already: meta('shiftId'), expected: expectedCash() });
  say('SHIFT', { opened: await openShift(float), float });
}

// Count the drawer and close the shift. Here the count is simply what the terminal expects, so
// that the backend's own sum can be compared with it: a difference other than 0 would mean the
// two sides add up a shift differently.
export async function endShift(say: Say, counted?: number) {
  const mine = expectedCash();
  if (!meta('shiftId')) return say('SHIFT', 'no shift is open');
  const id = await closeShift(counted ?? mine?.expected ?? 0);
  say('SHIFT_CLOSED', { id, counted: counted ?? mine?.expected ?? 0, terminal: mine });
  const sent = await upload();
  say('UPLOAD', sent);
  if (sent.left) return;
  const theirs = await api<{ openingFloat: number; sales: number; cashSales: number; cashIn: number; cashOut: number; expectedCash: number; countedCash: number; difference: number; movements: { type: string; amount: number; reason: string }[] }>(`/shifts/${id}`);
  say('SHIFT_AT_BACKEND', { float: theirs.openingFloat, sales: theirs.sales, cashSales: theirs.cashSales, cashIn: theirs.cashIn, cashOut: theirs.cashOut, expected: theirs.expectedCash, counted: theirs.countedCash, difference: theirs.difference, movements: theirs.movements.map((m) => `${m.type} ${m.amount} ${m.reason}`) });
}

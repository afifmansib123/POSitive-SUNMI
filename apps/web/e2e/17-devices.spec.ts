import { expect, type Page, request } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { BACKEND, fits, signIn, test, unique, World } from './world';

// Chapter 41: what the back office shows about each terminal (REL-03, REL-04, REL-09, AC-19):
// the app it runs, when it was last heard, what it still holds, what needs a look, the errors
// it caught; and signing a terminal out.

const said = (page: Page, at: string) => page.getByTestId(`${at}-said`);
const health = async (world: World) => (await world.call<{ terminals: any[] }>('GET', '/terminals/health')).terminals;
const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
// As the terminal itself asks, with the token it was given.
async function asTerminal(token: string, shopId: string, serial: string) {
  const api = await request.newContext();
  const res = await api.get(`${BACKEND}/shifts/current`, { headers: { Authorization: `Bearer ${token}`, 'X-Shop-Id': shopId, 'X-Device-Type': 'counter', 'X-Terminal-Serial': serial } });
  return (await res.json()) as { ok: boolean; error?: string };
}

test('devices: a terminal that never spoke, then one that said what it runs and holds; what needs a look is said in words', async ({ page }) => {
  const world = await World.owner();
  await world.shop();
  const serial = unique('D3');
  const t1 = await world.call('POST', '/terminals', { serial, name: 'Counter', deviceType: 'counter' });
  await world.call('POST', '/terminals', { serial: unique('V2S'), name: 'Floor', deviceType: 'handheld' });
  await signIn(page, world.email);
  await page.goto('/shop/devices');
  await expect(page.getByTestId('device')).toHaveCount(2);
  for (const code of ['T1', 'T2']) {
    await expect(page.getByTestId(`device-${code}-version`)).toHaveText('-');
    await expect(page.getByTestId(`device-${code}-seen`)).toHaveText('Never');
    await expect(page.getByTestId(`device-${code}-waiting`)).toHaveText('0');
    await expect(page.getByTestId(`device-${code}-activated`)).toHaveText('No');
    await expect(page.getByTestId(`device-${code}-sign-out`)).toHaveCount(0);
    await expect(page.getByTestId(`device-${code}-errors`)).toHaveCount(0);
  }
  await expect(page.locator('[data-testid^="device-T1-alert-"]')).toHaveCount(0);
  // The versions of what answers: both are 0.1.0, and the test backend lets 0.1.0 and newer sell.
  await expect(page.getByTestId('versions')).toHaveText('Back office 0.1.0 · backend 0.1.0 · oldest app that may sell: 0.1.0');

  // The counter is set up and says: an app of 0.0.9, two records held for thirty hours, one error.
  await world.call('PUT', `/terminals/${t1.id}/activation`);
  const error = { id: randomUUID(), at: ago(2), fatal: true, message: 'TypeError: cannot read property total of undefined', stack: 'at payCash (till.ts:120)' };
  await world.call('PUT', '/terminals/current/state', { appVersion: '0.0.9', waiting: 2, waitingSince: ago(30), errors: [error] }, world.shopId, { serial });
  await page.reload();
  await expect(page.getByTestId('device-T1-version')).toHaveText('0.0.9');
  await expect(page.getByTestId('device-T1-seen')).not.toHaveText('Never');
  await expect(page.getByTestId('device-T1-waiting')).toContainText('2, the oldest from ');
  await expect(page.getByTestId('device-T1-activated')).toHaveText('Yes');
  await expect(page.getByTestId('device-T1-alert-old')).toHaveText('This app is too old to sell. Update it: the oldest that may sell is 0.1.0.');
  await expect(page.getByTestId('device-T1-alert-unsent')).toHaveText('It has held sales or other records for more than a day without sending them. Bring it to a connection.');
  await expect(page.locator('[data-testid^="device-T1-alert-"]')).toHaveCount(2);
  await expect(page.locator('[data-testid^="device-T2-alert-"]')).toHaveCount(0);
  await expect(page.getByTestId('device-T1-errors').locator('summary')).toHaveText('Errors the app caught (1)');
  await page.getByTestId('device-T1-errors').locator('summary').click();
  await expect(page.getByTestId('device-T1-error')).toContainText('0.0.9 · the app stopped');
  await expect(page.getByTestId('device-T1-error')).toContainText('TypeError: cannot read property total of undefined');
  await expect(page.getByTestId('device-T1-error')).toContainText('at payCash (till.ts:120)');

  // Updated, and everything sent: nothing needs a look. The error stays to be read.
  await world.call('PUT', '/terminals/current/state', { appVersion: '0.1.0', waiting: 0 }, world.shopId, { serial });
  await page.reload();
  await expect(page.getByTestId('device-T1-version')).toHaveText('0.1.0');
  await expect(page.getByTestId('device-T1-waiting')).toHaveText('0');
  await expect(page.locator('[data-testid^="device-T1-alert-"]')).toHaveCount(0);
  await expect(page.getByTestId('device-T1-errors').locator('summary')).toHaveText('Errors the app caught (1)');

  // On a phone the page still fits.
  await page.setViewportSize({ width: 390, height: 800 });
  await fits(page);
});

test('devices: a terminal is signed out, asked once more on the button; its token stops working and the other terminal goes on', async ({ page }) => {
  const world = await World.owner();
  await world.shop();
  const one = unique('D3'), two = unique('D3');
  const t1 = await world.call('POST', '/terminals', { serial: one, name: 'Counter', deviceType: 'counter' });
  const t2 = await world.call('POST', '/terminals', { serial: two, name: 'Second counter', deviceType: 'counter' });
  const token1 = (await world.call<{ token: string }>('PUT', `/terminals/${t1.id}/activation`)).token;
  const token2 = (await world.call<{ token: string }>('PUT', `/terminals/${t2.id}/activation`)).token;
  expect((await asTerminal(token1, world.shopId, one)).ok).toBe(true);
  await signIn(page, world.email);
  await page.goto('/shop/devices');
  await expect(page.getByTestId('device-T1-activated')).toHaveText('Yes');

  // asked, and not meant
  await page.getByTestId('device-T1-sign-out').click();
  await page.getByTestId('device-T1-sign-out-no').click();
  expect((await health(world))[0].activated).toBe(true);
  // asked, and meant
  await page.getByTestId('device-T1-sign-out').click();
  await expect(page.getByTestId('device-T1-sign-out-yes')).toHaveText('Sign it out: it stops working until a manager sets it up again');
  await page.getByTestId('device-T1-sign-out-yes').click();
  await expect(said(page, t1.id)).toHaveText('Saved');
  await expect(page.getByTestId('device-T1-activated')).toHaveText('No');
  await expect(page.getByTestId('device-T1-sign-out')).toHaveCount(0);
  expect((await health(world)).map((t) => t.activated)).toEqual([false, true]);
  expect(await asTerminal(token1, world.shopId, one)).toMatchObject({ ok: false, error: 'TERMINAL_SIGNED_OUT' });
  expect((await asTerminal(token2, world.shopId, two)).ok).toBe(true);
  await expect(page.getByTestId('device-T2-activated')).toHaveText('Yes');
});

test('devices: who may not change devices sees them, and is offered neither a name to change nor a sign-out', async ({ page }) => {
  const world = await World.owner();
  await world.shop();
  const t1 = await world.call('POST', '/terminals', { serial: unique('D3'), name: 'Counter', deviceType: 'counter' });
  await world.call('PUT', `/terminals/${t1.id}/activation`);
  const email = await world.employee('Keeper', 'stock_keeper', '4444');
  await signIn(page, email);
  await page.goto('/shop/devices');
  await expect(page.getByTestId('read-only')).toBeVisible();
  await expect(page.getByTestId('device-T1-activated')).toHaveText('Yes');
  await expect(page.getByTestId('device-T1-name')).toBeDisabled();
  await expect(page.getByTestId('device-T1-save')).toHaveCount(0);
  await expect(page.getByTestId('device-T1-sign-out')).toHaveCount(0);
  expect((await health(world))[0].activated).toBe(true);
});

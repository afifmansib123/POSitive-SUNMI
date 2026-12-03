import { expect, type Page } from '@playwright/test';
import readExcelFile from 'read-excel-file/node';
import { creditDay } from './credit';
import { dhakaDay } from './trading';
import { fits, signIn, test, World } from './world';

// Chapter 37: the owner's two shops, side by side and together (HQ-001 to HQ-003, HQ-017,
// AC-20), and the customers and store credit they share (POS-154, WS-070, WS-081).
//
// Worked out by hand. The day of e2e/credit.ts is made in each shop for the same customer:
//   in each shop    2 sales, 200.00; 1 return, 40.00; net 160.00; VAT 15.65 + 10.43 - 5.21 = 20.87
//                   (the bar that came back is the first of three: it takes back 5.21 of the 15.65)
//                   cash 120.00 + 50.00 = 170.00; store credit 30.00 spent, 40.00 given
//                   100 soap in at 30.00, 5 sold, 1 back: 96, worth 2,880.00
//   together        4 sales, 400.00; 80.00 returned; net 320.00; VAT 41.74; stock 5,760.00
//   Amina           +40 -30 in shop one, +40 -30 in shop two: she holds 20.00
const rows = (page: Page, table: string) => page.getByTestId(`${table}-row`);
const cells = async (page: Page, table: string, text: string) => {
  const row = rows(page, table).filter({ hasText: text });
  await expect(row).toHaveCount(1);
  return (await row.locator('td').allInnerTexts()).map((c) => c.trim());
};
const tile = (page: Page, section: string, id: string) => page.getByTestId(section).getByTestId(`tile-${id}`).locator('strong');
async function twoShops() {
  const world = await World.owner();
  const first = await world.shop('First Shop');
  const one = await creditDay(world);
  const second = await world.shop('Second Shop');
  const two = await creditDay(world, one.amina);
  return { world, first, second, one, two };
}

test('the owner\'s view: both shops and together, for any days, as a file, and into either shop', async ({ page }) => {
  const { world, first, second } = await twoShops();
  await signIn(page, world.email);
  await page.waitForURL(/\/shops$/);
  await page.getByTestId('to-owner').click();
  await expect(page.getByTestId('range-said')).toContainText(dhakaDay());
  for (const [section, i] of [[`shop-${first.code}`, 0], [`shop-${second.code}`, 1]] as const) {
    await expect(tile(page, section, `net-${i}`)).toHaveText('160.00');
    await expect(tile(page, section, `sales-${i}`)).toHaveText('2');
    await expect(tile(page, section, `stock-${i}`)).toHaveText('2,880.00');
  }
  await expect(page.getByTestId('together').locator('h2')).toHaveText('Together');
  await expect(tile(page, 'together', 'net-2')).toHaveText('320.00');
  await expect(tile(page, 'together', 'sales-2')).toHaveText('4');
  await expect(tile(page, 'together', 'stock-2')).toHaveText('5,760.00');
  await expect(page.getByTestId('tile-net-2').locator('em')).toHaveText('400.00 sold, 80.00 refunded');

  // the tables: a column for each shop, then together
  await expect(page.getByTestId('report-owner-figures').locator('th')).toHaveText(['Figure', `First Shop (${first.code})`, `Second Shop (${second.code})`, 'Together']);
  expect(await cells(page, 'owner-figures', 'Stock now, at cost')).toEqual(['Stock now, at cost', '2,880.00', '2,880.00', '5,760.00']);
  expect(await cells(page, 'owner-figures', 'Items below zero')).toEqual(['Items below zero', '0', '0', '0']);
  expect((await cells(page, 'owner-payments', 'Cash')).slice(2)).toEqual(['170.00', '170.00', '340.00', '340.00']);
  // store credit: 30.00 spent in each shop; 40.00 given in each, so what is "expected" of it is below zero
  expect((await cells(page, 'owner-payments', 'Store credit')).slice(2)).toEqual(['30.00', '30.00', '60.00', '-20.00']);
  expect(await cells(page, 'owner-vat', '15%')).toEqual(['15%', '20.87', '20.87', '41.74']);
  await expect(page.getByTestId('owner-vat-foot').locator('td')).toHaveText(['VAT, net', '20.87', '20.87', '41.74']);

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export').click()]);
  expect(download.suggestedFilename()).toBe(`owner-${dhakaDay()}.xlsx`);
  const sheets = await readExcelFile(await download.path());
  expect(sheets.map((s) => s.sheet)).toEqual(['Sales and stock', 'Taken, by method', 'VAT, net of credit notes']);
  expect(sheets[0]!.data.find((r) => r[0] === 'Stock now, at cost')).toEqual(['Stock now, at cost', 2880, 2880, 5760]);

  // yesterday nothing was sold; the stock is the stock of now
  await page.getByTestId('quick-yesterday').click();
  await expect(page.getByTestId('range-said')).toContainText(dhakaDay(-1));
  await expect(tile(page, 'together', 'sales-2')).toHaveText('0');
  await expect(tile(page, 'together', 'stock-2')).toHaveText('5,760.00');
  await expect(page.getByTestId('owner-payments-empty')).toHaveText('Nothing in these days.');
  // days that cannot be shown
  await page.goto(`/owner?from=${dhakaDay()}&to=${dhakaDay(-2)}`);
  await expect(page.getByTestId('range-refused')).toBeVisible();

  // into the second shop, and back
  await page.goto('/owner');
  await page.getByTestId(`enter-${second.code}`).click();
  await page.waitForURL(/\/products/);
  await expect(page.getByTestId('shop-name')).toHaveText('Second Shop');
  await page.getByTestId('owner-view').click();
  await expect(page.getByTestId('together')).toBeVisible();
});

test('one customer for both shops: found in either, with one balance and a ledger that names the shop', async ({ page }) => {
  const { world, first, second, one, two } = await twoShops();
  await signIn(page, world.email);
  await page.getByTestId(`shop-${second.code}`).click();
  await page.waitForURL(/\/products/);
  await page.getByTestId('menu-customers').click();
  // written down in the first shop; here she is, with what she bought in both
  expect(await cells(page, 'customers', 'Amina')).toEqual(['C0000001', 'Amina', '01712345678', '20.00', '4', '400.00', 'Pays on Fridays']);
  await page.getByRole('link', { name: 'Amina' }).click();
  await expect(page.getByTestId('tile-credit').locator('strong')).toHaveText('20.00');
  await expect(rows(page, 'ledger')).toHaveCount(4);
  expect((await cells(page, 'ledger', two.S2.invoiceNo)).slice(1, 4)).toEqual(['Spent on a sale', two.S2.invoiceNo, second.code]);
  // an entry made in the other shop names that shop; its document is that shop's, so it is a number, not a link
  expect((await cells(page, 'ledger', one.R1.creditNoteNo)).slice(1, 4)).toEqual(['Given for a return', one.R1.creditNoteNo, first.code]);
  await expect(page.getByRole('link', { name: one.R1.creditNoteNo })).toHaveCount(0);
  await expect(page.getByRole('link', { name: two.R1.creditNoteNo })).toHaveCount(1);
  // "what they bought" lists the sales of the shop one is in
  await expect(rows(page, 'purchases')).toHaveCount(2);
  // a second customer with her phone cannot be made here either
  await page.getByTestId('back').click();
  await page.getByTestId('new-customer-name').fill('Amina again');
  await page.getByTestId('new-customer-phone').fill('01712345678');
  await page.getByTestId('new-customer-add').click();
  await expect(page.getByTestId('new-customer-said')).toContainText('A customer with this phone number already exists.');
  // the store credit report of this shop: owed by the group, moved here
  await page.goto('/reports/credit');
  await expect(page.getByTestId('tile-outstanding').locator('strong')).toHaveText('20.00');
  await expect(page.getByTestId('tile-issued').locator('strong')).toHaveText('40.00');
  await expect(page.getByTestId('tile-used').locator('strong')).toHaveText('30.00');
});

test('the owner\'s view on a phone and in Bangla; with one shop; and not for an employee', async ({ page }) => {
  const { world } = await twoShops();
  await page.setViewportSize({ width: 390, height: 800 });
  await signIn(page, world.email);
  await page.goto('/owner');
  await expect(page.getByTestId('together')).toBeVisible();
  await fits(page);
  await page.getByTestId('language').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'bn');
  await expect(page.getByTestId('together').locator('h2')).toHaveText('একসাথে');
  await fits(page);
  await page.getByTestId('language').click();

  // an employee who signs in to the back office owns nothing: the address leads to the shop picker
  const keeper = await world.employee('Kamal', 'shop_manager', '4444');
  await page.getByTestId('sign-out').click();
  await signIn(page, keeper);
  await expect(page.getByTestId('owner-view')).toHaveCount(0);
  await page.goto('/owner');
  await page.waitForURL(/\/shops$/);
  await expect(page.getByTestId('to-owner')).toHaveCount(0);

  // an owner of one shop: the same page, one column, nothing called "together"
  const alone = await World.owner();
  const shop = await alone.shop('Only Shop');
  await page.getByTestId('sign-out').click();
  await signIn(page, alone.email);
  await page.goto('/owner');
  await expect(page.getByTestId(`shop-${shop.code}`)).toBeVisible();
  await expect(page.getByTestId('together')).toHaveCount(0);
  await expect(page.getByTestId('report-owner-figures').locator('th')).toHaveText(['Figure', `Only Shop (${shop.code})`]);
});

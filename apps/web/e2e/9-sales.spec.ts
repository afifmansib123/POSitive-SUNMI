import { expect, type Page } from '@playwright/test';
import readExcelFile from 'read-excel-file/node';
import { dhakaDay, tradingDay } from './trading';
import { fits, signIn, test, World } from './world';

// Chapter 28: the invoice list, one sale, one return, the invoice on A4 (WS-150 to WS-152), and
// reconciliation against a provider's file (WS-142). The sales are those of the small day of
// trading worked out by hand in e2e/trading.ts.

const rows = (page: Page, table: string) => page.getByTestId(`${table}-row`);
const row = (page: Page, table: string, text: string) => rows(page, table).filter({ hasText: text });
const cells = async (page: Page, table: string, text: string) => (await row(page, table, text).locator('td').allInnerTexts()).map((c) => c.trim());
const statement = (text: string) => ({ name: 'statement.csv', mimeType: 'text/csv', buffer: Buffer.from(text) });
async function shopAfterADay() {
  const world = await World.owner();
  const shop = await world.shop();
  await world.call('PATCH', '/shops/current', { version: 1, address: '12 Lake Road, Dhaka', phone: '01711000000', bin: '0012345678901' });
  return { world, shop, day: await tradingDay(world) };
}

test('the invoice list: by day, by mark, by number; and as a file', async ({ page }) => {
  const { world, day } = await shopAfterADay();
  await signIn(page, world.email);
  await page.getByTestId('menu-sales').click();
  await expect(page.getByTestId('count')).toHaveText('4 sales');
  // the newest first: the offline sale of yesterday is last
  const numbers = (await rows(page, 'sales').locator('td:first-child').allInnerTexts()).map((n) => Number(n.slice(-6)));
  expect(numbers).toEqual([5, 2, 1, 3]);
  expect((await cells(page, 'sales', day.S1.invoiceNo)).slice(2)).toEqual([day.terminalCode, 'Cashier', '', '380.00', '10.43', '']);
  expect((await cells(page, 'sales', day.S3.invoiceNo)).slice(2)).toEqual([day.terminalCode, '', '', '40.00', '5.22', 'made offline; Flagged: employee_unknown']);

  // one day; then only what is flagged, only what was made offline
  await page.getByTestId('from').fill(dhakaDay());
  await page.getByTestId('to').fill(dhakaDay());
  await page.getByTestId('show').click();
  await expect(page.getByTestId('count')).toHaveText('3 sales');
  await page.getByTestId('from').fill(dhakaDay(-1));
  await page.getByTestId('to').fill(dhakaDay(-1));
  await page.getByTestId('show').click();
  await expect(rows(page, 'sales')).toHaveText([new RegExp(day.S3.invoiceNo)]);
  await page.goto('/sales?show=flagged');
  await expect(page.getByTestId('count')).toHaveText('1 sale');
  await page.getByTestId('show-which').selectOption('offline');
  await page.getByTestId('show').click();
  await expect(rows(page, 'sales')).toHaveText([new RegExp(day.S3.invoiceNo)]);
  await page.goto(`/sales?from=${dhakaDay(-9)}&to=${dhakaDay(-8)}`);
  await expect(page.getByTestId('sales-empty')).toHaveText('No sale here.');

  // by its number: straight to the sale; a number nobody has is said
  await page.getByTestId('number').fill(day.S1.invoiceNo);
  await page.getByTestId('find-number').click();
  await expect(page.getByTestId('sale-number')).toHaveText(day.S1.invoiceNo);
  await page.goto('/sales?number=XX-T9-2627-000001');
  await expect(page.getByTestId('no-such-number')).toHaveText('No sale has the number XX-T9-2627-000001.');
  await expect(page.getByTestId('count')).toHaveText('4 sales');

  // the file is the list
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export').click()]);
  expect(download.suggestedFilename()).toBe('invoices.xlsx');
  const [sheet] = await readExcelFile(await download.path());
  expect(sheet!.data).toHaveLength(5);
  expect(sheet!.data[0]).toEqual(['Number', 'When', 'Code', 'Sold by', 'Buyer', 'Total', 'VAT', 'Marks']);
  expect(sheet!.data.find((r) => r[0] === day.S1.invoiceNo)!.slice(2)).toEqual([day.terminalCode, 'Cashier', null, 380, 10.43, null]);
});

test('one sale and its return: the lines as sold, the payments, what came back; reached from the stock ledger and the VAT report', async ({ page }) => {
  const { world, day } = await shopAfterADay();
  await signIn(page, world.email);
  await page.goto('/sales');
  await row(page, 'sales', day.S1.invoiceNo).getByRole('link').click();
  await expect(page.getByTestId('sale-number')).toHaveText(day.S1.invoiceNo);
  await expect(page.getByTestId('sale-terminal')).toHaveText(`${day.terminalCode} · Counter`);
  await expect(page.getByTestId('sale-by')).toHaveText('Cashier (00002)');
  await expect(page.getByTestId('tile-total').locator('strong')).toHaveText('380.00');
  await expect(page.getByTestId('tile-vat')).toContainText('369.57 before VAT');
  await expect(page.getByTestId('tile-refunded').locator('strong')).toHaveText('40.00');
  // two soap at 40.00 with 15% VAT inside, one of which came back; a book, exempt
  expect(await cells(page, 'lines', 'Soap')).toEqual(['Soap', '2', '40.00', '80.00', '0.00', '69.57', '15%', '10.43', '80.00', '1']);
  expect(await cells(page, 'lines', 'Book')).toEqual(['Book', '1', '300.00', '300.00', '0.00', '300.00', 'Exempt', '0.00', '300.00', '0']);
  expect((await page.getByTestId('lines-foot').locator('td').allInnerTexts()).map((c) => c.trim())).toEqual(['', '', '', '380.00', '0.00', '369.57', '', '10.43', '380.00', '']);
  expect(await cells(page, 'payments', 'Cash')).toEqual(['Cash', 'Cash', '380.00', '380.00', '0.00', '0.00', '']);

  // its credit note
  await row(page, 'credit-notes', day.R1.creditNoteNo).getByRole('link').click();
  await expect(page.getByTestId('return-number')).toHaveText(day.R1.creditNoteNo);
  await expect(page.getByTestId('return-by')).toHaveText('Manager');
  await expect(page.getByTestId('return-reason')).toHaveText('Wrong scent');
  expect(await cells(page, 'lines', 'Soap')).toEqual(['Soap', '1', 'back on the shelf', '5.21', '40.00']);
  expect(await cells(page, 'payments', 'Cash')).toEqual(['Cash', 'Cash', '40.00', '0.00', '', 'paid back']);
  await page.getByTestId('return-sale').click();
  await expect(page.getByTestId('sale-number')).toHaveText(day.S1.invoiceNo);

  // the card sale carries what the cashier keyed from the slip; the discounted one its discount
  await page.goto('/sales');
  await rows(page, 'sales').nth(1).getByRole('link').click();
  await expect(page.getByTestId('sale-number')).toHaveText(day.S2.invoiceNo); // arrived: only then read its tables
  expect(await cells(page, 'payments', 'Card')).toEqual(['Card', "Card, keyed on the bank's terminal", '200.00', '', '', '0.00', 'OK1234 · ···· 4242']);
  await page.goto(`/sales/${day.S4.id}`);
  expect((await cells(page, 'lines', 'Soap')).slice(1, 5)).toEqual(['1', '40.00', '40.00', '4.00']);
  // the offline sale by an employee nobody knows is read like any other, and says what it is
  await page.goto(`/sales/${day.S3.id}`);
  await expect(page.getByTestId('sale-by')).toHaveText('an employee the backend does not know');
  await expect(page.getByTestId('sale-offline')).toBeVisible();
  await expect(page.getByTestId('sale-flags')).toHaveText('Flagged: employee_unknown');

  // the list of returns
  await page.goto('/sales');
  await page.getByTestId('tab-returns').click();
  await expect(page.getByTestId('count')).toHaveText('1 return');
  expect((await cells(page, 'returns', day.R1.creditNoteNo)).slice(2)).toEqual([day.terminalCode, day.S1.invoiceNo, '40.00', '5.21', 'Wrong scent']);

  // from a line of the stock ledger to the sale or the return that made it
  await page.goto(`/stock/${day.book}`);
  await page.getByTestId('movement').filter({ hasText: 'Sale' }).getByTestId('movement-document').click();
  await expect(page.getByTestId('sale-number')).toHaveText(day.S1.invoiceNo);
  await page.goto(`/stock/${day.soap}`);
  await page.getByTestId('movement').filter({ hasText: 'Return' }).getByTestId('movement-document').click();
  await expect(page.getByTestId('return-number')).toHaveText(day.R1.creditNoteNo);
  // from a number in the VAT report to its sale; a voided number is no sale and no link
  await page.goto(`/reports/vat?from=${dhakaDay(-2)}&to=${dhakaDay(1)}`);
  await expect(row(page, 'invoices', day.voided).getByRole('link')).toHaveCount(0);
  await row(page, 'invoices', day.S4.invoiceNo).getByRole('link').click();
  await expect(page.getByTestId('sale-number')).toHaveText(day.S4.invoiceNo);

  // an address that names nothing
  for (const path of ['/sales/not-a-sale', `/sales/${crypto.randomUUID()}`, `/sales/returns/${crypto.randomUUID()}`, `/sales/${crypto.randomUUID()}/invoice`]) {
    await page.goto(path);
    await expect(page.getByTestId('not-found'), path).toBeVisible();
  }
});

test('the invoice on A4: the shop, the buyer, each line with its VAT; on paper without the menu', async ({ page }) => {
  const { world, shop, day } = await shopAfterADay();
  await signIn(page, world.email);
  await page.goto(`/sales/${day.S1.id}`);
  await page.getByTestId('to-invoice').click();
  await expect(page.getByTestId('invoice-shop')).toHaveText('Corner Shop');
  await expect(page.getByTestId('invoice')).toContainText('12 Lake Road, Dhaka');
  await expect(page.getByTestId('invoice-bin')).toHaveText('BIN: 0012345678901');
  await expect(page.getByTestId('invoice-number')).toHaveText(day.S1.invoiceNo);
  expect(day.S1.invoiceNo.startsWith(`${shop.code}-`)).toBe(true);
  await expect(page.getByTestId('invoice-buyer')).toContainText('Walk-in customer');
  const lines = await page.getByTestId('invoice-line').evaluateAll((trs) => trs.map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent!.trim())));
  expect(lines).toEqual([
    ['1', 'Soap', '2', '40.00', '69.57', '0.00', '15%', '10.43', '80.00'],
    ['2', 'Book', '1', '300.00', '300.00', '0.00', 'Exempt', '0.00', '300.00'],
  ]);
  expect((await page.getByTestId('invoice-totals').locator('td').allInnerTexts()).map((c) => c.trim())).toEqual(['Total', '369.57', '0.00', '', '10.43', '৳ 380.00']);
  await expect(page.getByTestId('invoice-paid')).toContainText('Cash: 380.00');
  await expect(page.getByTestId('invoice-refunded')).toHaveText('Of this invoice 40.00 has since been refunded by credit note.');
  // on the screen the menu and the button are there; on paper they are not, and the invoice is
  await expect(page.getByTestId('print')).toBeVisible();
  await expect(page.getByTestId('menu-sales')).toBeVisible();
  await page.emulateMedia({ media: 'print' });
  await expect(page.getByTestId('print')).toBeHidden();
  await expect(page.getByTestId('menu-sales')).toBeHidden();
  await expect(page.getByTestId('shop-name')).toBeHidden();
  await expect(page.getByTestId('invoice-number')).toBeVisible();
  await page.emulateMedia({ media: 'screen' });
  await page.getByTestId('back').click();
  await expect(page.getByTestId('sale-number')).toHaveText(day.S1.invoiceNo);
});

test('reconciliation: a statement that matches, one that does not, one that cannot be read; who may', async ({ page }) => {
  const { world, day } = await shopAfterADay();
  await signIn(page, world.email);
  await page.getByTestId('menu-reconcile').click();
  // cash is counted at shift close: it is not offered
  await expect(page.getByTestId('reconcile-method').locator('option')).toHaveText(['Card']);
  await expect(page.getByTestId('reconcile-day')).toHaveValue(dhakaDay());
  await expect(page.getByTestId('past-empty')).toHaveText('Nothing has been compared yet.');
  // a method the cashier keys by hand has no provider to ask
  await expect(page.getByTestId('reconcile-fetch')).toHaveCount(0);

  await page.getByTestId('reconcile-run').click();
  await expect(page.getByTestId('reconcile-said')).toHaveText("Choose the provider's file first.");

  // the bank's statement has the one card payment of the day, 200.00, and its fee of 4.00
  await page.getByTestId('reconcile-file').setInputFiles(statement('reference,amount,fee\nOK1234,200.00,4.00\n'));
  await page.getByTestId('reconcile-run').click();
  await expect(page.getByTestId('all-matched')).toHaveText('Everything matches.');
  await expect(page.getByTestId('result-title')).toHaveText(`Card, ${dhakaDay()}`);
  await expect(page.getByTestId('tile-matched').locator('strong')).toHaveText('1');
  await expect(page.getByTestId('tile-matched')).toContainText('of 1 at the tills and 1 at the provider');
  await expect(page.getByTestId('tile-pos').locator('strong')).toHaveText('200.00');
  await expect(page.getByTestId('tile-provider').locator('strong')).toHaveText('200.00');
  await expect(page.getByTestId('tile-fee')).toContainText('4.00 expected by the contract rate');
  expect(await cells(page, 'past', dhakaDay())).toEqual([dhakaDay(), 'Card', 'a file', '1', '1', '1', '0']);

  // a statement that says 190.00 for it, and has a payment the tills never saw
  await page.getByTestId('reconcile-file').setInputFiles(statement('reference,amount,fee\nOK1234,190.00,4.00\nZZ999,"1,250.00",25.00\n'));
  await page.getByTestId('reconcile-run').click();
  await expect(page.getByTestId('some-differ')).toHaveText('2 differences to look at.');
  expect(await cells(page, 'differences', 'OK1234')).toEqual(['Both have it, for different amounts', 'OK1234', day.S2.invoiceNo, '200.00', '190.00']);
  expect(await cells(page, 'differences', 'ZZ999')).toEqual(['The provider has it, the tills do not', 'ZZ999', '', '', '1,250.00']);
  await expect(page.getByTestId('tile-provider').locator('strong')).toHaveText('1,440.00');
  // the same day compared again replaces what was stored: one line, the newer
  expect(await cells(page, 'past', dhakaDay())).toEqual([dhakaDay(), 'Card', 'a file', '1', '2', '0', '2']);
  // from a difference to its sale
  await row(page, 'differences', 'OK1234').getByRole('link').click();
  await expect(page.getByTestId('sale-number')).toHaveText(day.S2.invoiceNo);

  // back on the page the stored comparison can be opened again
  await page.goto('/reconcile');
  await expect(rows(page, 'past')).toHaveCount(1);
  await page.getByTestId(`open-${dhakaDay()}-Card`).click();
  await expect(page.getByTestId('some-differ')).toBeVisible();
  await expect(rows(page, 'differences')).toHaveCount(2);

  // a file that is no statement: said with the line; nothing stored is touched
  await page.getByTestId('reconcile-file').setInputFiles(statement('a,b\n1,2\n'));
  await page.getByTestId('reconcile-run').click();
  await expect(page.getByTestId('reconcile-said')).toHaveText('The statement file could not be read. Line 1: the first line must name the columns "reference" and "amount"');
  await page.getByTestId('reconcile-file').setInputFiles(statement('reference,amount\nOK1234,"200,00"\n'));
  await page.getByTestId('reconcile-run').click();
  await expect(page.getByTestId('reconcile-said')).toContainText('Line 2: the amount is not a number like 450.00');
  expect(await cells(page, 'past', dhakaDay())).toEqual([dhakaDay(), 'Card', 'a file', '1', '2', '0', '2']);

  // someone who may not reconcile
  const keeper = await world.employee('Kamal', 'stock_keeper', '4444');
  await page.getByTestId('sign-out').click();
  await page.waitForURL(/\/sign-in/);
  await signIn(page, keeper);
  await expect(page.getByTestId('menu-reconcile')).toHaveCount(0);
  await page.goto('/reconcile');
  await expect(page.getByTestId('not-allowed')).toBeVisible();
  // sales he may read, as the backend lets anyone of the shop
  await page.getByTestId('menu-sales').click();
  await expect(page.getByTestId('count')).toHaveText('4 sales');
});

test('sales, the invoice and reconciliation in Bangla, and on a phone', async ({ page }) => {
  const { world, day } = await shopAfterADay();
  await page.setViewportSize({ width: 390, height: 800 });
  await signIn(page, world.email);
  await page.getByTestId('language').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'bn');
  await page.goto('/sales');
  await expect(page.getByTestId('menu-sales')).toHaveText('বিক্রয়');
  await expect(page.getByTestId('count')).toHaveText('4টি বিক্রয়');
  await fits(page);
  await page.goto(`/sales/${day.S1.id}`);
  await expect(page.getByTestId('sale-by')).toHaveText('Cashier (00002)');
  await expect(row(page, 'lines', 'Book')).toContainText('অব্যাহতিপ্রাপ্ত');
  await fits(page);
  await page.getByTestId('to-invoice').click();
  await expect(page.getByTestId('invoice')).toContainText('ভ্যাট ইনভয়েস');
  await expect(page.getByTestId('invoice-buyer')).toContainText('সাধারণ ক্রেতা');
  await fits(page);
  await page.goto(`/sales/returns/${day.R1.id}`);
  await expect(row(page, 'lines', 'Soap')).toContainText('তাকে ফিরেছে');
  await fits(page);
  await page.goto('/reconcile');
  await page.getByTestId('reconcile-run').click();
  await expect(page.getByTestId('reconcile-said')).toHaveText('আগে প্রোভাইডারের ফাইলটি বেছে নিন।');
  await fits(page);
});

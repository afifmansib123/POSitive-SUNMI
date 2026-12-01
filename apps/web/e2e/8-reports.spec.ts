import { expect, type Page } from '@playwright/test';
import readExcelFile from 'read-excel-file/node';
import { readFileSync } from 'node:fs';
import { dhakaDay, tradingDay } from './trading';
import { fits, signIn, test, World } from './world';

// Chapter 27: the reports of chapter 9 on the screen (WS-130 to WS-141), and Excel export built
// once (WS-021, WS-048). The figures are those of one small day of trading worked out by hand
// (e2e/trading.ts): 4 sales for 656.00, one refund of 40.00, one void, one sale made offline
// the day before.

const tile = (page: Page, id: string) => page.getByTestId(`tile-${id}`).locator('strong');
const rows = (page: Page, table: string) => page.getByTestId(`${table}-row`);
const row = (page: Page, table: string, text: string) => rows(page, table).filter({ hasText: text });
// The cells of a row, as the page writes them.
const cells = async (page: Page, table: string, text: string) => (await row(page, table, text).locator('td').allInnerTexts()).map((c) => c.trim());
// A file the page hands out, read back: its sheets by name.
async function exported(page: Page, button = 'export') {
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId(button).click()]);
  const path = await download.path();
  return { name: download.suggestedFilename(), path, sheets: button === 'export' ? Object.fromEntries((await readExcelFile(path)).map((s) => [s.sheet, s.data])) : {} };
}
async function shopAfterADay() {
  const world = await World.owner();
  await world.shop();
  const day = await tradingDay(world);
  return { world, day, wide: `from=${dhakaDay(-2)}&to=${dhakaDay(1)}` };
}

test('the overview: the figures of the days asked for, day by day; the days are in the address', async ({ page }) => {
  const { world, wide } = await shopAfterADay();
  await signIn(page, world.email);
  await page.getByTestId('menu-reports').click();
  // with no days asked for it is today: the three sales made today and the refund
  await expect(page.getByTestId('range-said')).toHaveText(`${dhakaDay()}, the shop's day (Dhaka)`);
  await expect(tile(page, 'sales')).toHaveText('3');
  await expect(tile(page, 'net')).toHaveText('576.00');
  // the sale made offline yesterday belongs to yesterday, the day it was sold
  await page.getByTestId('quick-yesterday').click();
  await expect(page).toHaveURL(new RegExp(`from=${dhakaDay(-1)}&to=${dhakaDay(-1)}`));
  await expect(tile(page, 'sales')).toHaveText('1');
  await expect(tile(page, 'net')).toHaveText('40.00');
  await expect(tile(page, 'offline')).toHaveText('1');

  // four days, typed
  await page.getByTestId('from').fill(dhakaDay(-2));
  await page.getByTestId('to').fill(dhakaDay(1));
  await page.getByTestId('show').click();
  await expect(page.getByTestId('range-said')).toHaveText(`${dhakaDay(-2)} to ${dhakaDay(1)}, the shop's days (Dhaka)`);
  await expect(tile(page, 'sales')).toHaveText('4');
  await expect(page.getByTestId('tile-sales')).toContainText('164.00 on average');
  await expect(tile(page, 'net')).toHaveText('616.00');
  await expect(page.getByTestId('tile-net')).toContainText('656.00 sold, 40.00 refunded');
  await expect(tile(page, 'refunds')).toHaveText('1');
  await expect(tile(page, 'vat')).toHaveText('41.23');
  // before VAT 609.56 sold and 34.79 back; the goods cost 470.00, less the soap that came back
  await expect(tile(page, 'profit')).toHaveText('134.77');
  await expect(page.getByTestId('tile-profit')).toContainText('574.77 before VAT, less 440.00 of goods');
  await expect(tile(page, 'discounts')).toHaveText('4.00');
  await expect(rows(page, 'by-day')).toHaveCount(4);
  expect(await cells(page, 'by-day', dhakaDay(-1))).toEqual([dhakaDay(-1), '1', '40.00', '0', '0.00', '40.00', '5.22']);
  expect(await cells(page, 'by-day', dhakaDay())).toEqual([dhakaDay(), '3', '616.00', '1', '40.00', '576.00', '41.22']);
  expect((await page.getByTestId('by-day-foot').locator('td').allInnerTexts()).slice(1)).toEqual(['4', '656.00', '1', '40.00', '616.00', '46.44']);

  // a month, by its shortcut; the other reports keep the days
  await page.getByTestId('quick-thisMonth').click();
  await expect(page.getByTestId('from')).toHaveValue(`${dhakaDay().slice(0, 7)}-01`);
  await page.goto(`/reports?${wide}`);
  await page.getByTestId('tab-payments').click();
  await expect(page).toHaveURL(new RegExp(wide));

  // days that are no range: said, and no report under it
  await page.goto(`/reports?from=${dhakaDay()}&to=${dhakaDay(-3)}`);
  await expect(page.getByTestId('range-refused')).toContainText('These days cannot be shown');
  await expect(page.getByTestId('tile-sales')).toHaveCount(0);
  await page.goto('/reports?from=2026-01-01&to=2027-06-30');
  await expect(page.getByTestId('range-refused')).toBeVisible();
  // and something in the address that is no day at all is not passed on: today
  await page.goto('/reports?from=yesterday');
  await expect(page.getByTestId('range-said')).toContainText(dhakaDay());
});

test('what sold, and how it was paid', async ({ page }) => {
  const { world, wide } = await shopAfterADay();
  await signIn(page, world.email);
  await page.goto(`/reports/items?${wide}`);
  // 9 soap sold (one of them 10% off), one came back; one book
  expect(await cells(page, 'items', 'Soap')).toEqual(['Soap', '9', '360.00', '4.00', '356.00', '1', '40.00', '316.00', '240.00', '34.77']);
  expect(await cells(page, 'items', 'Book')).toEqual(['Book', '1', '300.00', '0.00', '300.00', '0', '0.00', '300.00', '200.00', '100.00']);
  // the best seller first
  await expect(rows(page, 'items')).toHaveText([/Soap/, /Book/]);
  expect((await page.getByTestId('items-foot').locator('td').allInnerTexts()).map((c) => c.trim())).toEqual(['', '', '660.00', '4.00', '656.00', '', '40.00', '616.00', '440.00', '134.77']);
  await page.getByTestId('by-category').click();
  await expect(page).toHaveURL(/by=category/);
  await expect(rows(page, 'items')).toHaveText([/Toiletries/, /Books/]);
  // the days are kept when they are changed with the form
  await page.getByTestId('from').fill(dhakaDay(-1));
  await page.getByTestId('to').fill(dhakaDay(-1));
  await page.getByTestId('show').click();
  await expect(page).toHaveURL(/by=category/);
  await expect(rows(page, 'items')).toHaveText([/Toiletries/]);
  expect((await cells(page, 'items', 'Toiletries')).slice(0, 5)).toEqual(['Toiletries', '1', '40.00', '0.00', '40.00']);
  await page.goto(`/reports/items?from=${dhakaDay(-9)}&to=${dhakaDay(-8)}`);
  await expect(page.getByTestId('items-empty')).toHaveText('Nothing in these days.');

  await page.goto(`/reports/payments?${wide}`);
  // cash: 380 + 40 + 36, and the 40 that went back; the card: 200 at a fee of 2%
  expect(await cells(page, 'payments', 'Cash')).toEqual(['Cash', 'Cash', '3', '456.00', '0.00', '456.00', '1', '40.00', '0.00', '416.00']);
  expect(await cells(page, 'payments', 'Card')).toEqual(['Card', "Card, keyed on the bank's terminal", '1', '200.00', '4.00', '196.00', '0', '0.00', '0.00', '196.00']);
  expect((await page.getByTestId('payments-foot').locator('td').allInnerTexts()).slice(2)).toEqual(['4', '656.00', '4.00', '652.00', '1', '40.00', '0.00', '612.00']);
});

test('the VAT report: by rate, every invoice, void and credit note in the order of its number; the file for the return', async ({ page }) => {
  const { world, day, wide } = await shopAfterADay();
  await signIn(page, world.email);
  await page.goto(`/reports/vat?${wide}`);
  // 15%: 9 soap for 356.00 hold 46.44 of VAT, the soap that came back 5.22... of its 40.00: 5.21 (chapter 7's split)
  expect(await cells(page, 'by-rate', '15%')).toEqual(['15%', '309.56', '46.44', '34.79', '5.21', '274.77', '0.00', '41.23']);
  expect(await cells(page, 'by-rate', 'Exempt')).toEqual(['Exempt', '300.00', '0.00', '0.00', '0.00', '300.00', '0.00', '0.00']);
  expect((await page.getByTestId('by-rate-foot').locator('td').allInnerTexts()).map((c) => c.trim())).toEqual(['', '', '46.44', '', '5.21', '574.77', '0.00', '41.23']);
  // five numbers were issued: four invoices and one that was voided, in order, the void said
  await expect(rows(page, 'invoices')).toHaveCount(5);
  const numbers = (await rows(page, 'invoices').locator('td:first-child').allInnerTexts()).map((n) => Number(n.slice(-6)));
  expect(numbers).toEqual([1, 2, 3, 4, 5]);
  await expect(row(page, 'invoices', day.voided)).toContainText('Void: Card declined');
  expect((await cells(page, 'invoices', day.S1.invoiceNo)).slice(4, 8)).toEqual(['369.57', '0.00', '10.43', '380.00']);
  await expect(rows(page, 'credit-notes')).toHaveCount(1);
  expect((await cells(page, 'credit-notes', day.R1.creditNoteNo)).slice(2)).toEqual([day.S1.invoiceNo, '34.79', '0.00', '5.21', '40.00', 'Wrong scent']);

  // the file for the return is the backend's: one line per document
  const csv = await exported(page, 'vat-csv');
  expect(csv.name).toBe(`vat-${dhakaDay(-2)}-to-${dhakaDay(1)}.csv`);
  const lines = readFileSync(csv.path, 'utf8').trim().split('\n');
  expect(lines[0]).toBe('type,number,against_invoice,date_time,buyer_name,buyer_bin,value,supplementary_duty,vat,total,note');
  expect(lines).toHaveLength(7);
  expect(lines.find((l) => l.startsWith('credit_note'))).toContain(`${day.S1.invoiceNo}`);
});

test('what needs a look, the daily close, and stock', async ({ page }) => {
  const { world, day, wide } = await shopAfterADay();
  await signIn(page, world.email);
  await page.goto(`/reports/attention?${wide}`);
  await expect(tile(page, 'offline')).toHaveText('1');
  await expect(page.getByTestId('tile-offline')).toContainText('40.00');
  await expect(tile(page, 'flagged')).toHaveText('1');
  expect(await cells(page, 'flags', 'employee_unknown')).toEqual(['Sale', 'employee_unknown', '1', '1']);
  await expect(page.getByTestId('negative-empty')).toHaveText('Nothing is below zero.');
  await expect(page.getByTestId('sequences-empty')).toHaveText('No number is missing or used twice.');
  // a product sold below zero is named, with the way to its ledger
  await world.call('PUT', `/stock-documents/${crypto.randomUUID()}`, { type: 'out', reason: 'Given away', lines: [{ variantId: day.book, quantity: 12_000 }] });
  await page.reload();
  await expect(tile(page, 'negative')).toHaveText('1');
  expect(await cells(page, 'negative', 'Book')).toEqual(['Book', '-3']);
  await row(page, 'negative', 'Book').getByRole('link').click();
  await expect(page.getByTestId('stock-title')).toHaveText('Book');

  // the day's one shift is still open: the day is not closed
  await page.goto('/reports/close');
  await expect(page.getByTestId('range-said')).toHaveText(`${dhakaDay()}, the shop's day (Dhaka)`);
  await expect(page.getByTestId('shifts-open')).toHaveText('1 shift still open: the day is not closed.');
  await expect(tile(page, 'total')).toHaveText('656.00');
  // the float of 100.00, cash sales of 456.00, a cash refund of 40.00
  await expect(tile(page, 'expected')).toHaveText('516.00');
  const shift = await cells(page, 'shifts', day.terminalCode);
  expect([shift[0], shift[2], shift[3], shift[4], shift[7]]).toEqual([`${day.terminalCode} · Counter`, 'still open', '4', '656.00', '516.00']);
  expect(await cells(page, 'methods', 'Card')).toEqual(['Card', "Card, keyed on the bank's terminal", '1', '200.00', '4.00', '196.00']);
  await page.getByTestId('quick-yesterday').click();
  await expect(page.getByTestId('shifts-empty')).toHaveText('No shift was opened on this day.');

  await page.goto(`/reports/stock?${wide}`);
  // in: 100 soap and 10 books; sold 9 soap and a book; one soap back; 12 books given away
  expect(await cells(page, 'movements', 'Stock in')).toEqual(['Stock in', '2', '110', '5,000.00']);
  expect(await cells(page, 'movements', 'Sale')).toEqual(['Sale', '5', '-10', '-470.00']);
  expect(await cells(page, 'movements', 'Return')).toEqual(['Return', '1', '1', '30.00']);
  expect(await cells(page, 'movements', 'Stock out')).toEqual(['Stock out', '1', '-12', '-2,400.00']);
  // 92 soap at 30.00; the books are below zero and are worth nothing, not less than nothing
  await expect(tile(page, 'value')).toHaveText('2,760.00');
  await expect(tile(page, 'negative')).toHaveText('1');
});

test('Excel: a report as a file says what the screen said; the product list, the stock list and a movement log whole', async ({ page }) => {
  const { world, day, wide } = await shopAfterADay();
  await world.rows(Array.from({ length: 230 }, (_, i) => ({ name: `Bulk item ${String(i).padStart(3, '0')}`, category: 'Bulk', price: '12.50', barcodes: String(8942000000000 + i) })));
  await signIn(page, world.email);

  await page.goto(`/reports?${wide}`);
  const overview = await exported(page);
  expect(overview.name).toBe(`overview-${dhakaDay(-2)}-to-${dhakaDay(1)}.xlsx`);
  expect(Object.keys(overview.sheets)).toEqual(['Overview', 'Day by day', 'By hour of the day']);
  // amounts are numbers in the file, so that a spreadsheet can add them up
  expect(overview.sheets['Overview']).toContainEqual(['Net sales', 616]);
  expect(overview.sheets['Overview']).toContainEqual(['Profit', 134.77]);
  expect(overview.sheets['Day by day']![0]).toEqual(['Day', 'Sales', 'Total', 'Refunds', 'Refunded', 'Net sales', 'VAT']);
  expect(overview.sheets['Day by day']).toContainEqual([dhakaDay(), 3, 616, 1, 40, 576, 41.22]);
  expect(overview.sheets['Day by day']!.at(-1)).toEqual([null, 4, 656, 1, 40, 616, 46.44]);

  await page.goto(`/reports/vat?${wide}`);
  const vat = await exported(page);
  expect(Object.keys(vat.sheets)).toEqual(['By rate', 'Invoices', 'Credit notes']);
  expect(vat.sheets['Invoices']).toHaveLength(6);
  expect(vat.sheets['Credit notes']![1]!.slice(2, 7)).toEqual([day.S1.invoiceNo, 34.79, 0, 5.21, 40]);

  // the product list: every product that matches, not the 50 on the screen; a row a variant
  await page.goto('/products?search=Bulk');
  await expect(page.getByTestId('product-row')).toHaveCount(50);
  const products = await exported(page);
  expect(products.name).toBe('products.xlsx');
  expect(products.sheets['Products']).toHaveLength(231);
  expect(products.sheets['Products']![0]).toEqual(['Product', 'Name in Bangla', 'Category', 'Variant', 'Price', 'Cost', 'Barcode', 'In stock', 'Unit', 'Status']);
  expect(products.sheets['Products']).toContainEqual(['Bulk item 229', null, 'Bulk', null, 12.5, null, '8942000000229', 0, 'pc', 'On sale']);
  await page.goto('/products?search=Soap');
  expect((await exported(page)).sheets['Products']![1]).toEqual(['Soap', null, 'Toiletries', null, 40, null, null, 92, 'pc', 'On sale']);

  // the stock list, and one variant's movements
  await page.goto('/stock');
  const stock = await exported(page);
  expect(stock.sheets['Stock']).toHaveLength(233);
  expect(stock.sheets['Stock']).toContainEqual(['Soap', null, null, 'pc', 92, 30, 2760]);
  await page.goto(`/stock/${day.soap}`);
  const log = await exported(page);
  expect(log.name).toBe('movements.xlsx');
  expect(log.sheets['Soap']![0]).toEqual(['When', 'What', 'Change', 'Level after', 'Cost of one', 'Note']);
  expect(log.sheets['Soap']).toHaveLength(7); // in, four sales, one return
  expect(log.sheets['Soap']!.map((r) => r[1]).slice(1).sort()).toEqual(['Return', 'Sale', 'Sale', 'Sale', 'Sale', 'Stock in']);
});

test('who may see reports; in Bangla and on a phone', async ({ page }) => {
  const { world, wide } = await shopAfterADay();
  const keeper = await world.employee('Kamal', 'stock_keeper', '4444');
  await signIn(page, keeper);
  await expect(page.getByTestId('menu-reports')).toHaveCount(0);
  for (const path of ['/reports', '/reports/items', '/reports/payments', '/reports/vat', '/reports/attention', '/reports/close', '/reports/stock']) {
    await page.goto(path);
    await expect(page.getByTestId('not-allowed'), path).toBeVisible();
  }
  expect((await (await page.request.get('/api/v1/reports/overview')).json()).error).toBe('NO_PERMISSION');
  // the lists he may read he may also take as a file
  await page.goto('/stock');
  await expect(page.getByTestId('export')).toBeVisible();

  await page.getByTestId('sign-out').click();
  await page.waitForURL(/\/sign-in/); // signing out leads there by itself: going there at the same moment cuts one of the two off
  await page.setViewportSize({ width: 390, height: 800 });
  await signIn(page, world.email);
  await page.getByTestId('language').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'bn');
  await page.goto(`/reports?${wide}`);
  await expect(page.getByTestId('menu-reports')).toHaveText('রিপোর্ট');
  await expect(page.getByTestId('tile-net')).toContainText('নিট বিক্রয়');
  await expect(tile(page, 'net')).toHaveText('616.00');
  await fits(page);
  for (const [tab, text] of [['items', 'আইটেম অনুযায়ী'], ['payments', 'আসার কথা'], ['vat', 'হার অনুযায়ী'], ['attention', 'নজর দরকার'], ['close', 'দৈনিক সমাপনী'], ['stock', 'যা নড়েছে']] as const) {
    await page.getByTestId(`tab-${tab}`).click();
    await expect(page.locator('main'), tab).toContainText(text);
    await fits(page);
  }
});

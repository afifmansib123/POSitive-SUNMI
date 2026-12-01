import { expect, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import writeExcelFile from 'write-excel-file/node';
import { World, signIn, test } from './world';

// The opening data import (WS-021, WS-030, AC-23) through the page a manager uses: a file from
// the disk, the columns matched, the check, the import, and the same file a second time.

const FILES = path.join(import.meta.dirname, '.files');
mkdirSync(FILES, { recursive: true });
const csv = (name: string, lines: string[]) => { const file = path.join(FILES, name); writeFileSync(file, lines.join('\r\n') + '\r\n'); return file; };
const xlsx = async (name: string, table: (string | number | null)[][]) => { const file = path.join(FILES, name); await writeExcelFile(table).toFile(file); return file; };
const counts = async (page: Page, what: 'will' | 'did') => Promise.all(['create', 'update', 'leave', 'fail'].map((k) => page.getByTestId(`${what}-${k}`).innerText()));
async function open(page: Page) {
  const world = await World.owner();
  await world.shop();
  await signIn(page, world.email);
  await page.getByTestId('menu-import').click();
  return world;
}

test('a list with good and bad rows: checked, the bad ones named, the good ones imported, and again with nothing to do', async ({ page }) => {
  const world = await open(page);
  const file = csv('shop-list.csv', [
    'Name,Bangla name,Category,Unit,Sold by,Variant,Price,Cost,Barcode,Pack barcode,Pack quantity,Pack price,Brand,Short code,Status',
    'Miniket Rice 5 kg,মিনিকেট চাল ৫ কেজি,Rice,pc,piece,,450.00,410,8941100000017,18941100000014,4,"1,750.00",Chashi,,on sale',
    'Lentil 1 kg,,Pulses,,,,10.37,,8941100000024 8941100000031,,,,,,',
    'T-shirt,,Clothes,,,Small,350,,8941100000048,,,,,,',
    'T-shirt,,Clothes,,,Large,380,,8941100000055,,,,,,off sale',
    'Onion (loose),,Vegetables,kg,weight,,85.50,,00123,,,,,ONION,',
    ',,Rice,,,,5,,,,,,,,',
    'Sugar 1 kg,,Grocery,sack,,,abc,,8.94011E+12,,,,,,',
    'Lentil 1 kg,,Pulses,,,,11,,,,,,,,',
  ]);

  // ----- 1. the file -----
  await page.getByTestId('file').setInputFiles(file);
  await expect(page.getByTestId('file-read')).toHaveText('shop-list.csv: 8 rows, 15 columns');
  // ----- 2. the columns were recognised by their titles -----
  for (const [field, title] of [['name', 'Name'], ['nameBn', 'Bangla name'], ['price', 'Price'], ['barcodes', 'Barcode'], ['packQuantity', 'Pack quantity'], ['shortCode', 'Short code']] as const) {
    await expect(page.getByTestId(`match-${field}`).locator('option:checked')).toHaveText(title);
  }
  await expect(page.getByTestId('match-supplierItemCode').locator('option:checked')).toHaveText('(not in the file)');
  await expect(page.getByTestId('preview').locator('tbody tr')).toHaveCount(5);
  await expect(page.getByTestId('preview').locator('tbody tr').first()).toContainText('মিনিকেট চাল ৫ কেজি');

  // ----- 3. the check: nothing is kept -----
  await page.getByTestId('check').click();
  expect(await counts(page, 'will')).toEqual(['add 5 rows as new', 'change 0 that are there', 'find 0 already as the file says', 'leave out 3 rows']);
  await expect(page.getByTestId('new-categories')).toHaveText('New categories: Rice, Pulses, Clothes, Vegetables');
  expect(await world.total()).toBe(0);
  expect(await world.categories()).toHaveLength(0);
  const faults = await page.getByTestId('fault').evaluateAll((rows) => rows.map((r) => [...r.querySelectorAll('td')].map((td) => td.textContent)));
  expect(faults).toEqual([
    ['7', '', 'Name', 'The product has no name.'],
    ['8', 'Sugar 1 kg', 'Price', 'Not an amount like 450.00. (abc)'],
    ['8', 'Sugar 1 kg', 'Unit (name or symbol)', 'The shop has no unit with this name or symbol. (sack)'],
    ['8', 'Sugar 1 kg', 'Barcode (several: with a space)', 'A barcode is 5 to 14 digits. (8.94011E+12)'],
    ['9', 'Lentil 1 kg', 'Name', 'The same product as an earlier row of this file. (row 3)'],
  ]);
  // the rows left out, as a file to correct: the manager's own columns, the row and the reason
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('faults-download').click()]);
  const left = readFileSync(await download.path(), 'utf8').replace(/^﻿/, '').trim().split('\r\n');
  expect(left).toHaveLength(4);
  expect(left[0]).toBe('Name,Bangla name,Category,Unit,Sold by,Variant,Price,Cost,Barcode,Pack barcode,Pack quantity,Pack price,Brand,Short code,Status,Row,Reason');
  expect(left[2]).toContain('Sugar 1 kg,,Grocery,sack,,,abc,,8.94011E+12');
  expect(left[2]).toContain('Price: Not an amount like 450.00. (abc) | Unit (name or symbol): The shop has no unit');

  // ----- 4. the import: the five rows that passed -----
  await expect(page.getByTestId('import')).toHaveText('Import 5 rows');
  await page.getByTestId('import').click();
  await expect(page.getByTestId('imported')).toBeVisible();
  expect(await counts(page, 'did')).toEqual(['5 rows added as new', '0 changed', '0 were already as the file says', '3 rows left out']);
  expect(await world.total()).toBe(4);
  const [rice] = await world.find('Miniket');
  expect(rice).toMatchObject({ nameBn: 'মিনিকেট চাল ৫ কেজি', brand: 'Chashi' });
  expect(rice.variants[0]).toMatchObject({ price: 45000, cost: 41000 });
  expect(rice.variants[0].barcodes.map((b: any) => [b.code, b.quantity, b.packPrice])).toEqual([['8941100000017', 1000, null], ['18941100000014', 4000, 175000]]);
  expect((await world.find('Lentil'))[0].variants[0].price).toBe(1037);
  expect((await world.find('T-shirt'))[0].variants.map((v: any) => [v.name, v.status])).toEqual([['Small', 'on_sale'], ['Large', 'off_sale']]);
  expect((await world.find('ONION'))[0].priceMethod).toBe('weight');
  // and they are in the list
  await page.getByTestId('see-products').click();
  await expect(page.getByTestId('count')).toHaveText('4 products');

  // ----- the same file a second time (AC-23) -----
  await page.getByTestId('menu-import').click();
  await page.getByTestId('file').setInputFiles(file);
  await page.getByTestId('check').click();
  expect(await counts(page, 'will')).toEqual(['add 0 rows as new', 'change 0 that are there', 'find 5 already as the file says', 'leave out 3 rows']);
  await expect(page.getByTestId('new-categories')).toHaveCount(0);
  await page.getByTestId('import').click();
  await expect(page.getByTestId('imported')).toBeVisible();
  expect(await counts(page, 'did')).toEqual(['0 rows added as new', '0 changed', '5 were already as the file says', '3 rows left out']);
  expect(await world.total()).toBe(4);
  expect(await world.categories()).toHaveLength(4);

  // ----- the corrected file -----
  await page.getByTestId('another-file').click();
  await expect(page.getByTestId('file-read')).toHaveCount(0);
  await page.getByTestId('file').setInputFiles(csv('corrected.csv', ['Name,Category,Price,Barcode', 'Miniket Rice 5 kg,,465,', 'Sugar 1 kg,Grocery,120,8940110000014']));
  await page.getByTestId('check').click();
  expect(await counts(page, 'will')).toEqual(['add 1 row as new', 'change 1 that are there', 'find 0 already as the file says', 'leave out 0 rows']);
  await page.getByTestId('import').click();
  await expect(page.getByTestId('imported')).toBeVisible();
  expect((await world.find('Miniket'))[0].variants[0]).toMatchObject({ price: 46500, cost: 41000 });
  expect(await world.total()).toBe(5);
});

test('an Excel file: numbers are taken as the sheet shows them, to the poisha', async ({ page }) => {
  const world = await open(page);
  // prices and barcodes as NUMBER cells, the way a shop's sheet has them; one price is the result of a formula
  const file = await xlsx('shop-list.xlsx', [
    ['Product name', 'Group', 'MRP', 'Purchase price', 'EAN', 'Carton barcode', 'Carton qty'],
    ['Lentil 1 kg', 'Pulses', 10.37, 9.05, 8941100000024, null, null],
    ['Miniket Rice 5 kg', 'Rice', 450, 410, 8941100000017, 18941100000014, 4],
    ['Oil 1 l', 'Oil', 0.1 + 0.2, null, 8941100000093, null, null],
    ['Salt 1 kg', 'Grocery', '38.00', null, '08941100000109', null, null],
  ]);
  await page.getByTestId('file').setInputFiles(file);
  await expect(page.getByTestId('file-read')).toHaveText('shop-list.xlsx: 4 rows, 7 columns');
  await expect(page.getByTestId('match-name').locator('option:checked')).toHaveText('Product name');
  await expect(page.getByTestId('match-packQuantity').locator('option:checked')).toHaveText('Carton qty');
  await page.getByTestId('check').click();
  expect(await counts(page, 'will')).toEqual(['add 4 rows as new', 'change 0 that are there', 'find 0 already as the file says', 'leave out 0 rows']);
  await page.getByTestId('import').click();
  await expect(page.getByTestId('imported')).toBeVisible();
  expect((await world.find('Lentil'))[0].variants[0]).toMatchObject({ price: 1037, cost: 905 });
  expect((await world.find('Oil'))[0].variants[0].price).toBe(30); // 0.30000000000000004 in the file
  const [rice] = await world.find('Miniket');
  expect(rice.variants[0].barcodes.map((b: any) => [b.code, b.quantity])).toEqual([['8941100000017', 1000], ['18941100000014', 4000]]);
  expect((await world.find('Salt'))[0].variants[0].barcodes[0].code).toBe('08941100000109'); // a text cell keeps its leading zero
});

test('columns the page does not recognise are matched by hand; a file that is no list is refused', async ({ page }) => {
  const world = await open(page);
  // not a spreadsheet at all, though it is named like one
  writeFileSync(path.join(FILES, 'broken.xlsx'), 'this is not a spreadsheet');
  await page.getByTestId('file').setInputFiles(path.join(FILES, 'broken.xlsx'));
  await expect(page.getByTestId('import-problem')).toHaveText('This file could not be read. Save it as .xlsx or .csv and try again.');
  await page.getByTestId('file').setInputFiles(csv('titles-only.csv', ['Name,Price']));
  await expect(page.getByTestId('import-problem')).toHaveText('The file has no rows under its titles.');
  await page.getByTestId('file').setInputFiles(csv('empty.csv', ['']));
  await expect(page.getByTestId('import-problem')).toHaveText('This file could not be read. Save it as .xlsx or .csv and try again.');

  // titles in another language of the trade; semicolons, as some spreadsheets save
  await page.getByTestId('file').setInputFiles(csv('own-titles.csv', ['Artikel;Warengruppe;VK', 'Reis 5 kg;Reis;450,00', 'Tee;Getraenke;120']));
  await expect(page.getByTestId('import-problem')).toHaveCount(0);
  await expect(page.getByTestId('match-name').locator('option:checked')).toHaveText('(not in the file)');
  await page.getByTestId('check').click();
  await expect(page.getByTestId('import-problem')).toHaveText("Say which column holds the product's name.");
  await page.getByTestId('match-name').selectOption({ label: 'Artikel' });
  await page.getByTestId('match-category').selectOption({ label: 'Artikel' });
  await page.getByTestId('check').click();
  await expect(page.getByTestId('import-problem')).toHaveText('One column is matched to two things.');
  await page.getByTestId('match-category').selectOption({ label: 'Warengruppe' });
  await page.getByTestId('match-price').selectOption({ label: 'VK' });
  await expect(page.getByTestId('preview').locator('tbody tr').first()).toContainText('Reis 5 kg');
  await page.getByTestId('check').click();
  // "450,00" is not how an amount is written here: the row is left out and says so; the other is good
  expect(await counts(page, 'will')).toEqual(['add 1 row as new', 'change 0 that are there', 'find 0 already as the file says', 'leave out 1 row']);
  await expect(page.getByTestId('fault')).toContainText('Not an amount like 450.00. (450,00)');
  // changing a match after the check takes the check away: it was about other columns
  await page.getByTestId('match-price').selectOption({ label: '(not in the file)' });
  await expect(page.getByTestId('checked')).toHaveCount(0);
  await page.getByTestId('check').click();
  expect(await counts(page, 'will')).toEqual(['add 0 rows as new', 'change 0 that are there', 'find 0 already as the file says', 'leave out 2 rows']);
  await expect(page.getByTestId('nothing-to-import')).toHaveText('No row can be imported.');
  await expect(page.getByTestId('import')).toHaveCount(0);
  expect(await world.total()).toBe(0);
});

test('Bangla titles are recognised, and the page speaks Bangla', async ({ page }) => {
  const world = await open(page);
  await page.getByTestId('language').click();
  await page.getByTestId('file').setInputFiles(csv('bangla.csv', ['পণ্যের নাম,ক্যাটাগরি,দাম,বারকোড', 'মিনিকেট চাল,চাল,৪৫০,8941100000017', 'ডাল,ডাল,120,8941100000024']));
  await expect(page.getByTestId('match-name').locator('option:checked')).toHaveText('পণ্যের নাম');
  await expect(page.getByTestId('match-price').locator('option:checked')).toHaveText('দাম');
  await page.getByTestId('check').click();
  // an amount in Bangla digits is not read: said in Bangla, with the cell
  expect(await counts(page, 'will')).toEqual(['1টি সারি নতুন হিসেবে যোগ হবে', 'বিদ্যমান 0টি পরিবর্তিত হবে', '0টি ফাইলের মতোই আছে', '1টি সারি বাদ যাবে']);
  await expect(page.getByTestId('fault')).toContainText('৪৫০.০০ এর মতো টাকার অঙ্ক নয়। (৪৫০)');
  await page.getByTestId('import').click();
  await expect(page.getByTestId('imported')).toHaveText('আমদানি হয়েছে।');
  expect((await world.find('ডাল'))[0].variants[0].price).toBe(12000);
});

test('the list to fill in can be downloaded, and comes back in as it went out', async ({ page }) => {
  const world = await open(page);
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('template').click()]);
  expect(download.suggestedFilename()).toBe('product-list.csv');
  const file = path.join(FILES, 'product-list.csv');
  await download.saveAs(file);
  await page.getByTestId('file').setInputFiles(file);
  await expect(page.getByTestId('file-read')).toHaveText('product-list.csv: 4 rows, 19 columns');
  for (const select of await page.locator('select[data-testid^="match-"]').all()) await expect(select.locator('option:checked')).not.toHaveText('(not in the file)');
  await page.getByTestId('check').click();
  expect(await counts(page, 'will')).toEqual(['add 4 rows as new', 'change 0 that are there', 'find 0 already as the file says', 'leave out 0 rows']);
  // since chapter 24 the list to fill in also says what is on the shelf: 40 x 410 + 7 x 220 + 3 x 240 + 12.5 x 70
  await expect(page.getByTestId('will-stock')).toHaveText('bring in opening stock for 4 rows, worth ৳ 19,535.00 at cost');
  await page.getByTestId('import').click();
  await expect(page.getByTestId('imported')).toBeVisible();
  expect(await world.total()).toBe(3);
  expect(await world.call('GET', '/stock?pageSize=1')).toMatchObject({ total: 4, value: 1_953_500 });
});

test('an import that is cut off is taken up again, and no row is made twice', async ({ page }) => {
  const world = await open(page);
  const lines = Array.from({ length: 1700 }, (_, i) => `Item ${i + 1},Bulk,${10 + (i % 90)}.50,${7000000000000 + i}`);
  await page.getByTestId('file').setInputFiles(csv('long.csv', ['Name,Category,Price,Barcode', ...lines]));
  await page.getByTestId('check').click();
  await expect(page.getByTestId('import')).toHaveText('Import 1700 rows');

  // The connection fails twice, once in each way a connection can: the second part never
  // arrives; the third arrives and is done, but its answer is lost on the way back.
  let sent = 0;
  const keys: string[] = [];
  await page.route('**/api/v1/products/import', async (route) => {
    sent++;
    keys.push(route.request().headers()['idempotency-key']!);
    if (sent === 2) return route.abort();
    if (sent === 4) { await route.fetch(); return route.abort(); }
    return route.continue();
  });
  await page.getByTestId('import').click();
  await expect(page.getByTestId('import-stopped')).toContainText('The import stopped after 500 of 1700 rows.');
  expect(await world.total()).toBe(500);
  await page.getByTestId('go-on').click();
  await expect(page.getByTestId('import-stopped')).toContainText('The import stopped after 1000 of 1700 rows.');
  expect(await world.total()).toBe(1500); // the third part was done; only its answer was lost
  await page.getByTestId('go-on').click();
  await expect(page.getByTestId('imported')).toBeVisible();
  // every row counted once as new: the part sent again was answered with what it did the first time
  expect(await counts(page, 'did')).toEqual(['1700 rows added as new', '0 changed', '0 were already as the file says', '0 rows left out']);
  expect(await world.total()).toBe(1700);
  expect(sent).toBe(6);
  expect(keys[1]).toBe(keys[2]); // the part that never arrived, and its second sending
  expect(keys[3]).toBe(keys[4]); // the part whose answer was lost, and its second sending
  expect(new Set(keys).size).toBe(4);
});

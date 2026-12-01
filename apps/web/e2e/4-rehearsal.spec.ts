import { expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import writeExcelFile from 'write-excel-file/node';
import { signIn, test, World } from './world';

// The rehearsal REL-11 asks for, at the size of the pilot shop: 20,000 products in one Excel
// file, through the page, in a browser. It prints how long each step took; the chapter document
// quotes those lines.
test('20,000 products from one Excel file: checked, imported, and imported again', async ({ page }) => {
  test.setTimeout(15 * 60_000);
  const world = await World.owner();
  await world.shop('Rehearsal Shop');

  // The shape of the catalogue the terminal was measured with in chapter 11: every third product
  // in two sizes, every second with a carton barcode. 20,000 products are 26,667 rows.
  const WORDS = ['Rice', 'Lentil', 'Oil', 'Soap', 'Tea', 'Biscuit', 'Milk', 'Salt', 'Sugar', 'Noodles', 'Juice', 'Shampoo'];
  const WORDS_BN = ['চাল', 'ডাল', 'তেল', 'সাবান', 'চা', 'বিস্কুট', 'দুধ', 'লবণ', 'চিনি', 'নুডলস', 'জুস', 'শ্যাম্পু'];
  const table: (string | number | null)[][] = [['Name', 'Bangla name', 'Category', 'Variant', 'Price', 'Cost', 'Barcode', 'Pack barcode', 'Pack quantity', 'Brand', 'Stock']];
  let worth = 0; // of the opening stock, in poisha: every row has some on the shelf (chapter 24)
  let code = 8940000000000;
  for (let i = 0; i < 20_000; i++) {
    const w = i % WORDS.length;
    for (const [s, size] of (i % 3 === 0 ? ['Small', 'Large'] : ['']).entries()) {
      const carton = s === 0 && i % 2 === 0;
      const cost = 800 + ((i * 31) % 40000), onShelf = 1 + (i % 60);
      worth += cost * onShelf;
      table.push([`${WORDS[w]} ${i + 1}`, `${WORDS_BN[w]} ${i + 1}`, WORDS[w]!, size || null, (1000 + ((i * 37) % 50000) + s * 500) / 100, cost / 100, ++code, carton ? ++code + 10_000_000_000_000 : null, carton ? 12 : null, `Brand ${i % 40}`, onShelf]);
    }
  }
  const rows = table.length - 1;
  const dir = path.join(import.meta.dirname, '.files');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'rehearsal-20000.xlsx');
  await writeExcelFile(table).toFile(file);

  await signIn(page, world.email);
  await page.goto('/import');
  const timed = async (what: string, step: () => Promise<void>) => { const from = Date.now(); await step(); console.log(`REHEARSAL ${what}: ${((Date.now() - from) / 1000).toFixed(1)} s`); };
  const run = async (expected: string[]) => {
    await timed('file read in the browser', async () => {
      await page.getByTestId('file').setInputFiles(file);
      await expect(page.getByTestId('file-read')).toHaveText(`rehearsal-20000.xlsx: ${rows} rows, 11 columns`, { timeout: 120_000 });
    });
    await timed('checked', async () => {
      await page.getByTestId('check').click();
      await expect(page.getByTestId('checked')).toBeVisible({ timeout: 300_000 });
    });
    await expect(page.getByTestId('will-fail')).toHaveText('leave out 0 rows');
    await timed('imported', async () => {
      await page.getByTestId('import').click();
      await expect(page.getByTestId('imported')).toBeVisible({ timeout: 600_000 });
    });
    expect(await Promise.all(['create', 'update', 'leave', 'fail'].map((k) => page.getByTestId(`did-${k}`).innerText()))).toEqual(expected);
  };

  console.log(`REHEARSAL rows: ${rows}`);
  await run([`${rows} rows added as new`, '0 changed', '0 were already as the file says', '0 rows left out']);
  const state = async () => ({
    products: await world.total(),
    stock: await (async () => { const s = await world.call('GET', '/stock?pageSize=1'); return { total: s.total as number, value: s.value as number }; })(),
    feed: await (async () => { let n = { variants: 0, barcodes: 0 }, cursor = ''; for (;;) { const p = await world.call('GET', `/catalogue/changes?limit=5000${cursor ? `&cursor=${cursor}` : ''}`); n = { variants: n.variants + p.variants.length, barcodes: n.barcodes + p.barcodes.length }; cursor = p.cursor; if (p.done) return n; } })(),
  });
  const first = await state();
  expect(first).toEqual({ products: 20_000, feed: { variants: rows, barcodes: rows + 10_000 }, stock: { total: rows, value: worth } });
  console.log(`REHEARSAL opening stock: ${rows} lines, worth ${(worth / 100).toFixed(2)}`);
  console.log(`REHEARSAL at the backend: ${first.products} products, ${first.feed.variants} variants, ${first.feed.barcodes} barcodes`);
  // a price to the poisha, from a number cell: the second product (the fourth barcode) costs 10.37
  expect((await world.find('8940000000004'))[0]).toMatchObject({ name: 'Lentil 2', variants: [expect.objectContaining({ price: 1037 })] });

  await page.getByTestId('another-file').click();
  console.log('REHEARSAL the same file again');
  await run(['0 rows added as new', '0 changed', `${rows} were already as the file says`, '0 rows left out']);
  expect(await state()).toEqual(first);
  await page.goto('/products?search=Shampoo%2012');
  await expect(page.getByTestId('product-link').first()).toHaveText('Shampoo 12');

  // The trial, wiped and brought again (WS-030, AC-23): the same products, barcodes and stock value.
  await page.goto('/import');
  const trial = page.locator('[data-testid="earlier-run"]').filter({ hasText: `${rows} new` });
  await timed('wiped', async () => {
    await trial.getByTestId('wipe-rehearsal-20000.xlsx').click();
    await trial.getByTestId('wipe-rehearsal-20000.xlsx-yes').click();
    await expect(trial.getByTestId('earlier-wiped')).toBeVisible({ timeout: 300_000 });
  });
  expect(await world.total()).toBe(0);
  expect(await world.call('GET', '/stock?pageSize=1')).toMatchObject({ total: 0, value: 0 });
  console.log('REHEARSAL after the wipe, again');
  await run([`${rows} rows added as new`, '0 changed', '0 were already as the file says', '0 rows left out']);
  const third = await state();
  expect({ products: third.products, feedVariantsLive: third.stock }).toEqual({ products: 20_000, feedVariantsLive: first.stock });
});

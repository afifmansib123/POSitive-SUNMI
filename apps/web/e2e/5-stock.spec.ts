import { expect, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { signIn, test, World } from './world';

// Stock in the back office (chapter 24): the list and its ledger, the four documents, and the
// opening stock of an imported list with its wipe (WS-040 to WS-047, the rest of WS-030, AC-23).

const FILES = path.join(import.meta.dirname, '.files');
mkdirSync(FILES, { recursive: true });
const csv = (name: string, lines: string[]) => { const file = path.join(FILES, name); writeFileSync(file, lines.join('\r\n') + '\r\n'); return file; };
const row = (page: Page, name: string) => page.locator(`[data-testid="stock-row"][data-name="${name}"]`);
const line = (page: Page, name: string) => page.locator(`[data-testid="doc-line"][data-name="${name}"]`);
const inLine = (page: Page, name: string, what: string) => line(page, name).getByTestId(new RegExp(`^line-\\d+-${what}$`));
const find = async (page: Page, text: string) => { await page.getByTestId('doc-search').fill(text); await page.getByTestId('doc-search').press('Enter'); };

// A shop whose books begin with: rice 40 pc at 410 (batch LOT-7), onion 12.5 kg at 70, shirts 7 and 3, salt none.
const OPENING: Record<string, string>[] = [
  { name: 'Miniket Rice', category: 'Rice', price: '450', cost: '410', barcodes: '8941100000017', stock: '40', batch: 'LOT-7', expiry: '2027-06-30' },
  { name: 'Onion', category: 'Vegetables', soldBy: 'weight', unit: 'kg', price: '85.50', cost: '70', stock: '12.5' },
  { name: 'T-shirt', category: 'Clothes', variant: 'Small', price: '350', cost: '220', barcodes: '8941100000048', stock: '7' },
  { name: 'T-shirt', category: 'Clothes', variant: 'Large', price: '380', cost: '240', barcodes: '8941100000055', stock: '3' },
  { name: 'Salt', category: 'Grocery', price: '38', barcodes: '8941100000109' },
];
async function shopWithStock() {
  const world = await World.owner();
  await world.shop();
  await world.rows(OPENING);
  return world;
}

test('the stock list: quantities in their units, value at cost, search, low, sold out, below zero', async ({ page }) => {
  const world = await shopWithStock();
  await signIn(page, world.email);
  await page.getByTestId('menu-stock').click();
  await expect(page.getByTestId('stock-row')).toHaveCount(5);
  await expect(page.getByTestId('worth')).toHaveText('5 items, worth ৳ 19,535.00 at cost');
  await expect(row(page, 'Onion').getByTestId('quantity')).toHaveText('12.5 kg');
  await expect(row(page, 'Onion').getByTestId('avg-cost')).toHaveText('70.00');
  await expect(row(page, 'Onion').getByTestId('value')).toHaveText('875.00');
  await expect(row(page, 'T-shirt Large').getByTestId('quantity')).toHaveText('3 pc');
  await expect(row(page, 'Salt').getByTestId('quantity')).toHaveText('0 pc');

  await page.getByTestId('search').fill('shirt');
  await page.getByTestId('find').click();
  await expect(page.getByTestId('stock-row')).toHaveCount(2);
  await expect(page.getByTestId('worth')).toHaveText('2 items, worth ৳ 2,260.00 at cost');
  await page.getByTestId('search').fill('nothing like it');
  await page.getByTestId('find').click();
  await expect(page.getByTestId('empty')).toHaveText('Nothing matches.');

  // low: a level at or below what the manager set
  await page.goto('/stock');
  await row(page, 'T-shirt Large').getByTestId('min-stock').fill('a few');
  await row(page, 'T-shirt Large').getByTestId('min-stock-save').click();
  await expect(row(page, 'T-shirt Large').getByTestId('min-stock-error')).toHaveText('Not a quantity like 24 or 0.5.');
  await row(page, 'T-shirt Large').getByTestId('min-stock').fill('5');
  await row(page, 'T-shirt Large').getByTestId('min-stock-save').click();
  await expect(row(page, 'T-shirt Large').getByTestId('low')).toBeVisible();
  await page.getByTestId('filter').selectOption('low');
  await page.getByTestId('find').click();
  await expect(page.getByTestId('stock-row')).toHaveCount(1);
  await expect(page.getByTestId('stock-link')).toHaveText('T-shirt');
  // not watched any more
  await page.getByTestId('min-stock').fill('');
  await page.getByTestId('min-stock-save').click();
  await expect(page.getByTestId('empty')).toBeVisible();

  // sold out by hand, and back
  await page.goto('/stock');
  await row(page, 'Salt').getByTestId('sold-out').click();
  await expect(row(page, 'Salt').getByTestId('sold-out')).toHaveText('Sold out: put back');
  await page.goto('/stock?filter=sold_out');
  await expect(page.getByTestId('stock-row')).toHaveCount(1);
  await page.getByTestId('sold-out').click();
  await expect(page.getByTestId('empty')).toBeVisible();

  // below zero: more written off than the books had (chapter 8 allows it)
  const [salt] = await world.find('Salt');
  await world.call('PUT', `/stock-documents/${crypto.randomUUID()}`, { type: 'loss', reason: 'Broken', lines: [{ variantId: salt.variants[0].id, quantity: 2000 }] });
  await page.goto('/stock?filter=negative');
  await expect(page.getByTestId('stock-row')).toHaveCount(1);
  await expect(page.getByTestId('quantity')).toHaveText('-2 pc');
  // the product list shows the same figure
  await page.goto('/products?search=Salt');
  await expect(page.getByTestId('stock')).toHaveText('-2 pc');
});

test('one variant: the figure and every movement that made it, down to the document', async ({ page }) => {
  const world = await shopWithStock();
  const [rice] = await world.find('Miniket');
  const variantId = rice.variants[0].id;
  await world.call('PUT', `/stock-documents/${crypto.randomUUID()}`, { type: 'loss', reason: 'Torn bag', lines: [{ variantId, quantity: 1000 }] });
  await signIn(page, world.email);
  await page.goto('/stock');
  await row(page, 'Miniket Rice').getByTestId('stock-link').click();
  await expect(page.getByTestId('stock-title')).toHaveText('Miniket Rice');
  await expect(page.getByTestId('level')).toHaveText('39 pc');
  await expect(page.getByTestId('avg-cost')).toHaveText('৳ 410.00');
  await expect(page.getByTestId('value')).toHaveText('৳ 15,990.00');
  const movements = await page.getByTestId('movement').evaluateAll((rows) => rows.map((r) => [...r.querySelectorAll('td')].slice(1).map((td) => td.textContent)));
  expect(movements).toEqual([
    ['Loss · the document', '-1', '39', '410.00', 'Torn bag'],
    ['Stock in · the document', '+40', '40', '410.00', 'Opening stock'],
  ]);
  await expect(page.getByTestId('batch')).toHaveText('LOT-72027-06-3039 pc410.00');
  // the opening document itself
  await page.getByTestId('movement-document').last().click();
  await expect(page.getByTestId('document-title')).toHaveText('Opening stock');
  await expect(page.getByTestId('document-state')).toHaveText('Submitted');
  await expect(page.getByTestId('document-value')).toHaveText('৳ 19,535.00');
  await expect(page.getByTestId('line')).toHaveCount(4);
  await expect(page.getByTestId('line').first()).toHaveText('Miniket Rice40 pc410.00LOT-72027-06-30');
  // a variant that is not this shop's, or not one at all
  for (const address of ['/stock/00000000-0000-4000-8000-000000000000', '/stock/nothing', '/stock/documents/00000000-0000-4000-8000-000000000000']) {
    await page.goto(address);
    await expect(page.getByTestId('not-found')).toBeVisible();
  }
});

test('stock in: found by name and by barcode, checked beside each field, submitted once', async ({ page }) => {
  const world = await shopWithStock();
  await signIn(page, world.email);
  await page.goto('/stock');
  await page.getByTestId('new-in').click();
  await expect(page.getByTestId('document-title')).toHaveText('Stock in');
  await expect(page.getByTestId('no-lines')).toBeVisible();

  // nothing on it yet
  await page.getByTestId('doc-submit').click();
  await expect(page.getByTestId('doc-lines-problem')).toHaveText('A document needs at least one line.');
  // a name with two answers: pick one. A barcode: straight on the document, as a scanner gun does it.
  await find(page, 'no such thing');
  await expect(page.getByTestId('doc-said')).toHaveText('No product for that.');
  await find(page, 'shirt');
  await expect(page.getByTestId('result')).toHaveText(['T-shirt · Large', 'T-shirt · Small']);
  await page.getByTestId('result').first().click();
  await find(page, '8941100000017');
  await expect(page.getByTestId('doc-line')).toHaveCount(2);
  await find(page, 'Miniket');
  await expect(page.getByTestId('doc-said')).toHaveText('It is on the document already.');
  await find(page, 'Salt');
  await expect(page.getByTestId('doc-line')).toHaveCount(3);
  // the cost of what is known is offered; salt has none yet
  await expect(inLine(page, 'Miniket Rice', 'cost')).toHaveValue('410.00');
  await expect(inLine(page, 'Salt', 'cost')).toHaveValue('');

  await inLine(page, 'T-shirt · Large', 'quantity').fill('0');
  await inLine(page, 'Miniket Rice', 'quantity').fill('ten');
  await inLine(page, 'Miniket Rice', 'expiry').fill('next June');
  await page.getByTestId('doc-submit').click();
  await expect(inLine(page, 'T-shirt · Large', 'quantity-error')).toHaveText('A quantity above zero, like 24 or 0.5.');
  await expect(inLine(page, 'Miniket Rice', 'quantity-error')).toHaveText('A quantity above zero, like 24 or 0.5.');
  await expect(inLine(page, 'Miniket Rice', 'expiry-error')).toHaveText('A date like 2027-06-30.');
  await expect(inLine(page, 'Salt', 'cost-error')).toHaveText('What one cost, like 410.00.');
  await expect(page.getByTestId('doc-submit-yes')).toHaveCount(0);

  await inLine(page, 'Salt', 'remove').click();
  await inLine(page, 'T-shirt · Large', 'quantity').fill('5');
  await inLine(page, 'Miniket Rice', 'quantity').fill('10');
  await inLine(page, 'Miniket Rice', 'cost').fill('430');
  await inLine(page, 'Miniket Rice', 'batch').fill('LOT-8');
  await inLine(page, 'Miniket Rice', 'expiry').fill('2027-09-30');
  await page.getByTestId('doc-reason').fill('Bill 1182');
  // submitting asks once more: the stock changes now
  await page.getByTestId('doc-submit').click();
  await page.getByTestId('doc-submit-no').click();
  expect((await world.find('Miniket'))[0].variants[0].stock).toBe(40000);
  await page.getByTestId('doc-submit').click();
  await page.getByTestId('doc-submit-yes').click();

  await expect(page).toHaveURL(/\/stock\/documents\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId('document-state')).toHaveText('Submitted');
  await expect(page.getByTestId('document-reason')).toHaveText('Bill 1182');
  await expect(page.getByTestId('document-value')).toHaveText('৳ 5,500.00'); // 5 x 240 + 10 x 430
  await expect(page.getByTestId('line')).toHaveText(['T-shirt Large5 pc240.00', 'Miniket Rice10 pc430.00LOT-82027-09-30']);
  // the books: 50 rice at the new average (40 x 410 + 10 x 430) / 50 = 414
  const [rice] = await world.find('Miniket');
  expect(await world.call('GET', `/stock/${rice.variants[0].id}`)).toMatchObject({ quantity: 50000, avgCost: 41400 });
  // listed, newest first, and found by its kind
  await page.getByTestId('back').click();
  await expect(page.getByTestId('document-row')).toHaveCount(2);
  await expect(page.getByTestId('document-row').first()).toContainText('Bill 1182');
  await page.getByTestId('filter-type').selectOption('opening');
  await page.getByTestId('find').click();
  await expect(page.getByTestId('count')).toHaveText('1 document');
});

test('stock out and loss need a reason; a stocktake is held, taken up again and submitted', async ({ page }) => {
  const world = await shopWithStock();
  await signIn(page, world.email);

  // ----- loss -----
  await page.goto('/stock/documents');
  await page.getByTestId('new-loss').click();
  await find(page, 'Onion');
  await inLine(page, 'Onion', 'quantity').fill('1.25');
  await expect(inLine(page, 'Onion', 'cost')).toHaveCount(0); // what leaves is valued by the books, not by a typed cost
  await page.getByTestId('doc-submit').click();
  await expect(page.getByTestId('doc-reason-error')).toHaveText('Say why the stock leaves.');
  await page.getByTestId('doc-reason').fill('Rotten');
  await page.getByTestId('doc-submit').click();
  await page.getByTestId('doc-submit-yes').click();
  await expect(page.getByTestId('document-title')).toHaveText('Loss');
  await expect(page.getByTestId('document-value')).toHaveText('৳ -87.50');
  expect((await world.find('Onion'))[0].variants[0].stock).toBe(11250);

  // ----- stock out -----
  await page.goto('/stock/documents/new?type=out');
  await expect(page.getByTestId('document-title')).toHaveText('Stock out');
  await find(page, '8941100000048');
  await inLine(page, 'T-shirt · Small', 'quantity').fill('2');
  await page.getByTestId('doc-reason').fill('For the window');
  await page.getByTestId('doc-submit').click();
  await page.getByTestId('doc-submit-yes').click();
  await expect(page.getByTestId('document-value')).toHaveText('৳ -440.00');

  // ----- stocktake: counted, kept, counted on, submitted -----
  await page.goto('/stock/documents/new?type=stocktake');
  await find(page, 'Miniket');
  await find(page, 'Salt');
  await inLine(page, 'Miniket Rice', 'quantity').fill('38');
  await page.getByTestId('doc-hold').click();
  await expect(inLine(page, 'Salt', 'quantity-error')).toHaveText('What was counted, like 24 or 0. Zero is a count.');
  await inLine(page, 'Salt', 'quantity').fill('0');
  await page.getByTestId('doc-hold').click();
  // held: the same page opens to be counted on, and the books are as they were
  await expect(page).toHaveURL(/\/stock\/documents\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId('held')).toHaveText('This count is held. It has changed nothing yet.');
  await expect(inLine(page, 'Miniket Rice', 'quantity')).toHaveValue('38');
  expect((await world.find('Miniket'))[0].variants[0].stock).toBe(40000);
  await page.goto('/stock/documents?status=held');
  await expect(page.getByTestId('document-row')).toHaveCount(1);
  await expect(page.getByTestId('document-row')).toContainText('Held: still being counted');
  await page.getByTestId('document-link').click();
  await find(page, 'Onion');
  await inLine(page, 'Onion', 'quantity').fill('11.25');
  await inLine(page, 'Miniket Rice', 'quantity').fill('37');
  await page.getByTestId('doc-submit').click();
  await page.getByTestId('doc-submit-yes').click();
  await expect(page.getByTestId('document-state')).toHaveText('Submitted');
  // counted, what the books said, the difference
  const lines = await page.getByTestId('line').evaluateAll((rows) => rows.map((r) => [...r.querySelectorAll('td')].map((td) => td.textContent)));
  expect(lines).toEqual([['Miniket Rice', '37 pc', '40', '-3'], ['Salt', '0 pc', '0', '0'], ['Onion', '11.25 kg', '11.25', '0']]);
  await expect(page.getByTestId('document-value')).toHaveText('৳ -1,230.00');
  expect((await world.find('Miniket'))[0].variants[0].stock).toBe(37000);
  // submitted, it is a page to read: no editor, even by its address
  await page.reload();
  await expect(page.getByTestId('editor')).toHaveCount(0);
  await expect(page.getByTestId('document')).toBeVisible();
});

test('who may: a stock keeper writes documents and edits no product; someone without the right reads', async ({ page }) => {
  const world = await shopWithStock();
  const keeper = await world.employee('Kamal', 'stock_keeper', '4444');
  const cashier = await world.employee('Karim', 'cashier', '2222');
  const [rice] = await world.find('Miniket');
  const heldId = crypto.randomUUID();
  await world.call('PUT', `/stock-documents/${heldId}`, { type: 'stocktake', hold: true, lines: [{ variantId: rice.variants[0].id, quantity: 39000 }] });

  await signIn(page, keeper);
  await page.goto('/stock');
  await expect(page.getByTestId('new-stocktake')).toBeVisible();
  await expect(page.getByTestId('min-stock').first()).toBeEnabled();
  await page.goto(`/stock/documents/${heldId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await page.getByTestId('doc-submit').click();
  await page.getByTestId('doc-submit-yes').click();
  await expect(page.getByTestId('document-state')).toHaveText('Submitted');
  await expect(page.getByTestId('menu-import')).toHaveCount(0);
  await page.getByTestId('sign-out').click();
  await page.waitForURL(/\/sign-in/); // signing out leads there by itself: going there at the same moment cuts one of the two off

  await signIn(page, cashier);
  await page.goto('/stock');
  await expect(page.getByTestId('stock-row')).toHaveCount(5);
  for (const id of ['new-in', 'new-out', 'new-loss', 'new-stocktake', 'min-stock', 'sold-out']) await expect(page.getByTestId(id)).toHaveCount(0);
  await page.goto('/stock/documents/new?type=in');
  await expect(page.getByTestId('not-allowed')).toBeVisible();
  // a held count is read, not counted on
  const another = crypto.randomUUID();
  await world.call('PUT', `/stock-documents/${another}`, { type: 'stocktake', hold: true, lines: [{ variantId: rice.variants[0].id, quantity: 1000 }] });
  await page.goto(`/stock/documents/${another}`);
  await expect(page.getByTestId('editor')).toHaveCount(0);
  await expect(page.getByTestId('held')).toBeVisible();
  const res = await page.request.put(`/api/v1/stock-documents/${another}`, { data: { type: 'stocktake', lines: [{ variantId: rice.variants[0].id, quantity: 1000 }] } });
  expect((await res.json()).error).toBe('NO_PERMISSION');
});

test('a list with opening stock: dated, imported, wiped as a trial and imported again with the same stock value (AC-23)', async ({ page }) => {
  const world = await World.owner();
  await world.shop();
  const file = csv('opening.csv', [
    'Name,Category,Unit,Sold by,Variant,Price,Cost,Barcode,Stock,Batch,Expiry',
    'Miniket Rice,Rice,,,,450,410,8941100000017,40,LOT-7,2027-06-30',
    'Onion,Vegetables,kg,weight,,85.50,70,,12.5,,',
    'T-shirt,Clothes,,,Small,350,220,8941100000048,7,,',
    'T-shirt,Clothes,,,Large,380,240,8941100000055,2.5,,',
    'Salt,Grocery,,,,38,,8941100000109,6,,',
    'Sugar,Grocery,,,,120,100,8941100000116,,,31/12/2027',
  ]);
  await signIn(page, world.email);
  await page.goto('/import');
  await expect(page.getByTestId('earlier')).toHaveCount(0);
  await page.getByTestId('file').setInputFiles(file);
  await expect(page.getByTestId('match-stock').locator('option:checked')).toHaveText('Stock');
  await expect(page.getByTestId('match-expiry').locator('option:checked')).toHaveText('Expiry');
  await page.getByTestId('opening-date').fill('2026-11-01');
  await page.getByTestId('check').click();
  await expect(page.getByTestId('will-create')).toHaveText('add 3 rows as new');
  await expect(page.getByTestId('will-stock')).toHaveText('bring in opening stock for 3 rows, worth ৳ 18,815.00 at cost');
  const faults = await page.getByTestId('fault').evaluateAll((rows) => rows.map((r) => [...r.querySelectorAll('td')].map((td) => td.textContent)));
  expect(faults).toEqual([
    ['5', 'T-shirt', 'Opening stock (how much is there)', 'This unit is counted in whole numbers. (2.5)'],
    ['6', 'Salt', 'Cost', 'Opening stock needs a cost: what one unit is worth.'],
    ['7', 'Sugar', 'Expiry of that stock (2027-06-30)', 'Not a date like 2027-06-30. (31/12/2027)'],
  ]);
  expect(await world.call('GET', '/stock?pageSize=1')).toMatchObject({ total: 0, value: 0 });
  await page.getByTestId('import').click();
  await expect(page.getByTestId('imported')).toBeVisible();
  await expect(page.getByTestId('did-stock')).toHaveText('opening stock for 3 rows, worth ৳ 18,815.00 at cost');

  // at the backend: one document, dated the day that was given
  const docs = await world.call('GET', '/stock-documents?type=opening');
  expect(docs.items).toHaveLength(1);
  expect(docs.items[0]).toMatchObject({ lines: 3, value: 1_881_500 });
  expect(new Date(docs.items[0].submittedAt).toISOString()).toBe('2026-10-31T18:00:00.000Z');
  expect(await world.call('GET', '/stock?pageSize=1')).toMatchObject({ total: 3, value: 1_881_500 });

  // the run is listed, and can be wiped
  const run = page.locator('[data-testid="earlier-run"][data-file="opening.csv"]');
  await expect(run.getByTestId('earlier-counts')).toHaveText('3 rows: 3 new, 0 changed, 0 as they were, 0 left out; stock worth ৳ 18,815.00');
  await page.getByTestId('wipe-opening.csv').click();
  await page.getByTestId('wipe-opening.csv-no').click();
  expect(await world.total()).toBe(3);
  await page.getByTestId('wipe-opening.csv').click();
  await page.getByTestId('wipe-opening.csv-yes').click();
  await expect(run.getByTestId('earlier-wiped')).toBeVisible();
  expect(await world.total()).toBe(0);
  expect(await world.call('GET', '/stock?pageSize=1')).toMatchObject({ total: 0, value: 0 });
  await page.goto('/stock/documents');
  await expect(page.getByTestId('document-row')).toContainText('Wiped');

  // again, from the start: the same products and the same stock value
  await page.goto('/import');
  await page.getByTestId('file').setInputFiles(file);
  await page.getByTestId('opening-date').fill('2026-11-01');
  await page.getByTestId('check').click();
  await expect(page.getByTestId('will-stock')).toHaveText('bring in opening stock for 3 rows, worth ৳ 18,815.00 at cost');
  await page.getByTestId('import').click();
  await expect(page.getByTestId('imported')).toBeVisible();
  expect(await world.total()).toBe(3);
  expect(await world.call('GET', '/stock?pageSize=1')).toMatchObject({ total: 3, value: 1_881_500 });
  // and a third time, with nothing wiped: nothing is posted twice
  await page.getByTestId('another-file').click();
  await page.getByTestId('file').setInputFiles(file);
  await page.getByTestId('check').click();
  await expect(page.getByTestId('will-leave')).toHaveText('find 3 already as the file says');
  await expect(page.getByTestId('will-stock')).toHaveCount(0);
  await page.getByTestId('import').click();
  await expect(page.getByTestId('imported')).toBeVisible();
  expect(await world.call('GET', '/stock?pageSize=1')).toMatchObject({ total: 3, value: 1_881_500 });

  // once something was counted, the run is no trial: the wipe says why not, and nothing goes
  const [rice] = await world.find('Miniket');
  await world.call('PUT', `/stock-documents/${crypto.randomUUID()}`, { type: 'stocktake', lines: [{ variantId: rice.variants[0].id, quantity: 39000 }] });
  await page.reload();
  const live = page.locator('[data-testid="earlier-run"][data-wiped="no"]').filter({ hasText: '3 new' });
  await live.getByTestId('wipe-opening.csv').click();
  await live.getByTestId('wipe-opening.csv-yes').click();
  await expect(page.getByTestId('wipe-said')).toHaveText('Something was sold, counted or moved since this import. It is no trial any more and cannot be wiped.');
  expect(await world.total()).toBe(3);
});

test('the stock pages in Bangla, and on a phone', async ({ page }) => {
  const world = await shopWithStock();
  await page.setViewportSize({ width: 390, height: 800 });
  await signIn(page, world.email);
  await page.getByTestId('language').click();
  // the change is a request: going elsewhere before it has landed would cancel it
  await expect(page.locator('html')).toHaveAttribute('lang', 'bn');
  await page.goto('/stock');
  await expect(page.getByTestId('menu-stock')).toHaveText('স্টক');
  await expect(page.getByTestId('worth')).toHaveText('5টি আইটেম, ক্রয়মূল্যে ৳ 19,535.00');
  const fits = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await fits();
  await page.getByTestId('stock-link').first().click();
  await expect(page.getByTestId('movement')).toContainText('স্টক ইন');
  await fits();
  await page.goto('/stock/documents');
  await fits();
  await page.getByTestId('new-loss').click();
  await page.getByTestId('doc-submit').click();
  await expect(page.getByTestId('doc-reason-error')).toHaveText('স্টক কেন যাচ্ছে তা লিখুন।');
  await fits();
});

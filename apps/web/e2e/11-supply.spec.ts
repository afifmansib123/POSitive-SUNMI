import { expect, type Page } from '@playwright/test';
import readExcelFile from 'read-excel-file/node';
import { tradingDay } from './trading';
import { fits, signIn, test, World } from './world';

// Chapter 31: what to order (WS-060), the supplier of a product (WS-015), and goods going back
// to a supplier (WS-058). Figures, worked out before running:
//
// What to order, after the day of trading of e2e/trading.ts: 100 soap came in at 30.00 and
// 2 + 5 + 1 + 1 = 9 were sold, 1 came back: 92 in stock; 9 sold in 30 days is 0.3 a day.
// 10 books at 200.00, 1 sold: 9 in stock; 1 in 30 days is 0.033 a day.
//   soap with a minimum of 100 misses 8; told to order 48 at a time, 48 at 30.00 is 1,440.00
//
// Goods going back: rice 40 at 410.00, then 10 arrive at 400.00 (batch LOT-9): 50 at 408.00.
// Onion 12.5 kg at 70.00.
//   3 rice and 0.5 kg onion go back: 3 x 408.00 + 0.5 x 70.00 = 1,224.00 + 35.00 = 1,259.00
//   rice is then 47 at 408.00 still, and 7 of LOT-9 are left; one more rice: 408.00

const row = (page: Page, name: string) => page.locator(`[data-testid="reorder-row"][data-name="${name}"]`);
const group = (page: Page, supplier: string) => page.locator(`[data-testid="reorder-group"][data-supplier="${supplier}"]`);
const line = (page: Page, name: string) => page.locator(`[data-testid="doc-line"][data-name="${name}"]`);
const inLine = (page: Page, name: string, what: string) => line(page, name).getByTestId(new RegExp(`^line-\\d+-${what}$`));
const find = async (page: Page, text: string) => { await page.getByTestId('doc-search').fill(text); await page.getByTestId('doc-search').press('Enter'); };
// the cells of one row; it waits for the row, because the page it is on may still be arriving
const cells = async (page: Page, testId: string, text: string) => {
  const r = page.getByTestId(testId).filter({ hasText: text });
  await expect(r).toHaveCount(1);
  return (await r.locator('td').allInnerTexts()).map((c) => c.trim());
};

async function shopAfterADay() {
  const world = await World.owner();
  await world.shop();
  const day = await tradingDay(world);
  await world.call('POST', '/suppliers', { name: 'Meghna Traders', phone: '01711000001', address: '4 Mill Road, Narayanganj' });
  return { world, day };
}
async function shopWithADelivery() {
  const world = await World.owner();
  await world.shop();
  await world.rows([
    { name: 'Miniket Rice', category: 'Rice', price: '450', cost: '410', barcodes: '8941100000017', stock: '40' },
    { name: 'Onion', category: 'Vegetables', soldBy: 'weight', unit: 'kg', price: '85.50', cost: '70', stock: '12.5' },
  ]);
  const [rice] = await world.find('Miniket');
  const [onion] = await world.find('Onion');
  const meghna = await world.call<{ id: string }>('POST', '/suppliers', { name: 'Meghna Traders', phone: '01711000001', address: '4 Mill Road, Narayanganj' });
  let order = await world.call<any>('POST', '/purchase-orders', { supplierId: meghna.id, lines: [{ variantId: rice.variants[0].id, quantity: 20000, unitCost: 39500 }, { variantId: onion.variants[0].id, quantity: 5500, unitCost: 7250 }] });
  order = await world.call('POST', `/purchase-orders/${order.id}/send`, { version: order.version });
  await world.call('PUT', `/purchase-orders/${order.id}/receipts/${crypto.randomUUID()}`, { lines: [{ lineId: order.lines[0].id, quantity: 10000, unitCost: 40000, batchNo: 'LOT-9', expiry: '2027-12-31' }] });
  return { world, order, rice: rice.variants[0].id as string };
}

test('what to order: what is low, how fast it sells, a supplier given on the product, a quantity said, and a draft order in one step', async ({ page }) => {
  const { world, day } = await shopAfterADay();
  await signIn(page, world.email);
  await page.getByTestId('menu-purchasing').click();
  await page.getByRole('link', { name: 'To order' }).click();
  await expect(page.getByTestId('nothing-low')).toBeVisible();

  // minimums are set in the stock list (chapter 24); here through the API
  await world.call('PATCH', `/stock/${day.soap}`, { minStock: 100_000 });
  await world.call('PATCH', `/stock/${day.book}`, { minStock: 9000 });
  await page.reload();
  await expect(page.getByTestId('reorder-group')).toHaveCount(1);
  await expect(group(page, '').locator('h2')).toHaveText('No supplier');
  await expect(page.getByTestId('reorder-row')).toHaveCount(2);
  for (const [what, text] of [['in-stock', '92 pc'], ['minimum', '100'], ['sells', '0.3'], ['on-order', ''], ['suggested', '8 pc · ৳ 30.00']] as const) await expect(row(page, 'Soap').getByTestId(what), what).toHaveText(text);
  // at its minimum and no quantity said: listed, nothing suggested
  for (const [what, text] of [['in-stock', '9 pc'], ['minimum', '9'], ['sells', '0.033'], ['suggested', '']] as const) await expect(row(page, 'Book').getByTestId(what), what).toHaveText(text);
  await expect(page.getByRole('button', { name: 'Make a draft order' })).toHaveCount(0);

  // whom soap is bought from is said on the product
  await row(page, 'Soap').getByTestId('reorder-product').click();
  await expect(page.getByTestId('product-supplier')).toHaveValue('');
  await page.getByTestId('product-supplier').selectOption({ label: 'Meghna Traders' });
  await page.getByTestId('product-supplier-save').click();
  await expect(page.getByTestId('product-supplier-said')).toHaveText('Saved');
  await page.goto('/purchasing/reorder');
  await expect(page.getByTestId('reorder-group')).toHaveCount(2);
  expect(await page.getByTestId('reorder-group').evaluateAll((g) => g.map((x) => x.getAttribute('data-supplier')))).toEqual(['Meghna Traders', '']);
  await expect(group(page, 'Meghna Traders').getByTestId('reorder-row')).toHaveCount(1);

  // how much is ordered at a time
  await row(page, 'Soap').getByTestId('each-time').fill('lots');
  await row(page, 'Soap').getByTestId('each-time-save').click();
  await expect(row(page, 'Soap').getByTestId('each-time-error')).toHaveText('A quantity above zero, like 24 or 0.5.');
  await row(page, 'Soap').getByTestId('each-time').fill('48');
  await row(page, 'Soap').getByTestId('each-time-save').click();
  await expect(row(page, 'Soap').getByTestId('suggested')).toHaveText('48 pc · ৳ 30.00');
  await expect(row(page, 'Soap').getByTestId('each-time')).toHaveValue('48');

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export').click()]);
  expect(download.suggestedFilename()).toBe('to-order.xlsx');
  const [sheet] = await readExcelFile(await download.path());
  expect(sheet!.data[0]).toEqual(['Product', 'Supplier\'s item code', 'In stock', 'Minimum', 'Sells a day', 'On order', 'Order each time', 'Suggested', 'Cost of one']);
  expect([sheet!.data[1]![0], ...sheet!.data[1]!.slice(2)]).toEqual(['Soap', 92, 100, 0.3, 0, 48, 48, 30]);

  // one press: a draft to that supplier, at what the stock cost, to be read before it is sent
  await page.getByTestId('order-Meghna Traders').click();
  await expect(page.getByTestId('order-title')).toHaveText('PO-000001 · Draft');
  await expect(page.getByTestId('order-value')).toHaveText('৳ 1,440.00');
  await expect(page.getByTestId('order-supplier').locator('option:checked')).toHaveText('Meghna Traders');
  await expect(inLine(page, 'Soap', 'quantity')).toHaveValue('48');
  await expect(inLine(page, 'Soap', 'cost')).toHaveValue('30.00');
  await expect(page.getByTestId('doc-line')).toHaveCount(1);

  // asked for already: on order, and not suggested a second time
  await page.goto('/purchasing/reorder');
  await expect(row(page, 'Soap').getByTestId('on-order')).toHaveText('48');
  await expect(row(page, 'Soap').getByTestId('suggested')).toHaveText('');
  await expect(page.getByTestId('order-Meghna Traders')).toBeDisabled();
  const refused = await page.request.post(`/api/v1/purchasing/reorder/${(await world.call<{ id: string }[]>('GET', '/suppliers'))[0]!.id}/order`, { headers: { 'Idempotency-Key': crypto.randomUUID() } });
  expect((await refused.json()).error).toBe('NOTHING_TO_ORDER');
  expect((await world.call<{ total: number }>('GET', '/purchase-orders')).total).toBe(1);
});

test('goods going back: from a delivery, at what the stock is worth; the supplier owes it; on paper; and one written from nothing', async ({ page }) => {
  const { world, order, rice } = await shopWithADelivery();
  await signIn(page, world.email);
  await page.goto('/purchasing/returns');
  await expect(page.getByTestId('returns-empty')).toHaveText('Nothing has been sent back yet.');
  await page.goto(`/purchasing/${order.id}`);
  await page.getByTestId('send-back-link').click();
  await expect(page.getByTestId('from-delivery')).toContainText('From a delivery of order PO-000001 by Meghna Traders.');
  await expect(page.getByTestId('return-supplier')).toBeDisabled();
  await expect(page.getByTestId('return-supplier').locator('option:checked')).toHaveText('Meghna Traders');
  // what came with that delivery is offered, with nothing typed
  await expect(page.getByTestId('doc-line')).toHaveCount(1);
  await expect(inLine(page, 'Miniket Rice', 'quantity')).toHaveValue('');
  await page.getByTestId('return-submit').click();
  await expect(page.getByTestId('doc-lines-problem')).toHaveText('A document needs at least one line.');
  await find(page, 'Onion');
  await inLine(page, 'Onion', 'quantity').fill('half');
  await inLine(page, 'Miniket Rice', 'quantity').fill('3');
  await page.getByTestId('return-submit').click();
  await expect(inLine(page, 'Onion', 'quantity-error')).toHaveText('A quantity above zero, like 24 or 0.5.');
  await inLine(page, 'Onion', 'quantity').fill('0.5');
  await page.getByTestId('return-note').fill('Torn bags');
  // it asks once before the stock changes
  await page.getByTestId('return-submit').click();
  await expect(page.getByTestId('return-yes')).toHaveText('Really take out of stock');
  expect((await world.call<{ quantity: number }>('GET', `/stock/${rice}`)).quantity).toBe(50000);
  await page.getByTestId('return-yes').click();

  await expect(page.getByTestId('return-title')).toHaveText('SR-000001');
  await expect(page.getByTestId('return-supplier')).toHaveText('Meghna Traders');
  await expect(page.getByTestId('return-owed')).toHaveText('৳ 1,259.00');
  await expect(page.getByTestId('return-note')).toHaveText('Torn bags');
  await expect(page.getByTestId('return-order')).toHaveText('PO-000001');
  expect(await cells(page, 'line', 'Miniket Rice')).toEqual(['Miniket Rice', '3 pc', '408.00', '1,224.00']);
  expect(await cells(page, 'line', 'Onion')).toEqual(['Onion', '0.5 kg', '70.00', '35.00']);
  // the stock fell, its cost did not move, and the dated batch was reduced
  expect(await world.call('GET', `/stock/${rice}`)).toMatchObject({ quantity: 47000, avgCost: 40800 });
  expect(await world.call<any[]>('GET', `/stock/${rice}/batches`)).toEqual([expect.objectContaining({ batchNo: 'LOT-9', remaining: 7000 })]);

  // it is a stock-out document, and the ledger says where the goods went
  await page.getByTestId('return-document').click();
  await expect(page.getByTestId('document-title')).toHaveText('Stock out');
  await expect(page.getByTestId('document-reason')).toHaveText('Returned to Meghna Traders: Torn bags');
  await page.goBack();

  // on paper, to go with the goods
  await page.getByTestId('return-print').click();
  await expect(page.getByTestId('sheet-number')).toHaveText('SR-000001');
  await expect(page.getByTestId('sheet-order')).toHaveText('Came with order: PO-000001');
  await expect(page.getByTestId('sheet-supplier')).toContainText('4 Mill Road, Narayanganj');
  expect((await page.getByTestId('sheet-line').locator('td').allInnerTexts()).map((c) => c.trim())).toEqual(['1', 'Miniket Rice', '3 pc', '408.00', '1,224.00', '2', 'Onion', '0.5 kg', '70.00', '35.00']);
  await expect(page.getByTestId('sheet-total')).toHaveText(/Owed by the supplier\s*৳ 1,259.00/);
  await page.emulateMedia({ media: 'print' });
  await expect(page.getByTestId('menu-purchasing')).toBeHidden();
  await expect(page.getByTestId('print')).toBeHidden();
  await expect(page.getByTestId('return-sheet')).toBeVisible();
  await page.emulateMedia({ media: 'screen' });

  // one written from nothing: a supplier chosen, a product found
  await page.goto('/purchasing/returns');
  await page.getByTestId('new-return').click();
  await page.getByTestId('return-submit').click();
  await expect(page.getByTestId('return-supplier-error')).toHaveText('Choose whom it goes back to.');
  await page.getByTestId('return-supplier').selectOption({ label: 'Meghna Traders' });
  await find(page, '8941100000017');
  await page.getByTestId('return-submit').click();
  await expect(inLine(page, 'Miniket Rice', 'quantity-error')).toBeVisible();
  await inLine(page, 'Miniket Rice', 'quantity').fill('1');
  await page.getByTestId('return-submit').click();
  await page.getByTestId('return-yes').click();
  await expect(page.getByTestId('return-title')).toHaveText('SR-000002');
  await expect(page.getByTestId('return-owed')).toHaveText('৳ 408.00');
  await expect(page.getByTestId('return-order')).toHaveCount(0);

  // the list, newest first, with what the suppliers owe; and as a file
  await page.getByTestId('back').click();
  await expect(page.getByTestId('owed-total')).toHaveText('2 returns; suppliers owe ৳ 1,667.00 for them');
  expect((await cells(page, 'returns-row', 'SR-000001')).filter((_, i) => i !== 2)).toEqual(['SR-000001', 'Meghna Traders', '2', 'Torn bags', '1,259.00']);
  expect((await page.getByTestId('returns-row').locator('td:first-child').allInnerTexts())).toEqual(['SR-000002', 'SR-000001']);
  await expect(page.getByTestId('returns-foot')).toContainText('1,667.00');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export').click()]);
  expect(download.suggestedFilename()).toBe('supplier-returns.xlsx');
  const [sheet] = await readExcelFile(await download.path());
  expect([sheet!.data[1]![0], sheet!.data[1]![5], sheet!.data[2]![0], sheet!.data[2]![5], sheet!.data[3]![5]]).toEqual(['SR-000002', 408, 'SR-000001', 1259, 1667]);
});

test('who may: someone without the rights reads the list to order and the returns, and changes nothing', async ({ page }) => {
  const { world, order } = await shopWithADelivery();
  const cashier = await world.employee('Karim', 'cashier', '2222');
  const [rice] = await world.find('Miniket');
  const [meghna] = await world.call<{ id: string }[]>('GET', '/suppliers');
  await world.call('PATCH', `/stock/${rice.variants[0].id}`, { minStock: 60_000, reorderQuantity: 20_000 });
  await world.call('PUT', `/products/${rice.id}/supplier`, { supplierId: meghna!.id });
  const sent = crypto.randomUUID();
  await world.call('PUT', `/supplier-returns/${sent}`, { supplierId: meghna!.id, lines: [{ variantId: rice.variants[0].id, quantity: 1000 }] });

  await signIn(page, cashier);
  await page.goto('/purchasing/reorder');
  await expect(row(page, 'Miniket Rice').getByTestId('in-stock')).toHaveText('49 pc');
  await expect(row(page, 'Miniket Rice').getByTestId('on-order')).toHaveText('10'); // 10 of the 20 are still to come
  for (const id of ['each-time', 'each-time-save', 'order-Meghna Traders']) await expect(page.getByTestId(id)).toHaveCount(0);
  await row(page, 'Miniket Rice').getByTestId('reorder-product').click();
  await expect(page.getByTestId('product-supplier')).toBeDisabled();
  await expect(page.getByTestId('product-supplier').locator('option:checked')).toHaveText('Meghna Traders');
  await expect(page.getByTestId('product-supplier-save')).toHaveCount(0);
  await page.goto('/purchasing/returns');
  await expect(page.getByTestId('returns-row')).toHaveCount(1);
  await expect(page.getByTestId('new-return')).toHaveCount(0);
  await page.goto('/purchasing/returns/new');
  await expect(page.getByTestId('not-allowed')).toBeVisible();
  await page.goto(`/purchasing/returns/${sent}`);
  await expect(page.getByTestId('return-owed')).toHaveText('৳ 408.00');
  await page.goto(`/purchasing/${order.id}`);
  await expect(page.getByTestId('receipt')).toHaveCount(1);
  await expect(page.getByTestId('send-back')).toHaveCount(0);
  const res = await page.request.put(`/api/v1/supplier-returns/${crypto.randomUUID()}`, { data: { supplierId: meghna!.id, lines: [{ variantId: rice.variants[0].id, quantity: 1000 }] } });
  expect((await res.json()).error).toBe('NO_PERMISSION');
  const set = await page.request.put(`/api/v1/products/${rice.id}/supplier`, { data: { supplierId: null } });
  expect((await set.json()).error).toBe('NO_PERMISSION');
  await page.goto('/purchasing/returns/no-such-return');
  await expect(page.getByTestId('not-found')).toBeVisible();
});

test('what to order and goods going back in Bangla, and on a phone', async ({ page }) => {
  const { world, order } = await shopWithADelivery();
  const [rice] = await world.find('Miniket');
  const [meghna] = await world.call<{ id: string }[]>('GET', '/suppliers');
  await world.call('PATCH', `/stock/${rice.variants[0].id}`, { minStock: 60_000 });
  const sent = crypto.randomUUID();
  await world.call('PUT', `/supplier-returns/${sent}`, { supplierId: meghna!.id, note: 'Torn bags', lines: [{ variantId: rice.variants[0].id, quantity: 1000 }] });
  await page.setViewportSize({ width: 390, height: 800 });
  await signIn(page, world.email);
  await page.getByTestId('language').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'bn');
  await page.goto('/purchasing/reorder');
  await expect(group(page, '').locator('h2')).toHaveText('সরবরাহকারী নেই');
  await fits(page);
  await page.goto('/purchasing/returns');
  await expect(page.getByTestId('owed-total')).toHaveText('1টি ফেরত; এগুলোর জন্য সরবরাহকারীদের কাছে পাওনা ৳ 408.00');
  await fits(page);
  await page.goto(`/purchasing/returns/${sent}`);
  await expect(page.getByTestId('return-title')).toHaveText('SR-000001');
  await fits(page);
  await page.goto(`/purchasing/returns/${sent}/print`);
  await fits(page);
  await page.goto(`/purchasing/returns/new?order=${order.id}&receipt=${order.id}`); // not a delivery of that order: an empty return
  await expect(page.getByTestId('from-delivery')).toHaveCount(0);
  await page.getByTestId('return-submit').click();
  await expect(page.getByTestId('return-supplier-error')).toHaveText('কার কাছে ফেরত যাচ্ছে তা বাছুন।');
  await fits(page);
  await page.goto(`/products/${rice.id}`);
  await expect(page.getByTestId('product-supplier-card')).toBeVisible();
  await fits(page);
});

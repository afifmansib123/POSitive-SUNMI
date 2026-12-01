import { expect, type Page } from '@playwright/test';
import readExcelFile from 'read-excel-file/node';
import { fits, signIn, test, World } from './world';

// Chapter 30: suppliers, purchase orders and goods arriving (WS-055 to WS-057). The figures:
// rice is in stock 40 pc at 410.00; onion 12.5 kg at 70.00.
//   an order of 20 rice at 395.00 and 5.5 kg onion at 72.50 is worth 7,900.00 + 398.75 = 8,298.75
//   10 rice arriving at 400.00 is a stock-in of 4,000.00; rice is then 50 pc at (16,400 + 4,000) / 50 = 408.00
//   then 11 rice at 395.00 and 5.5 kg onion at 72.50: 4,345.00 + 398.75 = 4,743.75; rice 61 pc, onion 18 kg

const supplier = (page: Page, name: string) => page.locator(`[data-testid="supplier"][data-name="${name}"]`);
const line = (page: Page, name: string) => page.locator(`[data-testid="doc-line"][data-name="${name}"]`);
const inLine = (page: Page, name: string, what: string) => line(page, name).getByTestId(new RegExp(`^line-\\d+-${what}$`));
const arriving = (page: Page, name: string, what: string) => page.locator(`[data-testid="receive-line"][data-name="${name}"]`).getByTestId(new RegExp(`^receive-\\d+-${what}$`));
const find = async (page: Page, text: string) => { await page.getByTestId('doc-search').fill(text); await page.getByTestId('doc-search').press('Enter'); };
// the cells of one row; it waits for the row, because the page it is on may still be arriving
const cells = async (page: Page, testId: string, text: string) => {
  const row = page.getByTestId(testId).filter({ hasText: text });
  await expect(row).toHaveCount(1);
  return (await row.locator('td').allInnerTexts()).map((c) => c.trim());
};

async function shopWithStock() {
  const world = await World.owner();
  await world.shop();
  await world.rows([
    { name: 'Miniket Rice', category: 'Rice', price: '450', cost: '410', barcodes: '8941100000017', stock: '40' },
    { name: 'Onion', category: 'Vegetables', soldBy: 'weight', unit: 'kg', price: '85.50', cost: '70', stock: '12.5' },
    { name: 'Salt', category: 'Grocery', price: '38', barcodes: '8941100000109' },
  ]);
  return world;
}
// The order of the figures above, written through the backend as someone's earlier work.
async function shopWithAnOrder(send = true) {
  const world = await shopWithStock();
  const [rice] = await world.find('Miniket');
  const [onion] = await world.find('Onion');
  const meghna = await world.call<{ id: string }>('POST', '/suppliers', { name: 'Meghna Traders', phone: '01711000001', address: '4 Mill Road, Narayanganj' });
  let order = await world.call<{ id: string; version: number }>('POST', '/purchase-orders', {
    supplierId: meghna.id, note: 'Deliver before Friday',
    lines: [{ variantId: rice.variants[0].id, quantity: 20000, unitCost: 39500 }, { variantId: onion.variants[0].id, quantity: 5500, unitCost: 7250 }],
  });
  if (send) order = await world.call('POST', `/purchase-orders/${order.id}/send`, { version: order.version });
  return { world, order, rice: rice.variants[0].id as string };
}

test('suppliers: made, in order of name, a name twice refused, changed, a detail taken away, deleted', async ({ page }) => {
  const world = await shopWithStock();
  await signIn(page, world.email);
  await page.getByTestId('menu-purchasing').click();
  await expect(page.getByTestId('orders-empty')).toHaveText('No purchase orders here.');
  await page.getByRole('link', { name: 'Suppliers' }).click();
  await expect(page.getByTestId('no-suppliers')).toBeVisible();

  await page.getByTestId('new-supplier-save').click();
  await expect(page.getByTestId('new-supplier-name-error')).toHaveText('Give it a name.');
  await page.getByTestId('new-supplier-name').fill('Meghna Traders');
  await page.getByTestId('new-supplier-phone').fill('01711000001');
  await page.getByTestId('new-supplier-address').fill('4 Mill Road, Narayanganj');
  await page.getByTestId('new-supplier-save').click();
  await expect(page.getByTestId('supplier')).toHaveCount(1);
  await expect(page.getByTestId('new-supplier-name')).toHaveValue('');
  await page.getByTestId('new-supplier-name').fill('Akij Foods');
  await page.getByTestId('new-supplier-save').click();
  await expect(page.getByTestId('supplier')).toHaveCount(2);
  expect(await page.getByTestId('supplier').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-name')))).toEqual(['Akij Foods', 'Meghna Traders']);
  // the same name in other letters is the same name
  await page.getByTestId('new-supplier-name').fill('meghna traders');
  await page.getByTestId('new-supplier-save').click();
  await expect(page.getByTestId('new-supplier-said')).toHaveText('A supplier with this name already exists.');

  // changed; a phone number taken away
  await page.getByTestId('supplier-Meghna Traders-note').fill('Rice and flour, on Tuesdays');
  await page.getByTestId('supplier-Meghna Traders-phone').fill('');
  await page.getByTestId('supplier-Meghna Traders-save').click();
  await expect(supplier(page, 'Meghna Traders').getByTestId(/-said$/)).toHaveText('Saved'); // said at the row, under the row's own id
  const stored = (await world.call<{ name: string; phone: string | null; note: string | null; address: string | null }[]>('GET', '/suppliers')).find((s) => s.name === 'Meghna Traders')!;
  expect([stored.phone, stored.note, stored.address]).toEqual([null, 'Rice and flour, on Tuesdays', '4 Mill Road, Narayanganj']);

  await page.getByTestId('supplier-Akij Foods-remove').click();
  await page.getByTestId('supplier-Akij Foods-remove-yes').click();
  await expect(page.getByTestId('supplier')).toHaveCount(1);
  await expect(supplier(page, 'Meghna Traders')).toBeVisible();
});

test('an order: written with what is wrong said, saved as a draft, changed, printed, sent, cancelled; a draft deleted; the list as a file', async ({ page }) => {
  const world = await shopWithStock();
  await world.call('POST', '/suppliers', { name: 'Meghna Traders', address: '4 Mill Road, Narayanganj' });
  await signIn(page, world.email);
  await page.goto('/purchasing');
  await page.getByTestId('new-order').click();
  await expect(page.getByTestId('order-title')).toHaveText('New order');

  await page.getByTestId('order-save').click();
  await expect(page.getByTestId('order-supplier-error')).toHaveText('Choose who it is ordered from.');
  await expect(page.getByTestId('doc-lines-problem')).toHaveText('A document needs at least one line.');
  await page.getByTestId('order-supplier').selectOption({ label: 'Meghna Traders' });
  await find(page, '8941100000017');
  await find(page, 'Onion');
  await find(page, 'Miniket');
  await expect(page.getByTestId('doc-said')).toHaveText('It is on the document already.');
  await expect(page.getByTestId('doc-line')).toHaveCount(2);
  // offered at what the stock cost; the supplier's price is typed over it
  await expect(inLine(page, 'Miniket Rice', 'cost')).toHaveValue('410.00');
  await inLine(page, 'Onion', 'quantity').fill('5.5');
  await inLine(page, 'Onion', 'cost').fill('72.5');
  await inLine(page, 'Miniket Rice', 'cost').fill('about 400');
  await page.getByTestId('order-save').click();
  await expect(inLine(page, 'Miniket Rice', 'quantity-error')).toHaveText('A quantity above zero, like 24 or 0.5.');
  await expect(inLine(page, 'Miniket Rice', 'cost-error')).toHaveText('What one cost, like 410.00.');
  await inLine(page, 'Miniket Rice', 'quantity').fill('10');
  await inLine(page, 'Miniket Rice', 'cost').fill('395');
  await page.getByTestId('order-note').fill('Deliver before Friday');
  await page.getByTestId('order-save').click();
  // 10 x 395.00 + 5.5 x 72.50
  await expect(page.getByTestId('order-title')).toHaveText('PO-000001 · Draft');
  await expect(page.getByTestId('order-value')).toHaveText('৳ 4,348.75');
  expect(await world.call<{ total: number }>('GET', '/purchase-orders')).toMatchObject({ total: 1 });

  // a draft is changed whole: 20 rice now
  await inLine(page, 'Miniket Rice', 'quantity').fill('20');
  await page.getByTestId('order-save').click();
  await expect(page.getByTestId('order-value')).toHaveText('৳ 8,298.75');
  await expect(inLine(page, 'Miniket Rice', 'quantity')).toHaveValue('20');

  await page.getByTestId('back').click();
  expect(await cells(page, 'orders-row', 'PO-000001')).toMatchObject({ 0: 'PO-000001', 1: 'Meghna Traders', 3: 'Draft', 4: '0 / 2', 5: '8,298.75' });
  await page.getByRole('link', { name: 'PO-000001' }).click();
  await expect(page.getByTestId('order-editor')).toBeVisible();

  // on paper: marked a draft until it is sent
  const url = page.url();
  await page.goto(`${url}/print`);
  await expect(page.getByTestId('sheet-number')).toHaveText('PO-000001');
  await expect(page.getByTestId('sheet-state')).toHaveText('Draft');
  await expect(page.getByTestId('sheet-supplier')).toContainText('4 Mill Road, Narayanganj');
  expect((await page.getByTestId('sheet-line').locator('td').allInnerTexts()).map((c) => c.trim())).toEqual(['1', 'Miniket Rice', '20 pc', '395.00', '2', 'Onion', '5.5 kg', '72.50']);
  await expect(page.getByTestId('sheet-total')).toContainText('৳ 8,298.75');
  await expect(page.getByTestId('sheet-note')).toContainText('Deliver before Friday');
  await page.getByTestId('back').click();

  // sent: no longer written on
  await page.getByTestId('order-send').click();
  await expect(page.getByTestId('order-state')).toHaveText('Sent');
  await expect(page.getByTestId('order-editor')).toHaveCount(0);
  await expect(page.getByTestId('receive')).toBeVisible();
  await page.goto(`${url}/print`);
  await expect(page.getByTestId('sheet-state')).toHaveCount(0);
  await page.goto(url);
  // the supplier of an open order stays
  const [meghna] = await world.call<{ id: string }[]>('GET', '/suppliers');
  const refused = await page.request.delete(`/api/v1/suppliers/${meghna!.id}`);
  expect((await refused.json()).error).toBe('SUPPLIER_IN_USE');
  // cancelled, since nothing came
  await page.getByTestId('order-cancel').click();
  await page.getByTestId('order-cancel-yes').click();
  await expect(page.getByTestId('order-state')).toHaveText('Cancelled');
  await expect(page.getByTestId('receive')).toHaveCount(0);
  await expect(page.getByTestId('order-cancel')).toHaveCount(0);

  // a second order gets the next number; as a draft it can be deleted
  await page.goto('/purchasing/new');
  await page.getByTestId('order-supplier').selectOption({ label: 'Meghna Traders' });
  await find(page, 'Salt');
  await expect(inLine(page, 'Salt', 'cost')).toHaveValue('');
  await inLine(page, 'Salt', 'quantity').fill('24');
  await inLine(page, 'Salt', 'cost').fill('30');
  await page.getByTestId('order-save').click();
  await expect(page.getByTestId('order-title')).toHaveText('PO-000002 · Draft');
  await expect(page.getByTestId('order-value')).toHaveText('৳ 720.00');

  await page.goto('/purchasing');
  await expect(page.getByTestId('orders-row')).toHaveCount(2);
  await page.getByTestId('state-cancelled').click();
  await expect(page.getByTestId('orders-row')).toHaveText([/PO-000001/]);
  await page.getByTestId('state-sent').click();
  await expect(page.getByTestId('orders-empty')).toBeVisible();
  await page.getByTestId('state-all').click();
  await expect(page.getByTestId('orders-row')).toHaveCount(2);
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export').click()]);
  expect(download.suggestedFilename()).toBe('purchase-orders.xlsx');
  const [sheet] = await readExcelFile(await download.path());
  const data = sheet!.data;
  expect(data[0]).toEqual(['Number', 'Supplier', 'When', 'Status', 'Lines arrived', 'Value of the order']);
  expect([data[1]![0], data[1]![3], data[1]![5], data[2]![0], data[2]![3], data[2]![5]]).toEqual(['PO-000002', 'Draft', 720, 'PO-000001', 'Cancelled', 8298.75]);

  await page.getByRole('link', { name: 'PO-000002' }).click();
  await page.getByTestId('order-delete').click();
  await page.getByTestId('order-delete-yes').click();
  await expect(page.getByTestId('orders-row')).toHaveCount(1);
});

test('goods arriving: a part at its real cost, then the rest and one more; the stock, its cost and its ledger say so', async ({ page }) => {
  const { world, order, rice } = await shopWithAnOrder();
  await signIn(page, world.email);
  await page.goto(`/purchasing/${order.id}`);
  await expect(page.getByTestId('order-state')).toHaveText('Sent');
  expect(await cells(page, 'line', 'Miniket Rice')).toEqual(['Miniket Rice', '20 pc', '0', '20', '395.00']);
  // offered: everything that is still to come, at the order's cost
  await expect(arriving(page, 'Miniket Rice', 'quantity')).toHaveValue('20');
  await expect(arriving(page, 'Miniket Rice', 'cost')).toHaveValue('395.00');
  await expect(arriving(page, 'Onion', 'quantity')).toHaveValue('5.5');

  await arriving(page, 'Miniket Rice', 'quantity').fill('');
  await arriving(page, 'Onion', 'quantity').fill('');
  await page.getByTestId('receive-submit').click();
  await expect(page.getByTestId('receive-problem')).toHaveText('Write at least one line that arrived.');
  await arriving(page, 'Miniket Rice', 'quantity').fill('10');
  await arriving(page, 'Miniket Rice', 'cost').fill('');
  await arriving(page, 'Miniket Rice', 'expiry').fill('soon');
  await page.getByTestId('receive-submit').click();
  await expect(arriving(page, 'Miniket Rice', 'cost-error')).toHaveText('What one cost, like 410.00.');
  await expect(arriving(page, 'Miniket Rice', 'expiry-error')).toBeVisible();
  await arriving(page, 'Miniket Rice', 'cost').fill('400');
  await arriving(page, 'Miniket Rice', 'batch').fill('LOT-9');
  await arriving(page, 'Miniket Rice', 'expiry').fill('2027-12-31');
  // it asks once before the stock changes
  await page.getByTestId('receive-submit').click();
  expect((await world.call<{ quantity: number }>('GET', `/stock/${rice}`)).quantity).toBe(40000);
  await page.getByTestId('receive-yes').click();

  await expect(page.getByTestId('receipt')).toHaveCount(1);
  expect((await page.getByTestId('receipt').locator('td').allInnerTexts()).slice(1)).toEqual(['1', '4,000.00']);
  await expect(page.getByTestId('order-state')).toHaveText('Sent');
  expect(await cells(page, 'line', 'Miniket Rice')).toEqual(['Miniket Rice', '20 pc', '10', '10', '395.00']);
  expect(await cells(page, 'line', 'Onion')).toEqual(['Onion', '5.5 kg', '0', '5.5', '72.50']);
  await expect(page.getByTestId('order-cancel')).toHaveCount(0); // something came: it cannot be cancelled any more
  expect(await world.call('GET', `/stock/${rice}`)).toMatchObject({ quantity: 50000, avgCost: 40800 });

  // the stock-in that brought it names the order; the ledger and the batch show it
  await page.getByTestId('receipt').getByRole('link').click();
  await expect(page.getByTestId('document-title')).toHaveText('Stock in');
  await expect(page.getByTestId('document-reason')).toHaveText('PO-000001');
  await expect(page.getByTestId('document-value')).toHaveText('৳ 4,000.00');
  await page.goto(`/stock/${rice}`);
  await expect(page.getByTestId('level')).toHaveText('50 pc');
  await expect(page.getByTestId('avg-cost')).toHaveText('৳ 408.00');
  await expect(page.getByTestId('movement').first()).toContainText('Stock in');
  await expect(page.getByTestId('batch').filter({ hasText: 'LOT-9' })).toContainText('2027-12-31');

  // the rest, and one bag more than was ordered
  await page.goto(`/purchasing/${order.id}`);
  await expect(arriving(page, 'Miniket Rice', 'quantity')).toHaveValue('10');
  await arriving(page, 'Miniket Rice', 'quantity').fill('11');
  await page.getByTestId('receive-submit').click();
  await page.getByTestId('receive-yes').click();
  await expect(page.getByTestId('order-state')).toHaveText('Received');
  await expect(page.getByTestId('receive')).toHaveCount(0);
  await expect(page.getByTestId('receipt')).toHaveCount(2);
  expect((await page.getByTestId('receipt').last().locator('td').allInnerTexts()).slice(1)).toEqual(['2', '4,743.75']);
  expect(await cells(page, 'line', 'Miniket Rice')).toEqual(['Miniket Rice', '20 pc', '21', '0', '395.00']);
  await page.goto('/purchasing?status=received');
  expect(await cells(page, 'orders-row', 'PO-000001')).toMatchObject({ 3: 'Received', 4: '2 / 2', 5: '8,298.75' });
  expect((await world.call<{ quantity: number }>('GET', `/stock/${rice}`)).quantity).toBe(61000);
  const [onion] = await world.find('Onion');
  expect((await world.call<{ quantity: number }>('GET', `/stock/${onion.variants[0].id}`)).quantity).toBe(18000);
});

test('who may: a stock keeper orders and receives; someone without the right reads orders and suppliers and changes nothing', async ({ page }) => {
  const { world, order } = await shopWithAnOrder();
  const keeper = await world.employee('Kamal', 'stock_keeper', '4444');
  const cashier = await world.employee('Karim', 'cashier', '2222');
  const [salt] = await world.find('Salt');
  const [meghna] = await world.call<{ id: string }[]>('GET', '/suppliers');
  const draft = await world.call<{ id: string }>('POST', '/purchase-orders', { supplierId: meghna!.id, lines: [{ variantId: salt.variants[0].id, quantity: 24000, unitCost: 3000 }] });

  await signIn(page, keeper);
  await page.getByTestId('menu-purchasing').click();
  await expect(page.getByTestId('new-order')).toBeVisible();
  await page.goto(`/purchasing/${draft.id}`);
  await expect(page.getByTestId('order-editor')).toBeVisible();
  await page.goto(`/purchasing/${order.id}`);
  await arriving(page, 'Onion', 'quantity').fill('');
  await page.getByTestId('receive-submit').click();
  await page.getByTestId('receive-yes').click();
  await expect(page.getByTestId('receipt')).toHaveCount(1);
  await page.getByTestId('sign-out').click();
  await page.waitForURL(/\/sign-in/);

  await signIn(page, cashier);
  await page.getByTestId('menu-purchasing').click();
  await expect(page.getByTestId('orders-row')).toHaveCount(2);
  await expect(page.getByTestId('new-order')).toHaveCount(0);
  await page.goto('/purchasing/new');
  await expect(page.getByTestId('not-allowed')).toBeVisible();
  await page.goto('/purchasing/suppliers');
  await expect(page.getByTestId('read-only')).toBeVisible();
  await expect(page.getByTestId('supplier-Meghna Traders-name')).toBeDisabled();
  for (const id of ['supplier-new', 'supplier-Meghna Traders-save', 'supplier-Meghna Traders-remove']) await expect(page.getByTestId(id)).toHaveCount(0);
  // a draft is read, not written on; an order that is out is not received
  await page.goto(`/purchasing/${draft.id}`);
  await expect(page.getByTestId('order-state')).toHaveText('Draft');
  await expect(page.getByTestId('order-editor')).toHaveCount(0);
  await page.goto(`/purchasing/${order.id}`);
  await expect(page.getByTestId('receipt')).toHaveCount(1);
  await expect(page.getByTestId('receive')).toHaveCount(0);
  const res = await page.request.post(`/api/v1/suppliers`, { data: { name: 'Mine' }, headers: { 'Idempotency-Key': crypto.randomUUID() } });
  expect((await res.json()).error).toBe('NO_PERMISSION');
  await page.goto('/purchasing/no-such-order');
  await expect(page.getByTestId('not-found')).toBeVisible();
});

test('purchasing in Bangla, and on a phone', async ({ page }) => {
  const { world, order } = await shopWithAnOrder();
  await page.setViewportSize({ width: 390, height: 800 });
  await signIn(page, world.email);
  await page.getByTestId('language').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'bn');
  await page.goto('/purchasing');
  await expect(page.getByTestId('menu-purchasing')).toHaveText('ক্রয়');
  expect(await cells(page, 'orders-row', 'PO-000001')).toMatchObject({ 3: 'পাঠানো হয়েছে' });
  await fits(page);
  await page.goto('/purchasing/suppliers');
  await expect(supplier(page, 'Meghna Traders')).toBeVisible();
  await fits(page);
  await page.goto('/purchasing/new');
  await page.getByTestId('order-save').click();
  await expect(page.getByTestId('order-supplier-error')).toHaveText('কার কাছে অর্ডার তা বাছুন।');
  await fits(page);
  await page.goto(`/purchasing/${order.id}`);
  await expect(page.getByTestId('order-state')).toHaveText('পাঠানো হয়েছে');
  await page.getByTestId('receive-submit').click();
  await expect(page.getByTestId('receive-yes')).toHaveText('সত্যিই স্টকে নিন');
  await fits(page);
  await page.goto(`/purchasing/${order.id}/print`);
  await expect(page.getByTestId('sheet-number')).toHaveText('PO-000001');
  await fits(page);
});

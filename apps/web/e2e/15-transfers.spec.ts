import { expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { fits, signIn, test, World } from './world';

// Chapter 39: goods between the shops of one owner (WS-061, HQ-019, AC-29).
//
// Worked out by hand, before the page was opened:
//   the first shop (the list)   Soap 100 pc at 30.00; Milk 30 pc at 80.00, batch B1, expiry 2027-03-01
//   the second shop             the same list, pushed; no stock
//   send 20 soap                the first shop has 80; value 20 x 30.00 = 600.00; 20 are on the way;
//                               the owner still counts 100 (80 + 0 + 20 on the way)
//   receive 18                  the second shop has 18 at 30.00; difference 2 = 60.00;
//                               the owner counts 98, nothing on the way
async function shops() {
  const world = await World.owner();
  const first = await world.shop('First Shop');
  await world.rows([
    { name: 'Soap', category: 'Grocery', price: '40', cost: '30', barcodes: '8939000000017', stock: '100' },
    { name: 'Milk', category: 'Grocery', price: '90', cost: '80', barcodes: '8939000000024', stock: '30', batch: 'B1', expiry: '2027-03-01' },
  ]);
  const second = await world.shop('Second Shop');
  const push = randomUUID();
  await world.call('PUT', `/owner/catalogue/pushes/${push}`, { targetShopId: second.id, prices: true }, null);
  await expect.poll(async () => (await world.call<{ status: string }>('GET', `/owner/catalogue/pushes/${push}`, undefined, null)).status).toBe('done');
  const level = async (shop: { id: string }, name: string) => { world.shopId = shop.id; const [p] = await world.find(name); return (await world.call<{ quantity: number }>('GET', `/stock/${p.variants[0].id}`)).quantity; };
  return { world, first, second, level };
}
const into = async (page: Page, shop: { code: string }, name: string) => {
  await page.goto('/shops');
  await page.getByTestId(`shop-${shop.code}`).click();
  await expect(page.getByTestId('shop-name')).toHaveText(name);
};
const toTransfers = async (page: Page) => { await page.getByTestId('menu-stock').click(); await page.getByTestId('tab-transfers').click(); };
const find = async (page: Page, text: string) => { await page.getByTestId('doc-search').fill(text); await page.getByTestId('doc-search').press('Enter'); };
const cells = (page: Page, name: string) => page.locator(`[data-testid="across-row"][data-name="${name}"] td`).allInnerTexts();
const stockOf = (page: Page, name: string) => page.locator(`[data-testid="stock-row"][data-name="${name}"]`).getByTestId('quantity');

test('send 20, receive 18: the sender loses 20 at once, the receiver gains 18, the 2 are the difference, and the owner sees 20 on the way (AC-29)', async ({ page }) => {
  const { world, first, second, level } = await shops();
  await signIn(page, world.email);
  await into(page, first, 'First Shop');
  await toTransfers(page);
  await expect(page.getByTestId('empty')).toHaveText('No transfers.');

  // the first shop sends
  await page.getByTestId('new-transfer').click();
  await page.getByTestId('transfer-send').click(); // nothing on it yet
  await expect(page.getByTestId('doc-lines-problem')).toHaveText('A document needs at least one line.');
  await find(page, 'Soap');
  await expect(page.getByTestId('line-0-on-hand')).toHaveText('In this shop: 100 pc');
  await page.getByTestId('line-0-quantity').fill('20');
  await page.getByTestId('transfer-send').click();
  expect(await level(first, 'Soap')).toBe(100000); // it asked first: nothing has left
  await page.getByTestId('transfer-send-yes').click();
  await expect(page.getByTestId('transfer-title')).toHaveText('Transfer TR-000001');
  await expect(page.getByTestId('transfer-state')).toHaveText('On the way');
  await expect(page.getByTestId('transfer-to')).toHaveText(`Second Shop (${second.code})`);
  await expect(page.getByTestId('transfer-value')).toHaveText('৳ 600.00');
  await expect(page.getByTestId('on-the-way')).toHaveText(`On its way to Second Shop (${second.code}). It is in neither shop's stock until Second Shop (${second.code}) receives it.`);
  await expect(page.getByTestId('receive')).toHaveCount(0); // the sender does not receive
  expect(await level(first, 'Soap')).toBe(80000);
  expect(await level(second, 'Soap')).toBe(0);

  // the first shop's own pages say so
  await page.getByTestId('back').click();
  await expect(page.getByTestId('transfer-row')).toHaveCount(1); // the list has come: only then are its cells read
  expect(await page.getByTestId('transfer-row').locator('td').allInnerTexts()).toEqual(['TR-000001', expect.any(String), `First Shop (${first.code})`, `Second Shop (${second.code})`, 'On the way', '1', '600.00', '']);
  await page.getByTestId('tab-stock').click();
  await expect(stockOf(page, 'Soap')).toHaveText('80 pc');
  await page.locator('[data-testid="stock-row"][data-name="Soap"]').getByTestId('stock-link').click();
  await expect(page.getByTestId('movement').first()).toContainText('Sent to another shop');
  await page.getByTestId('movement').first().getByTestId('movement-document').click();
  await expect(page.getByTestId('transfer-title')).toHaveText('Transfer TR-000001');

  // the owner: 20 on the way, and still 100 of it altogether
  await page.goto('/owner');
  await expect(page.getByTestId('transit-said')).toHaveText("1 transfer on the way, ৳ 600.00 at cost. It is in no shop's stock until it is received.");
  expect((await page.getByTestId('transit-row').locator('td').allInnerTexts()).filter((_, i) => i !== 1)).toEqual(['TR-000001', `First Shop (${first.code})`, `Second Shop (${second.code})`, '1', '600.00']);
  await page.getByTestId('to-stock').click();
  await expect(page.locator('h1')).toHaveText('Stock in every shop');
  expect(await cells(page, 'Soap')).toEqual(['Soap', '80', '0', '20', '100 pc']);
  expect(await cells(page, 'Milk')).toEqual(['Milk', '30', '0', '', '30 pc']);

  // the second shop receives 18
  await into(page, second, 'Second Shop');
  await toTransfers(page);
  await page.getByTestId('transfer-link').click();
  await expect(page.getByTestId('on-the-way')).toHaveText(`Sent by First Shop (${first.code}). Count what arrived, write it on every line, and receive it.`);
  await expect(page.getByTestId('take-back')).toHaveCount(0); // the receiver does not take back
  await page.getByTestId('receive').click(); // nothing written
  await expect(page.getByTestId('arrived-0-error')).toHaveText('How much arrived: 0 or more, and no more than was sent.');
  await page.getByTestId('arrived-0').fill('21');
  await page.getByTestId('receive').click();
  await expect(page.getByTestId('arrived-0-error')).toBeVisible();
  await page.getByTestId('all-arrived').click();
  await expect(page.getByTestId('arrived-0')).toHaveValue('20');
  await page.getByTestId('arrived-0').fill('18');
  await page.getByTestId('receive').click();
  await expect(page.getByTestId('short-note')).toHaveText("1 line arrived short. What is missing is written on the transfer as the difference and enters no shop's stock.");
  expect(await level(second, 'Soap')).toBe(0); // it asked first
  await page.getByTestId('receive-yes').click();
  await expect(page.getByTestId('transfer-state')).toHaveText('Received');
  await expect(page.getByTestId('transfer-difference')).toHaveText('৳ 60.00');
  expect(await page.getByTestId('line').locator('td').allInnerTexts()).toEqual(['Soap', '20 pc', '30.00', '', '18', '2']);
  await expect(page.getByTestId('receive')).toHaveCount(0);
  expect(await level(second, 'Soap')).toBe(18000);
  expect(await level(first, 'Soap')).toBe(80000);
  await page.getByTestId('menu-stock').click();
  await expect(stockOf(page, 'Soap')).toHaveText('18 pc');
  await page.locator('[data-testid="stock-row"][data-name="Soap"]').getByTestId('stock-link').click();
  await expect(page.getByTestId('movement').first()).toContainText('Arrived from another shop');
  await expect(page.getByTestId('avg-cost')).toHaveText('৳ 30.00');

  // the owner afterwards: nothing on the way, 98 altogether
  await page.goto('/owner');
  await expect(page.getByTestId('transit-none')).toHaveText('Nothing is on the way.');
  await page.goto('/owner/stock?search=soap');
  expect(await cells(page, 'Soap')).toEqual(['Soap', '80', '18', '', '98 pc']);
  await expect(page.getByTestId('across-row')).toHaveCount(1);
});

test('a product the other shop does not have is refused by name; dated goods are sent with their date, taken back, and printed', async ({ page }) => {
  const { world, first, second, level } = await shops();
  world.shopId = first.id;
  await world.rows([{ name: 'Biscuit', category: 'Grocery', price: '20', cost: '10', barcodes: '8939000000031', stock: '10' }]); // in the list, pushed to nobody
  await signIn(page, world.email);
  await into(page, first, 'First Shop');
  await page.goto('/stock/transfers/new');
  await find(page, '8939000000031'); // by its barcode, as a scanner types it
  await page.getByTestId('line-0-quantity').fill('1');
  await find(page, 'Milk');
  await page.getByTestId('line-1-quantity').fill('5');
  await find(page, 'Milk');
  await expect(page.getByTestId('doc-said')).toHaveText('It is on the document already.');
  await page.getByTestId('transfer-send').click();
  await page.getByTestId('transfer-send-yes').click();
  await expect(page.getByTestId('doc-said')).toHaveText('The other shop does not have these products from the shared list yet. Push the list into it first. (Biscuit)');
  expect(await level(first, 'Milk')).toBe(30000);

  // without the biscuit it goes
  await page.getByTestId('line-0-remove').click();
  await page.getByTestId('transfer-note').fill('For the weekend');
  await page.getByTestId('transfer-send').click();
  await page.getByTestId('transfer-send-yes').click();
  await expect(page.getByTestId('transfer-state')).toHaveText('On the way');
  expect(await page.getByTestId('line').locator('td').allInnerTexts()).toEqual(['Milk', '5 pc', '80.00', 'B1 2027-03-01']);
  await expect(page.getByTestId('transfer-note')).toHaveText('For the weekend');
  expect(await level(first, 'Milk')).toBe(25000);

  // on paper
  await page.getByTestId('transfer-print').click();
  await expect(page.getByTestId('sheet-number')).toHaveText('TR-000001');
  await expect(page.getByTestId('sheet-to')).toHaveText(`To: Second Shop (${second.code})`);
  expect(await page.getByTestId('sheet-line').locator('td').allInnerTexts()).toEqual(['1', 'Milk', 'B1 2027-03-01', '5 pc', '80.00', '']);
  await expect(page.getByTestId('sheet-total')).toContainText('৳ 400.00');
  await page.getByTestId('back').click();

  // taken back
  await page.getByTestId('take-back').click();
  expect(await level(first, 'Milk')).toBe(25000); // it asked first
  await page.getByTestId('take-back-yes').click();
  await expect(page.getByTestId('transfer-state')).toHaveText('Taken back');
  await expect(page.getByTestId('take-back')).toHaveCount(0);
  expect(await level(first, 'Milk')).toBe(30000);
  expect(await level(second, 'Milk')).toBe(0);
  await page.goto('/stock/transfers?status=cancelled');
  await expect(page.getByTestId('count')).toHaveText('1 transfer');
  await page.goto('/stock/transfers?status=in_transit');
  await expect(page.getByTestId('empty')).toBeVisible();
});

test('who may, in Bangla, and on a phone', async ({ page }) => {
  const { world, first, second, level } = await shops();
  world.shopId = first.id;
  const [soap] = await world.find('Soap');
  const id = randomUUID();
  await world.call('PUT', `/stock-transfers/${id}`, { toShopId: second.id, lines: [{ variantId: soap.variants[0].id, quantity: 3000 }] });
  world.shopId = second.id;
  const cashier = await world.employee('Karim', 'cashier', '2222');
  const keeper = await world.employee('Kamal', 'stock_keeper', '4444');

  // a cashier of the receiving shop reads it and can do nothing to it
  await signIn(page, cashier);
  await page.goto(`/stock/transfers/${id}`);
  await expect(page.getByTestId('transfer-state')).toHaveText('On the way');
  await expect(page.getByTestId('receive')).toHaveCount(0);
  await page.goto('/stock/transfers');
  await expect(page.getByTestId('new-transfer')).toHaveCount(0);
  await page.goto('/stock/transfers/new');
  await expect(page.getByTestId('transfer-editor')).toHaveCount(0);
  await page.context().clearCookies();

  // the stock keeper receives, on a phone, in Bangla
  await page.setViewportSize({ width: 390, height: 800 });
  await signIn(page, keeper);
  await page.goto('/stock/transfers');
  await fits(page);
  await page.getByTestId('language').click();
  await expect(page.getByTestId('tab-transfers')).toHaveText('ট্রান্সফার');
  await page.getByTestId('transfer-link').click();
  await expect(page.getByTestId('transfer-state')).toHaveText('পথে আছে');
  await fits(page);
  await page.getByTestId('all-arrived').click();
  await page.getByTestId('receive').click();
  await expect(page.getByTestId('short-note')).toHaveCount(0); // nothing is short
  await page.getByTestId('receive-yes').click();
  await expect(page.getByTestId('transfer-state')).toHaveText('গৃহীত');
  await fits(page);
  expect(await level(second, 'Soap')).toBe(3000);
});

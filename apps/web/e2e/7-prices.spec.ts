import { expect, type Page } from '@playwright/test';
import { fits, signIn, test, World } from './world';

// Chapter 26: promotions (WS-075, WS-077) and many prices changed at once (WS-022).

const LIST: Record<string, string>[] = [
  { name: 'Miniket Rice 5 kg', nameBn: 'মিনিকেট চাল ৫ কেজি', category: 'Grocery', price: '450', barcodes: '8941100000017' },
  { name: 'Lentil 1 kg', category: 'Grocery', price: '10.37', barcodes: '8941100000024' },
  { name: 'T-shirt', category: 'Clothes', variant: 'Small', price: '350', barcodes: '8941100000048' },
  { name: 'T-shirt', category: 'Clothes', variant: 'Large', price: '380', barcodes: '8941100000055' },
  { name: 'Candy', category: 'Sweets', price: '0.40', barcodes: '8941100000062' },
];
async function shopWithProducts() {
  const world = await World.owner();
  await world.shop();
  await world.rows(LIST);
  return world;
}
// A moment some days from now, as a date-and-time field holds it in the shop's time (Dhaka).
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000 + 6 * 3_600_000).toISOString().slice(0, 16);
const promotions = (world: World) => world.call<any[]>('GET', '/promotions');
const promotion = async (world: World, name: string) => world.call<any>('GET', `/promotions/${(await promotions(world)).find((p) => p.name === name).id}`);
const variant = async (world: World, search: string, name = '') => (await world.find(search))[0].variants.find((v: any) => v.name === name);
const row = (page: Page, name: string) => page.locator(`[data-testid="promotion"][data-name="${name}"]`);
const find = async (page: Page, text: string) => {
  await page.getByTestId('find-product').fill(text);
  await page.getByTestId('find-go').click();
};

test('a promotion on named products: made with what is wrong said beside each field, listed, changed, deleted', async ({ page }) => {
  const world = await shopWithProducts();
  await signIn(page, world.email);
  await page.getByTestId('menu-promotions').click();
  await expect(page.getByTestId('empty')).toHaveText('No promotion here.');
  await page.getByTestId('new-promotion').click();

  // nothing typed
  await page.getByTestId('promotion-save').click();
  await expect(page.getByTestId('promotion-name-error')).toHaveText('Give it a name.');
  await expect(page.getByTestId('promotion-percent-error')).toHaveText('A whole number from 1 to 99.');
  await expect(page.getByTestId('covered-error')).toHaveText('Add at least one.');
  expect(await promotions(world)).toHaveLength(0);

  await page.getByTestId('promotion-name').fill('Ten off');
  await page.getByTestId('promotion-percent').fill('100');
  await page.getByTestId('startsAt').fill(inDays(2));
  await page.getByTestId('endsAt').fill(inDays(1));
  // found by name; nothing found; the same product twice
  await find(page, 'no such thing');
  await expect(page.getByTestId('none-found')).toHaveText('No product for that.');
  await find(page, 'T-shirt');
  await expect(page.getByTestId('found-row')).toHaveCount(1); // a product, not its two sizes
  await page.getByTestId('found-row').click();
  await find(page, '8941100000048'); // the Small one's barcode names the same product
  await page.getByTestId('found-row').click();
  await expect(page.getByTestId('promotion-said')).toHaveText('It is in the promotion already.');
  await find(page, 'Lentil');
  await page.getByTestId('found-row').click();
  await expect(page.getByTestId('covered-row')).toHaveCount(2);
  await page.getByTestId('promotion-save').click();
  await expect(page.getByTestId('promotion-percent-error')).toHaveText('A whole number from 1 to 99.');
  await expect(page.getByTestId('endsAt-error')).toHaveText('It must end after it starts.');
  expect(await promotions(world)).toHaveLength(0);

  const starts = inDays(2);
  await page.getByTestId('promotion-percent').fill('10');
  await page.getByTestId('startsAt').fill(starts);
  await page.getByTestId('endsAt').fill('');
  await page.getByTestId('promotion-save').click();
  await page.waitForURL(/\/promotions$/);
  await expect(row(page, 'Ten off').getByTestId('state')).toHaveText('Not started');
  await expect(row(page, 'Ten off').getByTestId('gives')).toHaveText('10% off 2 products');
  await expect(row(page, 'Ten off').getByTestId('ends')).toHaveText('until ended');
  let made = await promotion(world, 'Ten off');
  // the moment typed is that moment in Dhaka, whatever zone this browser is in
  expect(made).toMatchObject({ type: 'product_percent', percent: 10, priority: 100, status: 'pending', endsAt: null, startsAt: new Date(`${starts}:00+06:00`).toISOString() });
  expect(made.items.map((i: any) => i.name)).toEqual(['Lentil 1 kg', 'T-shirt']);

  // changed: it comes back as it was typed
  await row(page, 'Ten off').getByTestId('promotion-link').click();
  await expect(page.getByTestId('promotion-name')).toHaveValue('Ten off');
  await expect(page.getByTestId('promotion-percent')).toHaveValue('10');
  await expect(page.getByTestId('startsAt')).toHaveValue(starts);
  await expect(page.getByTestId('promotion-kind')).toHaveText('Percentage off named products');
  await expect(page.getByTestId('covered-row')).toHaveText([/Lentil 1 kg/, /T-shirt/]);
  await page.getByTestId('uncover-0').click();
  await page.getByTestId('promotion-percent').fill('15');
  await page.getByTestId('promotion-priority').fill('20');
  await page.getByTestId('endsAt').fill(inDays(9));
  await page.getByTestId('promotion-save').click();
  await page.waitForURL(/\/promotions$/);
  await expect(row(page, 'Ten off').getByTestId('gives')).toHaveText('15% off 1 product');
  made = await promotion(world, 'Ten off');
  expect(made).toMatchObject({ percent: 15, priority: 20, version: 2 });
  expect(made.items.map((i: any) => i.name)).toEqual(['T-shirt']);

  // someone else changes it meanwhile: this page's change is refused
  await row(page, 'Ten off').getByTestId('promotion-link').click();
  await world.call('PATCH', `/promotions/${made.id}`, { type: 'product_percent', name: 'Ten off', priority: 20, percent: 12, startsAt: made.startsAt, productIds: [made.items[0].productId], version: 2 });
  await page.getByTestId('promotion-percent').fill('50');
  await page.getByTestId('promotion-save').click();
  await expect(page.getByTestId('promotion-said')).toHaveText('Someone else changed this. Reload and try again.');
  expect((await promotion(world, 'Ten off')).percent).toBe(12);

  // deleted, from the list
  await page.getByTestId('back').click();
  await row(page, 'Ten off').getByTestId('remove-Ten off').click();
  await page.getByTestId('remove-Ten off-yes').click();
  await expect(page.getByTestId('empty')).toBeVisible();
  expect(await promotions(world)).toHaveLength(0);
});

test('special prices: a variant found, its price typed; running at once it cannot be changed, only ended', async ({ page }) => {
  const world = await shopWithProducts();
  await signIn(page, world.email);
  await page.goto('/promotions/new');
  await page.getByTestId('promotion-kind').selectOption('special_price');
  await expect(page.getByTestId('promotion-percent')).toHaveCount(0);
  await page.getByTestId('promotion-name').fill('Shirt week');
  await find(page, 'T-shirt');
  // a special price is a variant's: both sizes are offered, with what each costs now
  await expect(page.getByTestId('found-row')).toHaveText(['T-shirt · Small 350.00', 'T-shirt · Large 380.00']);
  await page.getByTestId('found-row').first().click();
  await expect(page.getByTestId('normal-price')).toHaveText('normally ৳ 350.00');
  await page.getByTestId('promotion-save').click();
  await expect(page.getByTestId('special-0-error')).toHaveText('Type the special price.');
  await page.getByTestId('special-0').fill('299.50');
  // it starts at the moment the page offered: now
  await page.getByTestId('promotion-save').click();
  await page.waitForURL(/\/promotions$/);
  await expect(row(page, 'Shirt week').getByTestId('state')).toHaveText('Running');
  await expect(row(page, 'Shirt week').getByTestId('gives')).toHaveText('1 special price');
  const made = await promotion(world, 'Shirt week');
  expect(made).toMatchObject({ type: 'special_price', percent: null, status: 'running' });
  expect(made.items.map((i: any) => [i.variantName, i.price, i.normalPrice])).toEqual([['Small', 29950, 35000]]);
  const small = await variant(world, 'T-shirt', 'Small');

  // running: read, not typed in; ended
  await row(page, 'Shirt week').getByTestId('promotion-link').click();
  await expect(page.getByTestId('locked')).toContainText('This promotion is running');
  await expect(page.getByTestId('promotion-name')).toBeDisabled();
  await expect(page.getByTestId('special-0')).toBeDisabled();
  await expect(page.getByTestId('special-0')).toHaveValue('299.50');
  await expect(page.getByTestId('promotion-save')).toHaveCount(0);
  await expect(page.getByTestId('find-product')).toHaveCount(0);
  await expect(page.getByTestId('promotion-remove')).toHaveCount(0);
  // the backend says the same to whoever asks without the page
  const patch = await page.request.patch(`/api/v1/promotions/${made.id}`, { data: { type: 'special_price', name: 'Mine', priority: 1, startsAt: made.startsAt, prices: [{ variantId: small.id, price: 1 }], version: 1 } });
  expect((await patch.json()).error).toBe('PROMOTION_NOT_PENDING');
  await page.getByTestId('promotion-end').click();
  await expect(page.getByTestId('promotion-end-yes')).toHaveText('Really end it?');
  await page.getByTestId('promotion-end-yes').click();
  await page.waitForURL(/\/promotions$/);
  await expect(row(page, 'Shirt week').getByTestId('state')).toHaveText('Over');
  expect((await promotion(world, 'Shirt week')).status).toBe('finished');
  await row(page, 'Shirt week').getByTestId('promotion-link').click();
  await expect(page.getByTestId('locked')).toContainText('This promotion is over');
  await expect(page.getByTestId('promotion-end')).toHaveCount(0);
});

test('categories and the whole sale; the list by state; ended from the list; who may', async ({ page }) => {
  const world = await shopWithProducts();
  const rice = (await world.find('Miniket'))[0];
  await world.call('POST', '/promotions', { type: 'product_percent', name: 'Next month', percent: 5, startsAt: new Date(Date.now() + 20 * 86_400_000).toISOString(), productIds: [rice.id] });
  await world.call('POST', '/promotions', { type: 'order_percent', name: 'Last month', percent: 50, startsAt: new Date(Date.now() - 40 * 86_400_000).toISOString(), endsAt: new Date(Date.now() - 10 * 86_400_000).toISOString() });
  await signIn(page, world.email);

  // categories: ticked
  await page.goto('/promotions/new');
  await page.getByTestId('promotion-kind').selectOption('category_percent');
  await page.getByTestId('promotion-name').fill('Grocery days');
  await page.getByTestId('promotion-percent').fill('7');
  await page.getByTestId('promotion-save').click();
  await expect(page.getByTestId('covered-error')).toHaveText('Tick at least one category.');
  await page.getByTestId('covers-Grocery').check();
  await page.getByTestId('covers-Sweets').check();
  await page.getByTestId('promotion-save').click();
  await page.waitForURL(/\/promotions$/);
  await expect(row(page, 'Grocery days').getByTestId('gives')).toHaveText('7% off 2 categories');
  expect((await promotion(world, 'Grocery days')).items.map((i: any) => i.name)).toEqual(['Grocery', 'Sweets']);

  // the whole sale: nothing to pick
  await page.getByTestId('new-promotion').click();
  await page.getByTestId('promotion-kind').selectOption('order_percent');
  await expect(page.getByTestId('covers-all')).toBeVisible();
  await expect(page.getByTestId('find-product')).toHaveCount(0);
  await page.getByTestId('promotion-name').fill('Eid');
  await page.getByTestId('promotion-percent').fill('3');
  await page.getByTestId('promotion-save').click();
  await page.waitForURL(/\/promotions$/);
  await expect(row(page, 'Eid').getByTestId('gives')).toHaveText('3%');
  expect(await promotion(world, 'Eid')).toMatchObject({ type: 'order_percent', percent: 3, status: 'running', items: [] });

  // by state
  await expect(page.getByTestId('promotion')).toHaveCount(4);
  await page.getByTestId('tab-running').click();
  await expect(page.getByTestId('promotion')).toHaveCount(2);
  await page.getByTestId('tab-pending').click();
  await expect(page.getByTestId('promotion')).toHaveText([/Next month/]);
  await page.getByTestId('tab-finished').click();
  await expect(page.getByTestId('promotion')).toHaveText([/Last month/]);
  // one that is over offers nothing; one not started only deleting; a running one only ending
  await expect(page.getByTestId('end-Last month')).toHaveCount(0);
  await expect(page.getByTestId('remove-Last month')).toHaveCount(0);
  await page.getByTestId('tab-all').click();
  await expect(page.getByTestId('remove-Eid')).toHaveCount(0);
  await expect(page.getByTestId('end-Next month')).toHaveCount(0);
  await page.getByTestId('end-Eid').click();
  await page.getByTestId('end-Eid-yes').click();
  await expect(row(page, 'Eid').getByTestId('state')).toHaveText('Over');
  expect((await promotion(world, 'Eid')).status).toBe('finished');

  // someone who may not edit promotions reads them and is offered nothing
  const keeper = await world.employee('Kamal', 'stock_keeper', '4444');
  await page.getByTestId('sign-out').click();
  await page.waitForURL(/\/sign-in/); // signing out leads there by itself: going there at the same moment cuts one of the two off
  await signIn(page, keeper);
  await page.getByTestId('menu-promotions').click();
  await expect(page.getByTestId('promotion')).toHaveCount(4);
  await expect(page.getByTestId('new-promotion')).toHaveCount(0);
  await expect(page.getByTestId('end-Grocery days')).toHaveCount(0);
  await expect(page.getByTestId('remove-Next month')).toHaveCount(0);
  await row(page, 'Next month').getByTestId('promotion-link').click();
  await expect(page.getByTestId('read-only')).toBeVisible();
  await expect(page.getByTestId('promotion-name')).toBeDisabled();
  await expect(page.getByTestId('promotion-save')).toHaveCount(0);
  await expect(page.getByTestId('promotion-remove')).toHaveCount(0);
  await page.goto('/promotions/new');
  await expect(page.getByTestId('not-allowed')).toBeVisible();
  await page.goto('/promotions/not-a-promotion');
  await expect(page.getByTestId('not-found')).toBeVisible();
  await page.goto('/products');
  await expect(page.getByTestId('product-row')).toHaveCount(4);
  await expect(page.getByTestId('change-prices')).toHaveCount(0);
  await page.goto('/products/prices');
  await expect(page.getByTestId('not-allowed')).toBeVisible();
});

test('many prices at once: shown before anything changes, a line left out, changed; a price that moved meanwhile stops it all', async ({ page }) => {
  const world = await shopWithProducts();
  const price = async (search: string, name = '') => (await variant(world, search, name)).price;
  const line = (text: string) => page.getByTestId('price-line').filter({ hasText: text });
  await signIn(page, world.email);
  await page.getByTestId('change-prices').click();
  await expect(page.getByTestId('preview')).toHaveCount(0);

  // nothing typed, and nothing that is no percentage
  for (const wrong of ['', '0', 'five', '2.555']) {
    await page.getByTestId('prices-by').fill(wrong);
    await page.getByTestId('prices-show').click();
    await expect(page.getByTestId('prices-by-error'), wrong).toHaveText('A percentage such as 5 or 2.5, above 0.');
  }
  await expect(page.getByTestId('preview')).toHaveCount(0);

  // every price raised by 5%: shown, to the poisha, and nothing has changed
  await page.getByTestId('prices-by').fill('5');
  await page.getByTestId('prices-show').click();
  await expect(page.getByTestId('will-change')).toHaveText('5 prices would change');
  await expect(line('Miniket Rice 5 kg').getByTestId('was')).toHaveText('450.00');
  await expect(line('Miniket Rice 5 kg').getByTestId('now')).toHaveText('472.50');
  await expect(line('Lentil 1 kg').getByTestId('now')).toHaveText('10.89'); // 10.37 and 5% of it, 0.5185, a half going up
  await expect(line('T-shirt · Large').getByTestId('now')).toHaveText('399.00');
  await expect(line('Candy').getByTestId('now')).toHaveText('0.42');
  expect(await price('Miniket')).toBe(45000);

  // rounded to 5 taka: the candy would be left with no price, and is said and left alone
  await page.getByTestId('prices-round').selectOption('500');
  await expect(page.getByTestId('preview')).toHaveCount(0); // what was shown belonged to the form as it was
  await page.getByTestId('prices-show').click();
  await expect(page.getByTestId('will-change')).toHaveText('4 prices would change');
  await expect(page.getByTestId('no-price')).toHaveText('1 would be left with no price and are not changed: Candy');
  await expect(line('Miniket Rice 5 kg').getByTestId('now')).toHaveText('475.00');
  await expect(line('Lentil 1 kg').getByTestId('now')).toHaveText('10.00');
  await expect(line('T-shirt · Small').getByTestId('now')).toHaveText('370.00');
  await expect(line('Candy')).toHaveCount(0);

  // one category, lowered by an amount; one line left out; changed after asking once more
  await page.getByTestId('prices-category').selectOption({ label: 'Clothes' });
  await page.getByTestId('prices-direction').selectOption('down');
  await page.getByTestId('prices-how').selectOption('amount');
  await page.getByTestId('prices-round').selectOption('1');
  await page.getByTestId('prices-show').click();
  await expect(page.getByTestId('prices-by-error')).toHaveText('An amount such as 10 or 2.50, above 0.');
  await page.getByTestId('prices-by').fill('30');
  await page.getByTestId('prices-show').click();
  await expect(page.getByTestId('price-line')).toHaveCount(2);
  await expect(line('T-shirt · Small').getByTestId('now')).toHaveText('320.00');
  await line('T-shirt · Large').getByTestId('price-tick').uncheck();
  await expect(page.getByTestId('will-change')).toHaveText('1 price would change');
  await expect(page.getByTestId('left-out')).toHaveText('1 left out by you');
  await expect(line('T-shirt · Large').getByTestId('now')).toHaveText('380.00');
  await page.getByTestId('prices-apply').click();
  await expect(page.getByTestId('prices-apply')).toHaveText('Really change 1 price?');
  expect(await price('T-shirt', 'Small')).toBe(35000); // asked, not done
  await page.getByTestId('prices-apply').click();
  await expect(page.getByTestId('prices-said')).toHaveText('1 price changed. Terminals take them at their next sync.');
  expect([await price('T-shirt', 'Small'), await price('T-shirt', 'Large'), await price('Miniket'), await price('Candy')]).toEqual([32000, 38000, 45000, 40]);
  await expect(page.getByTestId('preview')).toHaveCount(0);

  // only what matches a word; and a word that matches nothing
  await page.getByTestId('prices-category').selectOption('');
  await page.getByTestId('prices-direction').selectOption('up');
  await page.getByTestId('prices-search').fill('Lentil');
  await page.getByTestId('prices-show').click();
  await expect(page.getByTestId('price-line')).toHaveText([/Lentil 1 kg/]);
  await expect(line('Lentil 1 kg').getByTestId('now')).toHaveText('40.37');
  await page.getByTestId('prices-search').fill('no such thing');
  await page.getByTestId('prices-show').click();
  await expect(page.getByTestId('will-change')).toHaveText('0 prices would change');
  await expect(page.getByTestId('prices-apply')).toHaveCount(0);

  // someone changes a price between the showing and the changing: nothing at all is changed
  await page.getByTestId('prices-search').fill('');
  await page.getByTestId('prices-category').selectOption({ label: 'Grocery' });
  await page.getByTestId('prices-by').fill('10'); // still: raised, by an amount
  await page.getByTestId('prices-show').click();
  await expect(page.getByTestId('will-change')).toHaveText('2 prices would change');
  await world.call('POST', '/products/batch/price', { items: [{ variantId: (await variant(world, 'Miniket')).id, price: 46000 }] });
  await page.getByTestId('prices-apply').click();
  await page.getByTestId('prices-apply').click();
  await expect(page.getByTestId('prices-said')).toHaveText('Someone changed one of these prices meanwhile. Nothing was changed. Show the new prices again.');
  expect([await price('Miniket'), await price('Lentil')]).toEqual([46000, 1037]);
  // shown again, it starts from the prices of now
  await page.getByTestId('prices-show').click();
  await expect(line('Miniket Rice 5 kg').getByTestId('was')).toHaveText('460.00');
  await expect(line('Miniket Rice 5 kg').getByTestId('now')).toHaveText('470.00'); // 460 + 10 taka
  await page.getByTestId('prices-apply').click();
  await page.getByTestId('prices-apply').click();
  await expect(page.getByTestId('prices-said')).toHaveText('2 prices changed. Terminals take them at their next sync.');
  expect([await price('Miniket'), await price('Lentil')]).toEqual([47000, 2037]);
});

test('promotions and prices in Bangla, and on a phone', async ({ page }) => {
  const world = await shopWithProducts();
  const rice = (await world.find('Miniket'))[0];
  await world.call('POST', '/promotions', { type: 'product_percent', name: 'Next month', percent: 5, startsAt: new Date(Date.now() + 20 * 86_400_000).toISOString(), productIds: [rice.id] });
  await page.setViewportSize({ width: 390, height: 800 });
  await signIn(page, world.email);
  await page.getByTestId('language').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'bn');

  await page.goto('/promotions');
  await expect(page.getByTestId('menu-promotions')).toHaveText('প্রমোশন');
  await expect(row(page, 'Next month').getByTestId('state')).toHaveText('শুরু হয়নি');
  await expect(row(page, 'Next month').getByTestId('gives')).toHaveText('5% 1টি পণ্যে');
  await fits(page);
  await row(page, 'Next month').getByTestId('promotion-link').click();
  // a product with two names is called by its Bangla one
  await expect(page.getByTestId('covered-row')).toContainText('মিনিকেট চাল ৫ কেজি');
  await page.getByTestId('promotion-percent').fill('');
  await page.getByTestId('promotion-save').click();
  await expect(page.getByTestId('promotion-percent-error')).toHaveText('1 থেকে 99 পর্যন্ত একটি পূর্ণ সংখ্যা।');
  await fits(page);
  await page.goto('/promotions/new');
  await page.getByTestId('promotion-kind').selectOption('special_price');
  await find(page, 'T-shirt');
  await page.getByTestId('found-row').first().click();
  await fits(page);

  await page.goto('/products/prices');
  await page.getByTestId('prices-by').fill('5');
  await page.getByTestId('prices-show').click();
  await expect(page.getByTestId('will-change')).toHaveText('5টি দাম বদলাবে');
  await expect(page.getByTestId('price-line').filter({ hasText: 'মিনিকেট চাল ৫ কেজি' }).getByTestId('now')).toHaveText('472.50');
  await fits(page);
  await page.getByTestId('prices-apply').click();
  await expect(page.getByTestId('prices-apply')).toHaveText('সত্যিই 5টি দাম বদলাবেন?');
  await fits(page);
});

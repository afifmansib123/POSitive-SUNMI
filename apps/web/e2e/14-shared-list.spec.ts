import { expect, type Page } from '@playwright/test';
import { fits, signIn, test, World } from './world';

// Chapter 38: the shared product list (HQ-004 to HQ-007, HQ-010, HQ-012). The owner keeps one
// list, in the first shop, and pushes it into the other; every push is a task with its figures.
//
// Worked out by hand, before the page was opened:
//   the list (first shop)   Soap 40.00 [8931000000011]; Rice, 1 kg 90.00 [..28] and 5 kg 420.00 [..35];
//                           Tea 120.00 [..42], short code TEA                       3 products
//   the second shop         "Lux bar" 45.00 with the soap's barcode; "Own thing" 7.00, short code TEA
//   a first push            Rice and Tea made (2); Soap tied to "Lux bar" (1); Tea cannot have its
//                           short code, which is "Own thing"'s (1 thing not done)   4 products, 3 tied
//   soap to 44.00 in the list, pushed without prices: nothing differs, 3 as they were, the shop still at 40.00
//                           pushed with prices: 1 changed, 2 as they were, the shop at 44.00
const row = (name: string, more: Record<string, string>) => ({ name, category: 'Grocery', ...more });
async function shops() {
  const world = await World.owner();
  const first = await world.shop('First Shop');
  await world.rows([
    row('Soap', { price: '40.00', barcodes: '8931000000011' }),
    row('Rice', { variant: '1 kg', price: '90.00', barcodes: '8931000000028' }),
    row('Rice', { variant: '5 kg', price: '420.00', barcodes: '8931000000035' }),
    row('Tea', { price: '120.00', barcodes: '8931000000042', shortCode: 'TEA' }),
  ]);
  const second = await world.shop('Second Shop');
  await world.rows([row('Lux bar', { price: '45.00', barcodes: '8931000000011' }), row('Own thing', { price: '7.00', barcodes: '8931000000998', shortCode: 'TEA' })]);
  const inShop = async <T>(shop: { id: string }, work: () => Promise<T>) => { world.shopId = shop.id; return work(); };
  const price = async (shop: { id: string }, name: string) => inShop(shop, async () => (await world.find(name))[0]?.variants[0]?.price as number | undefined);
  return { world, first, second, inShop, price };
}
const toList = async (page: Page, email: string) => {
  await signIn(page, email);
  await page.waitForURL(/\/shops$/);
  await page.getByTestId('to-owner').click();
  await page.getByTestId('to-catalogue').click();
  await expect(page.locator('h1')).toHaveText('The shared product list');
};
const COUNTS = (made: number, tied: number, changed: number, same: number, off: number, not: number) =>
  `${made} made, ${tied} tied to one the shop had, ${changed} changed, ${same} as they were, ${off} taken off sale, ${not} not done.`;

test('the list is checked, pushed into the second shop, and followed; a price changed in the list arrives with the next push', async ({ page }) => {
  const { world, first, second, inShop, price } = await shops();
  await toList(page, world.email);
  await expect(page.getByTestId('list-source').locator('h2')).toHaveText(`The list is kept in First Shop (${first.code})`);
  await expect(page.getByTestId('list-size')).toHaveText('3 products in the list.');
  await expect(page.getByTestId(`tied-${second.code}`)).toHaveText('Tied to the list: 0 of its 2.');
  await expect(page.getByTestId(`last-${second.code}`)).toHaveText('Nothing has been pushed into this shop yet.');
  await expect(page.getByTestId('no-pushes')).toBeVisible();

  // a check: what would happen, and nothing has
  await page.getByTestId(`check-${second.code}`).click();
  await expect(page.getByTestId(`checked-${second.code}`)).toHaveText(`A push of the 3 products would do this, and has done nothing yet: ${COUNTS(2, 1, 0, 0, 0, 0)}`);
  await expect(page.getByTestId(`check-faults-${second.code}-row`).locator('td')).toHaveText(['Tea', 'Short code TEA is another product\'s in the shop. The product was pushed without it.']);
  expect(await inShop(second, () => world.total())).toBe(2);

  // the push, followed to its end
  await page.getByTestId(`push-${second.code}`).click();
  await expect(page.getByTestId(`last-${second.code}`)).toContainText(`with prices: ${COUNTS(2, 1, 0, 0, 0, 0)}`);
  await expect(page.getByTestId(`tied-${second.code}`)).toHaveText('Tied to the list: 3 of its 4.');
  await expect(page.getByTestId(`faults-${second.code}-row`).locator('td').first()).toHaveText('Tea');
  await expect(page.getByTestId(`checked-${second.code}`)).toHaveCount(0);
  await expect(page.getByTestId('pushes-row')).toHaveCount(1);
  expect((await page.getByTestId('pushes-row').locator('td').allInnerTexts()).slice(1)).toEqual([`Second Shop (${second.code})`, 'Yes', 'Done', '2', '1', '0', '0', '0', '1']);
  // read back from the second shop: the list's products, the soap under the list's name and price
  expect(await inShop(second, () => world.total())).toBe(4);
  expect(await inShop(second, async () => (await world.find('Lux bar')).length)).toBe(0);
  expect(await price(second, 'Soap')).toBe(4000);
  expect(await inShop(second, async () => (await world.find('Rice'))[0].variants.map((v: any) => [v.name, v.price]).sort())).toEqual([['1 kg', 9000], ['5 kg', 42000]]);
  expect(await price(second, 'Own thing')).toBe(700);

  // a central price change: 44.00 in the list
  const soap = await inShop(first, async () => (await world.find('Soap'))[0].variants[0]);
  await inShop(first, () => world.call('PATCH', `/variants/${soap.id}`, { version: soap.version, price: 4400 }));
  // without prices the shop keeps its own
  await page.getByTestId(`prices-${second.code}`).uncheck();
  await page.getByTestId(`push-${second.code}`).click();
  await expect(page.getByTestId(`last-${second.code}`)).toContainText(`without prices: ${COUNTS(0, 0, 0, 3, 0, 0)}`);
  expect(await price(second, 'Soap')).toBe(4000);
  // with prices it is the list's
  await page.getByTestId(`prices-${second.code}`).check();
  await page.getByTestId(`check-${second.code}`).click();
  await expect(page.getByTestId(`checked-${second.code}`)).toContainText(COUNTS(0, 0, 1, 2, 0, 0));
  await page.getByTestId(`push-${second.code}`).click();
  await expect(page.getByTestId(`last-${second.code}`)).toContainText(`with prices: ${COUNTS(0, 0, 1, 2, 0, 0)}`);
  expect(await price(second, 'Soap')).toBe(4400);
  await expect(page.getByTestId('pushes-row')).toHaveCount(3);

  // in the second shop the product says where it comes from; the shop's own product does not
  const tied = await inShop(second, async () => (await world.find('Soap'))[0].id as string);
  const own = await inShop(second, async () => (await world.find('Own thing'))[0].id as string);
  await page.getByTestId('to-owner').click();
  await page.getByTestId(`enter-${second.code}`).click();
  await page.waitForURL(/\/products$/);
  await page.goto(`/products/${tied}`);
  await expect(page.getByTestId('from-list')).toContainText('tied to the owner\'s shared list');
  await page.goto(`/products/${own}`);
  await expect(page.getByTestId('back')).toBeVisible();
  await expect(page.getByTestId('from-list')).toHaveCount(0);
});

test('the list opens the shop that keeps it; one shop alone has nowhere to push; the page fits a phone and is the owner\'s only', async ({ page }) => {
  const { world, first, second } = await shops();
  await page.setViewportSize({ width: 390, height: 800 });
  await toList(page, world.email);
  await page.getByTestId(`push-${second.code}`).click();
  await expect(page.getByTestId(`last-${second.code}`)).toContainText('with prices:');
  await expect(page.getByTestId('pushes-row')).toHaveCount(1);
  await fits(page);
  await page.getByTestId('open-list').click();
  await page.waitForURL(/\/products$/);
  await expect(page.getByTestId('shop-name')).toContainText('First Shop');

  // an employee of the shop, however senior, is sent to the shop picker
  const manager = await (async () => { world.shopId = first.id; return world.employee('Web Manager', 'shop_manager', '5757'); })();
  await page.getByTestId('sign-out').click();
  await page.waitForURL(/\/sign-in/);
  await signIn(page, manager);
  await page.goto('/owner/catalogue');
  await page.waitForURL(/\/(shops|products)/);

  // an owner of one shop
  const alone = await World.owner();
  await alone.shop('Only Shop');
  await page.getByTestId('sign-out').click();
  await page.waitForURL(/\/sign-in/);
  await signIn(page, alone.email);
  await page.goto('/owner/catalogue');
  await expect(page.getByTestId('no-other-shop')).toBeVisible();
  await expect(page.getByTestId('list-size')).toHaveText('0 products in the list.');
});

// At the size of the pilot shop: the 20,000 products of chapter 11's catalogue (26,667 things
// to sell, 36,667 barcodes), pushed into a shop that has none, and pushed again.
test('20,000 products pushed into an empty shop, and pushed again with nothing to do', async ({ page }) => {
  test.setTimeout(15 * 60_000);
  const world = await World.owner();
  const first = await world.shop('Big List');
  const WORDS = ['Rice', 'Lentil', 'Oil', 'Soap', 'Tea', 'Biscuit', 'Milk', 'Salt', 'Sugar', 'Noodles', 'Juice', 'Shampoo'];
  const all: Record<string, string>[] = [];
  let code = 8950000000000;
  for (let i = 0; i < 20_000; i++) {
    for (const [s, size] of (i % 3 === 0 ? ['Small', 'Large'] : ['']).entries()) {
      const carton = s === 0 && i % 2 === 0;
      all.push({ name: `${WORDS[i % 12]} ${i + 1}`, category: WORDS[i % 12]!, ...(size ? { variant: size } : {}), price: ((1000 + ((i * 37) % 50000) + s * 500) / 100).toFixed(2), barcodes: String(++code),
        ...(carton ? { packBarcode: String(++code + 10_000_000_000_000), packQuantity: '12' } : {}) });
    }
  }
  let from = Date.now();
  for (let i = 0; i < all.length; i += 500) await world.call('POST', '/products/import', { rows: all.slice(i, i + 500).map((r, n) => ({ row: i + n + 2, ...r })) });
  console.log(`REHEARSAL push: the list of ${all.length} rows made in ${((Date.now() - from) / 1000).toFixed(1)} s`);
  const second = await world.shop('Empty Shop');
  world.shopId = first.id;

  await toList(page, world.email);
  await expect(page.getByTestId('list-size')).toHaveText('20000 products in the list.');
  const pushed = async (what: string, counts: string) => {
    from = Date.now();
    await page.getByTestId(`push-${second.code}`).click();
    await expect(page.getByTestId(`last-${second.code}`)).toContainText(counts, { timeout: 600_000 });
    console.log(`REHEARSAL push: ${what} in ${((Date.now() - from) / 1000).toFixed(1)} s`);
  };
  from = Date.now();
  await page.getByTestId(`check-${second.code}`).click();
  await expect(page.getByTestId(`checked-${second.code}`)).toContainText(COUNTS(20000, 0, 0, 0, 0, 0), { timeout: 120_000 });
  console.log(`REHEARSAL push: checked in ${((Date.now() - from) / 1000).toFixed(1)} s`);
  await pushed('20,000 products into an empty shop', COUNTS(20000, 0, 0, 0, 0, 0));
  world.shopId = second.id;
  expect(await world.total()).toBe(20000);
  await pushed('the same list again', COUNTS(0, 0, 0, 20000, 0, 0));
  await expect(page.getByTestId(`tied-${second.code}`)).toHaveText('Tied to the list: 20000 of its 20000.');
});

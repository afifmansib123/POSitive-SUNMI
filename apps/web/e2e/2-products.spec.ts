import { expect, type Locator, type Page } from '@playwright/test';
import { World, signIn, test } from './world';

// Categories and units, then products: list, search, create, edit, variants, barcodes, on and
// off sale (WS-010 to WS-018, WS-022). Every answer the backend can give to what a manager does
// on these pages is produced here and read from the page.

const variant = (page: Page, name: string): Locator => page.locator(`[data-testid="variant"][data-name="${name}"]`);
const inRow = (row: Locator, what: string) => row.getByTestId(new RegExp(`^variant-[0-9a-f-]{36}-${what}$`));

test.describe('categories and units', () => {
  test('a category is made, renamed, given its VAT, moved and deleted; a taken name is refused', async ({ page }) => {
    const world = await World.owner();
    await world.shop();
    await signIn(page, world.email);
    await page.getByTestId('menu-categories').click();
    await expect(page.getByTestId('no-categories')).toBeVisible();

    // a name is needed
    await page.getByTestId('new-category-save').click();
    await expect(page.getByTestId('new-category-name-error')).toHaveText('Give it a name.');
    for (const [name, bn] of [['Rice', 'চাল'], ['Drinks', 'পানীয়'], ['Soap', '']] as const) {
      await page.getByTestId('new-category-name').fill(name);
      await page.getByTestId('new-category-name-bn').fill(bn);
      await page.getByTestId('new-category-save').click();
      await expect(page.locator(`[data-testid="category"][data-name="${name}"]`)).toBeVisible();
      await expect(page.getByTestId('new-category-name')).toHaveValue(''); // ready for the next
    }
    const names = () => page.getByTestId('category').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-name')));
    expect(await names()).toEqual(['Rice', 'Drinks', 'Soap']);

    // the same name in other letters is the same name
    await page.getByTestId('new-category-name').fill('RICE');
    await page.getByTestId('new-category-save').click();
    await expect(page.getByTestId('new-category-said')).toHaveText('A category with this name already exists.');

    // VAT: exempt for rice; the product page will show it
    await page.getByTestId('category-Rice-vat').selectOption({ label: 'Exempt' });
    await page.getByTestId('category-Rice-save').click();
    await expect(page.locator('[data-testid="category"][data-name="Rice"]').locator('[data-testid$="-said"]')).toHaveText('Saved');
    expect((await world.categories() as any[]).find((c) => c.name === 'Rice').vatItemId).toBeTruthy();

    // order: Soap up twice, Rice down
    await page.getByTestId('category-Soap-up').click();
    await expect.poll(names).toEqual(['Rice', 'Soap', 'Drinks']);
    await page.getByTestId('category-Rice-down').click();
    await expect.poll(names).toEqual(['Soap', 'Rice', 'Drinks']);
    expect((await world.categories()).map((c) => c.name)).toEqual(['Soap', 'Rice', 'Drinks']);

    // rename
    await page.getByTestId('category-Drinks-name').fill('Cold drinks');
    await page.getByTestId('category-Drinks-save').click();
    await expect(page.locator('[data-testid="category"][data-name="Cold drinks"]')).toBeVisible();

    // delete: asked once more on the button; a category with products stays
    await world.rows([{ name: 'Lux', category: 'Soap', price: '45' }]);
    await page.getByTestId('category-Soap-remove').click();
    await page.getByTestId('category-Soap-remove-no').click();
    await expect(page.locator('[data-testid="category"][data-name="Soap"]')).toBeVisible();
    await page.getByTestId('category-Soap-remove').click();
    await page.getByTestId('category-Soap-remove-yes').click();
    await expect(page.locator('[data-testid="category"][data-name="Soap"]').locator('[data-testid$="-said"]')).toHaveText('Move or delete the products in this category first.');
    await page.getByTestId('category-Cold drinks-remove').click();
    await page.getByTestId('category-Cold drinks-remove-yes').click();
    await expect.poll(names).toEqual(['Soap', 'Rice']);
  });

  test('a unit is made and changed; a unit in use cannot be deleted; a change made elsewhere is noticed', async ({ page }) => {
    const world = await World.owner();
    await world.shop();
    await world.rows([{ name: 'Rice', category: 'Grocery', price: '450' }]); // uses Piece
    await signIn(page, world.email);
    await page.goto('/categories');
    await expect(page.getByTestId('unit')).toHaveCount(5);

    await page.getByTestId('new-unit-save').click();
    await expect(page.getByTestId('new-unit-name-error')).toHaveText('Give it a name.');
    await expect(page.getByTestId('new-unit-symbol-error')).toHaveText('Give the unit a symbol, like pc or kg.');
    await page.getByTestId('new-unit-name').fill('Maund');
    await page.getByTestId('new-unit-name-bn').fill('মণ');
    await page.getByTestId('new-unit-symbol').fill('mon');
    await page.getByTestId('new-unit-grams').fill('37.3');
    await page.getByTestId('new-unit-save').click();
    await expect(page.getByTestId('new-unit-grams-error')).toHaveText('Grams are a whole number, like 1000.');
    await page.getByTestId('new-unit-grams').fill('37324');
    await page.getByTestId('new-unit-fractions').check();
    await page.getByTestId('new-unit-save').click();
    await expect(page.locator('[data-testid="unit"][data-symbol="mon"]')).toBeVisible();
    expect((await world.units() as any[]).find((u) => u.symbol === 'mon')).toMatchObject({ name: 'Maund', nameBn: 'মণ', allowsDecimal: true, gramsPerUnit: 37324 });

    await page.getByTestId('new-unit-name').fill('maund');
    await page.getByTestId('new-unit-symbol').fill('m2');
    await page.getByTestId('new-unit-save').click();
    await expect(page.getByTestId('new-unit-said')).toHaveText('A unit with this name already exists.');

    await page.getByTestId('unit-pc-remove').click();
    await page.getByTestId('unit-pc-remove-yes').click();
    await expect(page.locator('[data-testid="unit"][data-symbol="pc"]').locator('[data-testid$="-said"]')).toHaveText('Products still use this unit.');

    // someone else renames Dozen while this page shows the old version
    const dozen = (await world.units() as any[]).find((u) => u.symbol === 'dz');
    await world.call('PATCH', `/units/${dozen.id}`, { name: 'Dozen (12)', version: dozen.version });
    await page.getByTestId('unit-dz-name').fill('Dz');
    await page.getByTestId('unit-dz-save').click();
    const row = page.locator('[data-testid="unit"][data-symbol="dz"]');
    await expect(row.locator('[data-testid$="-said"]')).toContainText('Someone else changed this. Reload and try again.');
    await row.locator('[data-testid$="-reload"]').click();
    await expect(page.getByTestId('unit-dz-name')).toHaveValue('Dozen (12)');
    await page.getByTestId('unit-dz-remove').click();
    await page.getByTestId('unit-dz-remove-yes').click();
    await expect(page.getByTestId('unit')).toHaveCount(5);
  });
});

test.describe('one product', () => {
  test('a shop without categories is sent to make one first', async ({ page }) => {
    const world = await World.owner();
    await world.shop();
    await signIn(page, world.email);
    await expect(page.getByTestId('empty')).toContainText('This shop has no products yet.');
    await page.getByTestId('new-product').click();
    await expect(page.getByTestId('no-categories')).toContainText('The shop has no categories yet.');
    await page.getByTestId('no-categories').getByRole('link').click();
    await expect(page).toHaveURL(/\/categories$/);
  });

  test('a simple product: what is wrong is said beside the field, then it is made and listed', async ({ page }) => {
    const world = await World.owner();
    await world.shop();
    await world.category('Rice', 'চাল');
    await signIn(page, world.email);
    await page.getByTestId('new-product').click();

    await page.getByTestId('create').click();
    await expect(page.getByTestId('name-error')).toHaveText('Give the product a name.');
    await expect(page.getByTestId('variant-0-price-error')).toHaveText('Not an amount like 450.00.');
    await page.getByTestId('name').fill('Miniket Rice 5 kg');
    await page.getByTestId('name-bn').fill('মিনিকেট চাল ৫ কেজি');
    await page.getByTestId('brand').fill('Chashi');
    await page.getByTestId('short-code').fill('two words');
    for (const bad of ['12.345', '-5', '1e3', 'ten']) {
      await page.getByTestId('variant-0-price').fill(bad);
      await page.getByTestId('create').click();
      await expect(page.getByTestId('variant-0-price-error')).toBeVisible();
    }
    await expect(page.getByTestId('short-code-error')).toHaveText('A short code is 1 to 12 letters or digits.');
    await page.getByTestId('short-code').fill('mini5');
    await page.getByTestId('variant-0-price').fill('450.5');
    await page.getByTestId('variant-0-cost').fill('abc');
    await page.getByTestId('variant-0-barcode').fill('123');
    await page.getByTestId('create').click();
    await expect(page.getByTestId('variant-0-cost-error')).toHaveText('Not an amount like 450.00.');
    await expect(page.getByTestId('variant-0-barcode-error')).toHaveText('A barcode is 5 to 14 digits.');
    // sold by weight needs a weight unit
    await page.getByTestId('sold-by').selectOption('weight');
    await page.getByTestId('variant-0-cost').fill('410');
    await page.getByTestId('variant-0-barcode').fill('8941100000017');
    await page.getByTestId('create').click();
    await expect(page.getByTestId('unit-error')).toHaveText('A product sold by weight needs a weight unit (g or kg).');
    await page.getByTestId('sold-by').selectOption('piece');
    await page.getByTestId('create').click();

    // made: the page of the product itself
    await expect(page).toHaveURL(/\/products\/[0-9a-f-]{36}$/);
    await expect(page.getByTestId('product-title')).toHaveText('Miniket Rice 5 kg');
    await expect(page.getByTestId('short-code')).toHaveValue('MINI5');
    await expect(page.getByTestId('vat')).toHaveText("By the shop's VAT regime");
    const [made] = await world.find('MINI5');
    expect(made).toMatchObject({ name: 'Miniket Rice 5 kg', nameBn: 'মিনিকেট চাল ৫ কেজি', brand: 'Chashi', priceMethod: 'piece', status: 'on_sale' });
    expect(made.variants).toHaveLength(1);
    expect(made.variants[0]).toMatchObject({ name: '', price: 45050, cost: 41000, isDefault: true });
    expect(made.variants[0].barcodes.map((b: any) => b.code)).toEqual(['8941100000017']);

    // listed, with its price, no stock yet, its barcode
    await page.getByTestId('back').click();
    const row = page.getByTestId('product-row');
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('Miniket Rice 5 kg');
    await expect(row).toContainText('450.50');
    await expect(row.getByTestId('stock')).toHaveText('0 pc');
    await expect(row).toContainText('8941100000017');
    await expect(row.getByTestId('status')).toHaveText('On sale');

    // the same barcode on a second product: refused, naming who has it
    await page.getByTestId('new-product').click();
    await page.getByTestId('name').fill('Another rice');
    await page.getByTestId('variant-0-price').fill('1');
    await page.getByTestId('variant-0-barcode').fill('8941100000017');
    await page.getByTestId('create').click();
    await expect(page.getByTestId('create-problem')).toHaveText('This barcode already belongs to another product. It belongs to: Miniket Rice 5 kg');
    // and the same short code
    await page.getByTestId('variant-0-barcode').fill('');
    await page.getByTestId('short-code').fill('MINI5');
    await page.getByTestId('create').click();
    await expect(page.getByTestId('create-problem')).toHaveText('This short code is already used.');
    expect(await world.total()).toBe(1);
  });

  test('a product in several variants: each needs a name, one is the default', async ({ page }) => {
    const world = await World.owner();
    await world.shop();
    await world.category('Clothes');
    await signIn(page, world.email);
    await page.goto('/products/new');
    await page.getByTestId('name').fill('T-shirt');
    await page.getByTestId('variant-0-price').fill('350');
    await page.getByTestId('variant-more').click();
    await page.getByTestId('variant-1-price').fill('380');
    await page.getByTestId('create').click();
    await expect(page.getByTestId('variant-0-name-error')).toHaveText('With several variants each needs its own name.');
    await page.getByTestId('variant-0-name').fill('Small');
    await page.getByTestId('variant-1-name').fill('small');
    await page.getByTestId('create').click();
    await expect(page.getByTestId('variant-1-name-error')).toHaveText('With several variants each needs its own name.');
    await page.getByTestId('variant-1-name').fill('Large');
    await page.getByTestId('variant-1-default').check();
    // a third that is taken away again
    await page.getByTestId('variant-more').click();
    await page.getByTestId('variant-2-remove').click();
    await expect(page.getByTestId('variant-2')).toHaveCount(0);
    await page.getByTestId('create').click();
    await expect(page.getByTestId('product-title')).toHaveText('T-shirt');
    const [shirt] = await world.find('T-shirt');
    expect(shirt.variants.map((v: any) => [v.name, v.price, v.isDefault])).toEqual([['Large', 38000, true], ['Small', 35000, false]]);
    await expect(inRow(variant(page, 'Large'), 'is-default')).toBeVisible();
    await expect(inRow(variant(page, 'Small'), 'make-default')).toBeVisible();
  });

  test('editing: the product, its variants, its barcodes and packs; every refusal the backend has', async ({ page }) => {
    const world = await World.owner();
    await world.shop();
    await world.rows([
      { name: 'Cola 250 ml', category: 'Drinks', price: '25', cost: '20', barcodes: '8941100000062' },
      { name: 'Water 500 ml', category: 'Drinks', price: '15', barcodes: '8941100000079', shortCode: 'WATER' },
      { name: 'Onion', category: 'Vegetables', price: '85.50', unit: 'kg', soldBy: 'weight' },
    ]);
    const exempt = (await world.call<any[]>('GET', '/vat-items')).find((v) => v.name === 'Exempt');
    const vegetables = (await world.categories() as any[]).find((c) => c.name === 'Vegetables');
    await world.call('PATCH', `/categories/${vegetables.id}`, { vatItemId: exempt.id, version: vegetables.version });
    await signIn(page, world.email);
    await page.getByTestId('search').fill('cola');
    await page.getByTestId('find').click();
    await page.getByTestId('product-link').click();

    // ----- the product's own fields -----
    await page.getByTestId('name').fill('');
    await page.getByTestId('save-product').click();
    await expect(page.getByTestId('name-error')).toHaveText('Give the product a name.');
    await page.getByTestId('name').fill('Cola 250 ml can');
    await page.getByTestId('name-bn').fill('কোলা ২৫০ মিলি');
    await page.getByTestId('supplier-code').fill('FZ-250');
    await page.getByTestId('short-code').fill('water');
    await page.getByTestId('save-product').click();
    await expect(page.getByTestId('product-said')).toHaveText('This short code is already used.');
    await page.getByTestId('short-code').fill('COLA');
    await page.getByTestId('save-product').click();
    await expect(page.getByTestId('product-said')).toHaveText('Saved');
    await expect(page.getByTestId('product-title')).toHaveText('Cola 250 ml can');
    // the VAT follows the category that is picked
    await expect(page.getByTestId('vat')).toHaveText("By the shop's VAT regime");
    await page.getByTestId('category').selectOption({ label: 'Vegetables' });
    await expect(page.getByTestId('vat')).toHaveText('Exempt');
    await page.getByTestId('category').selectOption({ label: 'Drinks' });
    // an emptied field is emptied at the backend too
    await page.getByTestId('supplier-code').fill('');
    await page.getByTestId('save-product').click();
    await expect(page.getByTestId('product-said')).toHaveText('Saved');
    let [cola] = await world.find('COLA');
    expect(cola).toMatchObject({ name: 'Cola 250 ml can', nameBn: 'কোলা ২৫০ মিলি', supplierItemCode: null, shortCode: 'COLA' });

    // ----- the variant: price and cost -----
    const only = variant(page, '');
    await inRow(only, 'price').fill('27.5');
    await inRow(only, 'cost').fill('');
    await inRow(only, 'save').click();
    await expect(only.locator('[data-testid$="-said"]')).toHaveText('Saved');
    await expect(inRow(variant(page, ''), 'price')).toHaveValue('27.50');
    [cola] = await world.find('COLA');
    expect(cola.variants[0]).toMatchObject({ price: 2750, cost: null });
    // the last variant cannot go
    await inRow(variant(page, ''), 'remove').click();
    await inRow(variant(page, ''), 'remove-yes').click();
    await expect(page.getByTestId('variants-said')).toHaveText('A product must keep at least one variant.');

    // ----- barcodes -----
    const card = () => variant(page, '');
    await inRow(card(), 'new-barcode').fill('12');
    await inRow(card(), 'new-quantity').fill('lots');
    await inRow(card(), 'new-pack-price').fill('x');
    await inRow(card(), 'add-barcode').click();
    await expect(inRow(card(), 'new-barcode-error')).toHaveText('A barcode is 5 to 14 digits.');
    await expect(inRow(card(), 'new-quantity-error')).toHaveText('Not a quantity like 24 or 0.5.');
    await expect(inRow(card(), 'new-pack-price-error')).toHaveText('Not an amount like 450.00.');
    // someone else's barcode
    await inRow(card(), 'new-barcode').fill('8941100000079');
    await inRow(card(), 'new-quantity').fill('1');
    await inRow(card(), 'new-pack-price').fill('');
    await inRow(card(), 'add-barcode').click();
    await expect(card().locator('[data-testid$="-said"]')).toHaveText('This barcode already belongs to another product. It belongs to: Water 500 ml');
    // a carton of 24 with its own price
    await inRow(card(), 'new-barcode').fill('18941100000069');
    await inRow(card(), 'new-quantity').fill('24');
    await inRow(card(), 'new-pack-price').fill('576');
    await inRow(card(), 'add-barcode').click();
    await expect(page.locator('[data-testid="barcode"][data-code="18941100000069"]').getByTestId('pack')).toHaveText('24 pc for ৳ 576.00');
    // a six-pack without a price of its own: six times the price, worked out by the pricing package
    await inRow(card(), 'new-barcode').fill('28941100000066');
    await inRow(card(), 'new-quantity').fill('6');
    await inRow(card(), 'add-barcode').click();
    await expect(page.locator('[data-testid="barcode"][data-code="28941100000066"]').getByTestId('pack')).toHaveText('6 pc for ৳ 165.00');
    // none typed: the shop's own barcode is made
    await inRow(card(), 'add-barcode').click();
    await expect(page.getByTestId('barcode')).toHaveCount(4);
    [cola] = await world.find('COLA');
    const codes = cola.variants[0].barcodes.map((b: any) => [b.code, b.quantity, b.packPrice]);
    expect(codes).toContainEqual(['18941100000069', 24000, 57600]);
    expect(codes).toContainEqual(['28941100000066', 6000, null]);
    const own = codes.find((c: any[]) => /^29\d{11}$/.test(c[0]));
    expect(own).toBeTruthy();
    // one is taken away
    await page.getByTestId('barcode-28941100000066-remove').click();
    await page.getByTestId('barcode-28941100000066-remove-yes').click();
    await expect(page.getByTestId('barcode')).toHaveCount(3);
    expect((await world.find('COLA'))[0].variants[0].barcodes).toHaveLength(3);

    // ----- a second variant, the default, deleting -----
    await page.getByTestId('add-variant').click();
    await expect(page.getByTestId('add-name-error')).toHaveText('With several variants each needs its own name.');
    await expect(page.getByTestId('add-price-error')).toHaveText('Not an amount like 450.00.');
    await page.getByTestId('add-name').fill('Bottle 1 l');
    await page.getByTestId('add-price').fill('90');
    await page.getByTestId('add-barcode').fill('8941100000086');
    await page.getByTestId('add-variant').click();
    await expect(variant(page, 'Bottle 1 l')).toBeVisible();
    await expect(page.getByTestId('add-name')).toHaveValue('');
    // the old one is still unnamed: saving it now asks for a name
    await inRow(variant(page, ''), 'save').click();
    await expect(inRow(variant(page, ''), 'name-error')).toHaveText('With several variants each needs its own name.');
    await inRow(variant(page, ''), 'name').fill('Can 250 ml');
    await inRow(variant(page, ''), 'save').click();
    await expect(variant(page, 'Can 250 ml')).toBeVisible();
    // the same name twice
    await page.getByTestId('add-name').fill('bottle 1 L');
    await page.getByTestId('add-price').fill('1');
    await page.getByTestId('add-variant').click();
    await expect(page.getByTestId('add-variant-said')).toContainText('this product already has a variant with that name');
    // the default cannot be deleted; make the other the default, then it can
    await inRow(variant(page, 'Can 250 ml'), 'remove').click();
    await inRow(variant(page, 'Can 250 ml'), 'remove-yes').click();
    await expect(page.getByTestId('variants-said')).toHaveText('Make another variant the default first.');
    await inRow(variant(page, 'Bottle 1 l'), 'make-default').click();
    await expect(inRow(variant(page, 'Bottle 1 l'), 'is-default')).toBeVisible();
    await inRow(variant(page, 'Bottle 1 l'), 'status').selectOption('off_sale');
    await inRow(variant(page, 'Bottle 1 l'), 'save').click();
    await inRow(variant(page, 'Can 250 ml'), 'remove').click();
    await inRow(variant(page, 'Can 250 ml'), 'remove-yes').click();
    await expect(variant(page, 'Can 250 ml')).toHaveCount(0);
    [cola] = await world.find('COLA');
    expect(cola.variants.map((v: any) => [v.name, v.price, v.isDefault, v.status])).toEqual([['Bottle 1 l', 9000, true, 'off_sale']]);

    // ----- a change made by someone else in the meantime -----
    await world.call('PATCH', `/products/${cola.id}`, { brand: 'Fizz', version: cola.version });
    await page.getByTestId('name').fill('Cola');
    await page.getByTestId('save-product').click();
    await expect(page.getByTestId('product-said')).toContainText('Someone else changed this. Reload and try again.');
    await page.getByTestId('product-reload').click();
    await expect(page.getByTestId('brand')).toHaveValue('Fizz');
    await expect(page.getByTestId('name')).toHaveValue('Cola 250 ml can'); // what was typed over the old version is gone, not saved
    await page.getByTestId('name').fill('Cola');
    await page.getByTestId('save-product').click();
    await expect(page.getByTestId('product-said')).toHaveText('Saved');
    expect((await world.find('COLA'))[0]).toMatchObject({ name: 'Cola', brand: 'Fizz' });

    // ----- a weighed product keeps its rule when edited -----
    await page.goto('/products?search=Onion');
    await page.getByTestId('product-link').click();
    await page.getByTestId('unit').selectOption({ label: 'Piece (pc)' });
    await page.getByTestId('save-product').click();
    await expect(page.getByTestId('unit-error')).toHaveText('A product sold by weight needs a weight unit (g or kg).');
    await expect(page.getByTestId('vat')).toHaveText('Exempt');

    // ----- deleting the product -----
    await page.goto(`/products/${cola.id}`);
    await page.getByTestId('delete-product').click();
    await page.getByTestId('delete-product-yes').click();
    await expect(page).toHaveURL(/\/products$/);
    await expect(page.getByTestId('count')).toHaveText('2 products');
    // its address is nobody's now; so is one that never was a product, and another shop's
    for (const path of [`/products/${cola.id}`, '/products/not-an-id', '/products/00000000-0000-4000-8000-000000000000']) {
      await page.goto(path);
      await expect(page.getByTestId('not-found')).toBeVisible();
    }
    // its barcode is free again
    await world.rows([{ name: 'New cola', category: 'Drinks', price: '30', barcodes: '18941100000069' }]);
    expect(await world.total()).toBe(3);
  });
});

test.describe('the list', () => {
  test('search, filters, pages, stock beside each variant, and many products on or off sale at once', async ({ page }) => {
    const world = await World.owner();
    await world.shop();
    await world.rows([
      { name: 'Miniket Rice', nameBn: 'মিনিকেট চাল', category: 'Rice', price: '450', barcodes: '8941100000017', shortCode: 'MINI' },
      { name: 'T-shirt', category: 'Clothes', variant: 'Small', price: '350', barcodes: '8941100000048' },
      { name: 'T-shirt', category: 'Clothes', variant: 'Large', price: '380', barcodes: '8941100000055 8941100000154' },
      { name: 'Onion', category: 'Vegetables', price: '85.50', unit: 'kg', soldBy: 'weight' },
      ...Array.from({ length: 116 }, (_, i) => ({ name: `Soap ${String(i + 1).padStart(3, '0')}`, category: 'Soap', price: '45' })),
    ]);
    const [shirt] = await world.find('T-shirt');
    const [onion] = await world.find('Onion');
    await world.call('PUT', `/stock-documents/${crypto.randomUUID()}`, { type: 'in', lines: [
      { variantId: shirt.variants.find((v: any) => v.name === 'Large').id, quantity: 7000, unitCost: 30000 },
      { variantId: onion.variants[0].id, quantity: 12500, unitCost: 7000 },
    ] });
    await signIn(page, world.email);

    // pages of 50, in the order of the names
    await expect(page.getByTestId('count')).toHaveText('119 products');
    await expect(page.getByTestId('page')).toHaveText('Page 1 of 3');
    await expect(page.getByTestId('product-row')).toHaveCount(50);
    await expect(page.getByTestId('previous')).toHaveCount(0);
    await page.getByTestId('next').click();
    await expect(page).toHaveURL(/page=2/);
    await page.getByTestId('next').click();
    await expect(page.getByTestId('page')).toHaveText('Page 3 of 3');
    await expect(page.getByTestId('product-row')).toHaveCount(19);
    await expect(page.getByTestId('next')).toHaveCount(0);
    await page.getByTestId('previous').click();
    await expect(page.getByTestId('page')).toHaveText('Page 2 of 3');
    // a page past the end is empty, not an error
    await page.goto('/products?page=99');
    await expect(page.getByTestId('empty')).toBeVisible();

    // one search box: English name, Bangla name, short code, a barcode
    const search = async (text: string) => { await page.goto('/products'); await page.getByTestId('search').fill(text); await page.getByTestId('search').press('Enter'); };
    for (const [text, found] of [['minik', 'Miniket Rice'], ['চাল', 'Miniket Rice'], ['mini', 'Miniket Rice'], ['8941100000154', 'T-shirt']] as const) {
      await search(text);
      await expect(page.getByTestId('product-row')).toHaveCount(1);
      await expect(page.getByTestId('product-link')).toHaveText(found);
    }
    await search('100%');
    await expect(page.getByTestId('empty')).toHaveText('No product matches.');
    await expect(page.getByTestId('search')).toHaveValue('100%'); // the search stays in the box and in the address

    // stock beside each variant, in the product's unit; more barcodes than one are counted
    await search('T-shirt');
    await expect(page.getByTestId('stock')).toHaveText(['0 pc', '7 pc']);
    await expect(page.getByTestId('product-row')).toContainText('+1 more');
    await search('Onion');
    await expect(page.getByTestId('stock')).toHaveText('12.5 kg');

    // filters, kept while paging
    await page.goto('/products');
    await page.getByTestId('filter-category').selectOption({ label: 'Soap' });
    await page.getByTestId('find').click();
    await expect(page.getByTestId('count')).toHaveText('116 products');
    await page.getByTestId('next').click();
    // Wait for the second page itself: the filter and the count below read the same on the first.
    // Without this the ticks further down could land on page one while page two was still coming
    // (seen on a slow machine, chapter 37: "50 selected" where 49 was expected).
    await expect(page.getByTestId('page')).toHaveText('Page 2 of 3');
    await expect(page.getByTestId('filter-category').locator('option:checked')).toHaveText('Soap');
    await expect(page.getByTestId('count')).toHaveText('116 products');

    // many at once: a page of soap off sale
    await page.getByTestId('tick-all').check();
    await expect(page.getByTestId('batch-count')).toHaveText('50 selected');
    await page.getByTestId('tick').first().uncheck();
    await expect(page.getByTestId('batch-count')).toHaveText('49 selected');
    await page.getByTestId('batch-off').click();
    await expect(page.getByTestId('list-said')).toHaveText('49 changed');
    await expect(page.getByTestId('status').first()).toHaveText('On sale');
    await expect(page.getByTestId('status').nth(1)).toHaveText('Off sale');
    await expect(page.getByTestId('batch')).toHaveCount(0);
    await page.goto('/products');
    await page.getByTestId('filter-status').selectOption('off_sale');
    await page.getByTestId('find').click();
    await expect(page.getByTestId('count')).toHaveText('49 products');
    // and back on sale
    await page.getByTestId('tick-all').check();
    await page.getByTestId('batch-on').click();
    await expect(page.getByTestId('list-said')).toHaveText('49 changed');
    await expect(page.getByTestId('empty')).toHaveText('No product matches.');
  });

  test('numbers are written the way the shop set them, and words in the language of the person', async ({ page }) => {
    const world = await World.owner();
    await world.shop();
    await world.rows([{ name: 'Gold chain', nameBn: 'সোনার চেইন', category: 'Jewellery', price: '125000.50' }]);
    await signIn(page, world.email);
    await expect(page.getByTestId('product-row')).toContainText('1,25,000.50'); // lakh grouping is the default
    await world.call('PUT', '/settings/format.grouping', { value: 'thousands', version: 0 });
    await world.call('PUT', '/settings/format.numerals', { value: 'bangla', version: 0 });
    await page.reload();
    await expect(page.getByTestId('product-row')).toContainText('১২৫,০০০.৫০');
    await page.getByTestId('language').click();
    await expect(page.getByTestId('product-link')).toHaveText('সোনার চেইন');
    await expect(page.getByTestId('count')).toHaveText('1টি পণ্য');
    await expect(page.getByTestId('status')).toHaveText('বিক্রয়ে আছে');
    // a refusal of the backend arrives in the same language
    await page.getByTestId('product-link').click();
    await page.getByTestId('short-code').fill('GOLD');
    await page.getByTestId('save-product').click();
    await expect(page.getByTestId('product-said')).toHaveText('সংরক্ষিত');
    const [chain] = await world.find('GOLD');
    await world.call('PATCH', `/products/${chain.id}`, { brand: 'x', version: chain.version });
    await page.getByTestId('save-product').click();
    await expect(page.getByTestId('product-said')).toContainText('অন্য কেউ এটি পরিবর্তন করেছে।');
  });
});

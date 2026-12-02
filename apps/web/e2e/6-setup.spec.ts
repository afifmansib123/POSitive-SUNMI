import { expect, type Page } from '@playwright/test';
import { fits, PASSWORD, signIn, test, unique, World } from './world';

// Chapter 25: the people of a shop and how the shop is set (WS-090 to WS-122, as far as one
// shop's setup goes): staff with PIN, roles and login; roles with permissions and limits; the
// shop's details; every setting; VAT items; payment methods; the terminals.

const employees = (world: World) => world.call<any[]>('GET', '/employees');
const roles = (world: World) => world.call<any[]>('GET', '/roles');
const said = (page: Page, at: string) => page.getByTestId(`${at}-said`);
// A world with the manager every shop has first (00001), so that the next employee is not it.
async function shopWithManager() {
  const world = await World.owner();
  await world.shop();
  const all = await roles(world);
  await world.call('POST', '/employees', { name: 'Manager', pin: '1111', roleIds: [all.find((r) => r.key === 'shop_manager').id] });
  return world;
}

test('staff: an employee is made, with what is wrong said beside each field; then renamed, given a role, a PIN and a login', async ({ page }) => {
  const world = await World.owner();
  await world.shop();
  await signIn(page, world.email);
  await page.getByTestId('menu-staff').click();
  await expect(page.getByTestId('employee')).toHaveCount(0);

  // nothing typed
  await page.getByTestId('new-employee-save').click();
  await expect(page.getByTestId('new-employee-name-error')).toHaveText('Give it a name.');
  await expect(page.getByTestId('new-employee-pin-error')).toHaveText('A PIN is 4 digits.');
  await expect(page.getByTestId('new-employee-roles-error')).toHaveText('Give at least one role.');
  expect(await employees(world)).toHaveLength(0);

  // the first employee of a shop is its manager
  await page.getByTestId('new-employee-name').fill('Rahim');
  await page.getByTestId('new-employee-pin').fill('12');
  await page.getByTestId('new-employee-role-shop_manager').check();
  await page.getByTestId('new-employee-save').click();
  await expect(page.getByTestId('new-employee-pin-error')).toHaveText('A PIN is 4 digits.');
  await page.getByTestId('new-employee-pin').fill('1111');
  await page.getByTestId('new-employee-save').click();
  await expect(said(page, 'new-employee')).toHaveText('Saved');
  await expect(page.getByTestId('employee-00001-no')).toHaveText('00001 · The manager');
  // the manager is never disabled or deleted: the page does not offer it
  await expect(page.getByTestId('employee-00001-status')).toHaveCount(0);
  await expect(page.getByTestId('employee-00001-remove')).toHaveCount(0);
  // a PIN is never shown again, not even as dots
  await expect(page.getByTestId('employee-00001-pin')).toHaveValue('');
  await expect(page.getByTestId('new-employee-name')).toHaveValue('');

  // a second: the same PIN is refused by the backend, in its words
  await page.getByTestId('new-employee-name').fill('Karim');
  await page.getByTestId('new-employee-pin').fill('1111');
  await page.getByTestId('new-employee-role-stock_keeper').check();
  await page.getByTestId('new-employee-save').click();
  await expect(said(page, 'new-employee')).toHaveText('Another employee already uses this PIN.');
  expect(await employees(world)).toHaveLength(1);
  // a login is a phone or an e-mail AND a password of eight characters
  await page.getByTestId('new-employee-pin').fill('2222');
  await page.getByTestId('new-employee-password').fill('short');
  await page.getByTestId('new-employee-save').click();
  await expect(page.getByTestId('new-employee-login-id-error')).toHaveText('A login needs both: the phone or e-mail, and a password.');
  await expect(page.getByTestId('new-employee-password-error')).toHaveText('A password has 8 characters or more.');
  await page.getByTestId('new-employee-login-id').fill('karim at the shop');
  await page.getByTestId('new-employee-password').fill('');
  await page.getByTestId('new-employee-save').click();
  await expect(page.getByTestId('new-employee-login-id-error')).toHaveText('Type a mobile number (01XXXXXXXXX) or an e-mail address.');
  await expect(page.getByTestId('new-employee-password-error')).toHaveText('A login needs both: the phone or e-mail, and a password.');
  const email = `${unique('karim')}@browser.test`.toLowerCase();
  await page.getByTestId('new-employee-login-id').fill(email);
  await page.getByTestId('new-employee-password').fill(PASSWORD);
  await page.getByTestId('new-employee-save').click();
  await expect(said(page, 'new-employee')).toHaveText('Saved');
  await expect(page.getByTestId('employee-00002-login')).toHaveText(email);
  await expect(page.getByTestId('employee-00002-login-id')).toHaveCount(0);

  // edited: a name, one more role; what is not typed (the PIN, the password) stays
  await page.getByTestId('employee-00002-name').fill('Karim Uddin');
  await page.getByTestId('employee-00002-role-cashier').check();
  await page.getByTestId('employee-00002-save').click();
  await expect(said(page, (await employees(world))[1].id)).toHaveText('Saved');
  const all = await roles(world);
  const karim = (await employees(world))[1];
  expect(karim).toMatchObject({ name: 'Karim Uddin', staffNo: '00002', status: 'enabled', login: { email, phone: null } });
  expect(karim.roleIds.map((id: string) => all.find((r) => r.id === id).key).sort()).toEqual(['cashier', 'stock_keeper']);
  // an employee keeps at least one role
  await page.getByTestId('employee-00002-role-cashier').uncheck();
  await page.getByTestId('employee-00002-role-stock_keeper').uncheck();
  await page.getByTestId('employee-00002-save').click();
  await expect(page.getByTestId('employee-00002-roles-error')).toHaveText('Give at least one role.');
  // a new PIN that another employee has
  await page.getByTestId('employee-00002-role-cashier').check();
  await page.getByTestId('employee-00002-pin').fill('1111');
  await page.getByTestId('employee-00002-save').click();
  await expect(said(page, karim.id)).toHaveText('Another employee already uses this PIN.');
  expect((await employees(world))[1].version).toBe(karim.version);

  // the login made here signs in, and the page is drawn for what the roles allow
  await page.getByTestId('sign-out').click();
  await page.waitForURL(/\/sign-in/); // signing out leads there by itself: going there at the same moment cuts one of the two off
  await signIn(page, email);
  await expect(page.getByTestId('person')).toHaveText('Karim Uddin');
  await expect(page.getByTestId('menu-staff')).toHaveCount(0);
  await expect(page.getByTestId('menu-shop')).toBeVisible();
});

test('a login given later, a password set again, an employee disabled while signed in, and deleted', async ({ page, browser }) => {
  const world = await shopWithManager();
  const all = await roles(world);
  await world.call('POST', '/employees', { name: 'Salma', pin: '2222', roleIds: [all.find((r) => r.key === 'stock_keeper').id] });
  await signIn(page, world.email);
  await page.goto('/staff');
  // picked and saved; done when the backend has it
  const setStatus = async (status: 'enabled' | 'disabled') => {
    await page.getByTestId('employee-00002-status').selectOption(status);
    await page.getByTestId('employee-00002-save').click();
    await expect.poll(async () => (await employees(world))[1].status).toBe(status);
    await expect(page.getByTestId('employee-00002-save')).toBeEnabled();
  };

  // a login for someone who has none
  const email = `${unique('salma')}@browser.test`.toLowerCase();
  await page.getByTestId('employee-00002-login-id').fill(email);
  await page.getByTestId('employee-00002-password').fill('first-password');
  await page.getByTestId('employee-00002-save').click();
  await expect(page.getByTestId('employee-00002-login')).toHaveText(email);

  // she signs in, in a browser of her own
  const hers = await browser.newContext();
  const her = await hers.newPage();
  await signIn(her, email, 'first-password');
  await expect(her.getByTestId('person')).toHaveText('Salma');

  // a new password: the old one is refused, the new one works
  await page.getByTestId('employee-00002-password').fill('second-password');
  await page.getByTestId('employee-00002-save').click();
  await expect(page.getByTestId('employee-00002-password')).toHaveValue('');
  const fresh = await browser.newContext();
  const again = await fresh.newPage();
  await again.goto('/sign-in');
  await again.getByTestId('login').fill(email);
  await again.getByTestId('password').fill('first-password');
  await again.getByTestId('sign-in').click();
  await expect(again.getByTestId('sign-in-problem')).toHaveText('Wrong phone, e-mail or password.');
  await again.getByTestId('password').fill('second-password');
  await again.getByTestId('sign-in').click();
  await again.waitForURL(/\/products/);
  await fresh.close();

  // deleting someone who is not disabled is refused
  await page.getByTestId('employee-00002-remove').click();
  await page.getByTestId('employee-00002-remove-yes').click();
  const salma = (await employees(world))[1];
  await expect(said(page, salma.id)).toHaveText('Only a disabled employee can be deleted.');

  // disabled: the page she has open leads nowhere in this shop, and no shop is offered
  await setStatus('disabled');
  await her.goto('/stock');
  await her.waitForURL(/\/shops/);
  await expect(her.getByTestId('no-shops')).toHaveText('This account belongs to no shop yet.');
  // what her page could still ask the backend is refused too
  expect((await (await her.request.get('/api/v1/products')).json()).error).toBe('NO_SHOP_ACCESS');

  // enabled again she is back; disabled and deleted she is gone from the list
  await setStatus('enabled');
  await her.goto('/stock');
  await expect(her.getByTestId('person')).toHaveText('Salma');
  await setStatus('disabled');
  await page.getByTestId('employee-00002-remove').click();
  await page.getByTestId('employee-00002-remove-yes').click();
  await expect(page.getByTestId('employee')).toHaveCount(1);
  expect(await employees(world)).toHaveLength(1);
  await her.goto('/stock');
  await expect(her.getByTestId('no-shops')).toBeVisible();
  await hers.close();
});

test('roles: made with what it may do and its limits, changed, deleted; a change made elsewhere is noticed', async ({ page }) => {
  const world = await shopWithManager();
  const catalogue = await world.call<Record<string, string[]>>('GET', '/permissions');
  const everything = Object.values(catalogue).flat().length;
  await signIn(page, world.email);
  await page.goto('/staff');
  await page.getByTestId('tab-roles').click();
  await expect(page.getByTestId('role')).toHaveCount(4);
  await expect(page.getByTestId('role-shop_manager-count')).toHaveText(`${everything} of ${everything} allowed`);
  // five until chapter 35, which lets a cashier add a customer at the till (POS and handheld)
  await expect(page.getByTestId('role-cashier-count')).toHaveText(`7 of ${everything} allowed`);
  // a permission is offered only where it exists: nobody sells from the back office
  await page.getByTestId('role-cashier-open').click();
  await expect(page.getByTestId('role-cashier-POS_SELL')).toBeChecked();
  await expect(page.getByTestId('role-cashier-HANDHELD_SELL')).toBeChecked();
  await expect(page.getByTestId('role-cashier-POS_REFUND')).not.toBeChecked();
  await expect(page.getByTestId('role-cashier-WEB_SELL')).toHaveCount(0);
  await expect(page.getByTestId('role-cashier-HANDHELD_OPEN_DRAWER')).toHaveCount(0);
  await expect(page.getByTestId('role-cashier-itemDiscountPercent')).toHaveValue('10');
  await expect(page.getByTestId('role-cashier-itemDiscountAmount')).toHaveValue('100.00');
  // a built-in role is not deleted
  await expect(page.getByTestId('role-cashier-remove')).toHaveCount(0);
  // the manager's limits are empty: no limit
  await page.getByTestId('role-shop_manager-open').click();
  await expect(page.getByTestId('role-shop_manager-orderDiscountAmount')).toHaveValue('');

  // a new role
  await page.getByTestId('new-role-open').click();
  await page.getByTestId('new-role-itemDiscountPercent').fill('150');
  await page.getByTestId('new-role-itemDiscountAmount').fill('a lot');
  await page.getByTestId('new-role-save').click();
  await expect(page.getByTestId('new-role-name-error')).toHaveText('Give it a name.');
  await expect(page.getByTestId('new-role-itemDiscountPercent-error')).toHaveText('A whole number from 0 to 100, or empty.');
  await expect(page.getByTestId('new-role-itemDiscountAmount-error')).toHaveText('An amount such as 200 or 200.50, or empty.');
  expect(await roles(world)).toHaveLength(4);
  await page.getByTestId('new-role-name').fill('Supervisor');
  await page.getByTestId('new-role-POS_REFUND').check();
  await page.getByTestId('new-role-WEB_REPORTS_VIEW').check();
  await page.getByTestId('new-role-itemDiscountPercent').fill('15');
  await page.getByTestId('new-role-itemDiscountAmount').fill('200.50');
  await page.getByTestId('new-role-orderDiscountPercent').fill('');
  await page.getByTestId('new-role-save').click();
  await expect(said(page, 'new-role')).toHaveText('Saved');
  let made = (await roles(world)).find((r) => r.name === 'Supervisor');
  expect(made).toMatchObject({ isSystem: false, permissions: ['POS_REFUND', 'WEB_REPORTS_VIEW'], itemDiscountPercent: 15, itemDiscountAmount: 20050, orderDiscountPercent: null, orderDiscountAmount: 0 });
  const id = `role-${made.key}`;
  await expect(page.getByTestId(`${id}-count`)).toHaveText(`2 of ${everything} allowed`);

  // changed
  await page.getByTestId(`${id}-open`).click();
  await page.getByTestId(`${id}-POS_REFUND`).uncheck();
  await page.getByTestId(`${id}-POS_SHIFT_CLOSE`).check();
  await page.getByTestId(`${id}-orderDiscountAmount`).fill('');
  await page.getByTestId(`${id}-save`).click();
  await expect(said(page, made.id)).toHaveText('Saved');
  made = (await roles(world)).find((r) => r.name === 'Supervisor');
  expect(made).toMatchObject({ permissions: ['POS_SHIFT_CLOSE', 'WEB_REPORTS_VIEW'], orderDiscountAmount: null, itemDiscountAmount: 20050 });

  // someone else changes it meanwhile: this page's change is refused, and the role can be loaded again
  await world.call('PATCH', `/roles/${made.id}`, { version: made.version, name: 'Shift supervisor' });
  await page.getByTestId(`${id}-name`).fill('Mine');
  await page.getByTestId(`${id}-save`).click();
  await expect(said(page, made.id)).toContainText('Someone else changed this. Reload and try again.');
  await page.getByTestId(`${made.id}-reload`).click();
  await expect(page.getByTestId(`${id}-name`)).toHaveValue('Shift supervisor');

  // a role someone holds is not deleted; free again, it is
  const held = await world.call('POST', '/employees', { name: 'Holder', pin: '2222', roleIds: [made.id] });
  await page.getByTestId(`${id}-open`).click();
  await page.getByTestId(`${id}-remove`).click();
  await page.getByTestId(`${id}-remove-yes`).click();
  await expect(said(page, made.id)).toHaveText('This role is still given to employees.');
  const cashier = (await roles(world)).find((r) => r.key === 'cashier');
  await world.call('PATCH', `/employees/${held.id}`, { version: held.version, roleIds: [cashier.id] });
  await page.getByTestId(`${id}-remove`).click();
  await page.getByTestId(`${id}-remove-yes`).click();
  await expect(page.getByTestId('role')).toHaveCount(4);
  expect(await roles(world)).toHaveLength(4);
});

test('who may: a stock keeper reads roles and the shop, changes nothing, and is not shown the staff', async ({ page }) => {
  const world = await shopWithManager();
  await world.call('POST', '/terminals', { serial: unique('D3'), name: 'Counter', deviceType: 'counter' });
  const keeper = await world.employee('Kamal', 'stock_keeper', '4444');
  await signIn(page, keeper);
  await expect(page.getByTestId('menu-staff')).toHaveCount(0);
  await page.goto('/staff');
  await expect(page.getByTestId('not-allowed')).toBeVisible();
  await expect(page.getByTestId('employee')).toHaveCount(0);
  await page.getByTestId('tab-roles').click();
  await expect(page.getByTestId('read-only')).toBeVisible();
  await expect(page.getByTestId('role')).toHaveCount(4);
  await expect(page.getByTestId('role-new')).toHaveCount(0);
  await page.getByTestId('role-cashier-open').click();
  await expect(page.getByTestId('role-cashier-name')).toBeDisabled();
  await expect(page.getByTestId('role-cashier-POS_SELL')).toBeDisabled();
  await expect(page.getByTestId('role-cashier-save')).toHaveCount(0);

  for (const [path, control, button] of [
    ['/shop', 'details-name', 'details-save'], ['/shop/settings', 'tax.regime', 'settings-save'], ['/shop/vat', 'vat-Standard 15%-rate', 'new-vat-save'],
    ['/shop/payments', 'method-Cash-name', 'new-method-save'], ['/shop/devices', 'device-T1-name', 'device-T1-save'],
  ] as const) {
    await page.goto(path);
    await expect(page.getByTestId('read-only'), path).toBeVisible();
    await expect(page.getByTestId(control), path).toBeDisabled();
    await expect(page.getByTestId(button), path).toHaveCount(0);
  }
  // and the backend refuses what the pages do not offer
  const put = await page.request.put('/api/v1/settings/tax.regime', { data: { value: 'trading_stage', version: 0 } });
  expect((await put.json()).error).toBe('NO_PERMISSION');
  const list = await page.request.get('/api/v1/employees');
  expect((await list.json()).error).toBe('NO_PERMISSION');
});

test("the shop's details: changed, a wrong BIN said, a detail taken away again", async ({ page }) => {
  const world = await World.owner();
  const shop = await world.shop('Corner Shop');
  await signIn(page, world.email);
  await page.getByTestId('menu-shop').click();
  await expect(page.getByTestId('details-code')).toHaveText(shop.code);
  await expect(page.getByTestId('details-name')).toHaveValue('Corner Shop');

  await page.getByTestId('details-name').fill('');
  await page.getByTestId('details-bin').fill('12345');
  await page.getByTestId('details-save').click();
  await expect(page.getByTestId('details-name-error')).toHaveText('Give it a name.');
  await expect(page.getByTestId('details-bin-error')).toHaveText('A BIN is 13 digits.');
  expect((await world.call('GET', '/shops/current')).version).toBe(1);

  await page.getByTestId('details-name').fill('Corner Shop Ltd');
  await page.getByTestId('details-nameBn').fill('কর্নার শপ');
  await page.getByTestId('details-address').fill('12 Lake Road, Dhaka');
  await page.getByTestId('details-phone').fill('01711000000');
  await page.getByTestId('details-bin').fill('0012345678901');
  await page.getByTestId('details-save').click();
  await expect(said(page, 'shop')).toHaveText('Saved');
  expect(await world.call('GET', '/shops/current')).toMatchObject({ code: shop.code, name: 'Corner Shop Ltd', nameBn: 'কর্নার শপ', address: '12 Lake Road, Dhaka', phone: '01711000000', bin: '0012345678901', version: 2 });
  // the frame above carries the new name at once
  await expect(page.getByTestId('shop-name')).toHaveText('Corner Shop Ltd');

  // emptied: taken away, not kept as an empty text
  await page.getByTestId('details-bin').fill('');
  await page.getByTestId('details-address').fill('  ');
  await page.getByTestId('details-save').click();
  await expect(said(page, 'shop')).toHaveText('Saved');
  expect(await world.call('GET', '/shops/current')).toMatchObject({ bin: null, address: null, phone: '01711000000', version: 3 });
  await page.reload();
  await expect(page.getByTestId('details-bin')).toHaveValue('');
  await expect(page.getByTestId('details-phone')).toHaveValue('01711000000');
});

test('settings: every one has a control; the changed ones are saved, a wrong value is said, a change made elsewhere is refused by itself', async ({ page }) => {
  const world = await World.owner();
  await world.shop();
  const value = async (key: string) => (await world.call<any[]>('GET', '/settings')).find((s) => s.key === key);
  const all = await world.call<any[]>('GET', '/settings');
  await signIn(page, world.email);
  await page.goto('/shop');
  await page.getByTestId('tab-settings').click();
  // the page knows every setting the backend has
  await expect(page.getByTestId('setting-unknown')).toHaveCount(0);
  for (const s of all) await expect(page.getByTestId(s.key), s.key).toBeVisible();
  await expect(page.getByTestId('tax.buyer_details_threshold')).toHaveValue('25000.00');
  await expect(page.getByTestId('stock.oversell_policy').locator('option:checked')).toHaveText('Sell, and warn the cashier');
  await expect(page.getByTestId('payment.cash_rounding_unit').locator('option:checked')).toHaveText('1 taka');

  await page.getByTestId('settings-save').click();
  await expect(page.getByTestId('settings-said')).toHaveText('Nothing was changed.');

  // one wrong value: said beside it, and nothing at all is sent
  await page.getByTestId('selling.request_timeout_seconds').fill('99');
  await page.getByTestId('stock.oversell_policy').selectOption('block');
  await page.getByTestId('settings-save').click();
  await expect(page.getByTestId('selling.request_timeout_seconds-error')).toHaveText('A whole number from 1 to 30.');
  expect(await value('stock.oversell_policy')).toMatchObject({ value: 'warn', version: 0 });
  await page.getByTestId('tax.buyer_details_threshold').fill('thirty thousand');
  await page.getByTestId('selling.request_timeout_seconds').fill('8');
  await page.getByTestId('settings-save').click();
  await expect(page.getByTestId('tax.buyer_details_threshold-error')).toHaveText('An amount such as 25000 or 25000.50.');

  // right: each changed setting saved once, the others untouched
  await page.getByTestId('tax.buyer_details_threshold').fill('30000.50');
  await page.getByTestId('payment.cash_rounding_unit').selectOption('1');
  await page.getByTestId('selling.auto_print_receipt').selectOption('no');
  await page.getByTestId('scale.weight_label_prefix').selectOption('21');
  await page.getByTestId('settings-save').click();
  await expect(page.getByTestId('settings-said')).toHaveText('6 settings saved. Terminals take them at their next sync.');
  expect(await value('selling.request_timeout_seconds')).toMatchObject({ value: 8, version: 1 });
  expect(await value('stock.oversell_policy')).toMatchObject({ value: 'block', version: 1 });
  expect(await value('tax.buyer_details_threshold')).toMatchObject({ value: 3000050, version: 1 });
  expect(await value('payment.cash_rounding_unit')).toMatchObject({ value: 1, version: 1 });
  expect(await value('selling.auto_print_receipt')).toMatchObject({ value: false, version: 1 });
  // a prefix is text, also when it is all digits (chapter 21)
  expect(await value('scale.weight_label_prefix')).toMatchObject({ value: '21', version: 1 });
  expect(await value('tax.regime')).toMatchObject({ value: 'standard', version: 0 });
  await expect(page.getByTestId('tax.buyer_details_threshold')).toHaveValue('30000.50');
  // saved again without a change: nothing to do
  await page.getByTestId('settings-save').click();
  await expect(page.getByTestId('settings-said')).toHaveText('Nothing was changed.');

  // someone else changes one setting meanwhile: that one is refused, the other is saved
  await world.call('PUT', '/settings/receipt.language', { value: 'en', version: 0 });
  await page.getByTestId('receipt.language').selectOption('bn');
  await page.getByTestId('tax.regime').selectOption('trading_stage');
  await page.getByTestId('settings-save').click();
  await expect(page.getByTestId('settings-said')).toHaveText('1 could not be saved. Look beside each.');
  await expect(page.getByTestId('receipt.language-error')).toHaveText('Someone else changed this. Reload and try again.');
  expect(await value('tax.regime')).toMatchObject({ value: 'trading_stage', version: 1 });
  expect(await value('receipt.language')).toMatchObject({ value: 'en', version: 1 });
  // what was picked is still there, and now goes through: the page holds the version of today
  await expect(page.getByTestId('receipt.language')).toHaveValue('bn');
  await page.getByTestId('settings-save').click();
  await expect(page.getByTestId('settings-said')).toHaveText('1 setting saved. Terminals take them at their next sync.');
  expect(await value('receipt.language')).toMatchObject({ value: 'bn', version: 2 });

  // how numbers are written changes how this app writes them, at once
  await world.rows([{ name: 'Rice', category: 'Grocery', price: '450', barcodes: '8941100000017' }]);
  await page.getByTestId('format.numerals').selectOption('bangla');
  await page.getByTestId('settings-save').click();
  await expect(page.getByTestId('settings-said')).toContainText('1 setting saved');
  await page.getByTestId('menu-products').click();
  await expect(page.getByTestId('product-row')).toContainText('৪৫০.০০');
});

test('VAT items: made, a rate to the hundredth of a percent, exempt by itself, changed, deleted unless a category uses it', async ({ page }) => {
  const world = await World.owner();
  await world.shop();
  const items = () => world.call<any[]>('GET', '/vat-items');
  await signIn(page, world.email);
  await page.goto('/shop/vat');
  await expect(page.getByTestId('vat-item')).toHaveCount(3);
  await expect(page.getByTestId('vat-Standard 15%-rate')).toHaveValue('15');
  await expect(page.getByTestId('vat-Trading stage 7.5%-rate')).toHaveValue('7.5');
  // the exempt item has no rate to type, and a built-in item no button to delete it
  await expect(page.getByTestId('vat-Exempt-rate')).toHaveCount(0);
  await expect(page.getByTestId('vat-Exempt-exempt')).toHaveText('Exempt');
  await expect(page.getByTestId('vat-Standard 15%-remove')).toHaveCount(0);

  await page.getByTestId('new-vat-save').click();
  await expect(page.getByTestId('new-vat-name-error')).toHaveText('Give it a name.');
  await expect(page.getByTestId('new-vat-rate-error')).toHaveText('A rate such as 15 or 7.5, from 0 to 100.');
  await page.getByTestId('new-vat-name').fill('Reduced');
  for (const wrong of ['101', '7.555', '-5', 'five']) {
    await page.getByTestId('new-vat-rate').fill(wrong);
    await page.getByTestId('new-vat-save').click();
    await expect(page.getByTestId('new-vat-rate-error'), wrong).toHaveText('A rate such as 15 or 7.5, from 0 to 100.');
  }
  expect(await items()).toHaveLength(3);
  await page.getByTestId('new-vat-rate').fill('5.25');
  await page.getByTestId('new-vat-sd').fill('10');
  await page.getByTestId('new-vat-name-bn').fill('হ্রাসকৃত');
  await page.getByTestId('new-vat-save').click();
  await expect(said(page, 'new-vat')).toHaveText('Saved');
  expect((await items()).find((v) => v.name === 'Reduced')).toMatchObject({ nameBn: 'হ্রাসকৃত', rate: 525, sdRate: 1000, exempt: false, isSystem: false });

  // the same name again
  await page.getByTestId('new-vat-name').fill('reduced');
  await page.getByTestId('new-vat-rate').fill('5');
  await page.getByTestId('new-vat-save').click();
  await expect(said(page, 'new-vat')).toHaveText('A VAT item with this name already exists.');

  // exempt: no rate is asked
  await page.getByTestId('new-vat-name').fill('Books');
  await page.getByTestId('new-vat-exempt').check();
  await expect(page.getByTestId('new-vat-rate')).toHaveCount(0);
  await page.getByTestId('new-vat-save').click();
  await expect(said(page, 'new-vat')).toHaveText('Saved');
  expect((await items()).find((v) => v.name === 'Books')).toMatchObject({ rate: 0, sdRate: 0, exempt: true });
  await expect(page.getByTestId('vat-Books-exempt')).toHaveText('Exempt');

  // the government changes the standard rate
  const standardId = (await items()).find((v) => v.key === 'standard').id;
  await page.getByTestId('vat-Standard 15%-rate').fill('10');
  await page.getByTestId('vat-Standard 15%-save').click();
  await expect(said(page, standardId)).toHaveText('Saved');
  expect((await items()).find((v) => v.key === 'standard')).toMatchObject({ rate: 1000, name: 'Standard 15%', exempt: false });

  // an item a category uses stays; the other goes
  const reduced = (await items()).find((v) => v.name === 'Reduced');
  await world.call('POST', '/categories', { name: 'Medicine', vatItemId: reduced.id });
  await page.getByTestId('vat-Reduced-remove').click();
  await page.getByTestId('vat-Reduced-remove-yes').click();
  await expect(said(page, reduced.id)).toHaveText('Categories still use this VAT item.');
  await page.getByTestId('vat-Books-remove').click();
  await page.getByTestId('vat-Books-remove-yes').click();
  await expect(page.getByTestId('vat-item')).toHaveCount(4);
  expect((await items()).map((v) => v.name).sort()).toEqual(['Exempt', 'Reduced', 'Standard 15%', 'Trading stage 7.5%']);
});

test('payment methods: cash is only renamed and moved; a method is made with its fee typed, changed, switched off, deleted', async ({ page }) => {
  const world = await World.owner();
  await world.shop();
  const methods = () => world.call<any[]>('GET', '/payment-methods');
  await signIn(page, world.email);
  await page.goto('/shop/payments');
  await expect(page.getByTestId('method')).toHaveCount(1);
  await expect(page.getByTestId('method-Cash-type')).toHaveText('Cash');
  for (const control of ['fee', 'enabled', 'reference', 'fee-back', 'remove']) await expect(page.getByTestId(`method-Cash-${control}`), control).toHaveCount(0);

  // a new one: the fee is not guessed
  await page.getByTestId('new-method-save').click();
  await expect(page.getByTestId('new-method-name-error')).toHaveText('Give it a name.');
  await expect(page.getByTestId('new-method-fee-error')).toHaveText('Type the fee, 0 if there is none.');
  await page.getByTestId('new-method-name').fill('bKash (printed QR)');
  await page.getByTestId('new-method-name-bn').fill('বিকাশ');
  await page.getByTestId('new-method-fee').fill('1.855');
  await page.getByTestId('new-method-position').fill('0');
  await page.getByTestId('new-method-save').click();
  await expect(page.getByTestId('new-method-fee-error')).toHaveText('A rate such as 15 or 7.5, from 0 to 100.');
  await expect(page.getByTestId('new-method-position-error')).toHaveText('A whole number from 1 to 999.');
  expect(await methods()).toHaveLength(1);
  await page.getByTestId('new-method-fee').fill('1.85');
  await page.getByTestId('new-method-position').fill('');
  await page.getByTestId('new-method-reference').check();
  await page.getByTestId('new-method-save').click();
  await expect(said(page, 'new-method')).toHaveText('Saved');
  expect((await methods())[1]).toMatchObject({ name: 'bKash (printed QR)', nameBn: 'বিকাশ', type: 'record', feeRate: 185, enabled: true, requiresReference: true, feeReturnedOnRefund: false, sortOrder: 2 });
  await expect(page.getByTestId('method-bKash (printed QR)-type')).toHaveText('Written down by the cashier (transfer, printed QR)');

  // a fee of nothing is a fee; another kind; a name that is taken
  await page.getByTestId('new-method-name').fill('City Bank card');
  await page.getByTestId('new-method-type').selectOption('card_manual');
  await page.getByTestId('new-method-fee').fill('0');
  await page.getByTestId('new-method-save').click();
  await expect(said(page, 'new-method')).toHaveText('Saved');
  expect((await methods())[2]).toMatchObject({ type: 'card_manual', feeRate: 0, sortOrder: 3 });
  await page.getByTestId('new-method-name').fill('city bank CARD');
  await page.getByTestId('new-method-fee').fill('2');
  await page.getByTestId('new-method-save').click();
  await expect(said(page, 'new-method')).toHaveText('A payment method with this name already exists.');

  // changed: the fee, not offered any more, the provider gives its fee back
  const bkash = (await methods())[1];
  await page.getByTestId('method-bKash (printed QR)-fee').fill('2');
  await page.getByTestId('method-bKash (printed QR)-enabled').uncheck();
  await page.getByTestId('method-bKash (printed QR)-fee-back').check();
  await page.getByTestId('method-bKash (printed QR)-save').click();
  await expect(said(page, bkash.id)).toHaveText('Saved');
  expect((await methods()).find((m) => m.id === bkash.id)).toMatchObject({ feeRate: 200, enabled: false, feeReturnedOnRefund: true, requiresReference: true, type: 'record' });

  // cash: renamed and moved to the end; still cash, still free, still offered
  const cash = (await methods())[0];
  await page.getByTestId('method-Cash-name-bn').fill('ক্যাশ');
  await page.getByTestId('method-Cash-position').fill('9');
  await page.getByTestId('method-Cash-save').click();
  await expect(said(page, cash.id)).toHaveText('Saved');
  expect((await methods()).map((m) => m.name)).toEqual(['bKash (printed QR)', 'City Bank card', 'Cash']);
  expect((await methods())[2]).toMatchObject({ nameBn: 'ক্যাশ', sortOrder: 9, feeRate: 0, enabled: true, isSystem: true });
  await expect(page.getByTestId('method').last()).toHaveAttribute('data-name', 'Cash');

  // deleted
  await page.getByTestId('method-City Bank card-remove').click();
  await page.getByTestId('method-City Bank card-remove-yes').click();
  await expect(page.getByTestId('method')).toHaveCount(2);
  expect((await methods()).map((m) => m.name)).toEqual(['bKash (printed QR)', 'Cash']);
});

test('devices: the terminals bound to the shop, each with a name that can be changed', async ({ page }) => {
  const world = await World.owner();
  await world.shop();
  await signIn(page, world.email);
  await page.goto('/shop/devices');
  await expect(page.getByTestId('no-devices')).toHaveText('No terminal is bound to this shop yet.');
  const serial = unique('D3');
  await world.call('POST', '/terminals', { serial, name: 'Counter', deviceType: 'counter' });
  await world.call('POST', '/terminals', { serial: unique('V2S'), name: 'Floor', deviceType: 'handheld' });
  await page.reload();
  await expect(page.getByTestId('device')).toHaveCount(2);
  await expect(page.getByTestId('device-T1-serial')).toHaveText(serial);
  await expect(page.getByTestId('device-T1-type')).toHaveText('Counter');
  await expect(page.getByTestId('device-T2-type')).toHaveText('Handheld');

  await page.getByTestId('device-T2-name').fill('');
  await page.getByTestId('device-T2-save').click();
  await expect(page.getByTestId('device-T2-name-error')).toHaveText('Give it a name.');
  await page.getByTestId('device-T2-name').fill('Shop floor handheld');
  await page.getByTestId('device-T2-save').click();
  await expect(said(page, (await world.call<any[]>('GET', '/terminals'))[1].id)).toHaveText('Saved');
  expect((await world.call<any[]>('GET', '/terminals'))[1]).toMatchObject({ code: 'T2', name: 'Shop floor handheld', version: 2 });
  // renamed elsewhere meanwhile: noticed
  const t1 = (await world.call<any[]>('GET', '/terminals'))[0];
  await world.call('PATCH', `/terminals/${t1.id}`, { name: 'Front counter', version: t1.version });
  await page.getByTestId('device-T1-name').fill('Mine');
  await page.getByTestId('device-T1-save').click();
  await expect(said(page, t1.id)).toContainText('Someone else changed this. Reload and try again.');
  await page.getByTestId(`${t1.id}-reload`).click();
  await expect(page.getByTestId('device-T1-name')).toHaveValue('Front counter');
});

test('staff and the shop in Bangla, and on a phone', async ({ page }) => {
  const world = await shopWithManager();
  await world.call('POST', '/terminals', { serial: unique('D3'), name: 'Counter', deviceType: 'counter' });
  await world.call('POST', '/payment-methods', { name: 'bKash (printed QR)', type: 'record', feeRate: 185, requiresReference: true });
  await world.employee('Kamal with a rather long name', 'stock_keeper', '4444');
  await page.setViewportSize({ width: 390, height: 800 });
  await signIn(page, world.email);
  await page.getByTestId('language').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'bn');

  await page.goto('/staff');
  await expect(page.getByTestId('menu-staff')).toHaveText('কর্মী');
  await expect(page.getByTestId('employee-00001-no')).toHaveText('00001 · ম্যানেজার');
  await page.getByTestId('new-employee-save').click();
  await expect(page.getByTestId('new-employee-pin-error')).toHaveText('পিন ৪ অঙ্কের হয়।');
  await fits(page);
  await page.getByTestId('tab-roles').click();
  await page.getByTestId('role-cashier-open').click();
  await expect(page.getByTestId('role-cashier-POS_SELL')).toHaveAttribute('aria-label', 'বিক্রি করা: কাউন্টারে');
  await fits(page);

  await page.goto('/shop');
  await expect(page.getByTestId('tab-settings')).toHaveText('সেটিংস');
  await fits(page);
  await page.getByTestId('tab-settings').click();
  await expect(page.getByTestId('stock.oversell_policy').locator('option:checked')).toHaveText('বিক্রি করুন, ক্যাশিয়ারকে সতর্ক করুন');
  await page.getByTestId('offline.price_age_warning_hours').fill('0');
  await page.getByTestId('settings-save').click();
  await expect(page.getByTestId('offline.price_age_warning_hours-error')).toHaveText('1 থেকে 168 পর্যন্ত একটি পূর্ণ সংখ্যা।');
  await fits(page);
  await page.getByTestId('tab-vat').click();
  // a thing with two names is called by its Bangla one... in its own field; the list keys by the first
  await expect(page.getByTestId('vat-Standard 15%-name-bn')).toHaveValue('স্ট্যান্ডার্ড ১৫%');
  await page.getByTestId('new-vat-save').click();
  await expect(page.getByTestId('new-vat-rate-error')).toHaveText('15 বা 7.5 এর মতো একটি হার, 0 থেকে 100 পর্যন্ত।');
  await fits(page);
  await page.getByTestId('tab-payments').click();
  await expect(page.getByTestId('method-Cash-type')).toHaveText('নগদ');
  await fits(page);
  await page.getByTestId('tab-devices').click();
  await expect(page.getByTestId('device-T1-type')).toHaveText('কাউন্টার');
  await fits(page);
});

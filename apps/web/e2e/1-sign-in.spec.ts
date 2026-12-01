import { expect } from '@playwright/test';
import { PASSWORD, World, fits, signIn, test } from './world';

// Sign-in, the shop switcher, the menu by permission, both languages (WS-001 to WS-003, WS-005).

test('without a session every page is the sign-in page', async ({ page }) => {
  for (const path of ['/', '/products', '/products/new', '/categories', '/import', '/shops']) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/sign-in$/);
  }
  // and the API answers for itself, in the backend's own shape
  const res = await page.request.get('/api/v1/products');
  expect(res.status()).toBe(401);
  expect((await res.json()).error).toBe('UNAUTHENTICATED');
});

test('a wrong password, an empty form, and the same in Bangla', async ({ page }) => {
  const world = await World.owner();
  await world.shop();
  await page.goto('/sign-in');
  await page.getByTestId('sign-in').click();
  await expect(page.getByTestId('sign-in-problem')).toHaveText('Type your phone or e-mail, and your password.');
  await page.getByTestId('login').fill(world.email);
  await page.getByTestId('password').fill('not-the-password');
  await page.getByTestId('sign-in').click();
  await expect(page.getByTestId('sign-in-problem')).toHaveText('Wrong phone, e-mail or password.');
  // an account nobody has: the same words, so nobody can test which e-mails are registered
  await page.getByTestId('login').fill('nobody@browser.test');
  await page.getByTestId('sign-in').click();
  await expect(page.getByTestId('sign-in-problem')).toHaveText('Wrong phone, e-mail or password.');

  await page.getByTestId('language').click();
  await expect(page.getByRole('heading', { level: 2 })).toHaveText('সাইন ইন');
  await expect(page.locator('html')).toHaveAttribute('lang', 'bn');
  await page.getByTestId('login').fill(world.email);
  await page.getByTestId('password').fill('not-the-password');
  await page.getByTestId('sign-in').click();
  await expect(page.getByTestId('sign-in-problem')).toHaveText('ফোন, ই-মেইল বা পাসওয়ার্ড ভুল।');
  await expect(page).toHaveURL(/\/sign-in/);
});

test('an owner with one shop lands in it; the token is not readable by the page; sign out ends it', async ({ page, context }) => {
  const world = await World.owner();
  await world.shop('Notun Bazar', 'নতুন বাজার');
  await signIn(page, world.email);
  await expect(page).toHaveURL(/\/products$/);
  await expect(page.getByTestId('shop-name')).toHaveText('Notun Bazar');
  await expect(page.getByTestId('person')).toHaveText('Owner');
  await expect(page.getByTestId('switch-shop')).toHaveCount(0); // nothing to switch to
  for (const item of ['products', 'categories', 'stock', 'import']) await expect(page.getByTestId(`menu-${item}`)).toBeVisible();

  const cookies = await context.cookies();
  expect(cookies.find((c) => c.name === 'positive_token')).toMatchObject({ httpOnly: true, sameSite: 'Lax' });
  expect(await page.evaluate(() => document.cookie)).not.toContain('positive_token');
  // signing in is not offered through the pass-through, where the token would reach the page
  expect((await page.request.post('/api/v1/auth/sign-in', { data: { login: world.email, password: PASSWORD } })).status()).toBe(404);

  // Bangla: the shop's Bangla name, the menu, and it stays after a reload
  await page.getByTestId('language').click();
  await expect(page.getByTestId('shop-name')).toHaveText('নতুন বাজার');
  await expect(page.getByTestId('menu-products')).toHaveText('পণ্য');
  await page.reload();
  await expect(page.getByTestId('menu-import')).toHaveText('তালিকা আমদানি');
  await page.getByTestId('language').click();
  await expect(page.getByTestId('menu-products')).toHaveText('Products');

  await page.getByTestId('sign-out').click();
  await expect(page).toHaveURL(/\/sign-in$/);
  await page.goto('/products');
  await expect(page).toHaveURL(/\/sign-in$/);
});

test('an owner with two shops picks one, and can switch; a shop of someone else is refused', async ({ page }) => {
  const world = await World.owner();
  const first = await world.shop('First Shop');
  const second = await world.shop('Second Shop');
  const stranger = await World.owner();
  const theirs = await stranger.shop('Not Yours');

  await signIn(page, world.email);
  await expect(page).toHaveURL(/\/shops$/);
  // no shop picked yet: a page of the back office sends back here
  await page.goto('/products');
  await expect(page).toHaveURL(/\/shops$/);
  await page.getByTestId(`shop-${second.code}`).click();
  await expect(page.getByTestId('shop-name')).toHaveText('Second Shop');
  await page.getByTestId('switch-shop').click();
  await page.getByTestId(`shop-${first.code}`).click();
  await expect(page.getByTestId('shop-name')).toHaveText('First Shop');

  const res = await page.request.put('/api/session', { data: { shopId: theirs.id } });
  expect(res.status()).toBe(403);
  expect((await res.json()).error).toBe('NO_SHOP_ACCESS');
  await page.reload();
  await expect(page.getByTestId('shop-name')).toHaveText('First Shop'); // still where it was
});

test('an account with no shop is told so', async ({ page }) => {
  const world = await World.owner();
  await signIn(page, world.email);
  await expect(page).toHaveURL(/\/shops$/);
  await expect(page.getByTestId('no-shops')).toHaveText('This account belongs to no shop yet.');
});

test('a token that is no longer good leads back to sign-in, with the reason', async ({ page, context }) => {
  const world = await World.owner();
  await world.shop();
  await signIn(page, world.email);
  await context.addCookies([{ name: 'positive_token', value: 'not.a.token', url: 'http://localhost:3101' }]);
  await page.goto('/products');
  await expect(page).toHaveURL(/\/sign-in\?again=1$/);
  await expect(page.getByTestId('sign-in-again')).toHaveText('You were signed out. Sign in again.');
  // and signing in from there works
  await page.getByTestId('login').fill(world.email);
  await page.getByTestId('password').fill(PASSWORD);
  await page.getByTestId('sign-in').click();
  await expect(page).toHaveURL(/\/products$/);
});

test('someone who may not edit products sees them, and is offered nothing that changes them', async ({ page }) => {
  const world = await World.owner();
  await world.shop();
  await world.rows([{ name: 'Rice', category: 'Grocery', price: '450', barcodes: '8941100000017' }]);
  const keeper = await world.employee('Kamal', 'stock_keeper', '4444');

  await signIn(page, keeper);
  await expect(page.getByTestId('person')).toHaveText('Kamal');
  await expect(page.getByTestId('menu-products')).toBeVisible();
  await expect(page.getByTestId('menu-import')).toHaveCount(0);
  await expect(page.getByTestId('new-product')).toHaveCount(0);
  await expect(page.getByTestId('tick')).toHaveCount(0);
  await expect(page.getByTestId('product-row')).toHaveCount(1);

  // by address: the page says no instead of showing a form that cannot work
  for (const path of ['/import', '/products/new']) {
    await page.goto(path);
    await expect(page.getByTestId('not-allowed')).toHaveText('You are not allowed to use this page.');
  }
  // a product can be read; nothing on it can be changed
  await page.goto('/products');
  await page.getByTestId('product-link').click();
  await expect(page.getByTestId('read-only')).toBeVisible();
  await expect(page.getByTestId('name')).toBeDisabled();
  await expect(page.getByTestId('save-product')).toHaveCount(0);
  await expect(page.getByTestId('add-variant')).toHaveCount(0);
  await page.goto('/categories');
  await expect(page.getByTestId('read-only')).toBeVisible();
  await expect(page.getByTestId('new-category-save')).toHaveCount(0);
  // and the backend refuses what the pages do not offer
  const res = await page.request.post('/api/v1/categories', { data: { name: 'Sneaked in' }, headers: { 'Idempotency-Key': 'sneak-sneak-sneak' } });
  expect((await res.json()).error).toBe('NO_PERMISSION');
});

test('a control is not offered before the page has woken up', async ({ page }) => {
  // A page arrives drawn by the server and is dead until its script has taken over. What is
  // ticked or typed in that moment is lost (chapter 24: a tick that unticked itself on a slow
  // machine). So the page as the server sends it has every such control disabled...
  const world = await World.owner();
  await world.shop();
  await world.rows([{ name: 'Rice', category: 'Grocery', price: '450' }]);
  const asSent = async (path: string, testId: string) => new RegExp(`<(input|button|select)[^>]*data-testid="${testId}"[^>]*>`).exec(await (await page.request.get(path)).text())?.[0] ?? 'not there';
  for (const id of ['login', 'password', 'sign-in', 'language']) expect(await asSent('/sign-in', id)).toContain('disabled');
  await signIn(page, world.email);
  for (const id of ['tick-all', 'tick', 'language', 'sign-out']) expect(await asSent('/products', id)).toContain('disabled');
  // ...and the plain form that needs no script is not: searching works on a dead page
  expect(await asSent('/products', 'search')).not.toContain('disabled');
  // awake, they are there to be used
  await page.goto('/products');
  for (const id of ['tick-all', 'tick', 'language', 'sign-out']) await expect(page.getByTestId(id)).toBeEnabled();
  // on a machine twenty times slower the tick still takes
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 20 });
  await page.goto('/products');
  await page.getByTestId('tick-all').check();
  await expect(page.getByTestId('batch-count')).toHaveText('1 selected');
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
});

test('on a phone nothing is wider than the screen', async ({ page }) => {
  const world = await World.owner();
  await world.shop();
  await world.rows(Array.from({ length: 12 }, (_, i) => ({ name: `A product with quite a long name number ${i}`, nameBn: `বেশ লম্বা নামের একটি পণ্য ${i}`, category: 'Grocery', price: '1250.50', barcodes: String(8941100000100 + i) })));
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('/sign-in');
  await fits(page);
  await signIn(page, world.email);
  for (const path of ['/products', '/categories', '/import', '/products/new', '/stock', '/stock/documents', '/stock/documents/new?type=in']) {
    await page.goto(path);
    await fits(page);
  }
  await page.goto('/products');
  await page.getByTestId('product-link').first().click();
  await expect(page.getByTestId('product-title')).toBeVisible();
  await fits(page);
  await expect(page.getByTestId('menu-import')).toBeVisible();
});

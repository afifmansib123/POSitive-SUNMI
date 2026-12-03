import { expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { file, png } from './pictures';
import { fits, signIn, test, unique, World } from './world';

// Chapter 29: the shop's pictures, what its paper looks like, and which paper prints where
// (WS-101 to WS-104, POS-213, section 7.1 of the requirements). Every result is read back from the backend.

const said = (page: Page, at: string) => page.getByTestId(`${at}-said`);
const pictures = (world: World) => world.call<any[]>('GET', '/pictures');
const template = async (world: World, document: string, paper: number) => (await world.call<any[]>('GET', '/receipt-templates')).find((t) => t.document === document && t.paper === paper);
const stations = (world: World) => world.call<any[]>('GET', '/receipt-stations');
const preview = (page: Page) => page.getByTestId('template-preview');
// A picture the browser has really drawn: it came through the back office from the backend.
const drawn = (page: Page, id: string) => page.getByTestId(id).evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth);

test('pictures: a logo is added and shown, a new one takes its place, a photograph is made smaller, and a file that is no picture is refused in words', async ({ page }) => {
  const world = await World.owner();
  await world.shop();
  await signIn(page, world.email);
  await page.goto('/shop/pictures');
  for (const use of ['logo', 'receipt', 'display_idle', 'display_payment']) await expect(page.getByTestId(`pictures-${use}-none`)).toHaveText('None yet.');
  await expect(page.getByTestId('pictures-logo')).toContainText('PNG or JPEG; at most 1, each up to 512 KB');
  await expect(page.getByTestId('pictures-display_idle')).toContainText('PNG or JPEG; at most 10, each up to 2048 KB');

  // a logo, small enough to go as it is
  const first = png(64, 32);
  await page.getByTestId('upload-logo').setInputFiles(file('logo.png', first));
  await expect(said(page, 'logo')).toHaveText('Saved');
  await expect(page.getByTestId('pictures-logo').getByTestId('picture')).toHaveCount(1);
  await expect(page.getByTestId('picture-logo.png-size')).toHaveText('64 × 32 · 1 KB');
  await expect.poll(() => drawn(page, 'picture-logo.png-img')).toBe(64);
  let stored = await pictures(world);
  expect(stored.map((p) => [p.use, p.name, p.contentType, p.width, p.height, p.bytes])).toEqual([['logo', 'logo.png', 'image/png', 64, 32, first.length]]);
  await expect(page.locator('label', { has: page.getByTestId('upload-logo') })).toContainText('Replace it with another');

  // a shop has one logo: the new one takes the old one's place
  await page.getByTestId('upload-logo').setInputFiles(file('new-logo.png', png(100, 50)));
  await expect(said(page, 'logo')).toHaveText('Saved');
  await expect(page.getByTestId('picture-new-logo.png-size')).toHaveText('100 × 50 · 1 KB');
  await expect(page.getByTestId('pictures-logo').getByTestId('picture')).toHaveCount(1);
  stored = await pictures(world);
  expect(stored.map((p) => p.name)).toEqual(['new-logo.png']);

  // a photograph straight from a phone: 2000 dots wide. It is sent 576 wide, which is all a paper can show.
  await page.getByTestId('upload-receipt').setInputFiles(file('photo.png', png(2000, 1500, [10, 60, 110], true)));
  await expect(said(page, 'receipt')).toHaveText('Saved');
  await expect(page.getByTestId('picture-photo.png-size')).toContainText('576 × 432');
  stored = await pictures(world);
  expect(stored.filter((p) => p.use === 'receipt').map((p) => [p.name, p.width, p.height])).toEqual([['photo.png', 576, 432]]);

  // a text called .png is no picture: the backend looked at its bytes
  await page.getByTestId('upload-display_idle').setInputFiles(file('notes.png', Buffer.from('this is only text, whatever it is called')));
  await expect(said(page, 'display_idle')).toHaveText('This file is not a PNG or a JPEG picture.');
  await expect(page.getByTestId('pictures-display_idle-none')).toBeVisible();
  expect((await pictures(world)).filter((p) => p.use === 'display_idle')).toEqual([]);

  await page.setViewportSize({ width: 390, height: 800 });
  await fits(page);
});

test('pictures: the customer\'s display shows them in the order of their places; one more than can be kept is refused; one is removed, asked once more', async ({ page }) => {
  const world = await World.owner();
  await world.shop();
  const a = await world.picture('display_idle', 'summer.png', png(320, 180, [200, 30, 30]));
  const b = await world.picture('display_idle', 'winter.png', png(320, 180, [30, 30, 200]));
  for (let i = 1; i <= 10; i++) await world.picture('receipt', `offer-${i}.png`, png(40, 40));
  await signIn(page, world.email);
  await page.goto('/shop/pictures');
  const idle = page.getByTestId('pictures-display_idle').getByTestId('picture');
  await expect(idle).toHaveCount(2);
  expect(await idle.evaluateAll((all) => all.map((x) => (x as HTMLElement).dataset.name))).toEqual(['summer.png', 'winter.png']);

  // a place that is no number is said beside the field and nothing is sent
  await page.getByTestId('picture-summer.png-position').fill('first');
  await page.getByTestId('picture-summer.png-move').click();
  await expect(page.getByTestId('picture-summer.png-position-error')).toHaveText('A whole number from 0 to 999.');
  expect((await pictures(world)).find((p) => p.id === a.id).version).toBe(a.version);

  // summer goes behind winter
  await page.getByTestId('picture-summer.png-position').fill('5');
  await page.getByTestId('picture-summer.png-move').click();
  await expect(said(page, a.id)).toHaveText('Saved');
  await expect(idle).toHaveCount(2);
  expect(await idle.evaluateAll((all) => all.map((x) => (x as HTMLElement).dataset.name))).toEqual(['winter.png', 'summer.png']);
  expect((await pictures(world)).filter((p) => p.use === 'display_idle').map((p) => [p.name, p.sortOrder])).toEqual([['winter.png', b.sortOrder], ['summer.png', 5]]);

  // ten pictures for receipts are kept; the eleventh is refused and nothing changes
  await expect(page.getByTestId('pictures-receipt').getByTestId('picture')).toHaveCount(10);
  await page.getByTestId('upload-receipt').setInputFiles(file('offer-11.png', png(40, 40)));
  await expect(said(page, 'receipt')).toHaveText('There are already as many pictures of this kind as can be kept. Remove one first.');
  expect((await pictures(world)).filter((p) => p.use === 'receipt')).toHaveLength(10);

  // removing asks once more on the button; "cancel" keeps it
  await page.getByTestId('picture-offer-3.png-remove').click();
  await page.getByTestId('picture-offer-3.png-remove-no').click();
  expect((await pictures(world)).filter((p) => p.use === 'receipt')).toHaveLength(10);
  await page.getByTestId('picture-offer-3.png-remove').click();
  await page.getByTestId('picture-offer-3.png-remove-yes').click();
  await expect(said(page, 'receipt')).toHaveText('Saved');
  await expect(page.getByTestId('pictures-receipt').getByTestId('picture')).toHaveCount(9);
  expect((await pictures(world)).filter((p) => p.use === 'receipt').map((p) => p.name)).not.toContain('offer-3.png');
});

test('pictures: one that a template prints cannot be removed until the template lets go of it', async ({ page }) => {
  const world = await World.owner();
  await world.shop();
  const offer = await world.picture('receipt', 'offer.png', png(200, 80));
  await world.call('PUT', '/receipt-templates/sale/80', { logo: true, header: null, footer: null, hidden: [], footPictureId: offer.id, footQr: null, version: 0 });
  await signIn(page, world.email);
  await page.goto('/shop/pictures');
  await page.getByTestId('picture-offer.png-remove').click();
  await page.getByTestId('picture-offer.png-remove-yes').click();
  await expect(said(page, 'receipt')).toHaveText('A receipt template prints this picture. Take it off the template first.');
  expect(await pictures(world)).toHaveLength(1);

  // taken off the template, on the template's own page
  await page.getByTestId('tab-paper').click();
  await expect(page.getByTestId('template-foot-picture')).toHaveValue(offer.id);
  await page.getByTestId('template-foot-picture').selectOption('');
  await page.getByTestId('template-save').click();
  await expect(page.getByTestId('template-said')).toHaveText('Saved');
  await page.getByTestId('tab-pictures').click();
  await expect(page.getByTestId('picture-offer.png-remove')).toBeVisible();
  await page.getByTestId('picture-offer.png-remove').click();
  await page.getByTestId('picture-offer.png-remove-yes').click();
  await expect(page.getByTestId('pictures-receipt-none')).toBeVisible();
  expect(await pictures(world)).toEqual([]);
});

test('templates: the paper is drawn as the form stands; the shop saves its own copy for one document on one paper, and goes back to the system\'s', async ({ page }) => {
  const world = await World.owner();
  await world.shop('Corner Shop');
  await world.picture('logo', 'logo.png', png(120, 60));
  const offer = await world.picture('receipt', 'offer.png', png(200, 80));
  await signIn(page, world.email);
  await page.goto('/shop/paper');

  // the system's template: the logo, everything that can be printed, the sale's own code, "Thank you"
  await expect(page.getByTestId('template-document')).toHaveValue('sale');
  await expect(page.getByTestId('template-paper')).toHaveValue('80');
  await expect(page.getByTestId('template-whose')).toHaveText('The system\'s template');
  await expect(page.getByTestId('template-restore')).toHaveCount(0);
  await expect(preview(page)).toHaveAttribute('data-paper', '80');
  await expect(preview(page)).toContainText('Corner Shop');
  await expect(preview(page)).toContainText('TEST-T0-2627-000000');
  await expect(preview(page)).toContainText('01700000000');
  await expect(preview(page)).toContainText('Thank you');
  await expect(preview(page).locator('[data-block="picture"]')).toHaveCount(1);
  await expect(preview(page).locator('[data-block="qr"]')).toHaveCount(1);
  await expect(preview(page).locator('[data-block="qr"]')).toHaveAttribute('data-value', 'TEST-T0-2627-000000');
  for (const field of ['phone', 'cashier', 'customer', 'code', 'thanks']) await expect(page.getByTestId(`template-field-${field}`)).toBeChecked();
  await expect(page.locator('[data-testid^="template-field-"]')).toHaveCount(5);

  // changed, and the paper beside the form follows before anything is saved
  await page.getByTestId('template-logo').uncheck();
  await expect(preview(page).locator('[data-block="picture"]')).toHaveCount(0);
  await page.getByTestId('template-header').fill('Open every day, 9 to 9');
  await expect(preview(page)).toContainText('Open every day, 9 to 9');
  await page.getByTestId('template-field-customer').uncheck();
  await expect(preview(page)).not.toContainText('01700000000');
  await page.getByTestId('template-field-code').uncheck();
  await expect(preview(page).locator('[data-block="qr"]')).toHaveCount(0);
  await page.getByTestId('template-foot-picture').selectOption({ label: 'offer.png' });
  await expect(preview(page).locator('[data-block="picture"]')).toHaveCount(1);
  await page.getByTestId('template-foot-qr').fill('https://example.test/corner');
  await expect(preview(page).locator('[data-block="qr"]')).toHaveAttribute('data-value', 'https://example.test/corner');
  await page.getByTestId('template-footer').fill('See you again');
  await expect(preview(page)).toContainText('See you again');
  await expect(preview(page)).not.toContainText('Thank you');
  expect((await template(world, 'sale', 80)).own).toBe(false);

  await page.getByTestId('template-save').click();
  await expect(page.getByTestId('template-said')).toHaveText('Saved');
  await expect(page.getByTestId('template-whose')).toHaveText('The shop\'s own template');
  const saved = await template(world, 'sale', 80);
  expect([saved.own, saved.version, saved.logo, saved.header, saved.footer, saved.hidden, saved.footPictureId, saved.footQr]).toEqual([true, 1, false, 'Open every day, 9 to 9', 'See you again', ['customer', 'code'], offer.id, 'https://example.test/corner']);
  // drawn from what was stored
  await expect(page.getByTestId('template-header')).toHaveValue('Open every day, 9 to 9');
  await expect(page.getByTestId('template-field-code')).not.toBeChecked();

  // the same document on the handheld's paper is another template: still the system's
  await page.getByTestId('template-paper').selectOption('58');
  await expect(preview(page)).toHaveAttribute('data-paper', '58');
  await expect(page.getByTestId('template-whose')).toHaveText('The system\'s template');
  await expect(page.getByTestId('template-header')).toHaveValue('');
  await expect(preview(page)).toContainText('Thank you');
  expect((await template(world, 'sale', 58)).own).toBe(false);

  // a credit note and a shift report have their own lines that may be left off
  await page.getByTestId('template-document').selectOption('credit_note');
  await expect(page.locator('[data-testid^="template-field-"]')).toHaveCount(4);
  await expect(preview(page)).toContainText('TEST-T0-2627-CN000000');
  await page.getByTestId('template-field-signature').uncheck();
  await expect(preview(page)).not.toContainText('______');
  await page.getByTestId('template-document').selectOption('shift');
  await expect(page.locator('[data-testid^="template-field-"]')).toHaveCount(3);
  await expect(preview(page)).toContainText('Card');
  await page.getByTestId('template-field-others').uncheck();
  await expect(preview(page)).not.toContainText('Card');
  expect((await template(world, 'shift', 58)).own).toBe(false);

  // back to the sale at the counter: what was saved is there; then back to the system's, asked once more
  await page.getByTestId('template-document').selectOption('sale');
  await page.getByTestId('template-paper').selectOption('80');
  await expect(page.getByTestId('template-footer')).toHaveValue('See you again');
  await page.getByTestId('template-restore').click();
  await page.getByTestId('template-restore-no').click();
  expect((await template(world, 'sale', 80)).own).toBe(true);
  await page.getByTestId('template-restore').click();
  await page.getByTestId('template-restore-yes').click();
  await expect(page.getByTestId('template-said')).toHaveText('The system\'s template is in use again');
  await expect(page.getByTestId('template-whose')).toHaveText('The system\'s template');
  await expect(page.getByTestId('template-footer')).toHaveValue('');
  await expect(preview(page)).toContainText('Thank you');
  const back = await template(world, 'sale', 80);
  expect([back.own, back.version, back.logo, back.hidden]).toEqual([false, 0, true, []]);

  await page.setViewportSize({ width: 390, height: 800 });
  await fits(page);
});

test('templates: a text that is too long is said beside its field; a template someone else changed meanwhile is not overwritten; a shop without a logo is told so', async ({ page }) => {
  const world = await World.owner();
  await world.shop();
  await signIn(page, world.email);
  await page.goto('/shop/paper');
  // the template asks for the logo, the shop has none: said, and nothing is drawn for it
  await expect(page.getByTestId('template-no-logo')).toHaveText('The shop has no logo yet: add one under Pictures.');
  await expect(preview(page).locator('[data-block="picture"]')).toHaveCount(0);
  await expect(page.getByTestId('template-foot-picture').locator('option')).toHaveCount(1);

  await page.getByTestId('template-header').fill('x'.repeat(301));
  await page.getByTestId('template-save').click();
  await expect(page.getByTestId('template-header-error')).toHaveText('At most 300 characters.');
  expect((await template(world, 'sale', 80)).own).toBe(false);

  // while this page was open, the template was saved elsewhere
  await world.call('PUT', '/receipt-templates/sale/80', { logo: false, header: 'Saved elsewhere', footer: null, hidden: [], footPictureId: null, footQr: null, version: 0 });
  await page.getByTestId('template-header').fill('Mine');
  await page.getByTestId('template-save').click();
  await expect(page.getByTestId('template-said')).toContainText('Load it again');
  expect((await template(world, 'sale', 80)).header).toBe('Saved elsewhere');
  await page.getByTestId('template-reload').click();
  await expect(page.getByTestId('template-header')).toHaveValue('Saved elsewhere');
  await expect(page.getByTestId('template-logo')).not.toBeChecked();
  // and now it can be changed
  await page.getByTestId('template-header').fill('Mine');
  await page.getByTestId('template-save').click();
  await expect(page.getByTestId('template-said')).toHaveText('Saved');
  const now = await template(world, 'sale', 80);
  expect([now.header, now.version]).toEqual(['Mine', 2]);
});

test('stations: one is made, changed and given to a terminal on the Devices page; a name is needed and may be used once; a station in use is not removed', async ({ page }) => {
  const world = await World.owner();
  await world.shop();
  await world.call('POST', '/terminals', { serial: unique('D3'), name: 'Counter', deviceType: 'counter' });
  await signIn(page, world.email);
  await page.goto('/shop/paper');
  await expect(page.getByTestId('station')).toHaveCount(0);
  await expect(page.getByTestId('stations-intro')).toContainText('A terminal without a station prints one of each, the receipt by itself.');

  // no name: said, nothing made
  await page.getByTestId('new-station-save').click();
  await expect(page.getByTestId('new-station-name-error')).toHaveText('Give it a name.');
  expect(await stations(world)).toEqual([]);

  // the front counter: a receipt only when asked for, two of each credit note, no paper at the end of a shift
  await page.getByTestId('new-station-name').fill('Front');
  await page.getByTestId('new-station-auto').uncheck();
  await page.getByTestId('new-station-credit-copies').selectOption('2');
  await page.getByTestId('new-station-shift-copies').selectOption('0');
  await page.getByTestId('new-station-save').click();
  await expect(said(page, 'new-station')).toHaveText('Saved');
  await expect(page.getByTestId('station')).toHaveCount(1);
  await expect(page.getByTestId('station-Front-terminals')).toHaveText('none yet');
  await expect(page.getByTestId('new-station-name')).toHaveValue('');
  let stored = await stations(world);
  expect(stored.map((s) => [s.name, s.rules, s.terminals, s.version])).toEqual([['Front', { sale: { auto: false, copies: 1 }, credit_note: { copies: 2 }, shift: { copies: 0 } }, [], 1]]);

  // the same name again is refused, and there is still one
  await page.getByTestId('new-station-name').fill('Front');
  await page.getByTestId('new-station-save').click();
  await expect(said(page, 'new-station')).toHaveText('The shop already has a station with this name.');
  expect(await stations(world)).toHaveLength(1);

  // changed: three receipts, by themselves
  await page.getByTestId('station-Front-auto').check();
  await page.getByTestId('station-Front-sale-copies').selectOption('3');
  await page.getByTestId('station-Front-save').click();
  await expect(said(page, stored[0].id)).toHaveText('Saved');
  stored = await stations(world);
  expect([stored[0].rules.sale, stored[0].version]).toEqual([{ auto: true, copies: 3 }, 2]);
  await expect(page.getByTestId('station-Front-sale-copies')).toHaveValue('3');

  // the terminal is given the station, where terminals are
  await page.getByTestId('tab-devices').click();
  await expect(page.getByTestId('device-T1-station')).toHaveValue('');
  await page.getByTestId('device-T1-station').selectOption({ label: 'Front' });
  await page.getByTestId('device-T1-save').click();
  const terminal = (await world.call<{ terminals: any[] }>('GET', '/terminals/health')).terminals[0];
  await expect(said(page, terminal.id)).toHaveText('Saved');
  expect((await world.call<{ terminals: any[] }>('GET', '/terminals/health')).terminals[0].stationId).toBe(stored[0].id);
  await expect(page.getByTestId('device-T1-station')).toHaveValue(stored[0].id);

  // the station says who prints by it, and cannot be removed while a terminal does
  await page.getByTestId('tab-paper').click();
  await expect(page.getByTestId('station-Front-terminals')).toHaveText('T1');
  await page.getByTestId('station-Front-remove').click();
  await page.getByTestId('station-Front-remove-yes').click();
  await expect(said(page, 'stations')).toHaveText('A terminal belongs to this station. Give the terminal another station first.');
  expect(await stations(world)).toHaveLength(1);

  // the terminal goes back to the system's rules; then the station can go
  await page.getByTestId('tab-devices').click();
  await expect(page.getByTestId('device-T1-station')).toHaveValue(stored[0].id);
  await page.getByTestId('device-T1-station').selectOption('');
  await page.getByTestId('device-T1-save').click();
  await expect(said(page, terminal.id)).toHaveText('Saved');
  expect((await world.call<{ terminals: any[] }>('GET', '/terminals/health')).terminals[0].stationId).toBeNull();
  await page.getByTestId('tab-paper').click();
  await expect(page.getByTestId('station-Front-terminals')).toHaveText('none yet');
  await page.getByTestId('station-Front-remove').click();
  await page.getByTestId('station-Front-remove-yes').click();
  await expect(page.getByTestId('station')).toHaveCount(0);
  expect(await stations(world)).toEqual([]);
});

test('stations: a shop that prints receipts only when asked for is told what a terminal without a station does', async ({ page }) => {
  const world = await World.owner();
  await world.shop();
  const setting = (await world.call<any[]>('GET', '/settings')).find((s) => s.key === 'selling.auto_print_receipt');
  await world.call('PUT', '/settings/selling.auto_print_receipt', { value: false, version: setting.version });
  await signIn(page, world.email);
  await page.goto('/shop/paper');
  await expect(page.getByTestId('stations-intro')).toContainText('the receipt only when asked for');
});

test('who may: a stock keeper sees the pictures, the templates and the stations, and changes none of them', async ({ page }) => {
  const world = await World.owner();
  await world.shop();
  await world.picture('logo', 'logo.png', png(120, 60));
  await world.call('PUT', `/receipt-stations/${randomUUID()}`, { name: 'Front', rules: { sale: { auto: true, copies: 1 }, credit_note: { copies: 1 }, shift: { copies: 1 } }, version: 0 });
  await world.call('POST', '/terminals', { serial: unique('D3'), name: 'Counter', deviceType: 'counter' });
  const keeper = await world.employee('Kamal', 'stock_keeper', '4444');
  await signIn(page, keeper);
  await page.goto('/shop/pictures');
  await expect(page.getByTestId('read-only')).toBeVisible();
  await expect(page.getByTestId('picture-logo.png-name')).toHaveText('logo.png');
  await expect(page.getByTestId('upload-logo')).toHaveCount(0);
  await expect(page.getByTestId('picture-logo.png-remove')).toHaveCount(0);

  await page.getByTestId('tab-paper').click();
  await expect(page.getByTestId('read-only')).toBeVisible();
  await expect(preview(page).locator('[data-block="picture"]')).toHaveCount(1);
  await expect(page.getByTestId('template-header')).toBeDisabled();
  await expect(page.getByTestId('template-logo')).toBeDisabled();
  await expect(page.getByTestId('template-save')).toHaveCount(0);
  await expect(page.getByTestId('station-Front-name')).toBeDisabled();
  await expect(page.getByTestId('station-Front-save')).toHaveCount(0);
  await expect(page.getByTestId('station-Front-remove')).toHaveCount(0);
  await expect(page.getByTestId('station-new')).toHaveCount(0);
  // which paper is looked at can still be chosen
  await page.getByTestId('template-paper').selectOption('58');
  await expect(preview(page)).toHaveAttribute('data-paper', '58');

  await page.getByTestId('tab-devices').click();
  await expect(page.getByTestId('device-T1-station')).toBeDisabled();
  expect(await world.call<any[]>('GET', '/pictures')).toHaveLength(1);
  expect((await stations(world))[0].version).toBe(1);
});

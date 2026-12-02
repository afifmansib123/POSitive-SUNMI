import { expect, type Page } from '@playwright/test';
import readExcelFile from 'read-excel-file/node';
import { creditDay } from './credit';
import { dhakaDay } from './trading';
import { fits, signIn, test, World } from './world';

// Chapter 35: customers (WS-070) and the store credit a shop owes them (WS-081, AC-27).
// The figures are those of the small day in e2e/credit.ts.

const rows = (page: Page, table: string) => page.getByTestId(`${table}-row`);
// The cells of the one row that holds `text`. It waits for that row: a list is read after the
// page it is on has arrived, not at the click that leads there.
const cells = async (page: Page, table: string, text: string) => {
  const row = rows(page, table).filter({ hasText: text });
  await expect(row).toHaveCount(1);
  return (await row.locator('td').allInnerTexts()).map((c) => c.trim());
};
const tile = (page: Page, id: string) => page.getByTestId(`tile-${id}`).locator('strong');
const add = async (page: Page, name: string, phone: string, note = '') => {
  await page.getByTestId('new-customer-name').fill(name);
  await page.getByTestId('new-customer-phone').fill(phone);
  await page.getByTestId('new-customer-note').fill(note);
  await page.getByTestId('new-customer-add').click();
};

test('the customer list: added, found by name, phone and card code, and as a file', async ({ page }) => {
  const world = await World.owner();
  await world.shop();
  await signIn(page, world.email);
  await page.getByTestId('menu-customers').click();
  await expect(page.getByTestId('customers-empty')).toHaveText('No customer yet.');
  await expect(page.getByTestId('export')).toHaveCount(0);

  // what cannot be a customer is said at the field, before anything is sent
  await page.getByTestId('new-customer-add').click();
  await expect(page.getByTestId('new-customer-name-error')).toHaveText('Give it a name.');
  await expect(page.getByTestId('new-customer-phone-error')).toHaveText('This is not a Bangladesh mobile number.');
  await add(page, 'Amina', '0171234', '');
  await expect(page.getByTestId('new-customer-phone-error')).toHaveText('This is not a Bangladesh mobile number.');

  // added: the page of the new customer, the phone as it is stored, the code the shop gave
  await add(page, 'Amina', '+880 1712-345678', 'Pays on Fridays');
  await page.waitForURL(/\/customers\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId('customer-name')).toHaveText('Amina');
  await expect(page.getByTestId('customer-code')).toHaveText('C0000001');
  await expect(page.getByTestId('customer-phone')).toHaveValue('01712345678');
  await expect(page.getByTestId('ledger-empty')).toHaveText('This customer never had store credit.');
  await expect(page.getByTestId('purchases-empty')).toHaveText('No sale to this customer yet.');
  // an owner may change store credit by hand, so the form for it is there
  await expect(page.getByTestId('credit-adjust')).toBeVisible();

  // the same phone again: said, with the way to the customer who has it
  await page.getByTestId('back').click();
  await add(page, 'Amina again', '01712345678');
  await expect(page.getByTestId('new-customer-said')).toContainText('A customer with this phone number already exists.');
  await page.getByTestId('new-customer-other').click();
  await expect(page.getByTestId('customer-name')).toHaveText('Amina');
  await page.getByTestId('back').click();
  await add(page, 'Babul Mia', '01812345678');
  await page.waitForURL(/\/customers\/[0-9a-f-]{36}$/);
  await page.getByTestId('back').click();

  await expect(page.getByTestId('count')).toHaveText('2 customers');
  expect(await cells(page, 'customers', 'Amina')).toEqual(['C0000001', 'Amina', '01712345678', '0.00', '0', '0.00', 'Pays on Fridays']);
  const find = async (q: string) => { await page.getByTestId('q').fill(q); await page.getByTestId('find').click(); await expect(page).toHaveURL(/q=/); };
  await find('mia');
  await expect(rows(page, 'customers')).toHaveText([/Babul Mia/]);
  await find('+880 1712-345678');
  await expect(rows(page, 'customers')).toHaveText([/Amina/]);
  await find('c0000002');
  await expect(rows(page, 'customers')).toHaveText([/Babul Mia/]);
  await find('nobody');
  await expect(page.getByTestId('customers-empty')).toHaveText('No customer found.');
  await expect(page.getByTestId('count')).toHaveText('0 customers');

  await page.goto('/customers');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export').click()]);
  expect(download.suggestedFilename()).toBe('customers.xlsx');
  const [sheet] = await readExcelFile(await download.path());
  expect(sheet!.data).toEqual([
    ['Card code', 'Name', 'Phone', 'Store credit', 'Purchases', 'Spent', 'Note'],
    ['C0000001', 'Amina', '01712345678', 0, 0, 0, 'Pays on Fridays'],
    ['C0000002', 'Babul Mia', '01812345678', 0, 0, 0, null],
  ]);
});

test('one customer: changed, changed by two people at once, and taken off the list', async ({ page }) => {
  const world = await World.owner();
  await world.shop();
  const amina = await world.call<{ id: string }>('POST', '/customers', { name: 'Amina', phone: '01712345678', note: 'Pays on Fridays' });
  await world.call('POST', '/customers', { name: 'Babul Mia', phone: '01812345678' });
  await signIn(page, world.email);
  await page.goto(`/customers/${amina.id}`);

  await page.getByTestId('customer-name-field').fill('');
  await page.getByTestId('customer-phone').fill('12345');
  await page.getByTestId('customer-save').click();
  await expect(page.getByTestId('customer-name-field-error')).toHaveText('Give it a name.');
  await expect(page.getByTestId('customer-phone-error')).toHaveText('This is not a Bangladesh mobile number.');

  await page.getByTestId('customer-name-field').fill('Amina Begum');
  await page.getByTestId('customer-phone').fill('01712-345679');
  await page.getByTestId('customer-note').fill('');
  await page.getByTestId('customer-save').click();
  await expect(page.getByTestId('customer-said')).toHaveText('Saved');
  await expect(page.getByTestId('customer-name')).toHaveText('Amina Begum');
  await expect(page.getByTestId('customer-phone')).toHaveValue('01712345679');
  expect(await world.call('GET', `/customers/${amina.id}`)).toMatchObject({ name: 'Amina Begum', phone: '01712345679', note: null, version: 2 });

  // somebody else's phone
  await page.getByTestId('customer-phone').fill('01812345678');
  await page.getByTestId('customer-save').click();
  await expect(page.getByTestId('customer-said')).toContainText('A customer with this phone number already exists.');

  // changed elsewhere meanwhile: this page's edit is refused, and it offers what is there now
  await world.call('PATCH', `/customers/${amina.id}`, { version: 2, note: 'Changed at the till' });
  await page.getByTestId('customer-phone').fill('01712345679');
  await page.getByTestId('customer-name-field').fill('Amina B.');
  await page.getByTestId('customer-save').click();
  await expect(page.getByTestId('customer-said')).toContainText('Someone else changed this');
  await page.getByTestId('customer-reload').click();
  await expect(page.getByTestId('customer-note')).toHaveValue('Changed at the till');
  await expect(page.getByTestId('customer-name-field')).toHaveValue('Amina Begum');

  await page.getByTestId('customer-remove').click();
  await page.getByTestId('customer-remove-yes').click();
  await page.waitForURL(/\/customers$/);
  await expect(page.getByTestId('count')).toHaveText('1 customer');
  await expect(rows(page, 'customers')).toHaveText([/Babul Mia/]);
  await page.goto(`/customers/${amina.id}`);
  await expect(page.getByTestId('not-found')).toBeVisible();
});

test('AC-27 in the back office: the ledger of what a return gave and a sale spent, and a balance put right by hand', async ({ page }) => {
  const world = await World.owner();
  await world.shop();
  const day = await creditDay(world);
  await signIn(page, world.email);
  await page.getByTestId('menu-customers').click();
  expect(await cells(page, 'customers', 'Amina')).toEqual(['C0000001', 'Amina', '01712345678', '10.00', '2', '200.00', 'Pays on Fridays']);
  await page.getByTestId('only-credit').check();
  await page.getByTestId('find').click();
  await expect(page.getByTestId('count')).toHaveText('1 customer');
  await page.getByRole('link', { name: 'Amina' }).click();

  await expect(tile(page, 'credit')).toHaveText('10.00');
  await expect(tile(page, 'purchases')).toHaveText('2');
  await expect(tile(page, 'spent')).toHaveText('200.00');
  await expect(tile(page, 'returned')).toHaveText('40.00');
  // the newest first: spent on the second sale, given by the credit note
  expect((await cells(page, 'ledger', day.S2.invoiceNo)).slice(1)).toEqual(['Spent on a sale', day.S2.invoiceNo, world.shopCode, 'Cashier', '', '-30.00', '10.00']);
  expect((await cells(page, 'ledger', day.R1.creditNoteNo)).slice(1)).toEqual(['Given for a return', day.R1.creditNoteNo, world.shopCode, 'Manager', '', '40.00', '40.00']);
  expect((await cells(page, 'purchases', day.S1.invoiceNo)).slice(2)).toEqual([day.terminalCode, '120.00', '15.65']);
  await expect(rows(page, 'purchases')).toHaveCount(2);

  // by hand: an amount and a reason, or nothing is sent
  await page.getByTestId('credit-adjust').click();
  await expect(page.getByTestId('credit-amount-error')).toHaveText('Type an amount above zero, for example 50 or 12.50.');
  await expect(page.getByTestId('credit-reason-error')).toHaveText('Say why.');
  await page.getByTestId('credit-amount').fill('50');
  await page.getByTestId('credit-reason').fill('Goodwill after a long wait');
  await page.getByTestId('credit-adjust').click();
  await expect(page.getByTestId('credit-said')).toHaveText('Saved');
  await expect(tile(page, 'credit')).toHaveText('60.00');
  expect((await cells(page, 'ledger', 'Goodwill')).slice(1)).toEqual(['Changed by hand', '', world.shopCode, 'Browser Owner', 'Goodwill after a long wait', '50.00', '60.00']);
  // more than there is cannot be taken away
  await page.getByTestId('credit-direction').selectOption('take');
  await page.getByTestId('credit-amount').fill('60.01');
  await page.getByTestId('credit-reason').fill('Too much');
  await page.getByTestId('credit-adjust').click();
  await expect(page.getByTestId('credit-said')).toHaveText('The customer does not have this much store credit.');
  await page.getByTestId('credit-amount').fill('60');
  await page.getByTestId('credit-adjust').click();
  await expect(page.getByTestId('credit-said')).toHaveText('Saved');
  await expect(tile(page, 'credit')).toHaveText('0.00');
  await expect(rows(page, 'ledger')).toHaveCount(4);

  // the file: both tables, whole
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export').click()]);
  expect(download.suggestedFilename()).toBe('C0000001.xlsx');
  const sheets = await readExcelFile(await download.path());
  expect(sheets.map((s) => [s.sheet, s.data.length])).toEqual([['Store credit ledger', 5], ['What they bought', 3]]);
  expect(sheets[0]!.data[1]!.slice(1)).toEqual(['Changed by hand', null, world.shopCode, 'Browser Owner', 'Too much', -60, 0]);

  // a customer who holds credit is not taken off the list
  await world.call('POST', `/customers/${day.amina.id}/credit`, { amount: 500, reason: 'For the check' });
  await page.getByTestId('customer-remove').click();
  await page.getByTestId('customer-remove-yes').click();
  await expect(page.getByTestId('customer-said')).toHaveText('This customer still has store credit. Bring the balance to zero first.');

  // from the ledger to the documents, which name the customer and say what happened to the credit
  await page.getByRole('link', { name: day.S2.invoiceNo }).first().click();
  await expect(page.getByTestId('sale-number')).toHaveText(day.S2.invoiceNo);
  await expect(page.getByTestId('sale-credit')).toHaveText('৳ 30.00; ৳ 10.00 was left');
  expect((await cells(page, 'payments', 'Store credit')).slice(0, 3)).toEqual(['Store credit', "Store credit, the customer's own", '30.00']);
  await page.getByTestId('sale-customer').click();
  await expect(page.getByTestId('customer-name')).toHaveText('Amina');
  await page.getByRole('link', { name: day.R1.creditNoteNo }).click();
  await expect(page.getByTestId('return-number')).toHaveText(day.R1.creditNoteNo);
  await expect(page.getByTestId('return-credit')).toHaveText('৳ 40.00; the balance became ৳ 40.00');
  await expect(page.getByTestId('return-customer')).toHaveText('Amina');
});

test('customers a shop already had, from a file', async ({ page }) => {
  const world = await World.owner();
  await world.shop();
  await world.call('POST', '/customers', { name: 'Amina', phone: '01712345678' });
  await signIn(page, world.email);
  await page.goto('/customers');
  const file = (text: string, name = 'customers.csv') => ({ name, mimeType: 'text/csv', buffer: Buffer.from(text) });
  // the columns in another order; one phone the shop has, one row without a mobile number, one empty row
  await page.getByTestId('customer-file').setInputFiles(file('Phone,Note,Name\n+8801812345678,Wholesale,Babul Mia\n01712345678,,Amina under another name\n12345,,No phone\n,,\n01912345678,,Chanda\n'));
  await expect(page.getByTestId('customer-import-said')).toHaveText('2 added, 1 skipped because the phone is already known. Not read, for want of a name or a mobile number: row 3.');
  await expect(page.getByTestId('count')).toHaveText('3 customers');
  expect(await cells(page, 'customers', 'Babul Mia')).toEqual(['C0000002', 'Babul Mia', '01812345678', '0.00', '0', '0.00', 'Wholesale']);
  expect((await cells(page, 'customers', 'Chanda')).slice(0, 3)).toEqual(['C0000003', 'Chanda', '01912345678']);
  // the same file again adds nobody; a file with nothing in it is said to be empty
  await page.getByTestId('customer-file').setInputFiles(file('Phone,Note,Name\n+8801812345678,Wholesale,Babul Mia\n'));
  await expect(page.getByTestId('customer-import-said')).toHaveText('0 added, 1 skipped because the phone is already known.');
  await page.getByTestId('customer-file').setInputFiles(file('Name,Phone\n'));
  await expect(page.getByTestId('customer-import-said')).toHaveText('There is no customer in this file.');
  // without a first row of titles: name, phone, note
  await page.getByTestId('customer-file').setInputFiles(file('Dipu,01612345678,Tea stall\n'));
  await expect(page.getByTestId('customer-import-said')).toHaveText('1 added, 0 skipped because the phone is already known.');
  expect(await cells(page, 'customers', 'Dipu')).toEqual(['C0000004', 'Dipu', '01612345678', '0.00', '0', '0.00', 'Tea stall']);
});

test('the store credit report, and the method a shop adds to give store credit', async ({ page }) => {
  const world = await World.owner();
  await world.shop();
  await creditDay(world);
  await signIn(page, world.email);
  await page.getByTestId('menu-reports').click();
  await page.getByTestId('tab-credit').click();
  await expect(tile(page, 'outstanding')).toHaveText('10.00');
  await expect(page.getByTestId('tile-outstanding').locator('em')).toHaveText('1 customer with credit');
  await expect(tile(page, 'issued')).toHaveText('40.00');
  await expect(tile(page, 'used')).toHaveText('30.00');
  await expect(tile(page, 'adjusted')).toHaveText('0.00');
  expect(await cells(page, 'credit-moved', 'Given for returns')).toEqual(['Given for returns', '1', '40.00']);
  expect(await cells(page, 'credit-moved', 'Spent on sales')).toEqual(['Spent on sales', '1', '30.00']);
  expect(await cells(page, 'credit-holders', 'Amina')).toEqual(['C0000001', 'Amina', '01712345678', '10.00']);
  // yesterday nothing moved; what is owed is still what is owed now
  await page.getByTestId('quick-yesterday').click();
  await expect(page.getByTestId('range-said')).toContainText(dhakaDay(-1));
  await expect(tile(page, 'issued')).toHaveText('0.00');
  await expect(tile(page, 'outstanding')).toHaveText('10.00');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export').click()]);
  expect(download.suggestedFilename()).toBe(`store-credit-${dhakaDay(-1)}.xlsx`);
  await page.getByRole('link', { name: 'Amina' }).click();
  await expect(page.getByTestId('customer-code')).toHaveText('C0000001');
  // in the payments report store credit is a method like any other
  await page.goto('/reports/payments');
  expect((await cells(page, 'payments', 'Store credit')).slice(0, 4)).toEqual(['Store credit', "Store credit, the customer's own", '1', '30.00']);

  // the method: no fee and nothing to type; a shop that has one cannot add a second
  await page.goto('/shop/payments');
  await expect(page.getByTestId('method-Store credit-type')).toHaveText("Store credit, the customer's own");
  for (const id of ['method-Store credit-fee', 'method-Store credit-reference', 'method-Store credit-fee-back']) await expect(page.getByTestId(id)).toHaveCount(0);
  await page.getByTestId('new-method-type').selectOption('store_credit');
  await expect(page.getByTestId('new-method-fee')).toHaveCount(0);
  await page.getByTestId('new-method-name').fill('Credit again');
  await page.getByTestId('new-method-save').click();
  await expect(page.getByTestId('new-method-said')).toHaveText('This shop already has a store credit method.');
  // it can be renamed, and taken out of use
  await page.getByTestId('method-Store credit-name').fill('Shop credit');
  await page.getByTestId('method-Store credit-enabled').uncheck();
  await page.getByTestId('method-Store credit-save').click();
  await expect(page.getByTestId('method-Shop credit-name')).toHaveValue('Shop credit');
  expect((await world.call<any[]>('GET', '/payment-methods')).find((m) => m.type === 'store_credit')).toMatchObject({ name: 'Shop credit', enabled: false, feeRate: 0 });
});

test('a shop adds its store credit method in the back office', async ({ page }) => {
  const world = await World.owner();
  await world.shop();
  await signIn(page, world.email);
  await page.goto('/shop/payments');
  await page.getByTestId('new-method-type').selectOption('store_credit');
  await page.getByTestId('new-method-name').fill('Store credit');
  await page.getByTestId('new-method-name-bn').fill('স্টোর ক্রেডিট');
  await page.getByTestId('new-method-save').click();
  await expect(page.getByTestId('method-Store credit-type')).toHaveText("Store credit, the customer's own");
  expect((await world.call<any[]>('GET', '/payment-methods')).find((m) => m.type === 'store_credit')).toMatchObject({ name: 'Store credit', nameBn: 'স্টোর ক্রেডিট', enabled: true, feeRate: 0, requiresReference: false });
});

test('customers for someone who may not change them; in Bangla, and on a phone', async ({ page }) => {
  const world = await World.owner();
  await world.shop();
  const day = await creditDay(world);
  const keeper = await world.employee('Kamal', 'stock_keeper', '4444');
  await page.setViewportSize({ width: 390, height: 800 });
  await signIn(page, keeper);
  await page.goto('/customers');
  await expect(page.getByTestId('read-only')).toBeVisible();
  await expect(rows(page, 'customers')).toHaveText([/Amina/]);
  for (const id of ['customer-new', 'customer-file']) await expect(page.getByTestId(id)).toHaveCount(0);
  await fits(page);
  await page.goto(`/customers/${day.amina.id}`);
  await expect(page.getByTestId('customer-name-field')).toBeDisabled();
  await expect(rows(page, 'ledger')).toHaveCount(2);
  for (const id of ['customer-save', 'customer-remove', 'credit-adjust']) await expect(page.getByTestId(id)).toHaveCount(0);
  await fits(page);
  // a report is not for him
  await page.goto('/reports/credit');
  await expect(page.getByTestId('not-allowed')).toBeVisible();

  await page.getByTestId('language').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'bn');
  await page.goto('/customers');
  await expect(page.getByTestId('menu-customers')).toHaveText('গ্রাহক');
  await expect(page.getByTestId('count')).toHaveText('1 জন গ্রাহক');
  await fits(page);
  await page.goto(`/customers/${day.amina.id}`);
  expect((await cells(page, 'ledger', day.R1.creditNoteNo))[1]).toBe('ফেরতের জন্য দেওয়া');
  await fits(page);
});

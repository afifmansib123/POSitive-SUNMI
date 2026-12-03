import { expect, type Page } from '@playwright/test';
import { fiscalYearOf, formatCreditNoteNo, formatInvoiceNo } from '@positive/documents';
import { buildPriceData, type Cart, priceCart, refundLine, refundTotals } from '@positive/pricing';
import { randomUUID } from 'node:crypto';
import readExcelFile from 'read-excel-file/node';
import { dhakaDay } from './trading';
import { fits, signIn, test, unique, World } from './world';

// Chapter 40: a sale of one shop taken back at the other, and what the shops then owe each
// other (POS-134, HQ-023, AC-18, AC-36).
//
// Worked out by hand, before a page was opened. Soap sells at 40.00 and cost the first shop 30.00.
//   the first shop (the list)   100 soap
//   the second shop             the same list, pushed; no stock
//   S1  the first shop sells 3 soap to Amina          120.00  cash
//   R1  the second shop takes 1 of them back           40.00  cash from its drawer
//   R2  the second shop takes 1 more back              40.00  as store credit: Amina holds 40.00
//   S2  the first shop sells Amina 1 soap              40.00  25.00 store credit + 15.00 cash
// So:
//   the first shop owes the second     80.00 for the two returns, nothing for credit:   80.00
//   the second shop owes the first     nothing for returns, 25.00 for the credit it
//                                      issued and the first shop took:                   25.00
//   set against each other             the first shop pays the second                    55.00
//   the first shop                     2 sales, 160.00, no refund; 96 soap
//   the second shop                    no sale, 2 refunds, 80.00: net -80.00; 2 soap at 30.00
async function day() {
  const world = await World.owner();
  const first = await world.shop('First Shop');
  await world.rows([{ name: 'Soap', category: 'Grocery', price: '40', cost: '30', barcodes: '8940000000019', stock: '100' }]);
  const second = await world.shop('Second Shop');
  const push = randomUUID();
  await world.call('PUT', `/owner/catalogue/pushes/${push}`, { targetShopId: second.id, prices: true }, null);
  await expect.poll(async () => (await world.call<{ status: string }>('GET', `/owner/catalogue/pushes/${push}`, undefined, null)).status).toBe('done');

  // A counter in a shop, with a manager, a cashier, a store credit method and an open shift.
  const counter = async (shop: { id: string; code: string }) => {
    world.shopId = shop.id;
    const serial = unique('D3');
    const terminal = await world.call<{ code: string }>('POST', '/terminals', { serial, name: 'Counter', deviceType: 'counter' });
    const roles = await world.call<any[]>('GET', '/roles');
    const hire = async (name: string, pin: string, key: string) => {
      const e = await world.call<{ id: string }>('POST', '/employees', { name, pin, roleIds: [roles.find((r) => r.key === key).id] });
      return { id: e.id, as: { serial, employeeToken: (await world.call<{ employeeToken: string }>('POST', '/pin/check', { pin }, shop.id, { serial })).employeeToken } };
    };
    const manager = await hire('Manager', '1111', 'shop_manager');
    const cashier = await hire('Cashier', '2222', 'cashier');
    const credit = (await world.call<{ id: string }>('POST', '/payment-methods', { type: 'store_credit', name: 'Store credit', feeRate: 0 })).id;
    const cash = (await world.call<any[]>('GET', '/payment-methods')).find((m) => m.type === 'cash').id as string;
    const shiftId = randomUUID();
    await world.call('PUT', `/shifts/${shiftId}`, { employeeId: cashier.id, openedAt: new Date().toISOString(), openingFloat: 10000 }, shop.id, cashier.as);
    return { shop, serial, code: terminal.code, manager, cashier, credit, cash, shiftId, invoices: 0, notes: 0 };
  };
  const one = await counter(first);
  const two = await counter(second);
  world.shopId = first.id;
  const [{ variants: [{ id: soap }] }] = await world.find('Soap');
  const amina = await world.call<{ id: string; code: string }>('POST', '/customers', { name: 'Amina', phone: '01712345640' });

  const feed = await world.call<any>('GET', '/catalogue/changes?limit=5000', undefined, first.id, { serial: one.serial });
  const settings = Object.fromEntries((await world.call<any[]>('GET', '/settings', undefined, first.id)).map((s) => [s.key, s.value]));
  const data = buildPriceData(feed, { regime: settings['tax.regime'], pricesIncludeVat: settings['tax.prices_include_vat'] });
  // The first shop sells soap to Amina.
  const sell = async (quantity: number, pay: (total: number) => object[]) => {
    const cart: Cart = { at: new Date().toISOString(), lines: [{ id: 'L1', variantId: soap, quantity }] };
    const result = priceCart(cart, data);
    const body = { shiftId: one.shiftId, employeeId: one.cashier.id, offline: false, priceRev: 0, cart, result, customerId: amina.id, invoiceNo: formatInvoiceNo(first.code, one.code, fiscalYearOf(new Date(cart.at)), ++one.invoices), payments: pay(result.totals.total) };
    return world.call<any>('PUT', `/sales/${randomUUID()}`, body, first.id, one.cashier.as);
  };
  // The second shop takes one bar of a sale back, as its till does: the sale found by its number.
  const takeBack = async (invoiceNo: string, reason: string, pay: (total: number) => object[]) => {
    const sale = await world.call<any>('GET', `/sales/by-invoice/${invoiceNo}`, undefined, second.id, two.cashier.as);
    const amounts = refundLine(sale.lines[0], sale.lines[0].returned, 1000, sale.pricesIncludeVat), t = refundTotals([amounts]);
    return world.call<any>('PUT', `/refunds/${randomUUID()}`, {
      saleId: sale.id, shiftId: two.shiftId, employeeId: two.manager.id, refundedAt: new Date().toISOString(), reason, creditNoteNo: formatCreditNoteNo(second.code, two.code, fiscalYearOf(new Date()), ++two.notes),
      lines: [{ lineId: 'L1', quantity: 1000, amounts }], totals: { amount: t.amount, base: t.base, sd: t.sd, vat: t.vat, total: t.total }, payments: pay(t.total),
    }, second.id, two.manager.as);
  };
  const byCash = (t: number) => ({ methodId: one.cash, amount: t, tendered: t, change: 0 });

  const S1 = await sell(3000, (t) => [byCash(t)]);
  const R1 = await takeBack(S1.invoiceNo, 'Wrong scent', (t) => [{ methodId: two.cash, amount: t, rounding: 0 }]);
  const R2 = await takeBack(S1.invoiceNo, 'One too many', (t) => [{ methodId: two.credit, amount: t }]);
  const S2 = await sell(1000, (t) => [{ methodId: one.credit, amount: 2500 }, byCash(t - 2500)]);
  return { world, first, second, S1, R1, R2, S2, two };
}
const rows = (page: Page, table: string) => page.getByTestId(`${table}-row`);
const cells = async (page: Page, table: string, text: string) => {
  const row = rows(page, table).filter({ hasText: text });
  await expect(row).toHaveCount(1);
  return (await row.locator('td').allInnerTexts()).map((c) => c.trim());
};
const into = async (page: Page, shop: { code: string }, name: string) => {
  await page.goto('/shops');
  await page.getByTestId(`shop-${shop.code}`).click();
  await expect(page.getByTestId('shop-name')).toHaveText(name);
};

test('sell in the first shop, return in the second: the owner sees what is to settle, listed, as a file (AC-18, AC-36, HQ-023)', async ({ page }) => {
  const { world, first, second, S1, R1, R2, S2 } = await day();
  const [F, S] = [`First Shop (${first.code})`, `Second Shop (${second.code})`];
  await signIn(page, world.email);
  await page.goto('/owner');
  // each shop's own figures: the first sold, the second only gave back
  await expect(page.getByTestId(`shop-${first.code}`).getByTestId('tile-net-0').locator('strong')).toHaveText('160.00');
  await expect(page.getByTestId(`shop-${second.code}`).getByTestId('tile-net-1').locator('strong')).toHaveText('-80.00');
  // to settle
  await expect(page.getByTestId('report-owner-settle').locator('th')).toHaveText(['Who owes whom', 'For returns taken there', 'For store credit spent there', 'Total']);
  expect(await cells(page, 'owner-settle', `${F} owes`)).toEqual([`${F} owes ${S}`, '80.00', '0.00', '80.00']);
  expect(await cells(page, 'owner-settle', `${S} owes`)).toEqual([`${S} owes ${F}`, '0.00', '25.00', '25.00']);
  await expect(page.getByTestId('settle-net')).toHaveText(`Set against each other: ${F} pays ${S} ৳ 55.00.`);

  // listed
  await page.getByTestId('to-settlement').click();
  await expect(page.locator('h1')).toHaveText('Between the shops: what is to settle');
  await expect(page.getByTestId('range-said')).toContainText(dhakaDay());
  expect(await cells(page, 'owner-settle', `${F} owes`)).toEqual([`${F} owes ${S}`, '80.00', '0.00', '80.00']);
  await expect(page.getByTestId('settle-net')).toHaveText(`Set against each other: ${F} pays ${S} ৳ 55.00.`);
  await expect(rows(page, 'settle-returns')).toHaveCount(2);
  const r1 = await cells(page, 'settle-returns', R1.creditNoteNo);
  expect([r1[0], ...r1.slice(2)]).toEqual([R1.creditNoteNo, S1.invoiceNo, F, S, 'Cash', '40.00']);
  expect((await cells(page, 'settle-returns', R2.creditNoteNo)).slice(2)).toEqual([S1.invoiceNo, F, S, 'Store credit', '40.00']);
  await expect(rows(page, 'settle-credit')).toHaveCount(1);
  expect((await cells(page, 'settle-credit', 'Amina')).slice(1)).toEqual(['Amina (C0000001)', S2.invoiceNo, S, F, '25.00']);
  // the documents are each shop's own: numbers here, not links
  await expect(page.getByRole('link', { name: R1.creditNoteNo })).toHaveCount(0);
  await expect(page.getByRole('link', { name: S1.invoiceNo })).toHaveCount(0);

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export').click()]);
  expect(download.suggestedFilename()).toBe(`to-settle-${dhakaDay()}.xlsx`);
  const sheets = await readExcelFile(await download.path());
  expect(sheets.map((s) => s.sheet)).toEqual(['To settle between the shops', 'Returns taken at another shop', 'Store credit spent elsewhere']);
  expect(sheets[0]!.data.slice(1)).toEqual([[`${F} owes ${S}`, 80, 0, 80], [`${S} owes ${F}`, 0, 25, 25]]);
  expect(sheets[1]!.data.slice(1).map((r) => [r[0], r[2], r[5], r[6]])).toEqual([[R1.creditNoteNo, S1.invoiceNo, 'Cash', 40], [R2.creditNoteNo, S1.invoiceNo, 'Store credit', 40]]);
  expect(sheets[2]!.data[1]!.slice(1)).toEqual(['Amina (C0000001)', S2.invoiceNo, S, F, 25]);

  // yesterday nothing crossed; and days that cannot be shown
  await page.goto(`/owner/settlement?from=${dhakaDay(-1)}&to=${dhakaDay(-1)}`);
  await expect(page.getByTestId('range-said')).toContainText(dhakaDay(-1));
  expect(await cells(page, 'owner-settle', `${F} owes`)).toEqual([`${F} owes ${S}`, '0.00', '0.00', '0.00']);
  await expect(page.getByTestId('settle-net')).toHaveText(`Set against each other: nothing is left between ${F} and ${S}.`);
  await expect(page.getByTestId('settle-returns-empty')).toHaveText('No return was taken at another shop in these days.');
  await expect(page.getByTestId('settle-credit-empty')).toHaveText('No store credit was spent in another shop in these days.');
  await page.getByTestId('to-owner').click(); // back to the owner's view, for the same days
  await expect(page.getByTestId('range-said')).toContainText(dhakaDay(-1));
  await expect(page.getByTestId('settle-net')).toContainText('nothing is left');
  await page.goto(`/owner/settlement?from=${dhakaDay()}&to=${dhakaDay(-2)}`);
  await expect(page.getByTestId('range-refused')).toBeVisible();
});

test('each shop reads its own document: the sale names the shop that took goods back, the return names the shop that sold', async ({ page }) => {
  const { world, first, second, S1, R1, R2, two } = await day();
  const [F, S] = [`First Shop (${first.code})`, `Second Shop (${second.code})`];
  await signIn(page, world.email);

  // the first shop: its sale, with two bars back, taken at the other shop
  await into(page, first, 'First Shop');
  await page.goto(`/sales/${S1.id}`);
  await expect(page.getByTestId('sale-number')).toHaveText(S1.invoiceNo);
  await expect(page.getByTestId('tile-refunded').locator('strong')).toHaveText('80.00');
  await expect(page.getByTestId('report-credit-notes').locator('th')).toHaveText(['Number', 'When', 'Total', 'Reason', 'Taken back at']);
  const note = await cells(page, 'credit-notes', R1.creditNoteNo);
  expect([note[0], ...note.slice(2)]).toEqual([R1.creditNoteNo, '40.00', 'Wrong scent', S]);
  expect((await cells(page, 'credit-notes', R2.creditNoteNo))[4]).toBe(S);
  await expect(page.getByTestId('report-credit-notes').getByRole('link')).toHaveCount(0); // another shop's documents are not opened from here
  expect((await cells(page, 'lines', 'Soap'))[9]).toBe('2');
  // and its list of returns has none of them
  await page.goto('/sales/returns');
  await expect(page.getByTestId('count')).toHaveText('0 returns');
  await page.goto(`/sales/returns/${R1.id}`);
  await expect(page.getByTestId('not-found')).toBeVisible();

  // the second shop: the credit notes are its own
  await into(page, second, 'Second Shop');
  await page.goto('/sales/returns');
  await expect(rows(page, 'returns')).toHaveCount(2);
  const listed = await cells(page, 'returns', R1.creditNoteNo);
  expect([listed[2], listed[3], listed[4], listed[6]]).toEqual([two.code, `${S1.invoiceNo} · sold at ${F}`, '40.00', 'Wrong scent']);
  await expect(page.getByRole('link', { name: S1.invoiceNo })).toHaveCount(0); // the sale is the other shop's
  await page.getByRole('link', { name: R1.creditNoteNo }).click();
  await expect(page.getByTestId('return-number')).toHaveText(R1.creditNoteNo);
  await expect(page.getByTestId('return-sold-at')).toHaveText(F);
  await expect(page.getByTestId('return-sale')).toHaveText(S1.invoiceNo);
  expect(await page.getByTestId('return-sale').evaluate((e) => e.tagName)).toBe('SPAN');
  await expect(page.getByTestId('return-other-shop')).toHaveText("This sale is First Shop's. The goods, the money given back and this credit note are this shop's; the owner sees what First Shop owes for it.");
  expect((await cells(page, 'lines', 'Soap')).slice(0, 2)).toEqual(['Soap', '1']);
  expect((await cells(page, 'payments', 'Cash')).slice(0, 3)).toEqual(['Cash', 'Cash', '40.00']);
  // the two bars are on the second shop's shelf, at what they cost the first
  await page.getByTestId('menu-stock').click();
  await expect(page.locator('[data-testid="stock-row"][data-name="Soap"]').getByTestId('quantity')).toHaveText('2 pc');
  await page.locator('[data-testid="stock-row"][data-name="Soap"]').getByTestId('stock-link').click();
  await expect(page.getByTestId('avg-cost')).toHaveText('৳ 30.00');
  world.shopId = first.id;
  expect((await world.find('Soap'))[0].variants[0].stock).toBe(96000);
});

test('to settle, on a phone and in Bangla; with one shop; and not for an employee', async ({ page }) => {
  const { world, first } = await day();
  await page.setViewportSize({ width: 390, height: 800 });
  await signIn(page, world.email);
  await page.goto('/owner');
  await expect(page.getByTestId('settle-net')).toBeVisible();
  await fits(page);
  await page.getByTestId('to-settlement').click();
  await expect(rows(page, 'settle-returns')).toHaveCount(2);
  await fits(page);
  await page.getByTestId('language').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'bn');
  await expect(page.locator('h1')).toHaveText('দোকানগুলোর মধ্যে: যা মেটাতে হবে');
  await fits(page);
  await page.getByTestId('language').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');

  // an employee owns nothing: the address leads to the shop picker
  world.shopId = first.id;
  const manager = await world.employee('Kamal', 'shop_manager', '4444');
  await page.getByTestId('sign-out').click();
  await page.waitForURL(/\/sign-in/);
  await signIn(page, manager);
  await page.goto('/owner/settlement');
  await page.waitForURL(/\/shops$/);

  // an owner of one shop: nothing between shops
  const alone = await World.owner();
  await alone.shop('Only Shop');
  await page.getByTestId('sign-out').click();
  await page.waitForURL(/\/sign-in/);
  await signIn(page, alone.email);
  await page.goto('/owner');
  await expect(page.getByTestId('report-owner-figures')).toBeVisible();
  await expect(page.getByTestId('settle')).toHaveCount(0);
  await page.goto('/owner/settlement');
  await expect(page.getByTestId('one-shop')).toHaveText('There is one shop: nothing can be owed between shops.');
});

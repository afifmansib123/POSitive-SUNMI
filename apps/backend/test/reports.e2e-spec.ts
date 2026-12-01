import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { buildPriceData, type Cart, type CartLine, priceCart, refundLine, refundTotals } from '@positive/pricing';
import { Aedes } from 'aedes';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:net';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';
import { dhakaDay } from '../src/v1/reports/range.js';
import { fiscalYearOf, formatCreditNoteNo, formatInvoiceNo } from '../src/v1/sales/sale/invoice-number.js';

let app: INestApplication;
let broker: Server;

type Caller = { token?: string; shopId?: string; device?: 'counter' | 'handheld' | 'web'; serial?: string; employeeToken?: string };
function call(method: 'get' | 'post' | 'patch' | 'put' | 'delete', path: string, who: Caller = {}, body?: unknown) {
  const r = request(app.getHttpServer())[method](`/v1${path}`);
  if (who.token) r.set('Authorization', `Bearer ${who.token}`);
  if (who.shopId) r.set('X-Shop-Id', who.shopId);
  if (who.device) r.set('X-Device-Type', who.device);
  if (who.serial) r.set('X-Terminal-Serial', who.serial);
  if (who.employeeToken) r.set('X-Employee-Token', who.employeeToken);
  if (method === 'post') r.set('Idempotency-Key', randomUUID());
  return body === undefined ? r : r.send(body as object);
}

beforeAll(async () => {
  const aedes = await Aedes.createBroker();
  broker = createServer(aedes.handle).listen(1884);
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = setupApp(mod.createNestApplication());
  await app.init();
});
afterAll(async () => {
  await app.close();
  broker.close();
});

// The reports are checked against one small day of trading that can be worked out by hand:
//
//   S1  2 soap + 1 book          380.00  cash       soap 40.00 (15% VAT inside, cost 30.00), book 300.00 (exempt, cost 200.00)
//   S2  5 soap                   200.00  card       the bank's fee is 2%: 4.00
//   S3  1 soap                    40.00  cash       made OFFLINE the day before, by an employee the backend does not know
//   R1  1 soap of S1 comes back   40.00  cash
//   V1  a number issued and not used
//   S4  1 soap, 10% off           36.00  cash
const owner: Caller = { device: 'web' };
const other: Caller = { device: 'web' };
let pos: Caller, asCashier: Caller, asManager: Caller;
let cashierId: string, managerId: string, shiftId: string, terminalCode: string;
let soap: string, book: string, cash: string, card: string;
let S1: any, S3: any, R1: any;
const rows: Record<string, any[]> = {};
let settings: Record<string, any> = {};
let serial = 0;
const fy = () => fiscalYearOf(new Date());
const report = async (name: string, query = '', who: Caller = owner) => (await call('get', `/reports/${name}${query}`, who)).body.data;
let WIDE = ''; // a range that surely holds everything: the day before yesterday to tomorrow

async function sell(lines: Omit<CartLine, 'id'>[], pay: (total: number) => object[], over: Record<string, any> = {}) {
  const { at, ...rest } = over;
  const cart: Cart = { at: at ?? new Date().toISOString(), lines: lines.map((l, i) => ({ id: `L${i + 1}`, ...l })) };
  const result = priceCart(cart, buildPriceData(rows as any, { regime: settings['tax.regime'], pricesIncludeVat: settings['tax.prices_include_vat'] }));
  const body = { shiftId, employeeId: cashierId, offline: false, priceRev: 0, cart, result, invoiceNo: formatInvoiceNo('RPT1', terminalCode, fiscalYearOf(new Date(cart.at)), ++serial), payments: pay(result.totals.total), ...rest };
  const r = await call('put', `/sales/${randomUUID()}`, body.offline ? pos : asCashier, body);
  expect(r.status).toBe(200);
  return r.body.data;
}
const byCash = (t: number) => [{ methodId: cash, amount: t, tendered: t, change: 0 }];

describe('a small day of trading', () => {
  it('is made', async () => {
    owner.token = (await call('post', '/auth/sign-up', {}, { name: 'Report Owner', email: 'report-owner@e2e.test', password: 'password-1' })).body.data.token;
    owner.shopId = (await call('post', '/shops', owner, { code: 'RPT1', name: 'Report Shop' })).body.data.id;
    other.token = (await call('post', '/auth/sign-up', {}, { name: 'Other', email: 'report-other@e2e.test', password: 'password-1' })).body.data.token;
    other.shopId = (await call('post', '/shops', other, { code: 'RPT2', name: 'Other Shop' })).body.data.id;
    terminalCode = (await call('post', '/terminals', owner, { serial: 'RPT-D3-0001', name: 'Counter', deviceType: 'counter' })).body.data.code;
    pos = { token: owner.token, shopId: owner.shopId, device: 'counter', serial: 'RPT-D3-0001' };
    const roles = (await call('get', '/roles', owner)).body.data;
    const hire = async (name: string, pin: string, key: string) => {
      const e = (await call('post', '/employees', owner, { name, pin, roleIds: [roles.find((r: any) => r.key === key).id] })).body.data;
      return [e.id as string, { ...pos, employeeToken: (await call('post', '/pin/check', pos, { pin })).body.data.employeeToken } as Caller] as const;
    };
    [managerId, asManager] = await hire('Manager', '1111', 'shop_manager');
    [cashierId, asCashier] = await hire('Cashier', '2222', 'cashier');

    const exempt = (await call('get', '/vat-items', owner)).body.data.find((v: any) => v.key === 'exempt').id;
    const toiletries = (await call('post', '/categories', owner, { name: 'Toiletries' })).body.data.id;
    const books = (await call('post', '/categories', owner, { name: 'Books', vatItemId: exempt })).body.data.id;
    const pc = (await call('get', '/units', owner)).body.data.find((u: any) => u.symbol === 'pc').id;
    const make = async (name: string, categoryId: string, price: number) => (await call('post', '/products', owner, { name, categoryId, unitId: pc, variants: [{ price, isDefault: true }] })).body.data.variants[0].id;
    soap = await make('Soap', toiletries, 4000);
    book = await make('Book', books, 30000);
    card = (await call('post', '/payment-methods', owner, { type: 'card_manual', name: 'Card', feeRate: 200 })).body.data.id;
    cash = (await call('get', '/payment-methods', owner)).body.data.find((m: any) => m.type === 'cash').id;
    await call('put', `/stock-documents/${randomUUID()}`, owner, { type: 'in', lines: [{ variantId: soap, quantity: 100_000, unitCost: 3000 }, { variantId: book, quantity: 10_000, unitCost: 20000 }] });
    const feed = (await call('get', '/catalogue/changes?limit=5000', pos)).body.data;
    for (const k of ['vatItems', 'categories', 'products', 'variants', 'barcodes', 'promotions', 'promotionItems']) rows[k] = feed[k];
    settings = Object.fromEntries((await call('get', '/settings', pos)).body.data.map((s: any) => [s.key, s.value]));
    shiftId = randomUUID();
    await call('put', `/shifts/${shiftId}`, asCashier, { employeeId: cashierId, openedAt: new Date().toISOString(), openingFloat: 10000 });
    const day = (offset: number) => dhakaDay(new Date(Date.now() + offset * 86_400_000));
    WIDE = `?from=${day(-2)}&to=${day(1)}`;

    S1 = await sell([{ variantId: soap, quantity: 2000 }, { variantId: book, quantity: 1000 }], byCash);
    await sell([{ variantId: soap, quantity: 5000 }], (t) => [{ methodId: card, amount: t, approvalCode: 'OK1234', last4: '4242' }]);
    S3 = await sell([{ variantId: soap, quantity: 1000 }], byCash, { offline: true, at: new Date(Date.now() - 86_400_000).toISOString(), employeeId: randomUUID() });
    expect(S3.flags.map((f: any) => f.code)).toEqual(['employee_unknown']);

    const line = S1.lines[0], amounts = refundLine(line, 0, 1000, true), t = refundTotals([amounts]);
    R1 = (await call('put', `/refunds/${randomUUID()}`, asManager, {
      saleId: S1.id, shiftId, employeeId: managerId, refundedAt: new Date().toISOString(), reason: 'Wrong scent', creditNoteNo: formatCreditNoteNo('RPT1', terminalCode, fy(), 1),
      lines: [{ lineId: 'L1', quantity: 1000, amounts }], totals: { amount: t.amount, base: t.base, sd: t.sd, vat: t.vat, total: t.total }, payments: [{ methodId: cash, amount: t.total }],
    })).body.data;
    expect([R1.total, R1.vat]).toEqual([4000, 521]);
    const v = await call('put', `/voids/${randomUUID()}`, asManager, { employeeId: managerId, invoiceNo: formatInvoiceNo('RPT1', terminalCode, fy(), ++serial), voidedAt: new Date().toISOString(), reason: 'Card declined' });
    expect(v.status).toBe(200);
    const S4 = await sell([{ variantId: soap, quantity: 1000, discount: { type: 'percent', value: 10 } }], byCash);
    expect([S1.total, S1.vat, S4.total, S4.vat]).toEqual([38000, 1043, 3600, 470]);
  });
});

describe('business overview', () => {
  it('adds up sales, refunds beside them, VAT, cost and profit', async () => {
    const o = await report('overview', WIDE);
    expect(o).toMatchObject({
      sales: 4, total: 65600, vat: 4644, gross: 66000, discounts: 400, promotions: 0, averageSale: 16400, offline: 1, flagged: 1,
      refunds: 1, refundTotal: 4000, refundVat: 521,
      net: 61600, netVat: 4123,
      // before VAT: 609.56 sold, 34.79 back. Cost: 9 soap and a book, less the soap that came back.
      netBase: 60956 - 3479, cost: 47000 - 3000, profit: 60956 - 3479 - 44000,
    });
    expect(o.byDay).toHaveLength(4);
    expect(o.byDay.reduce((a: number, d: any) => a + d.sales, 0)).toBe(4);
    expect(o.byDay.reduce((a: number, d: any) => a + d.net, 0)).toBe(61600);
    // the offline sale belongs to the day it was SOLD, not the day it arrived
    expect(dhakaDay(new Date(S3.soldAt))).not.toBe(dhakaDay(new Date(S3.receivedAt)));
    expect(o.byDay.find((d: any) => d.day === dhakaDay(new Date(S3.soldAt)))).toMatchObject({ sales: 1, total: 4000, refunds: 0 });
    expect(o.byDay.find((d: any) => d.day === dhakaDay(new Date(S1.soldAt)))).toMatchObject({ sales: 3, total: 61600, refunds: 1, refundTotal: 4000, net: 57600 });
    expect(o.byHour).toHaveLength(24);
    expect(o.byHour.reduce((a: number, h: any) => a + h.total, 0)).toBe(65600);
  });

  it('follows the range: one day, one month, nothing, and what is not a range', async () => {
    const soldDay = dhakaDay(new Date(S3.soldAt));
    expect(await report('overview', `?from=${soldDay}&to=${soldDay}`)).toMatchObject({ sales: 1, total: 4000, refunds: 0, from: soldDay, to: soldDay });
    expect((await report('overview', '?from=2025-01')).sales).toBe(0);
    expect((await report('overview', '?from=2025-01')).byDay).toHaveLength(31);
    expect((await report('overview')).from).toBe(dhakaDay(new Date())); // nothing given: today
    expect((await call('get', '/reports/overview?from=29/11/2026', owner)).body.error).toBe('VALIDATION');
    expect((await call('get', '/reports/overview?from=2026-11-30&to=2026-11-01', owner)).body.error).toBe('VALIDATION');
    expect((await call('get', '/reports/overview?from=2025-01-01&to=2026-12-31', owner)).body.error).toBe('VALIDATION');
  });

  it('is for those who may see reports, and only of their own shop', async () => {
    expect((await call('get', `/reports/overview${WIDE}`, asCashier)).body.error).toBe('NO_PERMISSION');
    expect((await call('get', `/reports/vat${WIDE}`, asCashier)).body.error).toBe('NO_PERMISSION');
    expect((await report('overview', WIDE, asManager)).sales).toBe(4); // a manager, at the till
    expect(await report('overview', WIDE, other)).toMatchObject({ sales: 0, total: 0, refunds: 0, profit: 0 });
    expect((await call('get', `/reports/overview${WIDE}`, {})).status).toBe(401);
  });
});

describe('sales by item and by category', () => {
  it('shows what sold, what came back, and what it earned', async () => {
    const items = (await report('items', WIDE)).rows;
    expect(items.map((r: any) => r.name)).toEqual(['Soap', 'Book']);
    expect(items[0]).toMatchObject({ key: soap, quantity: 9000, gross: 36000, discount: 400, total: 35600, vat: 4644, returnedQuantity: 1000, returnedTotal: 4000, netTotal: 31600, netBase: 30956 - 3479, cost: 24000, profit: 30956 - 3479 - 24000 });
    expect(items[1]).toMatchObject({ key: book, quantity: 1000, total: 30000, vat: 0, returnedQuantity: 0, netTotal: 30000, cost: 20000, profit: 10000 });
    const categories = (await report('items', `${WIDE}&by=category`)).rows;
    expect(categories.map((r: any) => [r.name, r.netTotal, r.profit])).toEqual([['Toiletries', 31600, 3477], ['Books', 30000, 10000]]);
    expect((await report('items', WIDE, other)).rows).toEqual([]);
  });
});

describe('payments by method', () => {
  it('gross, fee and net, with refunds as their own figures', async () => {
    const p = await report('payments', WIDE);
    expect(p.rows).toMatchObject([
      { method: 'card_manual', name: 'Card', payments: 1, gross: 20000, fee: 400, net: 19600, refunds: 0, refunded: 0, expected: 19600 },
      { method: 'cash', name: 'Cash', payments: 3, gross: 45600, fee: 0, net: 45600, refunds: 1, refunded: 4000, expected: 41600 },
    ]);
    expect(p.totals).toEqual({ gross: 65600, fee: 400, net: 65200, refunded: 4000, feeReturned: 0, expected: 61200 });
  });
});

describe('the VAT report', () => {
  it('sales and credit notes by rate, exempt apart, and the net VAT', async () => {
    const v = await report('vat', WIDE);
    expect(v.byRate).toEqual([
      { vatRate: 1500, sdRate: 0, exempt: false, sales: { base: 30956, sd: 0, vat: 4644, total: 35600 }, creditNotes: { base: 3479, sd: 0, vat: 521, total: 4000 }, net: { base: 27477, sd: 0, vat: 4123, total: 31600 } },
      { vatRate: 0, sdRate: 0, exempt: true, sales: { base: 30000, sd: 0, vat: 0, total: 30000 }, creditNotes: { base: 0, sd: 0, vat: 0, total: 0 }, net: { base: 30000, sd: 0, vat: 0, total: 30000 } },
    ]);
    expect(v.totals).toEqual({ salesVat: 4644, creditNoteVat: 521, netVat: 4123, netSd: 0, netBase: 57477, netTotal: 61600 });
    // it agrees with the overview, which adds the same sales up another way
    const o = await report('overview', WIDE);
    expect([v.totals.netVat, v.totals.netTotal, v.totals.netBase]).toEqual([o.netVat, o.net, o.netBase]);
  });

  it('lists every document in the order of the terminal\'s numbers, the voided one marked', async () => {
    const v = await report('vat', WIDE);
    expect(v.invoices.map((d: any) => [d.type, d.serial, d.total])).toEqual([['invoice', 1, 38000], ['invoice', 2, 20000], ['invoice', 3, 4000], ['void', 4, 0], ['invoice', 5, 3600]]);
    expect(v.invoices[3]).toMatchObject({ number: `RPT1-${terminalCode}-${fy()}-000004`, note: 'Card declined', terminal: terminalCode });
    expect(v.creditNotes).toMatchObject([{ type: 'credit_note', number: R1.creditNoteNo, invoice_no: S1.invoiceNo, base: 3479, vat: 521, total: 4000, note: 'Wrong scent' }]);
  });

  it('can be taken away as a file', async () => {
    const f = await report('vat', `${WIDE}&format=csv`);
    expect(f.filename).toMatch(/^vat-\d{4}-\d\d-\d\d-to-\d{4}-\d\d-\d\d\.csv$/);
    const lines = f.csv.trim().split('\n');
    expect(lines[0]).toBe('type,number,against_invoice,date_time,buyer_name,buyer_bin,value,supplementary_duty,vat,total,note');
    expect(lines).toHaveLength(1 + 5 + 1);
    expect(lines[1]).toMatch(new RegExp(`^invoice,${S1.invoiceNo},,.+,,,369\\.57,0\\.00,10\\.43,380\\.00,$`));
    expect(lines[4]).toMatch(/^void,.+,0\.00,0\.00,0\.00,0\.00,Card declined$/);
    expect(lines[6]).toMatch(new RegExp(`^credit_note,${R1.creditNoteNo},${S1.invoiceNo},.+,34\\.79,0\\.00,5\\.21,40\\.00,Wrong scent$`));
  });
});

describe('what needs a manager\'s attention', () => {
  it('offline sales, flags by kind, negative stock, refunds stuck at the provider, broken sequences', async () => {
    const a = await report('attention', WIDE);
    expect(a.offline).toEqual({ sales: 1, total: 4000, flagged: 1 });
    expect(a.flags).toEqual([{ document: 'sale', code: 'employee_unknown', documents: 1, open: 1 }]);
    expect(a.negativeStock).toEqual([]);
    expect(a.refundsWaitingForProvider).toEqual({ refunds: 0, amount: 0 });
    expect(a.sequences).toEqual({ invoices: [], creditNotes: [] }); // the voided number is accounted for

    // the manager reviews the flagged sale; twenty books go out that the books do not have; a number goes missing
    await call('post', `/sales/${S3.id}/review`, owner, { note: 'Temp worker, since registered' });
    await sell([{ variantId: book, quantity: 20000 }], (t) => [{ methodId: card, amount: t, approvalCode: 'OK9', last4: '0001' }], { buyer: { name: 'School library', bin: '0012345678901' } });
    serial += 1; // number 7 is never sent
    await sell([{ variantId: soap, quantity: 1000 }], byCash);
    const b = await report('attention', WIDE);
    expect(b.flags).toEqual([{ document: 'sale', code: 'employee_unknown', documents: 1, open: 0 }]);
    expect(b.negativeStock).toEqual([{ variantId: book, name: 'Book', quantity: -11000 }]);
    expect(b.sequences.invoices).toEqual([{ terminalCode, fiscalYear: fy(), gaps: [{ from: 7, to: 7 }], repeats: [] }]);
  });
});

describe('daily close', () => {
  it('every shift of the day: cash expected and counted, methods as gross, fee and net', async () => {
    // the day the shift was opened, read from the shift itself (the test may run across midnight)
    const day = dhakaDay(new Date((await call('get', `/shifts/${shiftId}`, owner)).body.data.openedAt));
    const open = await report('daily-close', `?day=${day}`);
    // cash: float 100.00 + 380.00 + 40.00 + 36.00 + 40.00 - 40.00 refunded
    expect(open).toMatchObject({ day, open: 1, sales: 6, total: 65600 + 600000 + 4000, refunds: 1, refundTotal: 4000, expectedCash: 10000 + 49600 - 4000, countedCash: 0, difference: 0 });
    expect(open.shifts).toMatchObject([{ id: shiftId, state: 'open', sales: 6, countedCash: null, difference: null }]);
    expect(open.byMethod).toEqual([
      { method: 'card_manual', name: 'Card', payments: 2, gross: 620000, fee: 12400, net: 607600 },
      { method: 'cash', name: 'Cash', payments: 4, gross: 49600, fee: 0, net: 49600 },
    ]);
    await call('put', `/shifts/${shiftId}/close`, asCashier, { employeeId: cashierId, closedAt: new Date().toISOString(), countedCash: 55000 });
    expect(await report('daily-close', `?day=${day}`)).toMatchObject({ open: 0, expectedCash: 55600, countedCash: 55000, difference: -600 });
    expect(await report('daily-close', '?day=2025-01-01')).toMatchObject({ shifts: [], sales: 0, open: 0 });
    expect((await call('get', '/reports/daily-close?day=2025-01', owner)).body.data.day).toBe('2025-01-01');
  });
});

describe('stock', () => {
  it('what moved in the period, at cost, and what the shelf is worth now', async () => {
    const s = await report('stock', WIDE);
    expect(s.movements).toEqual([
      { type: 'refund', movements: 1, quantity: 1000, value: 3000 },
      // 10 soap and 21 books went out in sales
      { type: 'sale', movements: 7, quantity: -31000, value: -(10 * 3000 + 21 * 20000) },
      { type: 'stock_in', movements: 2, quantity: 110000, value: 500000 },
    ]);
    // 91 soap at 30.00; the books are 11 short, and what is not there is worth nothing
    expect(s.now).toEqual({ variants: 2, value: 91 * 3000, negative: 1 });
    expect((await report('stock', WIDE, other)).now).toEqual({ variants: 0, value: 0, negative: 0 });
  });
});

// Chapter 28: the back office reads one sale and one return, and lists them, with the names a
// person needs beside the ids. The terminal's own answer to handing a sale over is unchanged.
describe('a sale and a return for a person to read', () => {
  it('a sale comes with its terminal, who sold it, and the credit notes against it', async () => {
    const sale = (await call('get', `/sales/${S1.id}`, owner)).body.data;
    expect(sale).toMatchObject({ invoiceNo: S1.invoiceNo, terminalCode, terminalName: 'Counter', employeeName: 'Cashier', staffNo: '00002', total: 38000, refunded: 4000 });
    expect(sale.creditNotes).toEqual([{ id: R1.id, creditNoteNo: R1.creditNoteNo, refundedAt: R1.refundedAt, total: 4000, reason: 'Wrong scent' }]);
    expect(sale.lines.map((l: any) => [l.name, l.quantity, l.returned])).toEqual([['Soap', 2000, 1000], ['Book', 1000, 0]]);
    // found by its number, the same
    expect((await call('get', `/sales/by-invoice/${S1.invoiceNo}`, owner)).body.data).toMatchObject({ id: S1.id, employeeName: 'Cashier', creditNotes: [expect.objectContaining({ id: R1.id })] });
  });

  it('a sale by an employee the backend does not know has no name, and is still read', async () => {
    const sale = (await call('get', `/sales/${S3.id}`, owner)).body.data;
    expect(sale).toMatchObject({ offline: true, terminalCode, employeeName: null, staffNo: null, creditNotes: [] });
  });

  it('what a terminal is answered when it hands a sale over again carries none of this', async () => {
    expect(S1.creditNotes).toBeUndefined();
    expect(S1.employeeName).toBeUndefined();
    expect(S1.terminalName).toBeUndefined();
    expect(R1.employeeName).toBeUndefined();
    expect(R1.lines[0].name).toBeUndefined();
  });

  it('the list of sales names the terminal and the cashier of each', async () => {
    const list = (await call('get', '/sales?pageSize=100', owner)).body.data;
    expect(list.total).toBeGreaterThanOrEqual(4); // the four of the day, and what the tests above sold since
    expect(list.items.find((s: any) => s.id === S1.id)).toMatchObject({ terminalCode, employeeName: 'Cashier', buyerName: null });
    expect(list.items.find((s: any) => s.id === S3.id)).toMatchObject({ terminalCode, employeeName: null });
  });

  it('a return names what came back as the sale called it, its terminal and who took it back', async () => {
    const refund = (await call('get', `/refunds/${R1.id}`, owner)).body.data;
    expect(refund).toMatchObject({ creditNoteNo: R1.creditNoteNo, invoiceNo: S1.invoiceNo, terminalCode, terminalName: 'Counter', employeeName: 'Manager', reason: 'Wrong scent', total: 4000 });
    expect(refund.lines.map((l: any) => [l.name, l.variantName, l.quantity, l.total])).toEqual([['Soap', '', 1000, 4000]]);
    const list = (await call('get', '/refunds', owner)).body.data;
    expect(list.items).toEqual([expect.objectContaining({ id: R1.id, invoiceNo: S1.invoiceNo, terminalCode })]);
  });

  it('none of it for another shop', async () => {
    expect((await call('get', `/sales/${S1.id}`, other)).body.error).toBe('NOT_FOUND');
    expect((await call('get', `/refunds/${R1.id}`, other)).body.error).toBe('NOT_FOUND');
    expect((await call('get', '/sales', other)).body.data.total).toBe(0);
  });
});

// Chapter 31: the list of what to order reads sale lines for "how fast does it sell".
describe('what sold in the last 30 days, beside what to order', () => {
  const soapOnList = async () => (await call('get', '/purchasing/reorder', owner)).body.data.groups.flatMap((g: any) => g.items).find((i: any) => i.variantId === soap);

  it('counts what sales took, whenever in the 30 days they were sold, and divides by 30', async () => {
    await call('patch', `/stock/${soap}`, owner, { minStock: 1_000_000 }); // far above what is there: soap is low
    const before = await soapOnList();
    // the day of trading alone sold 9 soap: 2 + 5 + 1 (yesterday, offline) + 1; a refund takes nothing back from it
    expect(before.soldLast30).toBeGreaterThanOrEqual(9000);
    expect(before.dailySales).toBe(Math.round(before.soldLast30 / 30));
    // the shift of the day is closed by now: a sale made offline is stored as sold all the same
    await sell([{ variantId: soap, quantity: 3000 }], byCash, { offline: true });
    const after = await soapOnList();
    expect(after.soldLast30).toBe(before.soldLast30 + 3000);
    expect(after.quantity).toBe(before.quantity - 3000);
    expect(after.dailySales).toBe(Math.round(after.soldLast30 / 30));
    await call('patch', `/stock/${soap}`, owner, { minStock: null });
  });

  it('a sale older than 30 days is not counted', async () => {
    await call('patch', `/stock/${soap}`, owner, { minStock: 1_000_000 });
    const before = (await soapOnList()).soldLast30;
    await sell([{ variantId: soap, quantity: 1000 }], byCash, { offline: true, at: new Date(Date.now() - 31 * 86_400_000).toISOString() });
    expect((await soapOnList()).soldLast30).toBe(before);
    await call('patch', `/stock/${soap}`, owner, { minStock: null });
  });
});

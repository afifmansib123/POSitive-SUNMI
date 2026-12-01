import { fiscalYearOf, formatCreditNoteNo, formatInvoiceNo } from '@positive/documents';
import { buildPriceData, type Cart, type CartLine, priceCart, refundLine, refundTotals } from '@positive/pricing';
import { randomUUID } from 'node:crypto';
import { unique, type World } from './world';

// One small day of trading that can be worked out by hand: the very day the backend's own
// test of the reports uses (apps/backend/test/reports.e2e-spec.ts), made here through the API
// as a terminal would have made it. The report pages are then checked against these figures.
//
//   S1  2 soap + 1 book          380.00  cash       soap 40.00 (15% VAT inside, cost 30.00), book 300.00 (exempt, cost 200.00)
//   S2  5 soap                   200.00  card       the bank's fee is 2%: 4.00
//   S3  1 soap                    40.00  cash       made OFFLINE the day before, by an employee the backend does not know
//   R1  1 soap of S1 comes back   40.00  cash
//   V1  a number issued and not used ("Card declined")
//   S4  1 soap, 10% off           36.00  cash
// Before it: 100 soap in at 30.00 and 10 books in at 200.00. The shift (float 100.00) stays open.
export async function tradingDay(world: World) {
  const serialNo = unique('D3');
  const terminal = await world.call<{ code: string }>('POST', '/terminals', { serial: serialNo, name: 'Counter', deviceType: 'counter' });
  const pos = { serial: serialNo };
  const roles = await world.call<any[]>('GET', '/roles');
  const hire = async (name: string, pin: string, key: string) => {
    const e = await world.call<{ id: string }>('POST', '/employees', { name, pin, roleIds: [roles.find((r) => r.key === key).id] });
    return { id: e.id, as: { ...pos, employeeToken: (await world.call<{ employeeToken: string }>('POST', '/pin/check', { pin }, undefined, pos)).employeeToken } };
  };
  const manager = await hire('Manager', '1111', 'shop_manager');
  const cashier = await hire('Cashier', '2222', 'cashier');

  const exempt = (await world.call<any[]>('GET', '/vat-items')).find((v) => v.key === 'exempt').id;
  const toiletries = (await world.call<{ id: string }>('POST', '/categories', { name: 'Toiletries' })).id;
  const books = (await world.call<{ id: string }>('POST', '/categories', { name: 'Books', vatItemId: exempt })).id;
  const pc = (await world.units()).find((u) => u.symbol === 'pc')!.id;
  const make = async (name: string, categoryId: string, price: number) => (await world.call<any>('POST', '/products', { name, categoryId, unitId: pc, variants: [{ price, isDefault: true }] })).variants[0].id as string;
  const soap = await make('Soap', toiletries, 4000);
  const book = await make('Book', books, 30000);
  const card = (await world.call<{ id: string }>('POST', '/payment-methods', { type: 'card_manual', name: 'Card', feeRate: 200 })).id;
  const cash = (await world.call<any[]>('GET', '/payment-methods')).find((m) => m.type === 'cash').id as string;
  await world.call('PUT', `/stock-documents/${randomUUID()}`, { type: 'in', lines: [{ variantId: soap, quantity: 100_000, unitCost: 3000 }, { variantId: book, quantity: 10_000, unitCost: 20000 }] });

  const feed = await world.call<any>('GET', '/catalogue/changes?limit=5000', undefined, undefined, pos);
  const settings = Object.fromEntries((await world.call<any[]>('GET', '/settings')).map((s) => [s.key, s.value]));
  const data = buildPriceData(feed, { regime: settings['tax.regime'], pricesIncludeVat: settings['tax.prices_include_vat'] });
  const shiftId = randomUUID();
  await world.call('PUT', `/shifts/${shiftId}`, { employeeId: cashier.id, openedAt: new Date().toISOString(), openingFloat: 10000 }, undefined, cashier.as);

  let serial = 0;
  const sell = async (lines: Omit<CartLine, 'id'>[], pay: (total: number) => object[], over: Record<string, any> = {}) => {
    const { at, ...rest } = over;
    const cart: Cart = { at: at ?? new Date().toISOString(), lines: lines.map((l, i) => ({ id: `L${i + 1}`, ...l })) };
    const result = priceCart(cart, data);
    const body = { shiftId, employeeId: cashier.id, offline: false, priceRev: 0, cart, result, invoiceNo: formatInvoiceNo(world.shopCode, terminal.code, fiscalYearOf(new Date(cart.at)), ++serial), payments: pay(result.totals.total), ...rest };
    return world.call<any>('PUT', `/sales/${randomUUID()}`, body, undefined, body.offline ? pos : cashier.as);
  };
  const byCash = (t: number) => [{ methodId: cash, amount: t, tendered: t, change: 0 }];

  const S1 = await sell([{ variantId: soap, quantity: 2000 }, { variantId: book, quantity: 1000 }], byCash);
  const S2 = await sell([{ variantId: soap, quantity: 5000 }], (t) => [{ methodId: card, amount: t, approvalCode: 'OK1234', last4: '4242' }]);
  const S3 = await sell([{ variantId: soap, quantity: 1000 }], byCash, { offline: true, at: new Date(Date.now() - 86_400_000).toISOString(), employeeId: randomUUID() });
  const amounts = refundLine(S1.lines[0], 0, 1000, true), t = refundTotals([amounts]);
  const fy = fiscalYearOf(new Date());
  const R1 = await world.call<any>('PUT', `/refunds/${randomUUID()}`, {
    saleId: S1.id, shiftId, employeeId: manager.id, refundedAt: new Date().toISOString(), reason: 'Wrong scent', creditNoteNo: formatCreditNoteNo(world.shopCode, terminal.code, fy, 1),
    lines: [{ lineId: 'L1', quantity: 1000, amounts }], totals: { amount: t.amount, base: t.base, sd: t.sd, vat: t.vat, total: t.total }, payments: [{ methodId: cash, amount: t.total }],
  }, undefined, manager.as);
  const voided = formatInvoiceNo(world.shopCode, terminal.code, fy, ++serial);
  await world.call('PUT', `/voids/${randomUUID()}`, { employeeId: manager.id, invoiceNo: voided, voidedAt: new Date().toISOString(), reason: 'Card declined' }, undefined, manager.as);
  const S4 = await sell([{ variantId: soap, quantity: 1000, discount: { type: 'percent', value: 10 } }], byCash);
  return { S1, S2, S3, S4, R1, voided, soap, book, terminalCode: terminal.code };
}

// The shop's day (Dhaka) some days from today.
export const dhakaDay = (offset = 0) => new Date(Date.now() + offset * 86_400_000 + 6 * 3_600_000).toISOString().slice(0, 10);

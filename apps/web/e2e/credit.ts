import { fiscalYearOf, formatCreditNoteNo, formatInvoiceNo } from '@positive/documents';
import { buildPriceData, type Cart, type CartLine, priceCart, refundLine, refundTotals } from '@positive/pricing';
import { randomUUID } from 'node:crypto';
import { unique, type World } from './world';

// A customer and her store credit, worked out by hand (AC-27), made through the API as a
// terminal would have made it. The pages of chapter 35 are then checked against these figures.
//
//   Amina, 01712345678, card C0000001
//   S1  3 soap to Amina            120.00  cash
//   R1  1 soap of S1 comes back     40.00  as store credit      her balance: 40.00
//   S2  2 soap to Amina             80.00  30.00 store credit + 50.00 cash      her balance: 10.00
// Soap is 40.00. The shop has a store credit method; the shift stays open.
// `known`: a customer the owner's other shop already wrote down (chapter 37): the day is then made
// in the world's current shop for her, and her balance goes on from what she held.
export async function creditDay(world: World, known?: { id: string; code: string }) {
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
  const things = (await world.call<{ id: string }>('POST', '/categories', { name: 'Things' })).id;
  const pc = (await world.units()).find((u) => u.symbol === 'pc')!.id;
  const soap = (await world.call<any>('POST', '/products', { name: 'Soap', categoryId: things, unitId: pc, variants: [{ price: 4000, isDefault: true }] })).variants[0].id as string;
  await world.call('PUT', `/stock-documents/${randomUUID()}`, { type: 'in', lines: [{ variantId: soap, quantity: 100_000, unitCost: 3000 }] });
  const credit = (await world.call<{ id: string }>('POST', '/payment-methods', { type: 'store_credit', name: 'Store credit', feeRate: 0 })).id;
  const cash = (await world.call<any[]>('GET', '/payment-methods')).find((m) => m.type === 'cash').id as string;
  // the cashier writes the customer down at the till
  const amina = known ?? await world.call<{ id: string; code: string }>('POST', '/customers', { name: 'Amina', phone: '+880 1712-345678', note: 'Pays on Fridays' }, undefined, cashier.as);

  const feed = await world.call<any>('GET', '/catalogue/changes?limit=5000', undefined, undefined, pos);
  const settings = Object.fromEntries((await world.call<any[]>('GET', '/settings')).map((s) => [s.key, s.value]));
  const data = buildPriceData(feed, { regime: settings['tax.regime'], pricesIncludeVat: settings['tax.prices_include_vat'] });
  const shiftId = randomUUID();
  await world.call('PUT', `/shifts/${shiftId}`, { employeeId: cashier.id, openedAt: new Date().toISOString(), openingFloat: 10000 }, undefined, cashier.as);
  let serial = 0;
  const sell = async (lines: Omit<CartLine, 'id'>[], pay: (total: number) => object[]) => {
    const cart: Cart = { at: new Date().toISOString(), lines: lines.map((l, i) => ({ id: `L${i + 1}`, ...l })) };
    const result = priceCart(cart, data);
    const body = { shiftId, employeeId: cashier.id, offline: false, priceRev: 0, cart, result, customerId: amina.id, invoiceNo: formatInvoiceNo(world.shopCode, terminal.code, fiscalYearOf(new Date(cart.at)), ++serial), payments: pay(result.totals.total) };
    return world.call<any>('PUT', `/sales/${randomUUID()}`, body, undefined, cashier.as);
  };
  const byCash = (t: number) => ({ methodId: cash, amount: t, tendered: t, change: 0 });

  const S1 = await sell([{ variantId: soap, quantity: 3000 }], (t) => [byCash(t)]);
  const amounts = refundLine(S1.lines[0], 0, 1000, true), t = refundTotals([amounts]);
  const R1 = await world.call<any>('PUT', `/refunds/${randomUUID()}`, {
    saleId: S1.id, shiftId, employeeId: manager.id, refundedAt: new Date().toISOString(), reason: 'Wrong scent', creditNoteNo: formatCreditNoteNo(world.shopCode, terminal.code, fiscalYearOf(new Date()), 1),
    lines: [{ lineId: 'L1', quantity: 1000, amounts }], totals: { amount: t.amount, base: t.base, sd: t.sd, vat: t.vat, total: t.total }, payments: [{ methodId: credit, amount: t.total }],
  }, undefined, manager.as);
  const S2 = await sell([{ variantId: soap, quantity: 2000 }], (total) => [{ methodId: credit, amount: 3000 }, byCash(total - 3000)]);
  return { amina, S1, R1, S2, terminalCode: terminal.code };
}

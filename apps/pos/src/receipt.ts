import { saleReceipt, type Receipt, type ReceiptOptions, type SaleReceiptData, type TemplateDocument } from '@positive/documents';
import type { Cart, PricingResult } from '@positive/pricing';
import { meta, one, rows } from './db';
import { printerInfo } from './hardware';
import { layout } from './paper';
import { detail } from './payment';
import { creditAnswer } from './terminal';

// From a sale stored on this terminal to its receipt.
//
// Everything on the receipt is read from the stored document, never worked out again: the
// amounts are the ones the sale was made with (TAX-09: an invoice can be reproduced at any time,
// unaltered). That includes the names since chapter 18: a sale carries what each line was called.
const setting = <T>(key: string, fallback: T): T => { const r = one<{ value: string }>('select value from settings where key = ?', [key]); return r ? (JSON.parse(r.value) as T) : fallback; };

// `document`: one of the three papers a shop has a template for (chapter 29); then the
// shop's template for it, on this paper, goes with the options. Every other paper has none.
export const receiptOptions = (paper: 58 | 80, document?: TemplateDocument): ReceiptOptions => ({
  paper,
  language: setting('receipt.language', 'both'),
  numerals: setting('format.numerals', 'western'),
  grouping: setting('format.grouping', 'lakh'),
  ...(document ? { layout: layout(document, paper) } : {}),
});

interface SaleBody { invoiceNo: string; cart: Cart; result: PricingResult; names?: Record<string, { name: string; nameBn?: string | null }>; payments: { methodId?: string; exchangeRefundId?: string; amount: number; rounding?: number; tendered?: number; change?: number; reference?: string; approvalCode?: string; last4?: string }[]; buyer?: { name: string; bin: string }; customer?: { name: string; phone: string } }

export function saleData(documentId: string, reprint = false): SaleReceiptData {
  const doc = one<{ body: string }>("select body from documents where id = ? and kind = 'sale'", [documentId]);
  if (!doc) throw new Error(`no sale ${documentId} on this terminal`);
  const sale = JSON.parse(doc.body) as SaleBody;
  const shop = JSON.parse(meta('shop') ?? '{}') as SaleReceiptData['shop'];
  const names = new Map(rows<{ id: string; name: string; nameBn: string | null; variantName: string; unit: string }>(
    `select v.id, p.name, p.name_bn as nameBn, v.name as variantName, u.symbol as unit from variants v join products p on p.id = v.product_id join units u on u.id = p.unit_id
     where v.id in (${sale.result.lines.map(() => '?').join(', ')})`, sale.result.lines.map((l) => l.variantId ?? '')).map((n) => [n.id, n]));
  const methods = new Map(rows<{ id: string; name: string; nameBn: string | null }>('select id, name, name_bn as nameBn from payment_methods').map((m) => [m.id, m]));
  const t = sale.result.totals;
  const creditIds = new Set(rows<{ id: string }>("select id from payment_methods where type = 'store_credit'").map((m) => m.id));
  const creditUsed = sale.payments.reduce((a, p) => a + (p.methodId && creditIds.has(p.methodId) ? p.amount : 0), 0);
  return {
    shop: { name: shop.name ?? meta('shopCode') ?? '', nameBn: shop.nameBn, address: shop.address, phone: shop.phone, bin: shop.bin },
    invoiceNo: sale.invoiceNo,
    at: sale.cart.at,
    cashier: meta('employeeName'),
    buyer: sale.buyer ?? null,
    // Whom it was sold to, as the sale itself says; and, when store credit was spent, what the
    // backend answered is left. Not answered yet: the receipt says so and prints no figure.
    customer: sale.customer ? { name: sale.customer.name, phone: sale.customer.phone } : null,
    storeCredit: creditUsed ? { used: creditUsed, balanceAfter: creditAnswer(documentId)?.balanceAfter ?? null } : null,
    pricesIncludeVat: sale.result.pricesIncludeVat,
    lines: sale.result.lines.map((l) => {
      const n = l.variantId ? names.get(l.variantId) : undefined;
      const printed = sale.names?.[l.id]; // the name the sale was made under (chapter 18); older sales have none
      const open = sale.cart.lines.find((c) => c.id === l.id)?.open;
      return {
        name: printed?.name ?? n?.name ?? open?.name ?? '?', nameBn: printed ? printed.nameBn : n?.nameBn, unit: n?.unit, quantity: l.quantity, price: l.price, per: l.per, gross: l.gross,
        discount: l.promotionDiscount + l.manualDiscount, total: l.total,
      };
    }),
    totals: { gross: t.gross, discount: t.promotionDiscount + t.manualDiscount + t.orderDiscount, base: t.base, sd: t.sd, vat: t.vat, total: t.total },
    byVat: t.byVat.map((v) => ({ rate: v.vatRate, exempt: v.exempt, base: v.base, vat: v.vat })),
    payments: sale.payments.map((p) => p.methodId
      ? { name: methods.get(p.methodId)?.name ?? 'Payment', nameBn: methods.get(p.methodId)?.nameBn, amount: p.amount, rounding: p.rounding, tendered: p.tendered, change: p.change, detail: detail(p) }
      : { name: 'Exchange credit', nameBn: 'বদলের ক্রেডিট', amount: p.amount }),
    reprint,
    qr: sale.invoiceNo,
  };
}

// The receipt of a stored sale, laid out for the paper this device's printer holds.
export async function receiptOf(documentId: string, reprint = false): Promise<Receipt> {
  const printer = await printerInfo();
  return saleReceipt(saleData(documentId, reprint), receiptOptions(printer.paper ?? 80, 'sale'));
}

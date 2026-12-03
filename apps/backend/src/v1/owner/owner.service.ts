import { Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { AppError } from '../../common/app-error.js';
import { type Db, InjectDb } from '../../db/db.module.js';
import { accountShops } from '../identity/auth/schemas/account.schema.js';
import { shops } from '../organization/shop/schemas/shop.schema.js';
import type { Range } from '../reports/range.js';
import { ReportService } from '../reports/report.service.js';

type Money = Record<string, number>;
const OVERVIEW = ['sales', 'total', 'refunds', 'refundTotal', 'net', 'netVat', 'netBase', 'cost', 'profit', 'promotions', 'discounts', 'offline', 'flagged'] as const;
const PAYMENT = ['payments', 'gross', 'fee', 'net', 'refunds', 'refunded', 'feeReturned', 'expected'] as const;
const VAT = ['salesVat', 'creditNoteVat', 'netVat', 'netSd', 'netBase', 'netTotal'] as const;
const pick = <K extends string>(from: Money, keys: readonly K[]) => Object.fromEntries(keys.map((k) => [k, from[k] ?? 0])) as Record<K, number>;
const add = <K extends string>(all: Record<K, number>[], keys: readonly K[]) => Object.fromEntries(keys.map((k) => [k, all.reduce((t, x) => t + x[k], 0)])) as Record<K, number>;

type ShopFigures = Awaited<ReturnType<OwnerService['figures']>>;

// The owner's view (HQ-001 to HQ-003, HQ-017, AC-20): the shops an account owns, side by side
// and together.
//
// Nothing new is worked out here. Each shop's figures are the figures of that shop's own
// reports (ReportService, chapter 9), asked shop by shop; "together" is those figures added.
// So a number here can always be found again in the shop's own report for the same days.
// An average or a rate is not added: it is left out of "together".
@Injectable()
export class OwnerService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly reports: ReportService,
  ) {}

  // The shops this account OWNS, oldest first. An employee with a login owns none.
  async shops(accountId: string) {
    return this.db
      .select({ id: shops.id, code: shops.code, name: shops.name, nameBn: shops.nameBn, groupId: shops.groupId })
      .from(accountShops).innerJoin(shops, eq(shops.id, accountShops.shopId))
      .where(and(eq(accountShops.accountId, accountId), eq(accountShops.isOwner, true)))
      .orderBy(shops.createdAt, shops.id);
  }

  // One shop's figures, from that shop's own reports.
  private async figures(shop: { id: string; code: string; name: string; nameBn: string | null }, range: Range) {
    const overview = await this.reports.overview(shop.id, range);
    const payments = await this.reports.payments(shop.id, range);
    const vat = await this.reports.vat(shop.id, range, 0); // the totals; no list of documents
    const stock = await this.reports.stock(shop.id, range);
    return {
      shop: { id: shop.id, code: shop.code, name: shop.name, nameBn: shop.nameBn },
      overview: pick(overview as unknown as Money, OVERVIEW),
      payments: payments.rows.map((p) => ({ method: p.method, name: p.name, ...pick(p as unknown as Money, PAYMENT) })),
      vat: { ...pick(vat.totals as unknown as Money, VAT), byRate: vat.byRate.map((r) => ({ vatRate: r.vatRate, sdRate: r.sdRate, exempt: r.exempt, base: r.net.base, vat: r.net.vat })) },
      stock: { variants: stock.now.variants, value: stock.now.value, negative: stock.now.negative },
    };
  }

  async view(accountId: string, range: Range) {
    const mine = await this.shops(accountId);
    if (!mine.length) throw new AppError('NO_SHOP_ACCESS');
    const each: ShopFigures[] = [];
    for (const shop of mine) each.push(await this.figures(shop, range)); // one after another: these are heavy reads
    // Together: the same figures, added. A method is the same method in two shops when its type
    // and its name are the same; a VAT rate when rate, duty and exemption are.
    const methods = [...new Map(each.flatMap((e) => e.payments).map((p) => [`${p.method}|${p.name}`, { method: p.method, name: p.name }])).values()];
    const rates = [...new Map(each.flatMap((e) => e.vat.byRate).map((r) => [`${r.vatRate}|${r.sdRate}|${r.exempt}`, { vatRate: r.vatRate, sdRate: r.sdRate, exempt: r.exempt }])).values()]
      .sort((a, b) => Number(a.exempt) - Number(b.exempt) || b.vatRate - a.vatRate || b.sdRate - a.sdRate);
    const together = {
      overview: add(each.map((e) => e.overview), OVERVIEW),
      payments: methods.map((m) => ({ ...m, ...add(each.flatMap((e) => e.payments.filter((p) => p.method === m.method && p.name === m.name)), PAYMENT) })),
      vat: {
        ...add(each.map((e) => e.vat), VAT),
        byRate: rates.map((r) => {
          const same = each.flatMap((e) => e.vat.byRate.filter((x) => x.vatRate === r.vatRate && x.sdRate === r.sdRate && x.exempt === r.exempt));
          return { ...r, base: same.reduce((t, x) => t + x.base, 0), vat: same.reduce((t, x) => t + x.vat, 0) };
        }),
      },
      stock: add(each.map((e) => e.stock), ['variants', 'value', 'negative'] as const),
    };
    return { from: range.from, to: range.to, shops: each, together };
  }
}

import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { AppError } from '../../common/app-error.js';
import { type Db, InjectDb } from '../../db/db.module.js';
import { accountShops } from '../identity/auth/schemas/account.schema.js';
import { shops } from '../organization/shop/schemas/shop.schema.js';
import type { Range } from '../reports/range.js';
import { ReportService } from '../reports/report.service.js';
import { stockTransfers } from '../stock/schemas/transfer.schema.js';
import { SettlementService } from './settlement.service.js';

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
    private readonly settlement: SettlementService,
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
    // What the shops owe each other for these days (HQ-023, chapter 40): each two shops, once.
    const settle = (await this.settlement.of(mine, range)).pairs;
    return { from: range.from, to: range.to, shops: each, together, transit: await this.transit(mine.map((s) => s.id)), settle };
  }

  // GET /owner/settlement: the same pairs, and what they are made of, listed (HQ-023 says
  // "listed"): every return taken at another shop than the one that sold, and every spending
  // of store credit that another shop issued.
  async settle(accountId: string, range: Range) {
    const mine = await this.shops(accountId);
    if (!mine.length) throw new AppError('NO_SHOP_ACCESS');
    return { from: range.from, to: range.to, shops: mine.map((s) => ({ id: s.id, code: s.code, name: s.name, nameBn: s.nameBn })), ...(await this.settlement.of(mine, range)) };
  }

  // Goods on their way between the shops (HQ-019, AC-29): sent, and received by nobody yet.
  // They are in no shop's stock, so without this line the owner's stock would simply be smaller
  // while a van is on the road. Not a figure of the chosen days: what is on the way NOW.
  private async transit(shopIds: string[]) {
    const from = alias(shops, 'from_shop'), to = alias(shops, 'to_shop');
    const items = await this.db
      .select({ id: stockTransfers.id, number: stockTransfers.number, fromCode: from.code, fromName: from.name, toCode: to.code, toName: to.name, lines: stockTransfers.lines, value: stockTransfers.value, sentAt: stockTransfers.sentAt })
      .from(stockTransfers).innerJoin(from, eq(from.id, stockTransfers.fromShopId)).innerJoin(to, eq(to.id, stockTransfers.toShopId))
      .where(and(inArray(stockTransfers.fromShopId, shopIds), eq(stockTransfers.status, 'in_transit'))).orderBy(asc(stockTransfers.sentAt), asc(stockTransfers.serial));
    return { count: items.length, value: items.reduce((t, x) => t + x.value, 0), items: items.slice(0, 50) };
  }

  // GET /owner/stock: each thing, with how much of it every shop has and how much is on the way
  // (HQ-019). "The same thing" in two shops is two rows tied to one row of the owner's list
  // (chapter 38), so the key of a line is source ?? id. A product a shop keeps for itself is
  // a line that only that shop has an amount in.
  async stock(accountId: string, q: { search?: string; page: number; pageSize: number }) {
    const mine = await this.shops(accountId);
    if (!mine.length) throw new AppError('NO_SHOP_ACCESS');
    const shopList = mine.map((s) => ({ id: s.id, code: s.code, name: s.name, nameBn: s.nameBn }));
    const inShops = sql`(${sql.join(mine.map((s) => sql`${s.id}::uuid`), sql`, `)})`;
    const like = q.search ? `%${q.search.toLowerCase().replace(/[%_\\]/g, '\\$&')}%` : null;
    const page = (await this.db.execute(sql`
      select coalesce(v.source_id, v.id) as key,
             coalesce(max(p.name) filter (where v.source_id is null), min(p.name)) as name,
             coalesce(max(v.name) filter (where v.source_id is null), min(v.name)) as "variantName",
             min(u.symbol) as unit, (count(*) over ())::int as total
      from variants v join products p on p.id = v.product_id left join units u on u.id = p.unit_id
      where v.shop_id in ${inShops} and v.deleted_at is null and p.deleted_at is null
        ${like ? sql`and (lower(p.name) like ${like} or lower(coalesce(p.name_bn, '')) like ${like} or lower(coalesce(p.short_code, '')) like ${like})` : sql``}
      group by 1 order by 2, 1 limit ${q.pageSize} offset ${(q.page - 1) * q.pageSize}`)).rows as { key: string; name: string; variantName: string; unit: string | null; total: number }[];
    if (!page.length) return { shops: shopList, items: [], total: 0, page: q.page, pageSize: q.pageSize };
    const keys = sql`(${sql.join(page.map((r) => sql`${r.key}::uuid`), sql`, `)})`;
    const held = (await this.db.execute(sql`
      select coalesce(v.source_id, v.id) as key, v.shop_id as "shopId", coalesce(sum(l.quantity), 0)::bigint as quantity
      from variants v left join stock_levels l on l.shop_id = v.shop_id and l.variant_id = v.id
      where v.shop_id in ${inShops} and v.deleted_at is null and coalesce(v.source_id, v.id) in ${keys} group by 1, 2`)).rows as { key: string; shopId: string; quantity: string }[];
    const onTheWay = (await this.db.execute(sql`
      select coalesce(v.source_id, v.id) as key, sum(tl.quantity)::bigint as quantity
      from stock_transfer_lines tl join stock_transfers t on t.id = tl.transfer_id and t.status = 'in_transit' join variants v on v.id = tl.from_variant_id
      where t.from_shop_id in ${inShops} and coalesce(v.source_id, v.id) in ${keys} group by 1`)).rows as { key: string; quantity: string }[];
    const items = page.map((r) => {
      const byShop = Object.fromEntries(mine.map((s) => [s.id, null as number | null])); // null: this shop does not have it
      for (const h of held) if (h.key === r.key) byShop[h.shopId] = Number(h.quantity);
      const inTransit = Number(onTheWay.find((t) => t.key === r.key)?.quantity ?? 0);
      return { key: r.key, name: r.name, variantName: r.variantName, unit: r.unit, byShop, inTransit, total: Object.values(byShop).reduce<number>((t, x) => t + (x ?? 0), 0) + inTransit };
    });
    return { shops: shopList, items, total: page[0]!.total, page: q.page, pageSize: q.pageSize };
  }
}

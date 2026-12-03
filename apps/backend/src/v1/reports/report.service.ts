import { Injectable } from '@nestjs/common';
import { and, eq, gte, lt, type SQL, sql } from 'drizzle-orm';
import { type Db, InjectDb } from '../../db/db.module.js';
import { sequenceReport } from '../sales/sequence.js';
import { shifts } from '../sales/shift/schemas/shift.schema.js';
import { ShiftService } from '../sales/shift/shift.service.js';
import type { Range } from './range.js';

// Every report only READS. The numbers come from what sales, refunds, payments and stock
// movements stored when they happened; nothing is priced, taxed or costed again here.
// Three rules run through all of them:
//   - a day is a day in Dhaka (range.ts);
//   - a sale belongs to the day it was SOLD (the terminal's clock), not the day it arrived;
//   - refunds are their own figures, shown beside sales, and belong to the day of the refund.
const DHAKA = sql.raw(`'Asia/Dhaka'`);

@Injectable()
export class ReportService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly shiftService: ShiftService,
  ) {}

  private async rows<T>(query: SQL): Promise<T[]> {
    return (await this.db.execute(query)).rows as T[];
  }
  // "sold in this shop within the range", for a table aliased s (sales) or r (refunds)
  private sold = (shopId: string, r: Range) => sql`s.shop_id = ${shopId} and s.sold_at >= ${r.start} and s.sold_at < ${r.end}`;
  private refunded = (shopId: string, r: Range) => sql`r.shop_id = ${shopId} and r.refunded_at >= ${r.start} and r.refunded_at < ${r.end}`;

  // ----- business overview and sales statistics (POS-180, POS-182) -----
  async overview(shopId: string, range: Range) {
    const [s] = await this.rows<Record<string, number>>(sql`
      select count(*)::int as sales, coalesce(sum(total), 0)::float8 as total, coalesce(sum(base), 0)::float8 as base,
             coalesce(sum(sd), 0)::float8 as sd, coalesce(sum(vat), 0)::float8 as vat, coalesce(sum(gross), 0)::float8 as gross,
             coalesce(sum(promotion_discount + order_promotion_discount), 0)::float8 as promotions,
             coalesce(sum(manual_discount + order_manual_discount), 0)::float8 as discounts,
             count(*) filter (where offline)::int as offline, count(*) filter (where flagged)::int as flagged
      from sales s where ${this.sold(shopId, range)}`);
    const [cost] = await this.rows<{ cost: number }>(sql`
      select coalesce(sum(sl.cost), 0)::float8 as cost from sale_lines sl join sales s on s.id = sl.sale_id where ${this.sold(shopId, range)}`);
    const [r] = await this.rows<Record<string, number>>(sql`
      select count(*)::int as refunds, coalesce(sum(total), 0)::float8 as total, coalesce(sum(base), 0)::float8 as base,
             coalesce(sum(sd), 0)::float8 as sd, coalesce(sum(vat), 0)::float8 as vat
      from refunds r where ${this.refunded(shopId, range)}`);
    // Goods that came back to the shelf take their cost back with them. Goods written off do not: that is a loss.
    const [back] = await this.rows<{ cost: number }>(sql`
      select coalesce(sum(round(sl.cost::numeric * rl.quantity / sl.quantity)), 0)::float8 as cost
      from refund_lines rl join refunds r on r.id = rl.refund_id join sale_lines sl on sl.id = rl.sale_line_id
      where ${this.refunded(shopId, range)} and rl.stock = 'restock' and sl.cost is not null`);

    const perDay = await this.rows<{ day: string; sales: number; total: number; vat: number }>(sql`
      select to_char(s.sold_at at time zone ${DHAKA}, 'YYYY-MM-DD') as day, count(*)::int as sales, sum(total)::float8 as total, sum(vat)::float8 as vat
      from sales s where ${this.sold(shopId, range)} group by 1`);
    const refundsPerDay = await this.rows<{ day: string; refunds: number; total: number }>(sql`
      select to_char(r.refunded_at at time zone ${DHAKA}, 'YYYY-MM-DD') as day, count(*)::int as refunds, sum(total)::float8 as total
      from refunds r where ${this.refunded(shopId, range)} group by 1`);
    const byDay = Array.from({ length: range.days }, (_, i) => {
      const day = new Date(range.start.getTime() + i * 86_400_000 + 6 * 3_600_000).toISOString().slice(0, 10);
      const sale = perDay.find((d) => d.day === day), refund = refundsPerDay.find((d) => d.day === day);
      return { day, sales: sale?.sales ?? 0, total: sale?.total ?? 0, vat: sale?.vat ?? 0, refunds: refund?.refunds ?? 0, refundTotal: refund?.total ?? 0, net: (sale?.total ?? 0) - (refund?.total ?? 0) };
    });
    const perHour = await this.rows<{ hour: number; sales: number; total: number }>(sql`
      select extract(hour from s.sold_at at time zone ${DHAKA})::int as hour, count(*)::int as sales, sum(total)::float8 as total
      from sales s where ${this.sold(shopId, range)} group by 1`);
    const byHour = Array.from({ length: 24 }, (_, hour) => ({ hour, sales: perHour.find((h) => h.hour === hour)?.sales ?? 0, total: perHour.find((h) => h.hour === hour)?.total ?? 0 }));

    const netBase = s!.base! - r!.base!, netCost = cost!.cost - back!.cost;
    return {
      from: range.from, to: range.to,
      sales: s!.sales, total: s!.total, vat: s!.vat, sd: s!.sd, gross: s!.gross, promotions: s!.promotions, discounts: s!.discounts,
      averageSale: s!.sales ? Math.round(s!.total! / s!.sales!) : 0, offline: s!.offline, flagged: s!.flagged,
      refunds: r!.refunds, refundTotal: r!.total, refundVat: r!.vat,
      net: s!.total! - r!.total!, netVat: s!.vat! - r!.vat!, netSd: s!.sd! - r!.sd!,
      // profit: what the shop keeps of the net sales before VAT and duty, after what the goods cost
      netBase, cost: netCost, profit: netBase - netCost,
      byDay, byHour,
    };
  }

  // ----- sales by item or by category (POS-183) -----
  async items(shopId: string, range: Range, by: 'item' | 'category') {
    // What a row is grouped by. An open-price line has no product; a line whose product is gone keeps its sold name.
    const key = by === 'item'
      ? sql`coalesce(sl.variant_id::text, 'open:' || sl.name) as key, sl.name as name, sl.variant_name as variant_name`
      : sql`coalesce(c.id::text, case when sl.open then 'open' else 'none' end) as key, coalesce(c.name, case when sl.open then '(open-price items)' else '(no category)' end) as name, '' as variant_name`;
    const joins = by === 'item' ? sql`` : sql`left join products p on p.id = sl.product_id left join categories c on c.id = p.category_id`;
    type Row = { key: string; name: string; variant_name: string; quantity: number; gross: number; discount: number; total: number; base: number; vat: number; cost: number };
    const sold = await this.rows<Row>(sql`
      select ${key}, sum(sl.quantity)::float8 as quantity, sum(sl.gross)::float8 as gross,
             sum(sl.promotion_discount + sl.manual_discount + sl.order_discount)::float8 as discount, sum(sl.total)::float8 as total,
             sum(sl.base)::float8 as base, sum(sl.vat)::float8 as vat, coalesce(sum(sl.cost), 0)::float8 as cost
      from sale_lines sl join sales s on s.id = sl.sale_id ${joins} where ${this.sold(shopId, range)} group by 1, 2, 3`);
    const returned = await this.rows<Row>(sql`
      select ${key}, sum(rl.quantity)::float8 as quantity, 0::float8 as gross, 0::float8 as discount, sum(rl.total)::float8 as total,
             sum((rl.amounts->>'base')::bigint)::float8 as base, sum(rl.vat)::float8 as vat,
             coalesce(sum(case when rl.stock = 'restock' then round(sl.cost::numeric * rl.quantity / sl.quantity) else 0 end), 0)::float8 as cost
      from refund_lines rl join refunds r on r.id = rl.refund_id join sale_lines sl on sl.id = rl.sale_line_id ${joins}
      where ${this.refunded(shopId, range)} group by 1, 2, 3`);
    const keys = [...new Set([...sold, ...returned].map((x) => x.key))];
    const rows = keys.map((k) => {
      const a = sold.find((x) => x.key === k), b = returned.find((x) => x.key === k);
      const n = (x: Row | undefined, f: keyof Row) => (x ? (x[f] as number) : 0);
      const base = n(a, 'base') - n(b, 'base'), cost = n(a, 'cost') - n(b, 'cost');
      return {
        key: k, name: (a ?? b)!.name, variantName: (a ?? b)!.variant_name,
        quantity: n(a, 'quantity'), gross: n(a, 'gross'), discount: n(a, 'discount'),
        total: n(a, 'total'), vat: n(a, 'vat'),
        returnedQuantity: n(b, 'quantity'), returnedTotal: n(b, 'total'),
        netTotal: n(a, 'total') - n(b, 'total'), netBase: base, cost, profit: base - cost,
      };
    });
    return { from: range.from, to: range.to, by, rows: rows.sort((x, y) => y.netTotal - x.netTotal || (x.name < y.name ? -1 : 1)) };
  }

  // ----- payments by method (POS-184, PAY-10, PAY-12) -----
  async payments(shopId: string, range: Range) {
    type In = { method: string; name: string; payments: number; gross: number; fee: number; net: number; rounding: number; settled: number };
    type Out = { method: string; name: string; refunds: number; refunded: number; fee_returned: number; rounding: number; pending: number };
    const taken = await this.rows<In>(sql`
      select p.method, p.method_name as name, count(*)::int as payments, sum(p.amount)::float8 as gross,
             sum(coalesce(p.actual_fee, p.expected_fee))::float8 as fee, sum(p.net)::float8 as net, sum(p.rounding)::float8 as rounding,
             count(*) filter (where p.actual_fee is not null)::int as settled
      from sale_payments p join sales s on s.id = p.sale_id where ${this.sold(shopId, range)} group by 1, 2`);
    const back = await this.rows<Out>(sql`
      select p.method, p.method_name as name, count(*)::int as refunds, sum(p.amount)::float8 as refunded, sum(p.fee_returned)::float8 as fee_returned,
             sum(p.rounding)::float8 as rounding, count(*) filter (where p.status = 'pending')::int as pending
      from refund_payments p join refunds r on r.id = p.refund_id where ${this.refunded(shopId, range)} group by 1, 2`);
    const keys = [...new Set([...taken, ...back].map((x) => `${x.method}|${x.name}`))].sort();
    const rows = keys.map((k) => {
      const a = taken.find((x) => `${x.method}|${x.name}` === k), b = back.find((x) => `${x.method}|${x.name}` === k);
      const net = a?.net ?? 0, refunded = b?.refunded ?? 0, feeReturned = b?.fee_returned ?? 0;
      return {
        method: (a ?? b)!.method, name: (a ?? b)!.name,
        payments: a?.payments ?? 0, gross: a?.gross ?? 0, fee: a?.fee ?? 0, net, settled: a?.settled ?? 0,
        // Refunds are their own line (PAY-12): what went back, and the part of the fee that comes back with it.
        refunds: b?.refunds ?? 0, refunded, feeReturned, refundsPending: b?.pending ?? 0,
        // What should reach the bank (or stay in the drawer) for this method.
        expected: net - refunded + feeReturned + (a?.rounding ?? 0) - (b?.rounding ?? 0),
        rounding: (a?.rounding ?? 0) - (b?.rounding ?? 0),
      };
    });
    const sum = (f: 'gross' | 'fee' | 'net' | 'refunded' | 'feeReturned' | 'expected') => rows.reduce((t, x) => t + x[f], 0);
    return { from: range.from, to: range.to, rows, totals: { gross: sum('gross'), fee: sum('fee'), net: sum('net'), refunded: sum('refunded'), feeReturned: sum('feeReturned'), expected: sum('expected') } };
  }

  // ----- store credit (WS-081) -----
  // What is owed to customers NOW, and what was given and spent within the range.
  // Both are read: the balances from the customers, the movements from the ledger.
  // Since chapter 37 customers are the group's: what is owed is owed by the owner's shops
  // together, and so is `holders`. What moved is what moved in THIS shop.
  async storeCredit(shopId: string, range: Range) {
    const [now] = await this.rows<{ outstanding: number; customers: number }>(sql`
      select coalesce(sum(credit_balance), 0)::float8 as outstanding, count(*) filter (where credit_balance <> 0)::int as customers
      from customers where group_id = (select group_id from shops where id = ${shopId})`);
    const moved = await this.rows<{ type: string; entries: number; amount: number }>(sql`
      select type, count(*)::int as entries, sum(amount)::float8 as amount from store_credit_entries
      where shop_id = ${shopId} and at >= ${range.start} and at < ${range.end} group by 1`);
    const of = (type: string) => moved.find((m) => m.type === type) ?? { entries: 0, amount: 0 };
    const holders = await this.rows<{ id: string; code: string; name: string; phone: string; balance: number }>(sql`
      select id, code, name, phone, credit_balance::float8 as balance from customers
      where group_id = (select group_id from shops where id = ${shopId}) and credit_balance <> 0 order by credit_balance desc, name limit 50`);
    return {
      from: range.from, to: range.to, outstanding: now!.outstanding, customers: now!.customers,
      issued: { entries: of('refund').entries, amount: of('refund').amount },
      used: { entries: of('sale').entries, amount: -of('sale').amount },
      adjusted: { entries: of('adjustment').entries, amount: of('adjustment').amount },
      holders,
    };
  }

  // ----- the VAT report (TAX-07) -----
  // Sales and VAT by rate, credit notes by rate, and the documents themselves in the order of
  // each terminal's numbers, so that a gap can be seen. A voided number is in the list, marked void.
  async vat(shopId: string, range: Range, limit = 5000) {
    type Rate = { vat_rate: number; sd_rate: number; exempt: boolean; base: number; sd: number; vat: number; total: number };
    const sales = await this.rows<Rate>(sql`
      select sl.vat_rate, sl.sd_rate, sl.exempt, sum(sl.base)::float8 as base, sum(sl.sd)::float8 as sd, sum(sl.vat)::float8 as vat, sum(sl.total)::float8 as total
      from sale_lines sl join sales s on s.id = sl.sale_id where ${this.sold(shopId, range)} group by 1, 2, 3`);
    const credits = await this.rows<Rate>(sql`
      select sl.vat_rate, sl.sd_rate, sl.exempt, sum((rl.amounts->>'base')::bigint)::float8 as base, sum((rl.amounts->>'sd')::bigint)::float8 as sd,
             sum(rl.vat)::float8 as vat, sum(rl.total)::float8 as total
      from refund_lines rl join refunds r on r.id = rl.refund_id join sale_lines sl on sl.id = rl.sale_line_id
      where ${this.refunded(shopId, range)} group by 1, 2, 3`);
    const rateKey = (x: Rate) => `${x.vat_rate}|${x.sd_rate}|${x.exempt}`;
    const byRate = [...new Set([...sales, ...credits].map(rateKey))].map((k) => {
      const a = sales.find((x) => rateKey(x) === k), b = credits.find((x) => rateKey(x) === k), any = (a ?? b)!;
      const part = (x: Rate | undefined) => ({ base: x?.base ?? 0, sd: x?.sd ?? 0, vat: x?.vat ?? 0, total: x?.total ?? 0 });
      const s = part(a), c = part(b);
      return { vatRate: any.vat_rate, sdRate: any.sd_rate, exempt: any.exempt, sales: s, creditNotes: c, net: { base: s.base - c.base, sd: s.sd - c.sd, vat: s.vat - c.vat, total: s.total - c.total } };
    }).sort((x, y) => y.vatRate - x.vatRate || y.sdRate - x.sdRate || Number(x.exempt) - Number(y.exempt));
    const total = (pick: (x: (typeof byRate)[number]) => number) => byRate.reduce((t, x) => t + pick(x), 0);

    const invoices = await this.rows<Record<string, unknown>>(sql`
      select * from (
        select 'invoice' as type, s.invoice_no as number, t.code as terminal, s.fiscal_year, s.serial, s.sold_at as at,
               s.buyer_name, s.buyer_bin, s.base::float8 as base, s.sd::float8 as sd, s.vat::float8 as vat, s.total::float8 as total, null as note
        from sales s join terminals t on t.id = s.terminal_id where ${this.sold(shopId, range)}
        union all
        select 'void', v.invoice_no, t.code, v.fiscal_year, v.serial, v.voided_at, null, null, 0, 0, 0, 0, v.reason
        from voids v join terminals t on t.id = v.terminal_id where v.shop_id = ${shopId} and v.voided_at >= ${range.start} and v.voided_at < ${range.end}
      ) d order by terminal, fiscal_year, serial, type limit ${limit}`);
    const creditNotes = await this.rows<Record<string, unknown>>(sql`
      select 'credit_note' as type, r.credit_note_no as number, t.code as terminal, r.fiscal_year, r.serial, r.refunded_at as at,
             s.invoice_no as invoice_no, r.base::float8 as base, r.sd::float8 as sd, r.vat::float8 as vat, r.total::float8 as total, r.reason as note
      from refunds r join terminals t on t.id = r.terminal_id join sales s on s.id = r.sale_id
      where ${this.refunded(shopId, range)} order by t.code, r.fiscal_year, r.serial limit ${limit}`);
    return {
      from: range.from, to: range.to, byRate,
      totals: { salesVat: total((x) => x.sales.vat), creditNoteVat: total((x) => x.creditNotes.vat), netVat: total((x) => x.net.vat), netSd: total((x) => x.net.sd), netBase: total((x) => x.net.base), netTotal: total((x) => x.net.total) },
      invoices, creditNotes,
    };
  }

  // The same report as a file for the VAT return: one line per document.
  async vatCsv(shopId: string, range: Range) {
    const report = await this.vat(shopId, range, 100_000);
    const taka = (poisha: unknown) => (Number(poisha) / 100).toFixed(2);
    const cell = (v: unknown) => { const t = v === null || v === undefined ? '' : String(v instanceof Date ? v.toISOString() : v); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
    const header = ['type', 'number', 'against_invoice', 'date_time', 'buyer_name', 'buyer_bin', 'value', 'supplementary_duty', 'vat', 'total', 'note'];
    const lines = [...report.invoices, ...report.creditNotes].map((d) =>
      [d.type, d.number, d.invoice_no, d.at, d.buyer_name, d.buyer_bin, taka(d.base), taka(d.sd), taka(d.vat), taka(d.total), d.note].map(cell).join(','));
    return { filename: `vat-${range.from}-to-${range.to}.csv`, csv: [header.join(','), ...lines].join('\n') + '\n' };
  }

  // ----- the offline report (OFF-08) and everything else waiting for a manager -----
  async attention(shopId: string, range: Range) {
    const flags = await this.rows<{ document: string; code: string; documents: number; open: number }>(sql`
      select 'sale' as document, f->>'code' as code, count(*)::int as documents, count(*) filter (where s.reviewed_at is null)::int as open
      from sales s, jsonb_array_elements(s.flags) f where ${this.sold(shopId, range)} and s.flagged group by 2
      union all
      select 'refund', f->>'code', count(*)::int, count(*) filter (where r.reviewed_at is null)::int
      from refunds r, jsonb_array_elements(r.flags) f where ${this.refunded(shopId, range)} and r.flagged group by 2
      order by 1 desc, 2`);
    const [offline] = await this.rows<{ sales: number; total: number; flagged: number }>(sql`
      select count(*)::int as sales, coalesce(sum(total), 0)::float8 as total, count(*) filter (where flagged)::int as flagged
      from sales s where ${this.sold(shopId, range)} and s.offline`);
    const negativeStock = await this.rows<{ variantId: string; name: string; quantity: number }>(sql`
      select l.variant_id as "variantId", p.name || case when v.name = '' then '' else ' ' || v.name end as name, l.quantity::float8 as quantity
      from stock_levels l join variants v on v.id = l.variant_id join products p on p.id = v.product_id
      where l.shop_id = ${shopId} and l.quantity < 0 order by l.quantity limit 500`);
    const [pending] = await this.rows<{ refunds: number; amount: number }>(sql`
      select count(*)::int as refunds, coalesce(sum(p.amount), 0)::float8 as amount from refund_payments p where p.shop_id = ${shopId} and p.status = 'pending'`);
    const broken = (list: Awaited<ReturnType<typeof sequenceReport>>) => list.filter((s) => s.gaps.length || s.repeats.length).map(({ terminalCode, fiscalYear, gaps, repeats }) => ({ terminalCode, fiscalYear, gaps, repeats }));
    return {
      from: range.from, to: range.to,
      offline: offline!, flags, negativeStock, refundsWaitingForProvider: pending!,
      // Not limited to the range: a hole in a sequence is a problem until it is closed.
      sequences: { invoices: broken(await sequenceReport(this.db, shopId, 'invoices')), creditNotes: broken(await sequenceReport(this.db, shopId, 'creditNotes')) },
    };
  }

  // ----- daily close (POS-170 to POS-176): every shift opened on one day -----
  async dailyClose(shopId: string, range: Range) {
    const opened = await this.db.select({ id: shifts.id }).from(shifts).where(and(eq(shifts.shopId, shopId), gte(shifts.openedAt, range.start), lt(shifts.openedAt, range.end))).orderBy(shifts.openedAt);
    const list: Awaited<ReturnType<ShiftService['summary']>>[] = [];
    for (const s of opened) list.push(await this.shiftService.summary(shopId, s.id)); // a handful of shifts a day
    const sum = (pick: (s: (typeof list)[number]) => number) => list.reduce((t, s) => t + pick(s), 0);
    const methods = new Map<string, { method: string; name: string; payments: number; gross: number; fee: number; net: number }>();
    for (const s of list) for (const m of s.byMethod) {
      const row = methods.get(`${m.method}|${m.name}`) ?? { method: m.method, name: m.name, payments: 0, gross: 0, fee: 0, net: 0 };
      row.payments += m.payments; row.gross += m.gross; row.fee += m.fee; row.net += m.net;
      methods.set(`${m.method}|${m.name}`, row);
    }
    const closed = list.filter((s) => s.state === 'closed');
    return {
      day: range.from,
      shifts: list.map((s) => ({ id: s.id, terminalId: s.terminalId, state: s.state, openedAt: s.openedAt, closedAt: s.closedAt, sales: s.sales, total: s.total, refunds: s.refunds, refundTotal: s.refundTotal, expectedCash: s.expectedCash, countedCash: s.countedCash, difference: s.difference })),
      open: list.length - closed.length, // the day is not closed while a shift is open
      sales: sum((s) => s.sales), total: sum((s) => s.total), refunds: sum((s) => s.refunds), refundTotal: sum((s) => s.refundTotal),
      expectedCash: sum((s) => s.expectedCash), countedCash: closed.reduce((t, s) => t + (s.countedCash ?? 0), 0), difference: closed.reduce((t, s) => t + (s.difference ?? 0), 0),
      byMethod: [...methods.values()].sort((a, b) => (a.method + a.name < b.method + b.name ? -1 : 1)),
    };
  }

  // ----- stock: what moved in the period, and what the shelf is worth now -----
  async stock(shopId: string, range: Range) {
    const movements = await this.rows<{ type: string; movements: number; quantity: number; value: number }>(sql`
      select type, count(*)::int as movements, sum(quantity)::float8 as quantity, sum(round(quantity::numeric * unit_cost / 1000))::float8 as value
      from stock_movements where shop_id = ${shopId} and at >= ${range.start} and at < ${range.end} group by 1 order by 1`);
    const [now] = await this.rows<{ variants: number; value: number; negative: number }>(sql`
      select count(*)::int as variants, coalesce(sum(round(greatest(quantity, 0)::numeric * avg_cost / 1000)), 0)::float8 as value, count(*) filter (where quantity < 0)::int as negative
      from stock_levels where shop_id = ${shopId}`);
    return { from: range.from, to: range.to, movements, now: now! };
  }
}

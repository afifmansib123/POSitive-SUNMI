# Chapter 9: Reports and the VAT report

Eight chapters stored things. This one only reads. Sales, refunds, payments and stock movements each recorded every number they needed when they happened; a report adds them up and never prices, taxes or costs anything again. That is why the reports of this chapter are short, and why they can be trusted to agree with the receipts.

Tag `ch09`. 12 new end-to-end tests (173 in all), 4 new unit tests (18). One commit before it, `ch06 fix`, repairs a test of chapter 6.

**How to read this chapter.** As before: each step says why, gives the commands in order, shows one file in full, then lists what is written the same way, and ends with a check.

```bash
git diff --stat ch08 ch09
git show ch09:apps/backend/src/v1/reports/report.service.ts
```

All paths below are inside `apps/backend/`.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| Any range by day or month (POS-188) | 9.1 |
| Business overview, sales statistics (POS-180, POS-182) | 9.2 |
| Sales by item and category (POS-183) | 9.3 |
| Payments by method; gross, fee and net; refunds as their own lines (POS-184, PAY-10, PAY-12) | 9.3 |
| VAT report: sales and VAT by rate, the invoice list in the order of terminal and serial, exportable (TAX-07) | 9.4 |
| A voided number stays in the VAT report marked void (TAX-05); credit notes against their invoices (TAX-06) | 9.4 |
| Offline report: price changed, item off sale, negative stock (OFF-08) | 9.5 |
| Daily close; QR and card totals as gross, fee and net (POS-170 to POS-176) | 9.5 |
| Is computing on demand fast enough at pilot size? | 9.6 |

Not in this chapter: the screens that show these reports (POS and back-office chapters), Excel files (the back office turns the CSV into one), reports across two shops (chapter 19).

| Step | What it does | The file to understand |
| --- | --- | --- |
| 9.1 | What "a day" and "a range" mean | `reports/range.ts` |
| 9.2 | The overview, and the three rules of every report | `ReportService.overview` |
| 9.3 | By item, by category, by payment method | `items`, `payments` |
| 9.4 | The VAT report | `vat`, `vatCsv` |
| 9.5 | What needs attention; daily close; stock | `attention`, `dailyClose` |
| 9.6 | Routes, and timing at pilot size | `scripts/report-timing.ts` |
| 9.7 | The tests | `reports.e2e-spec.ts` |

---

## 9.1 What "a day" and "a range" mean

**Why.** "Sales of 29 November" is a different set of sales in Dhaka than in London. Every report takes a range, and if each worked out its own, two reports of "the same day" would disagree. So there is one function, and one meaning: a day is a calendar day in Dhaka.

**Commands**

```bash
mkdir -p src/v1/reports
```

**The file to understand:** `src/v1/reports/range.ts`.

```ts
import { AppError } from '../../common/app-error.js';

// POS-188: any range by day or month. A day is a calendar day in Dhaka (UTC+6, no summer time),
// whatever time zone the server or the browser is in.
//   from=2026-11-01&to=2026-11-30     the days 1 to 30 November, both included
//   from=2026-11&to=2026-11           the same, as a month
//   from=2026-11-29                   one day
export interface Range {
  from: string; // first day, YYYY-MM-DD
  to: string; // last day, YYYY-MM-DD
  start: Date; // the first moment of the first day
  end: Date; // the first moment AFTER the last day
  days: number;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-\d{2}$/;
const MAX_DAYS = 366;

const bad = (path: string, message: string): never => { throw new AppError('VALIDATION', [{ path, message }]); };

function firstDay(text: string, path: string): string {
  const day = MONTH.test(text) ? `${text}-01` : text;
  if (!DAY.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00+06:00`)) || new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day) bad(path, 'a day (2026-11-29) or a month (2026-11)');
  return day;
}

export function dhakaDay(at: Date): string {
  return new Date(at.getTime() + 6 * 3_600_000).toISOString().slice(0, 10);
}

export function rangeOf(from?: string, to?: string, now = new Date()): Range {
  const today = dhakaDay(now);
  const first = firstDay(from ?? today, 'from');
  let last = firstDay(to ?? from ?? today, 'to');
  if (MONTH.test(to ?? from ?? '')) {
    // the last day of that month: day 0 of the month after
    const [y, m] = last.split('-').map(Number) as [number, number];
    last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  }
  const start = new Date(`${first}T00:00:00+06:00`);
  const end = new Date(new Date(`${last}T00:00:00+06:00`).getTime() + 86_400_000);
  const days = Math.round((end.getTime() - start.getTime()) / 86_400_000);
  if (days < 1) bad('to', 'must not be before from');
  if (days > MAX_DAYS) bad('to', `a report covers at most ${MAX_DAYS} days`);
  return { from: first, to: last, start, end, days };
}
```

What to notice: `end` is the first moment *after* the last day. Every query then says `sold_at >= start and sold_at < end`, which has no "23:59:59" in it and loses no sale in the last second.

**Check**

```bash
pnpm test
#      Tests  18 passed (18)
```

---

## 9.2 The overview, and the three rules of every report

**Why.** The comment at the top of the service states three rules. They are easy to say and each is a place where reports commonly go wrong:

1. **A day is a day in Dhaka.**
2. **A sale belongs to the day it was sold**, by the terminal's clock, not the day it reached the backend. An offline sale of Monday uploaded on Tuesday is Monday's.
3. **Refunds are their own figures.** They are shown beside sales and belong to the day of the refund. A report never quietly shows "sales minus refunds" as if it were sales.

**The code to understand:** the top of `src/v1/reports/report.service.ts`, through `overview()`.

```ts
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
```

What to notice:

- **Sums are cast in SQL** (`::float8`, `::int`). Postgres returns a `bigint` sum as text, to be safe with numbers larger than JavaScript can hold; ours cannot be that large (chapter 4 limits every amount), so they are turned into numbers once, here.
- **Profit** is net sales before VAT and duty, minus what the goods cost. The cost comes from `sale_lines.cost`, written by chapter 8 at the moment of each sale. Goods that came back to the shelf take their cost back; goods written off do not.
- **`byDay` has a row for every day of the range**, also the days with no sale. A chart needs the zeros.

---

## 9.3 By item, by category, by payment method

**The code to understand:** `items()` and `payments()`.

```ts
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
```

What to notice:

- **One query serves both groupings.** `key` is the only thing that differs: the variant, or the product's category. An open-price line has neither and gets a name of its own.
- **`sl.name` is the name as sold.** A product renamed last week still appears under the name on the receipts of the week before.
- **Payments: `expected`** is what should reach the bank for that method, or stay in the drawer for cash: net of the fee, less refunds, plus the part of the fee that comes back with a refund.

---

## 9.4 The VAT report

**Why.** TAX-07: sales and VAT by rate for any period, with the invoice list, ordered by terminal and serial so that gaps can be checked, exportable for the VAT return. Chapters 5 and 7 made the two things that make this honest: a voided number is in the list, marked void, and a credit note is a document of its own, listed against its invoice.

**The code to understand:** `vat()` and `vatCsv()`.

```ts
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
```

What to notice:

- **Rates come from the sale lines**, which stored the rate they were sold at. Changing a VAT item today does not change last month's report.
- **Exempt is its own row**, apart from a 0% rate, as chapter 4 promised.
- **The VAT of a credit note** is what `refundLine` gave back, so the net VAT of a sale that was fully returned is exactly zero.
- **The file** has one line per document and amounts as text with two decimals; the same numbers, for the consultant's spreadsheet.

---

## 9.5 What needs attention; daily close; stock

**Written the same way**, in the same file:

| Method | What it gives |
| --- | --- |
| `attention()` | The offline report of OFF-08 and everything else waiting for a manager: offline sales, flags by kind with how many are still open, negative stock, refunds stuck at the provider, sequences with a gap or a repeat |
| `dailyClose()` | Every shift opened on one day, by calling chapter 5's shift summary for each; cash expected and counted; methods as gross, fee and net. `open` says how many shifts are not closed yet |
| `stock()` | What moved in the period by type, at cost, and what the shelf is worth now |

Two things to notice in `attention()`: the flags query has `and s.flagged`, so it only opens the few rows that have flags (step 9.6 shows what that was worth); and the sequence check is **not** limited to the range, because a hole in a sequence is a problem until it is closed, whenever it was made.

---

## 9.6 Routes, and timing at pilot size

**The file to understand:** `src/v1/reports/reports.controller.ts`.

```ts
import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import { AppError } from '../../common/app-error.js';
import { Ctx, type RequestContext, RequirePermission } from '../../common/request-context.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { rangeOf } from './range.js';
import { ReportService } from './report.service.js';

// from and to: a day (2026-11-29) or a month (2026-11). Left out: today. See range.ts.
const rangeDto = z.object({ from: z.string().max(10).optional(), to: z.string().max(10).optional() });
const itemsDto = rangeDto.extend({ by: z.enum(['item', 'category']).default('item') });
const vatDto = rangeDto.extend({ format: z.enum(['json', 'csv']).default('json') });
const dayDto = z.object({ day: z.string().max(10).optional() });
type RangeQuery = z.infer<typeof rangeDto>;

const shop = (ctx: RequestContext) => {
  if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
  return ctx.shopId;
};

// Every report needs REPORTS_VIEW, which exists on the POS and in the back office.
@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportService) {}

  @Get('overview') @RequirePermission('REPORTS_VIEW')
  overview(@Ctx() ctx: RequestContext, @Query(new ZodPipe(rangeDto)) q: RangeQuery) {
    return this.reports.overview(shop(ctx), rangeOf(q.from, q.to));
  }
  @Get('items') @RequirePermission('REPORTS_VIEW')
  items(@Ctx() ctx: RequestContext, @Query(new ZodPipe(itemsDto)) q: z.infer<typeof itemsDto>) {
    return this.reports.items(shop(ctx), rangeOf(q.from, q.to), q.by);
  }
  @Get('payments') @RequirePermission('REPORTS_VIEW')
  payments(@Ctx() ctx: RequestContext, @Query(new ZodPipe(rangeDto)) q: RangeQuery) {
    return this.reports.payments(shop(ctx), rangeOf(q.from, q.to));
  }
  // format=csv answers { filename, csv }: one line per invoice, void and credit note, for the VAT return.
  @Get('vat') @RequirePermission('REPORTS_VIEW')
  vat(@Ctx() ctx: RequestContext, @Query(new ZodPipe(vatDto)) q: z.infer<typeof vatDto>) {
    const range = rangeOf(q.from, q.to);
    return q.format === 'csv' ? this.reports.vatCsv(shop(ctx), range) : this.reports.vat(shop(ctx), range);
  }
  @Get('attention') @RequirePermission('REPORTS_VIEW')
  attention(@Ctx() ctx: RequestContext, @Query(new ZodPipe(rangeDto)) q: RangeQuery) {
    return this.reports.attention(shop(ctx), rangeOf(q.from, q.to));
  }
  @Get('daily-close') @RequirePermission('REPORTS_VIEW')
  dailyClose(@Ctx() ctx: RequestContext, @Query(new ZodPipe(dayDto)) q: z.infer<typeof dayDto>) {
    return this.reports.dailyClose(shop(ctx), rangeOf(q.day, q.day));
  }
  @Get('stock') @RequirePermission('REPORTS_VIEW')
  stock(@Ctx() ctx: RequestContext, @Query(new ZodPipe(rangeDto)) q: RangeQuery) {
    return this.reports.stock(shop(ctx), rangeOf(q.from, q.to));
  }
}
```

**The decision this chapter had to make:** compute reports from the tables each time, or keep summary tables that are updated with every sale. Summary tables are faster and are one more thing that can disagree with the truth. So: measure first.

`scripts/report-timing.ts` creates a shop with a year of trading at pilot volume (110,000 sales, 330,000 lines) and times every report. With the backend running on a seeded database:

```bash
pnpm report:timing
# Created shop BIG1 with 110,000 sales in 27 s
#                            seconds   one day   30 days    a year
#   reports/overview                      0.02      0.08      0.30
#   reports/items                         0.02      0.10      0.28
#   reports/items?by=category             0.01      0.06      0.19
#   reports/payments                      0.01      0.03      0.07
#   reports/vat                           0.02      0.12      0.23
#   reports/attention                     0.40      0.40      0.41
#   reports/stock                         0.01      0.01      0.00
```

(On the build machine. The first run creates the shop; later runs only time.) A whole year in a third of a second: **reports are computed when asked, and there are no summary tables.** The indexes chapter 5 made for other reasons (`sales_shop_sold`, the line and payment indexes by sale) are the ones these queries use. `attention` costs the same whatever the range, because most of it is the sequence check over every number.

---

## 9.7 The tests

**The file to understand:** `test/reports.e2e-spec.ts`. Its first test makes one small day of trading, written out in a comment at the top: four sales, one of them offline the day before, a card payment with a fee, a refund, a voided number, a discount. Every expectation after it is a number you can work out from that comment with a calculator.

**What the 12 tests cover**

| Group | Tests |
| --- | --- |
| Overview | Sales, refunds beside them, VAT, cost and profit; the offline sale on the day it was sold; ranges (a day, a month, today, what is not a range); who may see reports, and only of their own shop |
| Items and categories | What sold, what came back, what it earned |
| Payments | Gross, fee and net, refunds as their own figures |
| VAT | By rate with exempt apart, agreeing with the overview; every document in number order with the void marked; the file |
| Attention | Offline sales, flags open and reviewed, negative stock, a gap in the sequence |
| Daily close | Open and closed, cash expected and counted, methods |
| Stock | Movements at cost, the value of the shelf |

**Check for the whole chapter**

```bash
cd apps/backend
pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e     # 18 unit tests, 173 end-to-end tests
```

---

## Mistakes found while building

| What went wrong | How it showed | Fix |
| --- | --- | --- |
| `attention` took 2.3 seconds for a year | The timing script | It unpacked the flags of every sale to count them. `and s.flagged` makes it open only the flagged ones: 0.4 seconds |
| Chapter 6's payment tests made their offline sales "ten minutes ago" and then counted *today's* payments | While this chapter was being tested the clock passed midnight in Dhaka, and three tests of chapter 6 failed on every run for ten minutes | Its own commit, `ch06 fix`: "ten minutes ago, but never before today began". Run again inside those ten minutes to see it pass |
| My own new test asked for "today's" daily close by today's date | Reading it again after the mistake above | It takes the day from the shift it opened |

The second row is worth remembering beyond tests: **any code that says "today" has two answers for a few minutes every night**, and this chapter is full of days.

## Routes added in this chapter

All need `REPORTS_VIEW`. `from` and `to` are a day (`2026-11-29`) or a month (`2026-11`); left out, today.

| Route | Notes |
| --- | --- |
| `GET /v1/reports/overview?from=&to=` | Totals, `byDay`, `byHour` |
| `GET /v1/reports/items?from=&to=&by=item/category` | |
| `GET /v1/reports/payments?from=&to=` | Per method, and totals |
| `GET /v1/reports/vat?from=&to=&format=json/csv` | `csv` answers `{ filename, csv }` |
| `GET /v1/reports/attention?from=&to=` | The offline report and what else waits for a manager |
| `GET /v1/reports/daily-close?day=` | |
| `GET /v1/reports/stock?from=&to=` | |

## Versions pinned in this chapter

No new packages.

## Alternatives rejected

| Instead of | I considered | Why not |
| --- | --- | --- |
| Computing reports when asked | Summary tables updated with every sale | A year at pilot size takes a third of a second. Summary tables would add writes to every sale and a second version of the truth |
| One range function, days in Dhaka | The server's or the browser's time zone | Two people in two places would get two different "29 November" |
| A sale on the day it was sold | On the day it was received | An offline day would show as empty and the next as double |
| Refunds as their own figures | Net figures only | The VAT return, the bank deposit and the drawer all need them apart |
| Cost from the sale line | Cost from the product today | Last month's profit would change whenever stock arrives at a new price |
| Rates from the sale lines | Rates from today's VAT items | A changed rate would rewrite past returns |
| A CSV inside the JSON answer | A file download route | Every answer of this backend has one shape; the browser saves the text as a file |
| Raw SQL for the sums | The query builder | These are grouped sums over joins; as SQL they can be read, run by hand and explained |

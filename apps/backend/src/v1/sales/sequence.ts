import { sql } from 'drizzle-orm';
import type { Db } from '../../db/db.module.js';

export interface SequenceReport {
  terminalId: string;
  terminalCode: string;
  fiscalYear: string;
  documents: number; // sales, or credit notes
  first: number;
  last: number; // the last number received from this terminal (TAX-14)
  gaps: { from: number; to: number }[];
  repeats: { serial: number; times: number }[];
  voided: number[]; // invoices only: numbers reported as issued and not used
}

// TAX-05 and TAX-06: each terminal's numbers must arrive with no gap and no repeat.
// One report serves both sequences: invoices (sales, with the numbers reported void counting as
// accounted for) and credit notes (refunds).
// A gap right after an outage is normal - those documents are still on the terminal - and
// closes when it syncs. A gap that stays, or any repeat, is something the manager must look at.
export async function sequenceReport(db: Db, shopId: string, kind: 'invoices' | 'creditNotes'): Promise<SequenceReport[]> {
  // Every number we know of, whatever it turned into.
  const numbers = kind === 'invoices'
    ? sql`(select terminal_id, fiscal_year, serial, false as void from sales where shop_id = ${shopId}
           union all select terminal_id, fiscal_year, serial, true from voids where shop_id = ${shopId})`
    : sql`(select terminal_id, fiscal_year, serial, false as void from refunds where shop_id = ${shopId})`;

  const groups = (await db.execute(sql`
    select n.terminal_id, t.code as terminal_code, n.fiscal_year,
           count(*) filter (where not n.void)::int as documents, min(n.serial) as first, max(n.serial) as last,
           coalesce(array_agg(n.serial order by n.serial) filter (where n.void), '{}') as voided
    from ${numbers} n join terminals t on t.id = n.terminal_id
    group by 1, 2, 3 order by 2, 3`)).rows as { terminal_id: string; terminal_code: string; fiscal_year: string; documents: number; first: number; last: number; voided: number[] }[];
  // A gap is where a serial is not its predecessor plus one. lag() looks one row back.
  const gaps = (await db.execute(sql`
    select terminal_id, fiscal_year, previous + 1 as "from", serial - 1 as "to" from (
      select terminal_id, fiscal_year, serial, coalesce(lag(serial) over (partition by terminal_id, fiscal_year order by serial), 0) as previous
      from (select distinct terminal_id, fiscal_year, serial from ${numbers} d) s
    ) g where serial - previous > 1 order by 1, 2, 3`)).rows as { terminal_id: string; fiscal_year: string; from: number; to: number }[];
  const repeats = (await db.execute(sql`
    select terminal_id, fiscal_year, serial, count(*)::int as times from ${numbers} r
    group by 1, 2, 3 having count(*) > 1 order by 1, 2, 3`)).rows as { terminal_id: string; fiscal_year: string; serial: number; times: number }[];

  const of = <T extends { terminal_id: string; fiscal_year: string }>(rows: T[], g: { terminal_id: string; fiscal_year: string }) =>
    rows.filter((r) => r.terminal_id === g.terminal_id && r.fiscal_year === g.fiscal_year);
  return groups.map((g) => ({
    terminalId: g.terminal_id, terminalCode: g.terminal_code, fiscalYear: g.fiscal_year,
    documents: g.documents, first: Number(g.first), last: Number(g.last),
    gaps: of(gaps, g).map((r) => ({ from: Number(r.from), to: Number(r.to) })),
    repeats: of(repeats, g).map((r) => ({ serial: r.serial, times: r.times })),
    voided: g.voided.map(Number),
  }));
}

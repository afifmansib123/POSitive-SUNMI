// Times every report at pilot size: one shop, a year of trading, 110,000 sales with 330,000 lines.
//   pnpm report:timing        (the backend must be running, on a seeded database)
// The first run creates the shop BIG1 with that year in it (about half a minute); later runs reuse it.
// The sales are written straight into the tables: this measures reading, not selling.
import pg from 'pg';
import { env } from '../src/config/env.js';

const SALES = 110_000;
const db = new pg.Client({ connectionString: env.DATABASE_URL });
await db.connect();

let shop = (await db.query("select id from shops where code = 'BIG1'")).rows[0];
if (!shop) {
  const started = Date.now();
  await db.query('begin');
  shop = (await db.query("insert into shops (id, group_id, code, name, catalogue_rev) select g, g, 'BIG1', 'Timing shop', 1 from (select gen_random_uuid() as g) x returning id")).rows[0];
  const owner = (await db.query("select id from accounts where email = 'owner@positive.test'")).rows[0];
  await db.query('insert into account_shops (account_id, shop_id, is_owner) values ($1, $2, true)', [owner.id, shop.id]);
  const terminal = (await db.query("insert into terminals (shop_id, serial, code, name, device_type) values ($1, 'BIG-TIMING-0001', 'T1', 'Counter', 'counter') returning id", [shop.id])).rows[0];
  const shift = (await db.query("insert into shifts (id, shop_id, terminal_id, opened_at, opening_float, closed_at, counted_cash) values (gen_random_uuid(), $1, $2, now() - interval '361 days', 0, now(), 0) returning id", [shop.id, terminal.id])).rows[0];
  const unit = (await db.query("insert into units (shop_id, name, symbol, rev) values ($1, 'Piece', 'pc', 1) returning id", [shop.id])).rows[0];
  const category = (await db.query("insert into categories (shop_id, name, rev) values ($1, 'Everything', 1) returning id", [shop.id])).rows[0];
  // 200 products, one variant each
  await db.query(
    `with p as (insert into products (shop_id, category_id, unit_id, name, rev) select $1, $2, $3, 'Product ' || g, 1 from generate_series(1, 200) g returning id, name)
     insert into variants (shop_id, product_id, price, is_default, rev) select $1, id, 11500, true, 1 from p`, [shop.id, category.id, unit.id]);
  // a sale every 4.7 minutes for 360 days, each 3 lines of 115.00 (100.00 + 15.00 VAT), paid in cash
  await db.query(
    `insert into sales (id, shop_id, terminal_id, shift_id, invoice_no, fiscal_year, serial, sold_at, price_rev, engine, prices_include_vat,
                        gross, promotion_discount, manual_discount, order_discount, order_promotion_discount, order_manual_discount,
                        amount, base, sd, vat, total, vat_summary, request_hash)
     select gen_random_uuid(), $1, $2, $3, 'BIG1-T1-2627-' || lpad(g::text, 6, '0'), '2627', g, now() - g * interval '282 seconds', 1, 1, true,
            34500, 0, 0, 0, 0, 0, 34500, 30000, 0, 4500, 34500, '[]', 'timing'
     from generate_series(1, ${SALES}) g`, [shop.id, terminal.id, shift.id]);
  await db.query(
    `insert into sale_lines (shop_id, sale_id, line_no, line_id, variant_id, product_id, name, quantity, price, per, price_changed, gross,
                             promotion_discount, manual_discount, order_discount, amount, vat_rate, sd_rate, exempt, base, sd, vat, total, cost)
     select $1, s.id, n, 'L' || n, v.id, v.product_id, p.name, 1000, 11500, 1000, false, 11500, 0, 0, 0, 11500, 1500, 0, false, 10000, 0, 1500, 11500, 8000
     from sales s cross join generate_series(1, 3) n
     join lateral (select id, product_id from variants where shop_id = $1 order by id offset ((s.serial * 7 + n * 31) % 200) limit 1) v on true
     join products p on p.id = v.product_id
     where s.shop_id = $1`, [shop.id]);
  const cash = (await db.query("insert into payment_methods (shop_id, type, name, fee_rate, is_system, rev) values ($1, 'cash', 'Cash', 0, true, 1) returning id", [shop.id])).rows[0];
  await db.query(
    `insert into sale_payments (shop_id, sale_id, shift_id, method_id, method, method_name, amount, tendered, change, net)
     select $1, id, $2, $3, 'cash', 'Cash', 34500, 34500, 0, 34500 from sales where shop_id = $1`, [shop.id, shift.id, cash.id]);
  await db.query('commit');
  await db.query('analyze sales; analyze sale_lines; analyze sale_payments');
  console.log(`Created shop BIG1 with ${SALES.toLocaleString()} sales in ${((Date.now() - started) / 1000).toFixed(0)} s`);
}
await db.end();

const api = `http://localhost:${env.PORT}/v1`;
const signIn = await (await fetch(`${api}/auth/sign-in`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login: 'owner@positive.test', password: 'owner-password' }) })).json() as any;
const headers = { authorization: `Bearer ${signIn.data.token}`, 'x-shop-id': shop.id };
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000 + 6 * 3_600_000).toISOString().slice(0, 10);
const ranges: [string, string][] = [['one day', `from=${day(-1)}&to=${day(-1)}`], ['30 days', `from=${day(-30)}&to=${day(-1)}`], ['a year', `from=${day(-364)}&to=${day(0)}`]];

console.log('seconds'.padStart(34) + ranges.map(([name]) => name.padStart(10)).join(''));
for (const report of ['overview', 'items', 'items?by=category', 'payments', 'vat', 'attention', 'stock']) {
  const cells: string[] = [];
  for (const [, range] of ranges) {
    const started = performance.now();
    const res = await (await fetch(`${api}/reports/${report}${report.includes('?') ? '&' : '?'}${range}`, { headers })).json() as any;
    cells.push(res.ok ? ((performance.now() - started) / 1000).toFixed(2).padStart(10) : res.error.padStart(10));
  }
  console.log(`  reports/${report}`.padEnd(34) + cells.join(''));
}

// Runs once before the e2e tests: makes sure the test database exists and is migrated.
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

export const TEST_DATABASE_URL = 'postgres://positive:positive@localhost:5434/positive_test';

export default async function setup() {
  const admin = new pg.Client({ connectionString: TEST_DATABASE_URL.replace('/positive_test', '/postgres') });
  await admin.connect();
  const { rowCount } = await admin.query("select 1 from pg_database where datname = 'positive_test'");
  if (!rowCount) await admin.query('create database positive_test');
  await admin.end();

  const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
  await migrate(drizzle(pool), { migrationsFolder: './drizzle' });
  // Start every run from empty tables.
  await pool.query(`truncate supplier_returns, product_suppliers, purchase_receipts, purchase_order_lines, purchase_orders, suppliers, stock_document_lines, stock_documents, stock_batches, stock_movements, stock_levels, voids, refund_payments, refund_lines, refunds, reconciliations, provider_payments, payment_methods, sale_payments, sale_lines, sales, shift_cash_movements, shifts, promotion_items, promotions, barcodes, variants, catalogue_imports, products, categories, units, vat_items, audit_log, idempotency_keys, shop_settings, pin_authorisations,
    employee_roles, employees, roles, terminals, account_shops, accounts, shops cascade`);
  await pool.end();
}

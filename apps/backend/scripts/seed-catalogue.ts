// Fills shop DH01 with a large test catalogue, to try the product list, search and sync at pilot size.
//   pnpm seed:catalogue          20,000 products, 30,000 barcodes (the size of prototype gate G1)
//   pnpm seed:catalogue 500      a smaller one
// Every third product gets a second variant; every second product a carton barcode.
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { env } from '../src/config/env.js';
import * as schema from '../src/db/schema.js';
import { ean13CheckDigit } from '../src/v1/catalogue/product/barcode.js';

const count = Number(process.argv[2] ?? 20000);
const pool = new pg.Pool({ connectionString: env.DATABASE_URL });
const db = drizzle(pool, { schema, casing: 'snake_case' });

const [shop] = await db.select().from(schema.shops).where(eq(schema.shops.code, 'DH01'));
if (!shop) throw new Error('Run `pnpm seed` first: shop DH01 does not exist.');
const units = await db.select().from(schema.units).where(eq(schema.units.shopId, shop.id));
const piece = units.find((u) => u.symbol === 'pc')!;

const WORDS = ['Rice', 'Lentil', 'Oil', 'Soap', 'Tea', 'Biscuit', 'Milk', 'Salt', 'Sugar', 'Noodles', 'Juice', 'Shampoo'];
const WORDS_BN = ['চাল', 'ডাল', 'তেল', 'সাবান', 'চা', 'বিস্কুট', 'দুধ', 'লবণ', 'চিনি', 'নুডলস', 'জুস', 'শ্যাম্পু'];
// Barcodes that look like real ones: prefix 894 (Bangladesh), then a running number, then the check digit.
const ean = (n: number) => { const b = '894' + String(n).padStart(9, '0'); return b + ean13CheckDigit(b); };

const started = Date.now();
await db.transaction(async (tx) => {
  const [{ rev }] = await tx.update(schema.shops).set({ catalogueRev: sql`${schema.shops.catalogueRev} + 1` }).where(eq(schema.shops.id, shop.id)).returning({ rev: schema.shops.catalogueRev }) as [{ rev: number }];
  const base = { shopId: shop.id, rev };
  const cats = await tx.insert(schema.categories).values(WORDS.map((w, i) => ({ ...base, name: `Bulk ${w} ${rev}`, nameBn: WORDS_BN[i], sortOrder: 100 + i }))).returning();

  let barcodeNo = rev * 1_000_000; // different on every run, so the script can be run again
  // Insert in slices: one INSERT with 20,000 rows of 15 columns is too many parameters for Postgres.
  for (let from = 0; from < count; from += 1000) {
    const products = [], variants = [], barcodes = [];
    for (let i = from; i < Math.min(from + 1000, count); i++) {
      const w = i % WORDS.length;
      const productId = randomUUID();
      products.push({ ...base, id: productId, categoryId: cats[w]!.id, unitId: piece.id, name: `${WORDS[w]} ${i + 1}`, nameBn: `${WORDS_BN[w]} ${i + 1}`, brand: `Brand ${i % 40}` });
      const sizes = i % 3 === 0 ? ['Small', 'Large'] : [''];
      for (const [s, size] of sizes.entries()) {
        const variantId = randomUUID();
        variants.push({ ...base, id: variantId, productId, name: size, price: 1000 + ((i * 37) % 50000), cost: 800 + ((i * 31) % 40000), isDefault: s === 0 });
        barcodes.push({ ...base, variantId, code: ean(++barcodeNo) });
        if (s === 0 && i % 2 === 0) barcodes.push({ ...base, variantId, code: ean(++barcodeNo), quantity: 12000 });
      }
    }
    await tx.insert(schema.products).values(products);
    await tx.insert(schema.variants).values(variants);
    await tx.insert(schema.barcodes).values(barcodes);
  }
});
const [n] = (await pool.query('select (select count(*) from products where shop_id = $1) as products, (select count(*) from variants where shop_id = $1) as variants, (select count(*) from barcodes where shop_id = $1) as barcodes', [shop.id])).rows;
console.log(`Added ${count} products in ${((Date.now() - started) / 1000).toFixed(1)} s. Shop DH01 now has ${n.products} products, ${n.variants} variants, ${n.barcodes} barcodes.`);
await pool.end();

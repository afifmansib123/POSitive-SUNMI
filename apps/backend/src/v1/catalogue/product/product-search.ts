import { and, eq, exists, ilike, isNull, or, type SQL, sql } from 'drizzle-orm';
import type { Db } from '../../../db/db.module.js';
import type { ListProductsDto } from './dto/product.dto.js';
import { barcodes, products, variants } from './schemas/product.schema.js';

// Builds the WHERE of the product list from the filters the manager set.
// One search box finds a product by: part of its English name, part of its Bangla name,
// its short code, or a barcode of any of its variants (so a scanner gun can type into the box).
export function productFilter(db: Db, shopId: string, f: ListProductsDto): SQL {
  const conditions: (SQL | undefined)[] = [eq(products.shopId, shopId), isNull(products.deletedAt)];
  if (f.categoryId) conditions.push(eq(products.categoryId, f.categoryId));
  if (f.status) conditions.push(eq(products.status, f.status));

  if (f.search) {
    // % and _ mean "anything" in LIKE; a search for "50%" must look for the characters themselves.
    const like = `%${f.search.replace(/[\\%_]/g, '\\$&')}%`;
    const hasBarcode = exists(
      db
        .select({ one: sql`1` })
        .from(barcodes)
        .innerJoin(variants, eq(variants.id, barcodes.variantId))
        .where(and(eq(variants.productId, products.id), eq(barcodes.code, f.search), isNull(barcodes.deletedAt))),
    );
    conditions.push(
      or(
        ilike(products.name, like),
        ilike(products.nameBn, like),
        eq(sql`upper(${products.shortCode})`, f.search.toUpperCase()),
        hasBarcode,
      ),
    );
  }
  return and(...conditions)!;
}

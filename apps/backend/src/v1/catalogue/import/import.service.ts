import { Injectable } from '@nestjs/common';
import type { RowProblem } from '@positive/error-codes';
import { parseMoney, parseQuantity } from '@positive/pricing';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { permissionCode } from '../../identity/permission/permissions.js';
import { PinService } from '../../identity/pin/pin.service.js';
import { AuditService } from '../../platform/audit/audit.service.js';
import { PushService } from '../../platform/push/push.service.js';
import { stockDocumentLines, stockDocuments, stockMovements } from '../../stock/schemas/stock.schema.js';
import { costOf, type Move, StockService } from '../../stock/stock.service.js';
import { CatalogueWriter, type Tx } from '../catalogue-writer.js';
import { categories } from '../category/schemas/category.schema.js';
import { BARCODE_PATTERN } from '../product/barcode.js';
import { barcodes, products, variants } from '../product/schemas/product.schema.js';
import { units } from '../unit/schemas/unit.schema.js';
import type { ImportDto, ImportField, ImportRow } from './import.dto.js';
import { catalogueImports } from './schemas/import.schema.js';

// The opening data import (WS-021, WS-030, AC-23): the shop's own list of products, barcodes and
// prices, one row per thing that can be sold.
//
// The rule that makes it repeatable: a row is first LOOKED FOR, then made or changed.
//   1. by its barcodes: a code the shop already has names the variant
//   2. otherwise by the product's name, and within the product by the variant's name
// What is found is brought to what the row says (an empty cell changes nothing); what is not
// found is made. So importing the same file a second time finds every row and changes nothing.
//
// A row that cannot be used is left out and answered with the cell at fault and the reason. It
// never stops the rows around it.
//
// Opening stock (chapter 24; the rest of WS-030, AC-23). A row may say how much of the thing is
// on the shelf. That is posted once, as stock coming in at the row's cost, on ONE stock document
// of type 'opening' per run, dated the day the shop says its books begin. "Found again" has its
// own answer here, because a quantity cannot be looked up by a barcode: a variant gets opening
// stock only while it has no stock movement at all. If its one movement is an opening of exactly
// this quantity and cost, the row finds it as it says and changes nothing; anything else (it was
// sold, counted, opened with another figure) is refused, and the manager is sent to a stocktake.
// So the same file a second time posts no stock twice, and the stock value stays what it was.

export interface Fault { field: ImportField; problem: RowProblem; detail?: string }
export interface ImportResult {
  checkOnly: boolean;
  rows: number;
  created: number; // rows that made a product or a variant
  updated: number; // rows that changed something that was there
  unchanged: number; // rows that found everything as they say it is
  failed: number;
  newProducts: number;
  newCategories: string[];
  stockLines: number; // rows whose opening stock is posted
  stockValue: number; // what that stock is worth at its cost, in poisha
  faults: { row: number; name: string; faults: Fault[] }[];
}

interface V { id: string; name: string; price: number; cost: number | null; status: string; isDefault: boolean; fresh: boolean; row?: number }
interface P {
  id: string; name: string; nameBn: string | null; categoryId: string; unitId: string; priceMethod: string;
  brand: string | null; supplierItemCode: string | null; shortCode: string | null; status: string; fresh: boolean; variants: V[];
}
interface B { id: string; code: string; variantId: string; quantity: number; packPrice: number | null; fresh: boolean }
type Unit = typeof units.$inferSelect;

const SLICE = 500;
const BULK = 200; // rows made by a run from which the database is told to look at its tables again (refreshStatistics)
const lower = (s: string) => s.toLowerCase();
const text = (cell: string | null | undefined) => (cell ?? '').trim();
const STATUS: Record<string, 'on_sale' | 'off_sale'> = { on_sale: 'on_sale', 'on sale': 'on_sale', on: 'on_sale', off_sale: 'off_sale', 'off sale': 'off_sale', off: 'off_sale' };

// One run of the import: which run it is, and the day its opening stock is dated.
interface Run { importId?: string; fileName?: string; openingDate: string; at: Date; by?: string }
// Opening stock one row asks for, until the slice is written.
interface Opening { variantId: string; quantity: number; unitCost: number; batchNo: string | null; expiry: string | null }
// What has happened to a variant's stock so far: how many movements, and whether they are one opening.
interface Moved { n: number; opening: boolean; quantity: number; unitCost: number }

// Thrown inside the transaction of a check, so that everything it did is undone.
class CheckDone { constructor(readonly result: ImportResult) {} }

@Injectable()
export class ImportService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly writer: CatalogueWriter,
    private readonly audit: AuditService,
    private readonly stock: StockService,
    private readonly pins: PinService,
    private readonly push: PushService,
  ) {}

  // What must be known before the transaction starts: the day the opening stock is dated, and
  // whether the caller may bring stock in at all. A list with stock is a stock document too.
  private async before(ctx: RequestContext, dto: ImportDto): Promise<Run> {
    const today = new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString().slice(0, 10); // the calendar day in Dhaka
    const openingDate = dto.openingDate ?? today;
    if (openingDate > today) throw new AppError('VALIDATION', [{ path: 'openingDate', message: 'the opening day cannot be in the future' }]);
    if (dto.rows.some((r) => text(r.stock)) && !(ctx.isOwner && ctx.client === 'WEB')) {
      const granted = ctx.employeeId ? (await this.pins.grants(ctx.employeeId)).permissions : [];
      if (!granted.includes(permissionCode(ctx.client, 'STOCK_DOCUMENTS'))) throw new AppError('NO_PERMISSION', { permission: permissionCode(ctx.client, 'STOCK_DOCUMENTS') });
    }
    return { importId: dto.importId, fileName: dto.fileName, openingDate, at: new Date(`${openingDate}T00:00:00+06:00`), by: ctx.employeeId };
  }

  // POST /products/import/check: what the import would do, with nothing kept.
  async check(ctx: RequestContext, dto: ImportDto): Promise<ImportResult> {
    const how = await this.before(ctx, dto);
    try {
      await this.writer.write(ctx.shopId!, async (tx, rev) => { throw new CheckDone(await this.run(tx, ctx.shopId!, rev, dto.rows, true, how)); });
    } catch (e) {
      if (e instanceof CheckDone) return e.result;
      throw e;
    }
    throw new Error('a check that kept its work');
  }

  // POST /products/import
  async import(ctx: RequestContext, dto: ImportDto): Promise<ImportResult> {
    const how = await this.before(ctx, dto);
    const shopId = ctx.shopId!;
    const moved: string[] = [];
    let soFar = 0; // rows this run had made before this part
    const result = await this.writer.write(shopId, async (tx, rev) => {
      if (how.importId) {
        // The run this part belongs to. Another shop's id is nobody's; a wiped run is over.
        const [known] = await tx.select().from(catalogueImports).where(eq(catalogueImports.id, how.importId));
        if (known && known.shopId !== shopId) throw new AppError('NOT_FOUND');
        if (known?.wipedAt) throw new AppError('IMPORT_WIPED');
        soFar = known ? known.created + known.stockLines : 0;
      }
      const result = await this.run(tx, shopId, rev, dto.rows, false, how, moved);
      if (how.importId) {
        const add = (column: 'rows' | 'created' | 'updated' | 'unchanged' | 'failed' | 'stockLines' | 'stockValue') => sql`${catalogueImports[column]} + ${result[column]}`;
        await tx.insert(catalogueImports)
          .values({ id: how.importId, shopId, fileName: how.fileName ?? null, createdBy: ctx.accountId, rows: result.rows, created: result.created, updated: result.updated, unchanged: result.unchanged, failed: result.failed, openingDate: how.openingDate, stockLines: result.stockLines, stockValue: result.stockValue })
          .onConflictDoUpdate({ target: catalogueImports.id, set: { rows: add('rows'), created: add('created'), updated: add('updated'), unchanged: add('unchanged'), failed: add('failed'), stockLines: add('stockLines'), stockValue: add('stockValue') } });
      }
      // One line for the whole file, not one per product: who imported, and how much.
      await this.audit.record(ctx, { action: 'catalogue.import', entity: 'product', entityId: how.importId, after: { ...result, faults: undefined } }, tx);
      return result;
    });
    if (moved.length) this.push.publish(shopId, 'stock.changed', { variantIds: moved.slice(0, 200) });
    // Each time the run has doubled what it made: 200, 400, 800 ... rows. A file of 27,000 rows
    // in 54 parts is looked at 8 times, not 54.
    const doublings = (rows: number) => (rows < BULK ? -1 : Math.floor(Math.log2(rows / BULK)));
    if (doublings(soFar + result.created + result.stockLines) > doublings(soFar)) await this.refreshStatistics();
    return result;
  }

  // After many rows arrived at once, tell the database to look at its tables again. It plans
  // every query from what it believes the tables hold, and looks by itself only after a while:
  // in the minute after a shop's first import it still believed them nearly empty, and the stock
  // list of 26,667 variants took 23 seconds, twice (measured in chapter 24's rehearsal). Looking
  // is not free either: 0.4 s on small tables, 1.9 s at 27,000 products; after every part of a
  // file it more than doubled the import (86 s for 35 s). So it is done as the run doubles.
  private async refreshStatistics() {
    await this.db.execute(sql`analyze products, variants, barcodes, stock_levels`);
  }

  // GET /products/imports: the last runs, newest first, for the page that offers to wipe one.
  list(shopId: string) {
    return this.db.select().from(catalogueImports).where(eq(catalogueImports.shopId, shopId)).orderBy(desc(catalogueImports.createdAt)).limit(20);
  }

  // DELETE /products/imports/:id
  // A trial import, taken back (WS-030): the products it made are deleted as any product is
  // (marked, with a new revision, so terminals learn it), and the opening stock it posted is
  // removed as if it had never been. That is only honest while nothing else has happened to
  // those products: one sale, one count, and the run is no trial any more.
  // What it does not undo: changes it made to products that were there before, and the
  // categories it made. Asked twice, it answers with the wiped run.
  async wipe(ctx: RequestContext, id: string) {
    const shopId = ctx.shopId!;
    const wiped = await this.writer.write(shopId, async (tx, rev) => {
      const [run] = await tx.select().from(catalogueImports).where(and(eq(catalogueImports.id, id), eq(catalogueImports.shopId, shopId))).for('update');
      if (!run) throw new AppError('NOT_FOUND');
      if (run.wipedAt) return { run, changed: false };
      const mine = sql`(select v.id from variants v join products p on p.id = v.product_id where p.import_id = ${id} and p.shop_id = ${shopId}
                        union select l.variant_id from stock_document_lines l where l.document_id = ${id})`;
      const [used] = (await tx.execute(sql`select 1 from stock_movements where shop_id = ${shopId} and document_id <> ${id} and variant_id in ${mine} limit 1`)).rows;
      if (used) throw new AppError('IMPORT_IN_USE');
      await this.stock.erase(tx, shopId, id);
      const gone = sql`deleted_at = now(), rev = ${rev}`;
      await tx.execute(sql`update barcodes set ${gone} where deleted_at is null and variant_id in (select v.id from variants v join products p on p.id = v.product_id where p.import_id = ${id} and p.shop_id = ${shopId})`);
      await tx.execute(sql`update variants set ${gone} where deleted_at is null and product_id in (select id from products where import_id = ${id} and shop_id = ${shopId})`);
      const { rowCount } = await tx.execute(sql`update products set ${gone} where deleted_at is null and import_id = ${id} and shop_id = ${shopId}`);
      const [after] = await tx.update(catalogueImports).set({ wipedAt: new Date() }).where(eq(catalogueImports.id, id)).returning();
      await this.audit.record(ctx, { action: 'catalogue.import_wiped', entity: 'product', entityId: id, after: { products: rowCount, stockLines: run.stockLines, stockValue: run.stockValue } }, tx);
      return { run: after!, changed: true };
    });
    if (wiped.changed) { this.push.publish(shopId, 'stock.changed', { variantIds: [] }); await this.refreshStatistics(); }
    return wiped.run;
  }

  private async run(tx: Tx, shopId: string, rev: number, rows: ImportRow[], checkOnly: boolean, how: Run, movedOut: string[] = []): Promise<ImportResult> {
    const result: ImportResult = { checkOnly, rows: rows.length, created: 0, updated: 0, unchanged: 0, failed: 0, newProducts: 0, newCategories: [], stockLines: 0, stockValue: 0, faults: [] };

    // ----- what the shop has, as far as this file touches it -----
    const unitRows = await tx.select().from(units).where(and(eq(units.shopId, shopId), isNull(units.deletedAt)));
    const unitBy = new Map<string, Unit>();
    for (const u of unitRows) { unitBy.set(lower(u.name), u); unitBy.set(lower(u.symbol), u); }
    const unitById = new Map(unitRows.map((u) => [u.id, u]));
    const categoryRows = await tx.select().from(categories).where(and(eq(categories.shopId, shopId), isNull(categories.deletedAt)));
    const categoryBy = new Map(categoryRows.map((c) => [lower(c.name), c.id]));
    let lastSort = Math.max(0, ...categoryRows.map((c) => c.sortOrder));

    const loaded = new Map<string, P>(); // by product id
    const ownerOf = new Map<string, P>(); // by variant id
    const variantBy = new Map<string, V>();
    const named = new Map<string, Set<P>>(); // by the product's name, lower case
    const codes = new Map<string, B>(); // by barcode
    const shortCodes = new Map<string, string>(); // SHORT CODE -> product id
    const asked = { names: new Set<string>(), codes: new Set<string>(), shortCodes: new Set<string>(), moved: new Set<string>() };
    const movedBy = new Map<string, Moved>(); // by variant id; absent: no stock movement yet
    const docId = how.importId ?? randomUUID(); // the opening stock document of this run
    let docLines: number | null = null; // how many lines it has; null until it is looked at
    let openings: Opening[] = [];
    const index = (p: P) => { const k = lower(p.name); if (!named.has(k)) named.set(k, new Set()); named.get(k)!.add(p); };

    // ----- what this slice will write -----
    let newCategories: (typeof categories.$inferInsert)[] = [];
    let newProducts: P[] = [], newVariants: { v: V; productId: string }[] = [], newBarcodes: B[] = [];
    const changedProducts = new Set<P>(), changedVariants = new Set<V>(), changedBarcodes = new Set<B>();

    const fresh = <T>(values: T[], seen: Set<T>) => { const out = [...new Set(values)].filter((v) => !seen.has(v)); out.forEach((v) => seen.add(v)); return out; };
    const load = async (slice: ImportRow[]) => {
      const productIds = new Set<string>();
      const wantCodes = fresh(slice.flatMap((r) => [...text(r.barcodes).split(/[\s,;]+/), text(r.packBarcode)]).filter((c) => BARCODE_PATTERN.test(c)), asked.codes);
      if (wantCodes.length) {
        const found = await tx
          .select({ id: barcodes.id, code: barcodes.code, variantId: barcodes.variantId, quantity: barcodes.quantity, packPrice: barcodes.packPrice, productId: variants.productId })
          .from(barcodes).innerJoin(variants, eq(variants.id, barcodes.variantId))
          .where(and(eq(barcodes.shopId, shopId), inArray(barcodes.code, wantCodes), isNull(barcodes.deletedAt)));
        for (const b of found) { codes.set(b.code, { id: b.id, code: b.code, variantId: b.variantId, quantity: b.quantity, packPrice: b.packPrice, fresh: false }); productIds.add(b.productId); }
      }
      const wantNames = fresh(slice.map((r) => lower(text(r.name))).filter(Boolean), asked.names);
      if (wantNames.length) {
        const found = await tx.select({ id: products.id }).from(products).where(and(eq(products.shopId, shopId), isNull(products.deletedAt), inArray(sql`lower(${products.name})`, wantNames)));
        for (const p of found) productIds.add(p.id);
      }
      const wantShort = fresh(slice.map((r) => text(r.shortCode).toUpperCase()).filter(Boolean), asked.shortCodes);
      if (wantShort.length) {
        const found = await tx.select({ id: products.id, shortCode: products.shortCode }).from(products).where(and(eq(products.shopId, shopId), isNull(products.deletedAt), inArray(sql`upper(${products.shortCode})`, wantShort)));
        for (const p of found) if (!shortCodes.has(p.shortCode!.toUpperCase())) shortCodes.set(p.shortCode!.toUpperCase(), p.id);
      }
      const ids = [...productIds].filter((id) => !loaded.has(id));
      if (ids.length) await fetchProducts(ids);
      // Has anything happened to the stock of what this slice may find? Asked only when a row brings stock.
      if (!slice.some((r) => text(r.stock))) return;
      const variantIds = fresh([...productIds].flatMap((id) => loaded.get(id)?.variants.map((v) => v.id) ?? []), asked.moved);
      if (!variantIds.length) return;
      const found = await tx
        .select({ variantId: stockMovements.variantId, n: sql<number>`count(*)::int`, opening: sql<boolean>`bool_and(${stockDocuments.type} = 'opening')`, quantity: sql<number>`min(${stockMovements.quantity})::float8`, unitCost: sql<number>`min(${stockMovements.unitCost})::float8` })
        .from(stockMovements).leftJoin(stockDocuments, eq(stockDocuments.id, stockMovements.documentId))
        .where(and(eq(stockMovements.shopId, shopId), inArray(stockMovements.variantId, variantIds))).groupBy(stockMovements.variantId);
      for (const m of found) movedBy.set(m.variantId, { n: m.n, opening: Boolean(m.opening), quantity: m.quantity, unitCost: m.unitCost });
    };
    const fetchProducts = async (ids: string[]) => {
      const ps = await tx.select().from(products).where(inArray(products.id, ids));
      const vs = await tx.select().from(variants).where(and(inArray(variants.productId, ids), isNull(variants.deletedAt)));
      for (const row of ps) {
        const p: P = { id: row.id, name: row.name, nameBn: row.nameBn, categoryId: row.categoryId, unitId: row.unitId, priceMethod: row.priceMethod, brand: row.brand, supplierItemCode: row.supplierItemCode, shortCode: row.shortCode, status: row.status, fresh: false, variants: [] };
        loaded.set(p.id, p);
        index(p);
      }
      for (const row of vs) {
        const v: V = { id: row.id, name: row.name, price: row.price, cost: row.cost, status: row.status, isDefault: row.isDefault, fresh: false };
        const p = loaded.get(row.productId)!;
        p.variants.push(v);
        ownerOf.set(v.id, p);
        variantBy.set(v.id, v);
      }
    };

    // One row: the faults that leave it out, or what it did.
    const take = (r: ImportRow): Fault[] | 'created' | 'updated' | 'unchanged' => {
      const faults: Fault[] = [];
      const fault = (field: ImportField, problem: RowProblem, detail?: string) => { faults.push({ field, problem, ...(detail ? { detail } : {}) }); };
      const short = (field: ImportField, max: number) => { const t = text(r[field]); if (t.length > max) fault(field, 'too_long'); return t; };
      const amount = (field: ImportField) => { const t = text(r[field]); if (!t) return undefined; const n = parseMoney(t); if (n === null) fault(field, 'amount_bad', t); return n ?? undefined; };

      // ----- read the cells -----
      const name = short('name', 120);
      if (!name) fault('name', 'name_missing');
      const nameBn = short('nameBn', 120), category = short('category', 60), variantName = short('variant', 60);
      const brand = short('brand', 60), supplierItemCode = short('supplierItemCode', 40);
      const price = amount('price'), cost = amount('cost');
      const unitText = text(r.unit);
      const unit = unitText ? unitBy.get(lower(unitText)) : undefined;
      if (unitText && !unit) fault('unit', 'unit_unknown', unitText);
      const soldByText = lower(text(r.soldBy));
      const soldBy = soldByText === 'piece' || soldByText === 'weight' ? soldByText : undefined;
      if (soldByText && !soldBy) fault('soldBy', 'sold_by_bad', text(r.soldBy));
      const statusText = lower(text(r.status));
      const status = STATUS[statusText];
      if (statusText && !status) fault('status', 'status_bad', text(r.status));
      const shortCode = text(r.shortCode);
      if (shortCode && !/^[A-Za-z0-9]{1,12}$/.test(shortCode)) fault('shortCode', 'short_code_bad', shortCode);
      const own = text(r.barcodes).split(/[\s,;]+/).filter(Boolean);
      for (const c of own) if (!BARCODE_PATTERN.test(c)) fault('barcodes', 'barcode_bad', c);
      if (own.length > 20) fault('barcodes', 'barcodes_many');
      const packCode = text(r.packBarcode), packQuantityText = text(r.packQuantity);
      if (packCode && !BARCODE_PATTERN.test(packCode)) fault('packBarcode', 'barcode_bad', packCode);
      const packQuantity = packQuantityText ? parseQuantity(packQuantityText) : null;
      if (packQuantityText && (!packQuantity || packQuantity > 100_000_000)) fault('packQuantity', 'quantity_bad', packQuantityText);
      const packPrice = amount('packPrice');
      if (Boolean(packCode) !== Boolean(packQuantityText) || (!packCode && packPrice !== undefined)) fault(packCode ? 'packQuantity' : 'packBarcode', 'pack_incomplete');
      const stockText = text(r.stock);
      const stock = stockText ? parseQuantity(stockText) : null;
      if (stockText && stock === null) fault('stock', 'quantity_bad', stockText);
      const batchNo = short('batch', 40);
      const expiry = text(r.expiry);
      if (expiry && (!/^\d{4}-\d{2}-\d{2}$/.test(expiry) || Number.isNaN(Date.parse(expiry)))) fault('expiry', 'date_bad', expiry);
      const all = packCode ? [...own, packCode] : own;
      const twice = all.find((c, i) => all.indexOf(c) !== i);
      if (twice) fault(twice === packCode ? 'packBarcode' : 'barcodes', 'barcode_twice', twice);
      if (faults.length) return faults;

      // ----- find it -----
      let p: P | undefined, v: V | undefined;
      const owners = new Set(all.map((c) => codes.get(c)?.variantId).filter((id): id is string => Boolean(id)));
      if (owners.size > 1) return [{ field: 'barcodes', problem: 'barcodes_differ' }];
      if (owners.size === 1) {
        v = variantBy.get([...owners][0]!)!;
        p = ownerOf.get(v.id)!;
        if (variantName && lower(variantName) !== lower(v.name) && p.variants.some((x) => x !== v && lower(x.name) === lower(variantName))) fault('variant', 'variant_name_taken', variantName);
      } else {
        const same = [...(named.get(lower(name)) ?? [])];
        if (same.length > 1) return [{ field: 'name', problem: 'name_ambiguous' }];
        p = same[0];
        v = p?.variants.find((x) => lower(x.name) === lower(variantName));
        if (p && !v && !variantName) fault('variant', 'variant_name_missing');
        else if (p && !v && p.variants.some((x) => x.name === '')) fault('variant', 'variant_unnamed');
      }
      if (v?.row !== undefined) fault('name', 'duplicate_row', String(v.row));
      if (shortCode && shortCode.toUpperCase() !== p?.shortCode?.toUpperCase()) {
        const holder = shortCodes.get(shortCode.toUpperCase());
        if (holder && holder !== p?.id) fault('shortCode', 'short_code_taken', shortCode);
      }
      if (!p && !category) fault('category', 'category_missing');
      if (!v && price === undefined) fault('price', 'price_missing');
      const priceMethod = soldBy ?? p?.priceMethod ?? 'piece';
      const theUnit = unit ?? (p ? unitById.get(p.unitId) : unitBy.get(priceMethod === 'weight' ? 'kg' : 'pc'));
      if (!theUnit) fault('unit', 'unit_unknown');
      else if (priceMethod === 'weight' && !theUnit.gramsPerUnit) fault('unit', 'unit_not_weight', theUnit.name);
      // Opening stock: at a cost, in whole units where the unit is counted, and only where no stock has moved yet.
      const stockCost = cost ?? v?.cost ?? undefined;
      const before = v ? movedBy.get(v.id) : undefined;
      const asItIs = Boolean(stock && before && before.n === 1 && before.opening && before.quantity === stock && before.unitCost === stockCost);
      if (stock) {
        if (stockCost === undefined) fault('cost', 'stock_cost_missing');
        if (theUnit && !theUnit.allowsDecimal && stock % 1000 !== 0) fault('stock', 'quantity_whole', stockText);
        if (before && !asItIs) fault('stock', 'stock_already_there');
      }
      if (faults.length) return faults;

      // ----- make it, or bring it to what the row says -----
      let changed = false;
      let categoryId = category ? categoryBy.get(lower(category)) : undefined;
      if (category && !categoryId) {
        categoryId = randomUUID();
        categoryBy.set(lower(category), categoryId);
        newCategories.push({ id: categoryId, shopId, name: category, sortOrder: ++lastSort, rev });
        result.newCategories.push(category);
      }
      const productStatus = variantName ? undefined : status; // with variants, a row's status is its variant's
      if (!p) {
        p = { id: randomUUID(), name, nameBn: nameBn || null, categoryId: categoryId!, unitId: theUnit!.id, priceMethod, brand: brand || null, supplierItemCode: supplierItemCode || null, shortCode: shortCode || null, status: productStatus ?? 'on_sale', fresh: true, variants: [] };
        loaded.set(p.id, p);
        index(p);
        newProducts.push(p);
        result.newProducts++;
      } else {
        const product = p;
        const set = <K extends keyof P>(key: K, value: P[K] | undefined) => {
          if (value === undefined || value === '' || product[key] === value) return;
          if (key === 'name') named.get(lower(product.name))?.delete(product);
          product[key] = value;
          if (key === 'name') index(product);
          changed = true;
          if (!product.fresh) changedProducts.add(product);
        };
        set('name', name); set('nameBn', nameBn); set('categoryId', categoryId); set('unitId', unit?.id); set('priceMethod', soldBy);
        set('brand', brand); set('supplierItemCode', supplierItemCode); set('status', productStatus);
        if (shortCode && shortCode !== p.shortCode) {
          if (p.shortCode) shortCodes.delete(p.shortCode.toUpperCase());
          set('shortCode', shortCode);
        }
      }
      if (p.shortCode) shortCodes.set(p.shortCode.toUpperCase(), p.id);
      const made = !v;
      if (!v) {
        v = { id: randomUUID(), name: variantName, price: price!, cost: cost ?? null, status: (variantName ? status : undefined) ?? 'on_sale', isDefault: p.variants.length === 0, fresh: true };
        p.variants.push(v);
        ownerOf.set(v.id, p);
        variantBy.set(v.id, v);
        newVariants.push({ v, productId: p.id });
      } else {
        const variant = v;
        const set = <K extends keyof V>(key: K, value: V[K] | undefined) => {
          if (value === undefined || value === '' || variant[key] === value) return;
          variant[key] = value;
          changed = true;
          if (!variant.fresh) changedVariants.add(variant);
        };
        set('name', variantName); set('price', price); set('cost', cost); set('status', variantName ? status : undefined);
      }
      v.row = r.row;
      for (const code of own) {
        if (codes.has(code)) continue; // it is this variant's already
        const b: B = { id: randomUUID(), code, variantId: v.id, quantity: 1000, packPrice: null, fresh: true };
        codes.set(code, b); newBarcodes.push(b); changed = true;
      }
      if (packCode) {
        const b = codes.get(packCode);
        if (!b) {
          const fresh: B = { id: randomUUID(), code: packCode, variantId: v.id, quantity: packQuantity!, packPrice: packPrice ?? null, fresh: true };
          codes.set(packCode, fresh); newBarcodes.push(fresh); changed = true;
        } else if (b.quantity !== packQuantity || (packPrice !== undefined && b.packPrice !== packPrice)) {
          b.quantity = packQuantity!;
          if (packPrice !== undefined) b.packPrice = packPrice;
          changed = true;
          if (!b.fresh) changedBarcodes.add(b);
        }
      }
      if (stock && !asItIs) {
        openings.push({ variantId: v.id, quantity: stock, unitCost: stockCost!, batchNo: batchNo || null, expiry: expiry || null });
        movedBy.set(v.id, { n: 1, opening: true, quantity: stock, unitCost: stockCost! });
        result.stockLines++;
        result.stockValue += costOf(stock, stockCost!);
        changed = true;
      }
      return made ? 'created' : changed ? 'updated' : 'unchanged';
    };

    // Everything the slice decided, written in the order the tables depend on each other.
    const flush = async () => {
      if (newCategories.length) await tx.insert(categories).values(newCategories);
      // Written out field by field: what is kept beside a row in memory (fresh, row, variants) is not a column.
      const productRow = (p: P) => ({ name: p.name, nameBn: p.nameBn, categoryId: p.categoryId, unitId: p.unitId, priceMethod: p.priceMethod, brand: p.brand, supplierItemCode: p.supplierItemCode, shortCode: p.shortCode, status: p.status, rev });
      const variantRow = (v: V) => ({ name: v.name, price: v.price, cost: v.cost, status: v.status, rev });
      if (newProducts.length) await tx.insert(products).values(newProducts.map((p) => ({ id: p.id, shopId, importId: how.importId ?? null, ...productRow(p) })));
      if (newVariants.length) await tx.insert(variants).values(newVariants.map(({ v, productId }) => ({ id: v.id, shopId, productId, isDefault: v.isDefault, ...variantRow(v) })));
      if (newBarcodes.length) await tx.insert(barcodes).values(newBarcodes.map((b) => ({ id: b.id, shopId, code: b.code, variantId: b.variantId, quantity: b.quantity, packPrice: b.packPrice, rev })));
      const now = new Date();
      for (const p of changedProducts) await tx.update(products).set({ ...productRow(p), version: sql`${products.version} + 1`, updatedAt: now }).where(eq(products.id, p.id));
      for (const v of changedVariants) await tx.update(variants).set({ ...variantRow(v), version: sql`${variants.version} + 1`, updatedAt: now }).where(eq(variants.id, v.id));
      for (const b of changedBarcodes) await tx.update(barcodes).set({ quantity: b.quantity, packPrice: b.packPrice, rev }).where(eq(barcodes.id, b.id));
      // Opening stock last: its variants exist now. Through StockService.move, like every change of
      // stock (the level, the ledger and the batch together). A check posts nothing: it has counted.
      if (openings.length && !checkOnly) {
        if (docLines === null) {
          await tx.insert(stockDocuments).values({ id: docId, shopId, type: 'opening', status: 'submitted', reason: 'Opening stock', createdBy: how.by ?? null, requestHash: 'import', submittedAt: how.at }).onConflictDoNothing();
          const [doc] = await tx.select().from(stockDocuments).where(eq(stockDocuments.id, docId)).for('update');
          if (!doc || doc.shopId !== shopId || doc.type !== 'opening' || doc.status !== 'submitted') throw new AppError('NOT_FOUND');
          docLines = doc.lines;
        }
        const moves: Move[] = openings.map((o) => ({ variantId: o.variantId, quantity: o.quantity, type: 'stock_in', unitCost: o.unitCost, batch: { batchNo: o.batchNo, expiry: o.expiry }, note: 'Opening stock' }));
        await this.stock.move(tx, shopId, docId, how.at, moves);
        const base = docLines;
        await tx.insert(stockDocumentLines).values(openings.map((o, i) => ({ documentId: docId, lineNo: base + i + 1, variantId: o.variantId, quantity: o.quantity, unitCost: o.unitCost, batchNo: o.batchNo, expiry: o.expiry })));
        docLines += openings.length;
        const value = openings.reduce((a, o) => a + costOf(o.quantity, o.unitCost), 0);
        await tx.update(stockDocuments).set({ lines: docLines, value: sql`${stockDocuments.value} + ${value}` }).where(eq(stockDocuments.id, docId));
        movedOut.push(...openings.map((o) => o.variantId));
      }
      openings = [];
      for (const p of newProducts) p.fresh = false;
      for (const { v } of newVariants) v.fresh = false;
      for (const b of newBarcodes) b.fresh = false;
      newCategories = []; newProducts = []; newVariants = []; newBarcodes = [];
      changedProducts.clear(); changedVariants.clear(); changedBarcodes.clear();
    };

    for (let from = 0; from < rows.length; from += SLICE) {
      const slice = rows.slice(from, from + SLICE);
      await load(slice);
      for (const r of slice) {
        const did = take(r);
        if (Array.isArray(did)) { result.failed++; result.faults.push({ row: r.row, name: text(r.name).slice(0, 120), faults: did }); }
        else result[did]++;
      }
      await flush();
    }
    return result;
  }
}

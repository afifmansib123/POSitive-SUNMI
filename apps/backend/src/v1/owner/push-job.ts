import { randomUUID } from 'node:crypto';
import type { categories } from '../catalogue/category/schemas/category.schema.js';
import type { barcodes, products, variants } from '../catalogue/product/schemas/product.schema.js';
import type { units } from '../catalogue/unit/schemas/unit.schema.js';
import type { vatItems } from '../pricing/vat-item/schemas/vat-item.schema.js';
import type { PushFault } from './schemas/catalogue-push.schema.js';

// What a push DECIDES, with no database in it: given what the list holds and what the shop
// holds, which rows are made and which are changed. The service reads the two shops, hands them
// here, and writes what comes out; a check asks the same questions and writes nothing.
//
// How a thing in the shop is known to be a thing of the list:
//   1. by its tie: `sourceId`, written the first time a push met it. Never by its name.
//   2. a product that is not tied yet, by a barcode: the same code on the same shelf is the same
//      thing. It is tied from then on ("linked"). Barcodes that lead to two different products
//      of the shop tie nothing: that is for a person to put right.
//   3. a unit, a category, a VAT item, which every shop starts with under the same names and
//      keys: by name or key, once, and tied from then on.
// What is not found is made.
//
// What the list decides in a shop, every time: what a product is called, its category and unit,
// how it is sold, on sale or off, its variants, and the barcodes the list has. With `prices`:
// the price of every variant and pack too; without, a price is only given to what is new.
// What stays the shop's own: its costs, its stock, a barcode it added, a product it made itself.
export type Unit = typeof units.$inferSelect;
export type VatItem = typeof vatItems.$inferSelect;
export type Category = typeof categories.$inferSelect;
export type Product = typeof products.$inferSelect;
export type Variant = typeof variants.$inferSelect;
export type Barcode = typeof barcodes.$inferSelect;
export interface Shelf { units: Unit[]; vatItems: VatItem[]; categories: Category[]; products: Product[]; variants: Variant[]; barcodes: Barcode[] }

export type Table = 'units' | 'vatItems' | 'categories' | 'products' | 'variants' | 'barcodes';
export interface Ops { insert: Record<Table, Record<string, unknown>[]>; update: { table: Table; id: string; set: Record<string, unknown> }[] }
const noOps = (): Ops => ({ insert: { units: [], vatItems: [], categories: [], products: [], variants: [], barcodes: [] }, update: [] });
const lower = (s: string) => s.toLowerCase();
const group = <T, K>(rows: T[], key: (row: T) => K) => { const m = new Map<K, T[]>(); for (const r of rows) m.set(key(r), [...(m.get(key(r)) ?? []), r]); return m; };

export class PushJob {
  totals = { handled: 0, created: 0, linked: 0, updated: 0, unchanged: 0, retired: 0, failed: 0, categories: 0, faultCount: 0 };
  faults: PushFault[] = [];
  private ops = noOps();

  // the list
  private readonly variantsOf: Map<string, Variant[]>;
  private readonly codesOf: Map<string, Barcode[]>;
  // the shop, kept up to date as the job decides
  private readonly unitTo = new Map<string, string>(); // a unit of the list -> the shop's
  private readonly vatTo = new Map<string, string>();
  private readonly categoryTo = new Map<string, string>();
  private readonly productOf = new Map<string, Product>(); // by the list's product id
  private readonly productById: Map<string, Product>;
  private readonly variantById: Map<string, Variant>;
  private readonly shopVariants: Map<string, Variant[]>; // by the shop's product id
  private readonly barcodeByCode: Map<string, Barcode>;
  private readonly shortCodes = new Map<string, string>(); // UPPER -> the shop's product id

  constructor(private readonly from: Shelf, private readonly to: Shelf, private readonly shopId: string, private readonly prices: boolean) {
    this.variantsOf = group(from.variants, (v) => v.productId);
    this.codesOf = group(from.barcodes, (b) => b.variantId);
    this.productById = new Map(to.products.map((p) => [p.id, p]));
    this.variantById = new Map(to.variants.map((v) => [v.id, v]));
    this.shopVariants = group(to.variants, (v) => v.productId);
    this.barcodeByCode = new Map(to.barcodes.map((b) => [b.code, b]));
    for (const p of to.products) { if (p.sourceId) this.productOf.set(p.sourceId, p); if (p.shortCode) this.shortCodes.set(p.shortCode.toUpperCase(), p.id); }
  }

  // What was decided since the last call, for the service to write.
  take(): Ops { const ops = this.ops; this.ops = noOps(); return ops; }
  get products() { return this.from.products; }

  private fault(f: PushFault) { this.totals.faultCount++; if (this.faults.length < 200) this.faults.push(f); }
  private make<T extends { id: string }>(table: Table, row: T): T { this.ops.insert[table].push(row); return row; }
  // Bring a row of the shop to what the list says: only the fields that differ are written.
  private bring<T extends { id: string }>(table: Table, row: T, want: Partial<T>): boolean {
    const set: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(want)) if ((row as Record<string, unknown>)[k] !== v) set[k] = v;
    if (!Object.keys(set).length) return false;
    Object.assign(row, set);
    this.ops.update.push({ table, id: row.id, set });
    return true;
  }

  // ---------- what products hang on: units, VAT items, categories ----------
  frame() {
    const n = () => { this.totals.categories++; };
    // Units. Every shop is made with the same ones, so an untied unit of the same name is it.
    const unitBySource = new Map(this.to.units.filter((u) => u.sourceId).map((u) => [u.sourceId!, u]));
    const unitByName = new Map(this.to.units.map((u) => [lower(u.name), u]));
    for (const u of this.from.units) {
      const named = unitByName.get(lower(u.name));
      let t = unitBySource.get(u.id) ?? (named && !named.sourceId ? named : undefined);
      if (!t) {
        if (named) { this.fault({ name: u.name, problem: 'name_taken', detail: 'unit' }); this.unitTo.set(u.id, named.id); continue; }
        t = this.make('units', { ...u, id: randomUUID(), shopId: this.shopId, sourceId: u.id, version: 1 });
        unitByName.set(lower(u.name), t); n();
      } else {
        const free = !named || named.id === t.id;
        if (!free) this.fault({ name: u.name, problem: 'name_taken', detail: 'unit' });
        if (this.bring('units', t, { sourceId: u.id, ...(free ? { name: u.name } : {}), nameBn: u.nameBn, symbol: u.symbol, allowsDecimal: u.allowsDecimal, gramsPerUnit: u.gramsPerUnit })) n();
        unitByName.set(lower(t.name), t);
      }
      this.unitTo.set(u.id, t.id);
    }
    // VAT items: by key. One the shop has is never changed from here: a tax rate is the shop's
    // own business with the tax office. One it lacks (a rate the owner added) is made.
    const vatByKey = new Map(this.to.vatItems.map((v) => [v.key, v]));
    const vatNames = new Set(this.to.vatItems.filter((v) => !v.deletedAt).map((v) => lower(v.name)));
    for (const v of this.from.vatItems) {
      if (v.deletedAt) continue;
      let t = vatByKey.get(v.key);
      if (!t) {
        const name = vatNames.has(lower(v.name)) ? `${v.name} ${v.key.slice(-4)}`.slice(0, 60) : v.name;
        t = this.make('vatItems', { ...v, id: randomUUID(), shopId: this.shopId, name, version: 1 });
        vatByKey.set(v.key, t); vatNames.add(lower(name)); n();
      }
      this.vatTo.set(v.id, t.id);
    }
    // Categories: tied, or the untied one of the same name (a shop cannot have two of a name).
    const catBySource = new Map(this.to.categories.filter((c) => c.sourceId).map((c) => [c.sourceId!, c]));
    const catByName = new Map(this.to.categories.map((c) => [lower(c.name), c]));
    for (const c of this.from.categories) {
      const vatItemId = c.vatItemId ? this.vatTo.get(c.vatItemId) ?? null : null;
      const named = catByName.get(lower(c.name));
      let t = catBySource.get(c.id) ?? (named && !named.sourceId ? named : undefined);
      if (!t) {
        if (named) { this.fault({ name: c.name, problem: 'name_taken', detail: 'category' }); this.categoryTo.set(c.id, named.id); continue; }
        t = this.make('categories', { ...c, id: randomUUID(), shopId: this.shopId, vatItemId, sourceId: c.id, version: 1 });
        catByName.set(lower(c.name), t); n();
      } else {
        const free = !named || named.id === t.id;
        if (!free) this.fault({ name: c.name, problem: 'name_taken', detail: 'category' });
        if (this.bring('categories', t, { sourceId: c.id, ...(free ? { name: c.name } : {}), nameBn: c.nameBn, vatItemId, sortOrder: c.sortOrder })) n();
        catByName.set(lower(t.name), t);
      }
      this.categoryTo.set(c.id, t.id);
    }
  }

  // ---------- one product of the list ----------
  product(p: Product) {
    this.totals.handled++;
    const listed = this.variantsOf.get(p.id) ?? [];
    let t = this.productOf.get(p.id);
    let how: 'created' | 'linked' | 'tied' = 'tied';
    if (!t) {
      // Not tied yet. Does the shop have it already? The same barcode is the same thing.
      const owners = new Set<string>();
      for (const v of listed) for (const b of this.codesOf.get(v.id) ?? []) {
        const there = this.barcodeByCode.get(b.code);
        const owner = there ? this.productById.get(this.variantById.get(there.variantId)!.productId)! : undefined;
        if (owner && !owner.sourceId) owners.add(owner.id);
      }
      if (owners.size > 1) {
        this.totals.failed++;
        return this.fault({ name: p.name, problem: 'two_products', detail: [...owners].map((id) => this.productById.get(id)!.name).sort((a, b) => a.localeCompare(b)).join(' / ').slice(0, 200) });
      }
      if (owners.size === 1) { t = this.productById.get([...owners][0]!)!; how = 'linked'; }
    }
    const categoryId = this.categoryTo.get(p.categoryId);
    const unitId = this.unitTo.get(p.unitId);
    if (!categoryId || !unitId) throw new Error(`the list's product "${p.name}" has a category or unit that is deleted`);

    // A short code is one product's in a shop. Taken by another: the product goes without it.
    const holder = p.shortCode ? this.shortCodes.get(p.shortCode.toUpperCase()) : undefined;
    const says = { name: p.name, nameBn: p.nameBn, categoryId, unitId, priceMethod: p.priceMethod, brand: p.brand, supplierItemCode: p.supplierItemCode, imageUrl: p.imageUrl, status: p.status };
    let changed = false;
    if (!t) {
      how = 'created';
      if (holder) this.fault({ name: p.name, problem: 'short_code_taken', detail: p.shortCode! });
      t = this.make('products', { ...p, ...says, id: randomUUID(), shopId: this.shopId, shortCode: holder ? null : p.shortCode, sourceId: p.id, importId: null, version: 1 });
      this.productById.set(t.id, t);
      if (t.shortCode) this.shortCodes.set(t.shortCode.toUpperCase(), t.id);
    } else {
      let shortCode = t.shortCode;
      if ((p.shortCode ?? null) !== (t.shortCode ?? null)) {
        if (holder && holder !== t.id) this.fault({ name: p.name, problem: 'short_code_taken', detail: p.shortCode! });
        else {
          if (t.shortCode) this.shortCodes.delete(t.shortCode.toUpperCase());
          shortCode = p.shortCode;
          if (shortCode) this.shortCodes.set(shortCode.toUpperCase(), t.id);
        }
      }
      changed = this.bring('products', t, { ...says, shortCode, sourceId: p.id });
    }
    this.productOf.set(p.id, t);

    // ----- its variants -----
    const mine = this.shopVariants.get(t.id) ?? [];
    const paired = new Set<string>();
    const pair = (s: Variant): Variant | undefined => {
      const tied = mine.find((v) => v.sourceId === s.id);
      if (tied) return tied;
      const open = mine.filter((v) => !v.sourceId && !paired.has(v.id));
      const codes = new Set((this.codesOf.get(s.id) ?? []).map((b) => b.code));
      return open.find((v) => this.hasCode(v.id, codes))
        ?? (listed.length === 1 && open.length === 1 ? open[0] : undefined)
        ?? open.find((v) => lower(v.name) === lower(s.name));
    };
    const pairs: [Variant, Variant][] = [];
    const defaultComes = listed.some((s) => s.isDefault);
    for (const s of listed) {
      let v = how === 'created' ? undefined : pair(s);
      if (v) {
        paired.add(v.id);
        if (this.bring('variants', v, { sourceId: s.id, name: s.name, status: s.status, isDefault: s.isDefault, ...(this.prices ? { price: s.price } : {}) })) changed = true;
      } else {
        v = this.make('variants', { ...s, id: randomUUID(), shopId: this.shopId, productId: t.id, cost: null, sourceId: s.id, version: 1 });
        mine.push(v); this.variantById.set(v.id, v); paired.add(v.id);
        changed = true;
      }
      pairs.push([s, v]);
    }
    this.shopVariants.set(t.id, mine);
    for (const v of mine) {
      if (paired.has(v.id)) continue;
      // A variant of the shop the list does not have. Tied once: it is gone from the list, so
      // it goes off sale. In either case it cannot stay the default beside the list's.
      if (this.bring('variants', v, { ...(v.sourceId ? { status: 'off_sale' } : {}), ...(defaultComes ? { isDefault: false } : {}) })) changed = true;
    }

    // ----- their barcodes -----
    for (const [s, v] of pairs) for (const b of this.codesOf.get(s.id) ?? []) {
      const there = this.barcodeByCode.get(b.code);
      if (!there) {
        const made = this.make('barcodes', { ...b, id: randomUUID(), shopId: this.shopId, variantId: v.id });
        this.barcodeByCode.set(b.code, made);
        changed = true;
      } else if (there.variantId !== v.id) {
        this.fault({ name: p.name, problem: 'barcode_elsewhere', detail: `${b.code}: ${this.productById.get(this.variantById.get(there.variantId)!.productId)!.name}`.slice(0, 200) });
      } else if (this.bring('barcodes', there, { quantity: b.quantity, ...(this.prices ? { packPrice: b.packPrice } : {}) })) changed = true;
    }

    if (how === 'created') this.totals.created++;
    else if (how === 'linked') this.totals.linked++;
    else if (changed) this.totals.updated++;
    else this.totals.unchanged++;
  }
  private hasCode(variantId: string, codes: Set<string>) {
    for (const code of codes) if (this.barcodeByCode.get(code)?.variantId === variantId) return true;
    return false;
  }

  // ---------- what the list no longer has ----------
  // A tied product whose product is gone from the list is taken off sale. It is not deleted: the
  // shop may hold stock of it and has sold it.
  retire() {
    const listed = new Set(this.from.products.map((p) => p.id));
    for (const t of this.productById.values()) {
      if (t.sourceId && !listed.has(t.sourceId) && t.status === 'on_sale') { this.bring('products', t, { status: 'off_sale' }); this.totals.retired++; }
    }
  }
}

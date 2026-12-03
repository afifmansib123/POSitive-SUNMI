# Chapter 38: The shared product list

The owner has two shops and wants to keep one list of products for both, and to change a price once. This chapter builds that: the list is kept in the owner's first shop, with the pages that shop already has, and a **push** writes it into another shop as a task that can be followed from start to end and read afterwards: what it made, what it tied to something the shop already had, what it changed, what it left alone, and what it could not do and why.

Tag `ch38`. One table and three columns (migration `0014_shared_catalogue`), five routes, one page. Nothing in `apps/pos` changes: a pushed price reaches a shop's terminals through that shop's own feed, exactly as a price typed in its back office does.

**How to read this chapter.** No device; Docker and Google Chrome.

```bash
git diff --stat ch37 ch38
git show ch38:apps/backend/src/v1/owner/push-job.ts
```

Paths in steps 38.1 to 38.4 are inside `apps/backend/`, in 38.5 and 38.6 inside `apps/web/`, unless they start with another top folder.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| One product list for both shops (HQ-004 to HQ-007) | 38.1, 38.2 |
| ... with central price changes (HQ-004 to HQ-007) | 38.2, 38.4, 38.6 |
| Catalogue and prices pushed to each shop (HQ-010, HQ-012) | 38.3 |
| ... as a tracked task (HQ-010, HQ-012) | 38.1, 38.3, 38.5 |
| AC-13, the catalogue's part: a price changed in the back office reaches the terminals | 38.4 (the feed of the shop pushed into) |

The requirements give these six numbers two lines. What the lines leave open was decided here, written down in `HANDOFF.md` under "Decisions already made", and three of the decisions are questions for the customer at the end.

**The four decisions**

1. **The list lives in the owner's first shop.** Not in a third place. Every catalogue table has a `shop_id` that is never empty, and the product pages, the import, the batch price change and the labels all work on one shop. A list "of the group" would need all of them a second time. So the first shop (the shop whose id is the group's id, chapter 37) keeps the list, and "a central price change" is a price changed there and pushed.
2. **A product of one shop is known in the other by a tie, never by its name.** The tie is `source_id`: the id of the same product in the list, written by the first push that meets it. A product the shop already had is tied the first time by a barcode (the same code on the shelf is the same thing). Units, categories and VAT items, which every shop starts with under the same names and keys, are tied by name or key once.
3. **A push carries what a product is and, when asked, what it costs the customer.** Name, Bangla name, category, unit, sold by piece or weight, brand, short code, picture, on or off sale, variants, the list's barcodes and packs; and prices when "Also push prices" is ticked. Never stock, never a shop's cost, never a promotion, a supplier or a setting.
4. **A shop keeps what is its own.** Its costs and stock; a barcode it added; a product it made itself; and its own prices as long as the owner pushes without prices. What the list says about a tied product is put back by the next push: the list rules.

Not in this chapter, and why:

- **Screens to edit "the list" apart from a shop.** Decision 1: the first shop's pages are those screens.
- **A product deleted in the shop because the list dropped it.** It is taken off sale. The shop may hold stock of it and has sold it; deleting is a person's decision there.
- **Promotions pushed to both shops.** A promotion has days and a shop's own judgement in it; nothing in the six requirement numbers names it. Asked of the customer.
- **A push by itself, on a clock or at every change of the list.** The owner presses the button. A half-finished evening of price changes must not leak into the other shop.
- **Between the shops** (transfers, returns at the other shop, the amounts to settle): the next chapter.
- **Shelf labels for the changed items** (the rest of AC-13): labels exist per shop since chapter 34; printing them for "what the last push changed" needs the label page to take a list of products, and belongs with the hand tests on real paper.

| Step | What it does | The file to understand |
| --- | --- | --- |
| 38.1 | The task and the ties | `src/v1/owner/schemas/catalogue-push.schema.ts` |
| 38.2 | What a push decides, with no database in it | `src/v1/owner/push-job.ts` |
| 38.3 | Reading two shops, writing one, keeping the task | `src/v1/owner/catalogue-push.service.ts` |
| 38.4 | Every outcome, as a test | `test/shared-catalogue.e2e-spec.ts` |
| 38.5 | The page | `src/app/owner/catalogue/SharedList.tsx` |
| 38.6 | Checked in a browser, and at the pilot's size | `e2e/14-shared-list.spec.ts` |

---

## 38.1 The task and the ties

**Why.** "Pushed to each shop as a tracked task": so a push is a row before it is anything else. The row is written when the push starts, counted up while it works, and stays as the record of what happened. And the ties need somewhere to live: `products.source_id` has been waiting since chapter 3; variants, categories and units get the same column.

**Commands.**

```bash
cd apps/backend
npx drizzle-kit generate --name shared_catalogue     # writes drizzle/0014_shared_catalogue.sql
pnpm db:migrate
```

**The file to understand:** `src/v1/owner/schemas/catalogue-push.schema.ts`.

```ts
import { bigint, boolean, index, integer, jsonb, pgTable, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import { accounts } from '../../identity/auth/schemas/account.schema.js';
import { shops } from '../../organization/shop/schemas/shop.schema.js';

// One push of the owner's product list into one shop (HQ-010, HQ-012: "pushed to each shop as a
// tracked task"). This row IS the task: it is written when the push starts, counted up while it
// works, and says at the end what it made, linked, changed, left alone and could not do.
// Its id comes from the page that started it, so starting the same push twice starts it once.
export interface PushFault { name: string; problem: 'barcode_elsewhere' | 'short_code_taken' | 'two_products' | 'name_taken'; detail?: string }
export const cataloguePushes = pgTable(
  'catalogue_pushes',
  {
    id: uuid().primaryKey(),
    groupId: uuid().notNull(),
    sourceShopId: uuid().notNull().references(() => shops.id), // the shop that keeps the list
    targetShopId: uuid().notNull().references(() => shops.id), // the shop it is written into
    prices: boolean().notNull(), // were prices pushed too, or only what the products are
    status: varchar({ length: 8 }).notNull().default('running'), // running | done | failed
    sourceRev: bigint({ mode: 'number' }).notNull(), // the list's revision when it was read
    products: integer().notNull().default(0), // how many the list holds
    handled: integer().notNull().default(0), // how many of them this push has got to
    created: integer().notNull().default(0), // made new in the shop
    linked: integer().notNull().default(0), // the shop had it already (same barcode): now tied to the list
    updated: integer().notNull().default(0), // tied before, and brought to what the list says
    unchanged: integer().notNull().default(0),
    retired: integer().notNull().default(0), // gone from the list: taken off sale in the shop
    failed: integer().notNull().default(0), // not written at all
    categories: integer().notNull().default(0), // categories, units and VAT items made or changed
    faultCount: integer().notNull().default(0),
    faults: jsonb().$type<PushFault[]>().notNull().default([]), // the first 200
    error: varchar({ length: 300 }), // why it failed, when it did
    createdBy: uuid().references(() => accounts.id),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index('catalogue_pushes_target').on(t.targetShopId, t.createdAt), index('catalogue_pushes_group').on(t.groupId, t.createdAt)],
);
export type CataloguePush = typeof cataloguePushes.$inferSelect;
```

**What to notice.**

- **The id comes from the page.** Starting the same push twice (a second click, a request sent again) starts it once: the route is a `PUT` under that id, as a sale is.
- **Six counts, and they are about products of the list**: made, linked, changed, unchanged, taken off sale, not written. They add up to what the push handled, so the owner can see that nothing went missing.
- **`faults` holds the first 200 and `fault_count` all of them.** A list of 20,000 that clashes everywhere must not make a row of megabytes.
- **`source_rev`**: the list's catalogue revision when it was read. With the shop's audit line it says exactly which state of the list a shop was given.

**Around it.**

| File | What changed |
| --- | --- |
| `src/v1/catalogue/product/schemas/product.schema.ts` | `variants.source_id`; an index on `products (shop_id, source_id)` where it is set |
| `src/v1/catalogue/category/schemas/category.schema.ts`, `unit/schemas/unit.schema.ts` | `source_id` |
| `packages/error-codes` | `PUSH_RUNNING` (150011), `PUSH_NOT_THIS_SHOP` (150012), English and Bangla |
| `src/db/schema.ts` | exports the new table |

## 38.2 What a push decides, with no database in it

**Why.** Deciding and writing are two different jobs, and only one of them is hard. Given everything the list holds and everything the shop holds, which rows are made and which are changed? That question has no database in it. Kept apart, it can be asked twice: by a push, which writes the answer, and by a check, which only counts it. They cannot disagree, because they are the same code.

**The file to understand:** `src/v1/owner/push-job.ts`, all of it.

```ts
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
```

**What to notice.**

- **`bring` writes only what differs.** A product the list and the shop agree on produces no update at all. That is what makes a second push cost nothing and wake no terminal (step 38.3).
- **The job keeps the shop's side up to date in memory as it decides.** A barcode made for product 17 is known when product 18 asks whether the code is free; a short code given away is taken.
- **Tying by barcode is done once and is careful.** Only a product that is not tied yet is looked for by its barcodes, and only among products of the shop that are not tied either. Barcodes that point at two of the shop's products tie nothing and make nothing: a wrong tie would put one product's name and price on another, in a shop, silently.
- **A VAT item the shop has is never touched.** It is found by its key and used. A rate is the shop's own business with the tax office; a push is not the place where it changes. One the shop lacks is made.
- **The default variant follows the list**, and a variant of the shop that the list does not have steps down beside it: the database allows one default per product.
- **`prices` is one flag in three places**: a variant's price, a pack's price, and nothing else. What is new gets the list's price either way, because a variant cannot exist without one.
- **A product of the list whose category was deleted throws.** It cannot be written anywhere; the task fails with that sentence rather than guessing a category.

## 38.3 Reading two shops, writing one, keeping the task

**Why.** What is left for the service: who may push where, reading the two shelves, writing the job's decisions into the shop through that shop's own `CatalogueWriter`, and keeping the task's row true while the work goes on after the request was answered.

**The file to understand:** `src/v1/owner/catalogue-push.service.ts`, all of it.

```ts
import { Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { AppError } from '../../common/app-error.js';
import { type Db, InjectDb } from '../../db/db.module.js';
import { CatalogueWriter, type Tx } from '../catalogue/catalogue-writer.js';
import { categories } from '../catalogue/category/schemas/category.schema.js';
import { barcodes, products, variants } from '../catalogue/product/schemas/product.schema.js';
import { units } from '../catalogue/unit/schemas/unit.schema.js';
import { shops } from '../organization/shop/schemas/shop.schema.js';
import { AuditService } from '../platform/audit/audit.service.js';
import { vatItems } from '../pricing/vat-item/schemas/vat-item.schema.js';
import { OwnerService } from './owner.service.js';
import { type Ops, PushJob, type Shelf, type Table } from './push-job.js';
import { type CataloguePush, cataloguePushes } from './schemas/catalogue-push.schema.js';

// The shared catalogue (HQ-004 to HQ-007, HQ-010, HQ-012): one product list for the owner's
// shops, pushed into each shop as a task that can be followed.
//
// Where the list lives: in the owner's FIRST shop (the shop whose id is the group's id). There
// is no third copy of the catalogue and no second set of screens: the owner keeps the list with
// the product pages, the import and the price tools that shop already has. "A central price
// change" is a price changed there, and pushed.
//
// What a push is: the list read once, the other shop read once, and the difference written
// into that shop through ITS OWN CatalogueWriter, a few hundred products at a time. So the shop
// keeps its own revision and its own feed, and its terminals learn of a pushed price exactly as
// they learn of one typed in its back office. What is decided is in push-job.ts; this file reads,
// writes and keeps the task's row.
const SLICE = 300; // products of the list per transaction in the shop
const STALE_MS = 60_000; // a task nobody is working on and nobody touched for this long is dead

const TABLES = { units, vatItems, categories, products, variants, barcodes } as const;
// The order rows are made in: what is pointed at before what points.
const MAKE: Table[] = ['units', 'vatItems', 'categories', 'products', 'variants', 'barcodes'];
const VERSIONED: Table[] = ['units', 'vatItems', 'categories', 'products', 'variants'];

@Injectable()
export class CataloguePushService {
  private readonly log = new Logger('CataloguePush');
  private readonly working = new Set<string>(); // ids of the tasks this process is working on

  constructor(
    @InjectDb() private readonly db: Db,
    private readonly owner: OwnerService,
    private readonly writer: CatalogueWriter,
    private readonly audit: AuditService,
  ) {}

  // The shop that keeps the list and the shop it is to be written into. Both must be owned by
  // the account; a shop of somebody else is not found.
  private async pair(accountId: string, targetShopId: string) {
    const mine = await this.owner.shops(accountId);
    if (!mine.length) throw new AppError('NO_SHOP_ACCESS');
    const target = mine.find((s) => s.id === targetShopId);
    if (!target) throw new AppError('NOT_FOUND');
    const source = mine.find((s) => s.id === target.groupId);
    if (!source) throw new AppError('NOT_FOUND');
    if (source.id === target.id) throw new AppError('PUSH_NOT_THIS_SHOP');
    return { source, target };
  }

  // Everything of a shop's catalogue that a push looks at. VAT items with the deleted ones: a
  // key is taken for good, deleted or not.
  private async shelf(shopId: string): Promise<Shelf> {
    const live = <T extends { shopId: any; deletedAt: any }>(t: T) => and(eq(t.shopId, shopId), isNull(t.deletedAt));
    return {
      units: await this.db.select().from(units).where(live(units)),
      vatItems: await this.db.select().from(vatItems).where(eq(vatItems.shopId, shopId)),
      categories: await this.db.select().from(categories).where(live(categories)).orderBy(categories.sortOrder, categories.id),
      products: await this.db.select().from(products).where(live(products)).orderBy(products.createdAt, products.id),
      variants: await this.db.select().from(variants).where(live(variants)).orderBy(variants.createdAt, variants.id),
      barcodes: await this.db.select().from(barcodes).where(live(barcodes)).orderBy(barcodes.createdAt, barcodes.id),
    };
  }

  // A task that says "running" and that nobody is running: the process that worked on it is
  // gone. It is closed as failed, so the owner can start another; what it wrote stays written
  // and the next push finds it.
  private async settle(row: CataloguePush): Promise<CataloguePush> {
    if (row.status !== 'running' || this.working.has(row.id) || Date.now() - row.updatedAt.getTime() < STALE_MS) return row;
    const [closed] = await this.db.update(cataloguePushes)
      .set({ status: 'failed', error: 'interrupted: the server stopped while it ran', finishedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(cataloguePushes.id, row.id), eq(cataloguePushes.status, 'running'))).returning();
    return closed ?? row;
  }

  // GET /owner/catalogue: where the list is kept, how large it is, and for each other shop how
  // much of it is tied to the list and what the last push did.
  async summary(accountId: string) {
    const mine = await this.owner.shops(accountId);
    if (!mine.length) throw new AppError('NO_SHOP_ACCESS');
    const source = mine.find((s) => s.id === mine[0]!.groupId) ?? mine[0]!;
    const count = async (shopId: string, tied: boolean) =>
      (await this.db.select({ n: sql<number>`count(*)::int` }).from(products).where(and(eq(products.shopId, shopId), isNull(products.deletedAt), tied ? sql`${products.sourceId} is not null` : undefined)))[0]!.n;
    const [{ rev }] = (await this.db.select({ rev: shops.catalogueRev }).from(shops).where(eq(shops.id, source.id))) as [{ rev: number }];
    const others = [];
    for (const s of mine.filter((x) => x.groupId === source.groupId && x.id !== source.id)) {
      const [last] = await this.db.select().from(cataloguePushes).where(eq(cataloguePushes.targetShopId, s.id)).orderBy(desc(cataloguePushes.createdAt)).limit(1);
      others.push({ id: s.id, code: s.code, name: s.name, nameBn: s.nameBn, products: await count(s.id, false), tied: await count(s.id, true), last: last ? await this.settle(last) : null });
    }
    return { source: { id: source.id, code: source.code, name: source.name, nameBn: source.nameBn, products: await count(source.id, false), rev }, shops: others };
  }

  // GET /owner/catalogue/check: what a push would do, with nothing written.
  async check(accountId: string, targetShopId: string, prices: boolean) {
    const { source, target } = await this.pair(accountId, targetShopId);
    const job = new PushJob(await this.shelf(source.id), await this.shelf(target.id), target.id, prices);
    job.frame();
    for (const p of job.products) job.product(p);
    job.retire();
    return { targetShopId: target.id, prices, products: job.products.length, ...job.totals, faults: job.faults };
  }

  // PUT /owner/catalogue/pushes/:id: start a push. The answer is the task as it stands; the
  // work goes on after the answer, and GET says how far it is. Said twice, it is started once.
  async start(accountId: string, id: string, dto: { targetShopId: string; prices: boolean }) {
    const { source, target } = await this.pair(accountId, dto.targetShopId);
    const [known] = await this.db.select().from(cataloguePushes).where(eq(cataloguePushes.id, id));
    if (known) {
      if (known.groupId !== source.groupId) throw new AppError('NOT_FOUND');
      return this.settle(known);
    }
    // One push into a shop at a time: two would each decide from what the shop held before the other.
    for (const busy of await this.db.select().from(cataloguePushes).where(and(eq(cataloguePushes.targetShopId, target.id), eq(cataloguePushes.status, 'running')))) {
      if ((await this.settle(busy)).status === 'running') throw new AppError('PUSH_RUNNING');
    }
    const [{ rev }] = (await this.db.select({ rev: shops.catalogueRev }).from(shops).where(eq(shops.id, source.id))) as [{ rev: number }];
    const [row] = await this.db.insert(cataloguePushes)
      .values({ id, groupId: source.groupId, sourceShopId: source.id, targetShopId: target.id, prices: dto.prices, sourceRev: rev, createdBy: accountId })
      .onConflictDoNothing({ target: cataloguePushes.id }).returning();
    if (!row) return (await this.db.select().from(cataloguePushes).where(eq(cataloguePushes.id, id)))[0]!;
    this.working.add(id);
    void this.work(row, accountId).finally(() => this.working.delete(id));
    return row;
  }

  async get(accountId: string, id: string) {
    const groups = (await this.owner.shops(accountId)).map((s) => s.groupId);
    const [row] = await this.db.select().from(cataloguePushes).where(eq(cataloguePushes.id, id));
    if (!row || !groups.includes(row.groupId)) throw new AppError('NOT_FOUND');
    return this.settle(row);
  }

  // The last pushes of the owner's shops, newest first.
  async list(accountId: string) {
    const groups = [...new Set((await this.owner.shops(accountId)).map((s) => s.groupId))];
    if (!groups.length) throw new AppError('NO_SHOP_ACCESS');
    const rows = await this.db.select().from(cataloguePushes).where(inArray(cataloguePushes.groupId, groups)).orderBy(desc(cataloguePushes.createdAt)).limit(30);
    const settled = [];
    for (const r of rows) settled.push(await this.settle(r));
    return settled;
  }

  // ---------- the work ----------
  private async work(task: CataloguePush, accountId: string) {
    try {
      const job = new PushJob(await this.shelf(task.sourceShopId), await this.shelf(task.targetShopId), task.targetShopId, task.prices);
      await this.db.update(cataloguePushes).set({ products: job.products.length, updatedAt: new Date() }).where(eq(cataloguePushes.id, task.id));
      job.frame();
      await this.write(task, job);
      for (let i = 0; i < job.products.length; i += SLICE) {
        for (const p of job.products.slice(i, i + SLICE)) job.product(p);
        await this.write(task, job);
      }
      job.retire();
      await this.write(task, job);
      const [done] = await this.db.update(cataloguePushes).set({ status: 'done', finishedAt: new Date(), updatedAt: new Date() }).where(eq(cataloguePushes.id, task.id)).returning();
      // One line for the whole push, in the shop it changed: who pushed, and how much.
      await this.audit.record({ accountId, shopId: task.targetShopId }, { action: 'catalogue.push', entity: 'product', entityId: task.id, after: { ...job.totals, prices: task.prices, sourceShopId: task.sourceShopId, sourceRev: task.sourceRev } });
      // Many new rows at once: tell the database to look at its tables again (chapter 24, step 24.8).
      if (done && done.created >= 200) await this.db.execute(sql`analyze products, variants, barcodes`);
    } catch (e) {
      this.log.error(`push ${task.id} failed: ${(e as Error).message}`);
      await this.db.update(cataloguePushes)
        .set({ status: 'failed', error: (e as Error).message.slice(0, 300), finishedAt: new Date(), updatedAt: new Date() })
        .where(eq(cataloguePushes.id, task.id)).catch(() => {});
    }
  }

  // Write what the job decided since the last time, and bring the task's row up to it, in one
  // transaction of the shop's catalogue. Nothing decided: only the row moves, and the shop's
  // revision stays where it is, so a push that changes nothing wakes no terminal.
  private async write(task: CataloguePush, job: PushJob) {
    const ops = job.take();
    const progress = { ...job.totals, faults: job.faults, updatedAt: new Date() };
    const any = ops.update.length || MAKE.some((t) => ops.insert[t].length);
    if (!any) { await this.db.update(cataloguePushes).set(progress).where(eq(cataloguePushes.id, task.id)); return; }
    await this.writer.write(task.targetShopId, async (tx, rev) => {
      await this.apply(tx, rev, ops);
      await tx.update(cataloguePushes).set(progress).where(eq(cataloguePushes.id, task.id));
    });
  }

  private async apply(tx: Tx, rev: number, ops: Ops) {
    const change = async (u: Ops['update'][number]) => {
      const table = TABLES[u.table];
      const set = { ...u.set, rev, ...(VERSIONED.includes(u.table) ? { version: sql`version + 1`, updatedAt: new Date() } : {}) };
      await tx.update(table).set(set as any).where(eq(table.id, u.id));
    };
    // 1. A variant that stops being the default, before anything that becomes one: the
    //    database allows one default per product at every moment.
    const first = ops.update.filter((u) => u.table === 'variants' && u.set.isDefault === false);
    for (const u of first) await change(u);
    // 2. New rows, parents first. Their dates are this shop's, not the list's.
    for (const name of MAKE) {
      const rows = ops.insert[name].map(({ createdAt: _c, updatedAt: _u, ...row }) => ({ ...row, rev, deletedAt: null }));
      for (let i = 0; i < rows.length; i += 500) await tx.insert(TABLES[name]).values(rows.slice(i, i + 500) as any);
    }
    // 3. Everything else that changed.
    for (const u of ops.update) if (!first.includes(u)) await change(u);
  }
}
```

**What to notice.**

- **`start` answers at once and the work goes on.** 20,000 products take seconds, not milliseconds, and a page must be able to show how far it is. `GET` on the task says so.
- **Every slice is one `CatalogueWriter.write` of the shop.** So each slice has its own revision, the task's row moves in the same transaction as the rows it counts, and the shop's terminals are told "the catalogue changed" by the writer, as for any change. This file never publishes anything itself.
- **Nothing to write, no transaction.** Then only the task's row moves and the shop's revision stays: the test in 38.4 reads the revision before and after a push that changes nothing.
- **`apply` has an order.** Variants that stop being the default first; then new rows, parents before children; then every other change. Any other order can meet the index that allows one default per product.
- **New rows get this shop's dates and revision**, not the list's: `createdAt` and `updatedAt` are dropped from the copy.
- **A task nobody is working on is closed, not resumed.** `settle` marks it failed when no process holds it and it has not moved for a minute. What it wrote stays written, and the next push, with a new id, finds all of it as it is. Resuming would need the counts of two runs to mean something together; starting again does not.
- **One push into a shop at a time**: two would each decide from what the shop held before the other wrote.
- **The audit line is the shop's**, one for the whole push.

**Around it.**

| File | What it is |
| --- | --- |
| `src/v1/owner/owner.controller.ts` | The five routes. Like the owner's view they are asked without a shop and decided by who owns the shops, not by a permission |
| `src/v1/v1.module.ts` | `CataloguePushService` |

## 38.4 Every outcome, as a test

**The file to understand:** `test/shared-catalogue.e2e-spec.ts`. Its setup is the whole story in small: a list of three products with a VAT rate the owner added, and a second shop that already sells one of them under another name and price and uses another's short code for something of its own.

```ts
describe('the first push', () => {
  const id = randomUUID();
  it('makes what the shop lacks, ties what it has by its barcode, and says so', async () => {
    const t = await push(two, true, id);
    expect(t).toMatchObject({ status: 'done', prices: true, products: 3, handled: 3, faultCount: 1, error: null });
    expect(counts(t)).toEqual({ created: 2, linked: 1, updated: 0, unchanged: 0, retired: 0, failed: 0 });
    expect(t.faults).toEqual([{ name: 'Tea', problem: 'short_code_taken', detail: 'TEA' }]);
    expect(t.finishedAt).toBeTruthy();
  });

  it('the soap the shop had is the list\'s soap now: its name and price from the list, its cost its own', async () => {
    expect(await line(two, 'Lux bar')).toBeUndefined();
    expect(await line(two, 'Soap')).toMatchObject({ tied: true, short: 'SOAP', price: 4000, cost: 3000, default: true, codes: '8930000000011x1000' });
  });

  it('what was made has the list\'s variants, packs and prices, and no cost', async () => {
    expect(await line(two, 'Rice', '1 kg')).toMatchObject({ tied: true, price: 9000, cost: null, default: true, codes: '8930000000028x1000 8930000000035x24000@200000' });
    expect(await line(two, 'Rice', '5 kg')).toMatchObject({ price: 42000, default: false, codes: '8930000000042x1000' });
    // The short code was taken in this shop: the tea goes without it, and the shop's own product keeps it.
    expect(await line(two, 'Tea')).toMatchObject({ tied: true, short: null, price: 12000 });
    expect(await line(two, 'Shop two only')).toMatchObject({ tied: false, short: 'TEA', price: 700 });
  });

  it('the category is the shop\'s own category of that name, with the VAT rate made in this shop', async () => {
    const cats = (await db.query('select c.name, c.name_bn, c.source_id is not null as tied, v.key, v.rate, v.shop_id from categories c left join vat_items v on v.id = c.vat_item_id where c.shop_id = $1 and c.deleted_at is null', [two.id])).rows;
    expect(cats).toEqual([{ name: 'Grocery', name_bn: 'মুদি', tied: true, key: expect.stringMatching(/^custom_/), rate: 500, shop_id: two.id }]);
    const units = (await db.query('select count(*)::int as n, count(source_id)::int as tied from units where shop_id = $1 and deleted_at is null', [two.id])).rows[0];
    expect(units.tied).toBe(units.n); // every shop starts with the same units: tied, none made twice
    expect(units.n).toBe(list.units.length);
  });

  it('the shop\'s terminals are told through the shop\'s own feed', async () => {
    const f = await feed(two);
    expect(f.products!.filter((p) => !p.deletedAt).map((p) => p.name).sort((a, b) => a.localeCompare(b))).toEqual(['Rice', 'Shop two only', 'Soap', 'Tea']);
    expect(f.variants!.find((v) => v.name === '5 kg').price).toBe(42000);
    expect(f.barcodes!.find((b) => b.code === '8930000000035')).toMatchObject({ quantity: 24000, packPrice: 200000 });
    expect(f.vatItems!.some((v) => v.rate === 500)).toBe(true);
  });

  it('is in the shop\'s audit log, once, and the summary shows it', async () => {
    const log = (await db.query("select after from audit_log where shop_id = $1 and action = 'catalogue.push'", [two.id])).rows;
    expect(log).toHaveLength(1);
    expect(log[0].after).toMatchObject({ created: 2, linked: 1, prices: true, sourceShopId: list.id });
    const s = (await call('get', '/owner/catalogue', owner)).body.data;
    expect(s.shops[0]).toMatchObject({ products: 4, tied: 3, last: { id, status: 'done' } });
  });

  it('started again under the same id: the same task, nothing done twice', async () => {
    const again = await call('put', `/owner/catalogue/pushes/${id}`, owner, { targetShopId: two.id, prices: false });
    expect(again.body.data).toMatchObject({ id, status: 'done', prices: true, created: 2 });
    expect((await call('get', '/owner/catalogue/pushes', owner)).body.data).toHaveLength(1);
  });

  it('pushed again with nothing new: every product found as it is, and the shop\'s revision does not move', async () => {
    const before = await rev(two);
    const t = await push(two);
    expect(counts(t)).toEqual({ created: 0, linked: 0, updated: 0, unchanged: 3, retired: 0, failed: 0 });
    expect(await rev(two)).toBe(before);
  });
});
```

**Check.**

```bash
pnpm test:e2e test/shared-catalogue.e2e-spec.ts
```

```text
 ✓ test/shared-catalogue.e2e-spec.ts (25 tests)
 Test Files  1 passed (1)
      Tests  25 passed (25)
```

Besides the first push: a price, a name and a barcode changed in the list; pushed without prices and with; a barcode, a cost and a product of the shop's own left alone; a barcode held by another product; barcodes on two products; a variant and a product leaving the list; a third shop joining; who may push and where; one push at a time, and a task nobody is working on.

## 38.5 The page

**Why.** One page under the owner's view: where the list is kept, and for each other shop, Check and Push. It holds no rule: every figure is the backend's, and "Check" exists so that the owner sees the figures before anything is written.

**The file to understand:** `src/app/owner/catalogue/SharedList.tsx`.

```tsx
'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { ERRORS, type ErrorKey } from '@positive/error-codes';
import { api, explain } from '@/lib/api';
import type { Word } from '@/lib/words';
import { Button, Notice } from '@/ui/bits';
import { LanguageButton, SignOutButton } from '@/ui/Frame';
import { Tick } from '@/ui/rows';
import { useWords } from '@/ui/Words';
import type { PushCheck, PushCounts, PushFault, PushTask, SharedListData } from './types';

const FAULT: Record<PushFault['problem'], Word> = { barcode_elsewhere: 'scBarcodeElsewhere', short_code_taken: 'scShortCodeTaken', two_products: 'scTwoProducts', name_taken: 'scNameTaken' };

// One product list for the owner's shops. The page says where the list is kept, and for each
// other shop offers two things: "Check", which asks what a push would do and writes nothing,
// and "Push", which starts the task and then follows it until it is over. Every figure is the
// backend's; nothing is compared here.
export function SharedList({ data: d, pushes }: { data: SharedListData; pushes: PushTask[] }) {
  const { t, name, when, lang } = useWords();
  const router = useRouter();
  const [prices, setPrices] = useState<Record<string, boolean>>({});
  const [checked, setChecked] = useState<Record<string, PushCheck>>({});
  const [running, setRunning] = useState<Record<string, PushTask>>({}); // by shop: the task being followed, or just finished
  const [problem, setProblem] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const withPrices = (shopId: string) => prices[shopId] ?? true;
  const said = (shopId: string, text: string | null) => setProblem((p) => { const { [shopId]: _old, ...rest } = p; return text ? { ...rest, [shopId]: text } : rest; });
  const counts = (c: PushCounts) => t('scCounts', { created: c.created, linked: c.linked, updated: c.updated, unchanged: c.unchanged, retired: c.retired, failed: c.failed });

  // Into the shop that keeps the list: the same thing the shop picker does.
  const open = async (shopId: string) => {
    const answer = await fetch('/api/session', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ shopId }) })
      .then((r) => r.json() as Promise<{ ok: boolean; error?: string }>).catch(() => null);
    if (answer?.ok) return window.location.assign('/products');
    said(shopId, answer?.error && answer.error in ERRORS ? ERRORS[answer.error as ErrorKey][lang] : t('unreachable'));
  };

  const check = async (shopId: string) => {
    setBusy(shopId); said(shopId, null);
    try {
      const c = await api<PushCheck>('GET', `/owner/catalogue/check?target=${shopId}&prices=${withPrices(shopId)}`);
      setChecked((all) => ({ ...all, [shopId]: c }));
    } catch (e) { said(shopId, explain(e, lang)); }
    setBusy(null);
  };

  // Follow a task until it is over; then load the page's own figures again.
  const follow = async (shopId: string, id: string) => {
    for (;;) {
      await new Promise((ok) => setTimeout(ok, 600));
      if (!alive.current) return;
      try {
        const now = await api<PushTask>('GET', `/owner/catalogue/pushes/${id}`);
        setRunning((all) => ({ ...all, [shopId]: now }));
        if (now.status !== 'running') { router.refresh(); return; }
      } catch (e) { return said(shopId, explain(e, lang)); }
    }
  };
  const push = async (shopId: string) => {
    setBusy(shopId); said(shopId, null);
    setChecked((all) => { const { [shopId]: _old, ...rest } = all; return rest; });
    try {
      // The id is made here, so a request sent twice starts one push.
      const task = await api<PushTask>('PUT', `/owner/catalogue/pushes/${crypto.randomUUID()}`, { targetShopId: shopId, prices: withPrices(shopId) });
      setRunning((all) => ({ ...all, [shopId]: task }));
      if (task.status === 'running') await follow(shopId, task.id); else router.refresh();
    } catch (e) { said(shopId, explain(e, lang)); }
    setBusy(null);
  };
  // A push that was already running when the page was opened is followed too.
  useEffect(() => {
    for (const s of d.shops) if (s.last?.status === 'running' && !running[s.id]) { setRunning((all) => ({ ...all, [s.id]: s.last! })); void follow(s.id, s.last.id); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const faults = (id: string, list: PushFault[], total: number) => list.length ? (
    <div className="scroll">
      <table data-testid={id}>
        <thead><tr><th>{t('scProduct')}</th><th>{t('scWhy')}</th></tr></thead>
        <tbody>{list.map((f, i) => <tr key={i} data-testid={`${id}-row`}><td>{f.name}</td><td>{t(FAULT[f.problem], { detail: f.detail ?? '' })}</td></tr>)}</tbody>
      </table>
      {total > list.length ? <p className="muted">{t('scMoreFaults', { n: total - list.length })}</p> : null}
    </div>
  ) : null;
  const shopName = (id: string) => { const s = d.shops.find((x) => x.id === id); return s ? `${name(s.name, s.nameBn)} (${s.code})` : ''; };

  return (
    <main className="owner">
      <div className="who">
        <h1>{t('scTitle')}</h1><span className="grow" />
        <Link className="quiet" data-testid="to-owner" href="/owner">{t('oTitle')}</Link><LanguageButton /><SignOutButton />
      </div>

      <section data-testid="list-source">
        <h2>{t('scKeptIn', { shop: name(d.source.name, d.source.nameBn), code: d.source.code })}</h2>
        <p data-testid="list-size">{t('scSize', { n: d.source.products })}</p>
        <p className="muted">{t('scHow')}</p>
        <div className="bar"><Button id="open-list" onClick={() => void open(d.source.id)}>{t('scOpen')}</Button></div>
        {problem[d.source.id] ? <Notice id="list-problem" bad>{problem[d.source.id]}</Notice> : null}
      </section>

      {d.shops.length === 0 ? <Notice id="no-other-shop">{t('scOneShop')}</Notice> : null}
      {d.shops.map((s) => {
        const task = running[s.id] ?? s.last;
        const going = task?.status === 'running';
        const c = checked[s.id];
        return (
          <section key={s.id} data-testid={`shop-${s.code}`}>
            <h2>{name(s.name, s.nameBn)} ({s.code})</h2>
            <p data-testid={`tied-${s.code}`}>{t('scTied', { tied: s.tied, n: s.products })}</p>
            {task ? (
              <p data-testid={`last-${s.code}`} className={task.status === 'failed' ? 'bad' : undefined}>
                {going ? t('scRunning', { handled: task.handled, n: task.products })
                  : task.status === 'failed' ? t('scFailed', { when: when(task.createdAt), why: task.error ?? '' })
                  : `${t(task.prices ? 'scLastWithPrices' : 'scLastNoPrices', { when: when(task.createdAt) })} ${counts(task)}`}
              </p>
            ) : <p className="muted" data-testid={`last-${s.code}`}>{t('scNever')}</p>}
            {task && !going ? faults(`faults-${s.code}`, task.faults, task.faultCount) : null}
            <div className="bar">
              <Tick id={`prices-${s.code}`} label={t('scWithPrices')} checked={withPrices(s.id)} disabled={going || busy === s.id} onChange={(v) => { setPrices((p) => ({ ...p, [s.id]: v })); setChecked((all) => { const { [s.id]: _old, ...rest } = all; return rest; }); }} />
              <Button id={`check-${s.code}`} kind="quiet" disabled={going || busy !== null} onClick={() => void check(s.id)}>{t('scCheck')}</Button>
              <Button id={`push-${s.code}`} kind="main" disabled={going || busy !== null} onClick={() => void push(s.id)}>{t('scPush')}</Button>
            </div>
            <p className="muted">{t(withPrices(s.id) ? 'scPricesYes' : 'scPricesNo')}</p>
            {problem[s.id] ? <Notice id={`problem-${s.code}`} bad>{problem[s.id]}</Notice> : null}
            {c ? <Notice id={`checked-${s.code}`}>{t('scWould', { n: c.products })} {counts(c)}</Notice> : null}
            {c ? faults(`check-faults-${s.code}`, c.faults, c.faultCount) : null}
          </section>
        );
      })}

      <section>
        <h2>{t('scHistory')}</h2>
        {pushes.length === 0 ? <p className="muted" data-testid="no-pushes">{t('scNoPushes')}</p> : (
          <div className="scroll">
            <table data-testid="pushes">
              <thead><tr><th>{t('scWhen')}</th><th>{t('scShop')}</th><th>{t('scPrices')}</th><th>{t('scState')}</th><th>{t('scMade')}</th><th>{t('scLinked')}</th><th>{t('scChanged')}</th><th>{t('scSame')}</th><th>{t('scOffSale')}</th><th>{t('scNotDone')}</th></tr></thead>
              <tbody>
                {pushes.map((p) => (
                  <tr key={p.id} data-testid="pushes-row">
                    <td>{when(p.createdAt)}</td><td>{shopName(p.targetShopId)}</td><td>{t(p.prices ? 'yes' : 'no')}</td><td>{t(`scState_${p.status}`)}</td>
                    <td>{p.created}</td><td>{p.linked}</td><td>{p.updated}</td><td>{p.unchanged}</td><td>{p.retired}</td><td>{p.failed + p.faultCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}
```

**What to notice.**

- **The page makes the task's id** (`crypto.randomUUID()`), then follows the task by asking for it every 0.6 seconds until it is over, then loads its own figures again (`router.refresh()`): it never patches its own copy.
- **A push that was already running when the page was opened is followed too.**
- **"Open the list"** does what the shop picker does and lands on the first shop's products: that is where the list is edited.
- **Changing the tick throws the last check away**: its figures were for the other answer.

**Around it.**

| File | What it is |
| --- | --- |
| `src/app/owner/catalogue/page.tsx` | The server side: the summary and the last pushes, asked without a shop; someone who owns no shop goes to the shop picker |
| `src/app/owner/OwnerView.tsx` | A link to the page |
| `src/app/(office)/products/ProductEditor.tsx` | In a shop, a product that is tied says so, and says what a push will put back |
| `src/lib/words.ts` | The words, English and Bangla |

## 38.6 Checked in a browser, and at the pilot's size

`e2e/14-shared-list.spec.ts`, three checks, each figure worked out by hand at the top of the file before the page was opened: the list checked and pushed into a second shop that has a product of the list already and a short code in the way, each result read back from the second shop; a price changed in the list pushed without prices (the shop keeps 40.00) and with (44.00); the tied product's page; the page at 390 pixels, an employee sent away, an owner of one shop.

The third is the pilot's size: the 20,000 products of chapter 11 (26,667 things to sell, 36,667 barcodes) pushed into a shop that has none, through the page.

```bash
pnpm --filter @positive/web test:browser e2e/14-shared-list.spec.ts
```

```text
✓  29 e2e/14-shared-list.spec.ts:41:1 › the list is checked, pushed into the second shop, and followed; a price changed in the list arrives with the next push (3.9s)
✓  30 e2e/14-shared-list.spec.ts:101:1 › the list opens the shop that keeps it; one shop alone has nowhere to push; the page fits a phone and is the owner's only (2.4s)
REHEARSAL push: the list of 26667 rows made in 11.3 s
REHEARSAL push: checked in 0.8 s
REHEARSAL push: 20,000 products into an empty shop in 6.3 s
REHEARSAL push: the same list again in 1.8 s
✓  31 e2e/14-shared-list.spec.ts:134:1 › 20,000 products pushed into an empty shop, and pushed again with nothing to do (21.0s)
79 passed (4.4m)
```

And everything together, three times for the backend:

```text
== lint
apps/web lint: Found 0 warnings and 0 errors.
apps/backend lint: Found 8 warnings and 0 errors.
== documents
      Tests  44 passed (44)
== pricing
      Tests  82 passed (82)
== web unit
      Tests  37 passed (37)
== e2e 1
 Test Files  19 passed (19)
      Tests  376 passed (376)
== e2e 2
 Test Files  19 passed (19)
      Tests  376 passed (376)
== e2e 3
 Test Files  19 passed (19)
      Tests  376 passed (376)
== backend unit
      Tests  19 passed (19)
== browser
  79 passed (4.4m)
```

What was not done: no terminal was on the cable. That a pushed price reaches a terminal is proven at the feed (`GET /catalogue/changes` of the shop pushed into, step 38.4), which is where chapters 11 and 19 take it from. Scanning it on a device in the second shop is hand test 47.

## Routes added

| Route | Who | What it does |
| --- | --- | --- |
| `GET /owner/catalogue` | an owner | Where the list is kept and how large it is; each other shop with how much of it is tied and its last push |
| `GET /owner/catalogue/check?target=&prices=` | an owner | What a push would do; writes nothing |
| `PUT /owner/catalogue/pushes/:id` | an owner | Starts a push under an id the page made; answers with the task; twice is once |
| `GET /owner/catalogue/pushes/:id` | an owner | The task as it stands |
| `GET /owner/catalogue/pushes` | an owner | The last 30 pushes of the owner's shops |

`PUSH_RUNNING` when a push into that shop is running; `PUSH_NOT_THIS_SHOP` for the shop that keeps the list; `NOT_FOUND` for a shop or a task of somebody else; `NO_SHOP_ACCESS` for an account that owns nothing.

## Mistakes found while building

- **A test that failed on its second run.** "Barcodes on two products" expected the fault to name them as `Sugar loose / Sugar packed`, and the second run had them the other way round. Before calling it chance I looked for what was random: two variants made in one request have the same `created_at`, so their order is the order of their random ids, and the names were listed in that order. The job now sorts the names. The rule of chapter 25 again: find what in the answer is random.
- **My arithmetic, in a test.** I expected five products of the second shop to be tied after the third shop joined; four are (the sugar was refused, which the test above had just proven). The code was right; the expectation was changed, with the reason in a comment.
- **A lookup that walked every barcode of the shop for every variant** (`[...this.barcodeByCode.values()].length && ...`, a leftover of a first draft). Seen on reading the file again before the first run, not measured: at 36,667 barcodes and 26,667 variants it would have been the whole cost of a push.
- **Item codes of the wrong name in the editor**: the product page's variable is `p`, and I wrote `product`. The type check said so.
- **Mine: two finishing runs spoiled.** To fix two lint warnings I stopped the finishing script with `pkill -f finish.sh` and started it again. The script died; its Playwright, the two servers and Chrome did not, and went on writing into the new run's log, so that the log showed 70 failed checks that belonged to the run I had stopped. Reading that, I freed the ports again and took the servers from under the second run. The third time everything of a run was stopped before the next began, and the browser checks were run by themselves: 79 passed. How to stop a run is in `HANDOFF.md` now. Before that I had also stashed the working tree for a moment, to count the lint warnings of the last commit, while a build was reading it; that is no way to ask either.
- **A check that asked the terminal's feed as the back office** to read a shop's revision. Taken out before it ran: the backend's test reads the revision from the database, which is the place for it.

## Versions pinned in this chapter

None.

## Alternatives rejected

- **A list that belongs to the group, in tables of its own.** A third copy of the catalogue and a second set of every product screen, the import and the price tools; and the first shop would have to be pushed into as well.
- **One catalogue shared by both shops, no copy.** Every sale, stock level, cost and feed is by shop and by that shop's revision; a terminal would have to read two feeds. The requirements say "pushed to each shop".
- **Tying by name.** Two shops call the same soap different things, and two different things the same. A wrong tie is silent.
- **Running the import (`ImportService`) from the other shop's rows.** It looks things up by barcode and then by name, reads text cells, and knows nothing of variants that leave. It was read first, as the handoff asked, and its one idea was kept: look, then make or change, so that a second run changes nothing.
- **Only what changed since the last push** (by the list's revision). Faster by a second at 20,000 products, and wrong the day somebody edits the shop in between. Everything is compared every time.
- **Resuming an interrupted task.** See 38.3.
- **A queue and a worker process** for the task. One process, one promise, and a row that says when nobody is working on it. The release chapter can move it if the hosting needs it.
- **Deleting what leaves the list.**

## Left open

- **Promotions for both shops**, and **suppliers**: not pushed. Asked of the customer.
- **Which shop keeps the list** cannot be chosen: it is the first. Asked of the customer.
- **A shop that should not get every product** (a list per shop, or categories left out): a push carries the whole list.
- **A picture's address is copied**, not the picture: chapter 29 decides where pictures live.
- **Shelf labels for what a push changed** (the rest of AC-13).
- **Two backend processes**: a task is known to be worked on by the process that started it. With more than one process the one-minute rule still closes a dead task, but a second process could close a live one that has not moved for a minute; no slice takes that long. To be looked at with the hosting (chapter 40).

## The prompt that builds this chapter

For a Claude session with a terminal on the Mac and the repository at tag `ch37`:

```text
Read HANDOFF.md, CLAUDE.md and docs/chapters/chapter-37-two-shops.md; chapters 3 and 23 for the
catalogue's revision, CatalogueWriter and the import; the Product Requirements HQ-004 to HQ-007,
HQ-010, HQ-012 and AC-13. Build chapter 38, "The shared product list", as one commit
"ch38: the shared product list", tagged ch38, in the owner's name only. Do not push. No device.

Decide and write down: the list lives in the owner's first shop (the shop whose id is the
group's id) and is edited with that shop's own pages; a product in another shop is tied to the
list by source_id, the first time by a barcode, never by a name; a push carries what a product
is (name, category, unit, variants, the list's barcodes, on or off sale) and prices only when
asked; costs, stock, a shop's own barcodes and products are never touched; what leaves the list
goes off sale.

Backend. (1) Table catalogue_pushes (id from the page, group, source and target shop, prices,
status running/done/failed, source_rev, products, handled, created, linked, updated, unchanged,
retired, failed, categories, fault_count, faults jsonb, error, dates); source_id on variants,
categories and units; an index on products (shop_id, source_id); migration by drizzle-kit.
(2) push-job.ts, with no database: PushJob(listShelf, shopShelf, shopId, prices) with frame()
(units by tie or name, VAT items by key and never changed, categories by tie or name),
product(p) (tie, or one untied product of the shop sharing a barcode, or make; two such
products: a fault and nothing written; short code taken: without it; variants by tie, shared
barcode, sole variant or name; barcodes of the list made or brought, one held by another product
a fault; a variant gone from the list off sale; the default follows the list), retire(), take()
returning inserts and updates, totals and faults. Only fields that differ are written.
(3) CataloguePushService: pair() (both shops owned, same group, not the list's own shop),
shelf(), summary, check (a job run and nothing written), start (PUT under an id; one running
push per shop; the work goes on after the answer in slices of 300 products, each slice one
CatalogueWriter.write of the target with the task's row updated in the same transaction; no
transaction when a slice decided nothing), get, list, settle (a running task that no process
holds and that has not moved for a minute is failed). apply(): defaults that step down, then
inserts parents first without the list's dates, then the other updates. One audit line in the
target shop. (4) Routes under /owner/catalogue, asked without a shop. (5) Errors PUSH_RUNNING
and PUSH_NOT_THIS_SHOP. (6) test/shared-catalogue.e2e-spec.ts: every outcome, with its own
e-mails and shop codes, reading the shop from the database and from its terminal feed.

Back office. /owner/catalogue (page.tsx and SharedList.tsx): where the list is kept and its
size, "Open the list"; for each other shop how much is tied, the last push with its counts and
faults, a tick "Also push prices", Check and Push; a running push followed by asking for the
task; the last pushes in a table. A link from the owner's view; a notice on the page of a tied
product. Words in English and Bangla. e2e/14-shared-list.spec.ts: the figures worked out by
hand first; and 20,000 products (26,667 rows) pushed into an empty shop and again, timed.

Finish: type-check, lint, unit tests, the backend's e2e three times, the browser checks;
docs/chapters/chapter-38-shared-list.md built with scripts/chapter-doc.py, ending with this
prompt and the hand-test table; HANDOFF.md, CLAUDE.md, README.md; stop the servers; tell the
owner what to push.
```

## Hand tests waiting for the owner (all chapters so far)

Carried forward from chapter 37 and added to. By the owner's word these are done together, in a chapter of their own, the last before the payment gateways; none is waited for before then.

| # | From | Do this | Should happen |
| --- | --- | --- | --- |
| 2 | ch20 | Refund one item; read the printed credit note on 58 mm (80 mm: done 2026-12-02) | Its own number and the invoice's number each on one line, minus amounts, "Paid back in cash" |
| 4 | ch21 | Give a weighed product the item number the shop's label scale prints (as a barcode), set `scale.weight_label_prefix`, scan a real label | A line with the label's weight to the gram |
| 5 | ch21 | Two real terminals: park a sale on one, open Held on the other, take it; then tap it on the first | The second gets the basket; the first says "Already taken at the other terminal" |
| 6 | ch21 | Sell a weighed item, an item not listed and a buyer in one sale; read the receipt on 58 mm (80 mm: done 2026-12-02) | Weight with its unit, the typed name, the buyer's name and BIN |
| 11 | ch22 | Close a shift that had card and transfer payments; read the printed shift report on 58 mm (again, after the fix; 80 mm: done 2026-12-02) | Under "Not in the drawer": each method on a line of its own, under it the number of payments and the amount; "Cash out 0.00" when nothing was taken out; expected cash counts cash only |
| 13 | ch22 | With a real slip from the bank's card terminal: key its approval code and last four digits (AC-22, the POS half) | The sale completes; the slip's figures are on the receipt |
| 14 | ch23 | Sign in to the back office on the Mac; pick the shop; search a product by name and by scanning a barcode into the search box with the gun; switch to Bangla and read a few pages | The product is found both ways; the Bangla reads right (or note what does not) |
| 15 | ch23 | Make a product with a barcode in the back office; on a terminal, wait for the next sync (or sign in again) and scan it. Then change its price in the back office and sell it again | The till sells it at the first price, then at the new one |
| 16 | ch23 | Open the back office on a real phone (same Wi-Fi; start it with `pnpm exec next dev -p 3001 -H 0.0.0.0` and use the Mac's address): the list, a product, categories, the stock list, a stock document | Nothing is cut off; every button can be reached with a thumb |
| 17 | ch23, ch24 | Take the pilot shop's real product list (Excel), with its stock column if it has one, to "Import a list" in a trial shop: match its columns, give the opening day, check, read the rows left out, import, wipe, import again (REL-11, AC-23) | The reasons make sense for that list; after the second import the stock list's value is what it was after the first; note what the list has that the page could not take |
| 18 | ch24 | In the back office write a stock-in of 10 for one product (with the gun in the "Find a product" box). Sell 2 of it at a till. Open the product's line in the stock list | The ledger shows the stock-in and, above it, the sale with the till's time; the level is 8 |
| 19 | ch24 | Count one shelf: Stocktake, add five products by scanning, type what you count, "Keep the count for later"; open it again from the documents, finish, Submit | Held, nothing changes; after Submit each line shows what the books said and the difference, and the stock list shows the counted figures |
| 20 | ch24 | Mark a product "sold out" in the stock list; look at the till after its next sync | The till treats it as sold out (or note what it shows) |
| 21 | ch25 | In the back office give an employee a new PIN (Staff). On a terminal, after its next sync, sign in with the new PIN, then try the old one; the same with the terminal's Wi-Fi off | The new PIN signs in, the old one is refused, with and without a connection |
| 22 | ch25 | In Shop, Settings, change "Cash is rounded to" to 5 taka and "Selling what the books say is not there" to "Refuse". After a terminal's next sync, sell something for cash, and try to sell something with no stock | Cash is rounded to 5 taka; the sale of what is not there is refused |
| 23 | ch25 | In Shop, Payment methods, add "bKash (printed QR)" with its fee and "The cashier must type a reference". Look at the till's payment screen after its next sync; then untick "Offered at the till" and look again | The method is there at its place and asks for a reference; switched off, it is gone |
| 24 | ch25 | Open Staff, Roles (one role opened) and the five tabs of Shop on a real phone, in Bangla; read the words | Nothing wider than the screen; note every word a native reader would change |
| 25 | ch26 | In the back office make a promotion "10% off" one product, starting now. After a terminal's next sync scan that product; then "End it now" in the back office, and after the next sync scan it again | The till takes 10% off and the receipt shows it; after the end it sells at the full price |
| 26 | ch26 | Products, "Change many prices": raise one category by 5%, rounded to the nearest 1 taka; note two of the new prices shown; change them. After a terminal's next sync scan those two products | The till charges exactly the two prices the page showed |
| 27 | ch27 | On a terminal sell a few things, one of them by card, refund one item, close the shift and keep its printed report. In the back office open Reports for today: Overview, Payments, Daily close | Total, the card's total and the cash expected agree with the printed shift report; the daily close says every shift is closed |
| 28 | ch27 | Download the overview and the product list as Excel; open both in Excel or Numbers on the Mac, and one on a phone | Amounts are numbers that can be added up; Bangla names read right; nothing is cut off |
| 29 | ch28 | Open a real sale that has a buyer's name and BIN (one above BDT 25,000) in Sales, "Invoice on A4", and print it on paper from the Mac. Show it to the accountant | One page, nothing cut off, Bangla names readable; note what the accountant says a VAT invoice must also carry |
| 30 | ch28 | Take one day's real statement for bKash or the bank's card terminal (or type one from that day's slips). In Reconcile pick the method and the day and compare | Payments match by their reference; note what the file's columns are called and whether it could be used without editing |
| 31 | ch30 | In Purchasing add a real supplier, write a real order to them (find two products by scanning their barcodes with a gun into the search box), "Save and mark as sent", "On paper", print it on A4 | The scan puts the product on the order; one page with the shop, the supplier, the lines and the total; Bangla product names readable |
| 32 | ch30 | When goods of that order arrive, open the order with the supplier's bill in hand: receive a part at the bill's costs, with a batch and an expiry for one line; later the rest | The order shows what is still to come; Stock shows the new quantities; the product's ledger shows a stock-in named with the order's number; note whether the bill's costs are with or without VAT |
| 33 | ch31 | In the stock list set a minimum for ten products that really sell; on each product's page choose whom it is bought from. After a week of real sales open Purchasing, "To order" | The products at or below their minimum stand under their suppliers; "Sells a day" looks like what the shop knows; type "Order each time" for two, "Make a draft order", read the draft and send it |
| 34 | ch31 | Send real goods back: open the order they came with, "Send some back" on that delivery, type how much, why; "On paper", print it and let the supplier's man sign | Stock falls by what went back; the paper names the supplier, the goods and "Owed by the supplier"; note whether the amount is what the supplier agrees to credit |
| 35 | ch32 | On the handheld sign in, tap "Price check", pull the scanner's trigger on three things from a shelf, one of them on promotion | Each shows its name, price and stock; the promotion shows both prices; nothing appears in the sale; close the sheet, scan again, and it is added |
| 36 | ch32 | With the counter beside it: on the handheld's price check mark a thing sold out; scan it at the counter; then "Back on sale" and scan again | The counter says it is sold out within seconds, and sells it again after |
| 37 | ch33 | On the handheld as floor staff: "Floor", "Receive", pull the trigger on three real things (one of them twice), tap a line and type its cost, a batch and an expiry, "Send" | Each scan adds one; the stock list in the back office shows the new quantities and the batch |
| 38 | ch33 | Count a real shelf: "Floor", "Count", scan twenty things, "Hold"; close the app; next morning (or on a second handheld) take the count up from "Counts on hold", go on, "Send"; sell one of the counted things at the counter in between | The count is where it was left; the differences are posted; the sale made in between is not undone (AC-15) |
| 39 | ch34 | On the handheld: price check, scan a real thing, "Label"; then scan the printed bars with the gun or the handheld's scanner at the till | A slip with the name, the price and bars; the scan sells that thing |
| 40 | ch34 | Write and send a real order in the back office; when it arrives, on the handheld "Floor", "Against an order", pick it, scan what came (leave one line short), type a batch and expiry, "Send", "Print" | The sheet and the slip say what is still to come; the back office shows the order with the same figures and the stock with the batch (AC-14) |
| 41 | ch35 | In the back office, "Customers", "Customers from a file": choose the shop's real customer list (Excel or CSV with the columns Name, Phone and Note) | The notice says how many were added and which rows could not be read; they are in the list with card codes; the same file again adds nobody |
| 42 | ch36 | Print the code `C0000001` as a barcode (Code 128; any barcode maker), and scan it with the gun at the counter and with the handheld's own scanner, with nothing in the basket and again with the customer sheet open | The customer sheet opens with that customer on the sale; in the open sheet the scan names her; a product's barcode scanned in the open sheet is said not to be a card and is not added |
| 43 | ch36 | With paper in the printer, on 80 mm (D3) and 58 mm (V2s): sell to a customer, take one thing back "As store credit", then sell to her again and pay part with "Store credit" | The credit note says "Given as store credit" and "Store credit now" with the same figure as the back office's ledger; the receipt names her and says "Store credit left"; no label breaks badly on either width |
| 44 | ch36 | With a customer who holds credit on the sale, switch the Wi-Fi off, wait for "No connection", open the payment box and choose "Store credit"; then pay in cash | The box says store credit needs a connection and Confirm stays grey; the cash sale goes through and is sent when the Wi-Fi is back |
| 45 | ch36 | On the counter (D3): open "Customer", find one, write a new one down, and pay a sale partly with store credit | The sheet and the payment box are laid out for the wide screen, nothing is cut off, and the customer's display shows the total as before |
| 46 | ch37 | On your own phone: sign in to the back office with the owner's account (it must own two shops), tap "Your shops side by side", then "Yesterday", then "Open" one of the shops | Today's net sales, number of sales and stock for each shop and together, readable without zooming; the tables scroll sideways inside the page; the shop opens, and "Your shops" leads back (AC-20) |
| 47 | ch38 | With a terminal in each of the two shops: change a price in the first shop's back office, open "The shared product list" from "Your shops side by side", press Push for the second shop (prices ticked), and when it says done scan the item on the second shop's terminal | The second shop's terminal sells at the new price within seconds, without anyone touching it; the receipt shows the new price; the first shop's terminal has it too |

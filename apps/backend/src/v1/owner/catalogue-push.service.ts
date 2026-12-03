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

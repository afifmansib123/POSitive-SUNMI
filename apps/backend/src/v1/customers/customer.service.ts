import { Injectable } from '@nestjs/common';
import { and, count, desc, eq, getTableColumns, ilike, inArray, isNull, like, ne, or, sql } from 'drizzle-orm';
import { formatCustomerCode, normalisePhone } from '@positive/documents';
import { AppError } from '../../common/app-error.js';
import type { RequestContext } from '../../common/request-context.js';
import { type Db, InjectDb } from '../../db/db.module.js';
import { type Tx, uniqueViolation } from '../catalogue/catalogue-writer.js';
import { accounts } from '../identity/auth/schemas/account.schema.js';
import { employees } from '../organization/employee/schemas/employee.schema.js';
import { shops } from '../organization/shop/schemas/shop.schema.js';
import { ShopRepository } from '../organization/shop/shop.repository.js';
import { AuditService } from '../platform/audit/audit.service.js';
import { refunds } from '../sales/refund/schemas/refund.schema.js';
import { sales } from '../sales/sale/schemas/sale.schema.js';
import type { AdjustCreditDto, CustomerDto, ImportCustomersDto, ListCustomersDto, UpdateCustomerDto } from './customer.dto.js';
import { customers, storeCreditEntries } from './schemas/customer.schema.js';
import { StoreCreditService } from './store-credit.service.js';

// Customers (POS-150 to POS-154, WS-070) and what the back office does with store credit
// (WS-081). The credit itself changes in StoreCreditService and nowhere else.
@Injectable()
export class CustomerService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly credit: StoreCreditService,
    private readonly shopsRepo: ShopRepository,
  ) {}

  // Customers are the GROUP's (chapter 37): the shops of one owner share them. Every method
  // starts by asking which group the calling shop is in; nothing below names a shop to find a
  // customer. A shop is only named for where something happened.
  private group = (shopId: string) => this.shopsRepo.groupOf(shopId);
  private live(groupId: string) {
    return and(eq(customers.groupId, groupId), isNull(customers.deletedAt));
  }

  // One box finds a customer three ways: by a piece of the name, by a piece of the phone
  // number (typed any way a phone is typed), or by the code a card carries.
  private matching(groupId: string, q: Pick<ListCustomersDto, 'q' | 'credit'>) {
    const digits = q.q ? (normalisePhone(q.q) ?? q.q.replace(/[\s\-+().]/g, '')) : '';
    return and(
      this.live(groupId),
      q.credit ? ne(customers.creditBalance, 0) : undefined,
      q.q ? or(ilike(customers.name, `%${q.q}%`), /^\d{3,}$/.test(digits) ? like(customers.phone, `%${digits}%`) : undefined, eq(customers.code, q.q.toUpperCase())) : undefined,
    );
  }

  // The list (WS-070), each customer with what they have bought. The two figures are added
  // up from the sales when asked, by the index on the sale's customer. In them the outer table
  // is written out: inside a subquery Drizzle names a column without its table, and a bare
  // "id" there would be the SALE's id.
  async list(shopId: string, q: ListCustomersDto) {
    const where = this.matching(await this.group(shopId), q);
    const [{ total }] = (await this.db.select({ total: count() }).from(customers).where(where)) as [{ total: number }];
    const items = await this.db
      .select({
        ...getTableColumns(customers),
        purchases: sql<number>`(select count(*) from sales s where s.customer_id = "customers"."id")::int`,
        spent: sql<number>`(select coalesce(sum(s.total), 0) from sales s where s.customer_id = "customers"."id")::bigint`.mapWith(Number),
      })
      .from(customers).where(where).orderBy(sql`lower(${customers.name})`, customers.code).limit(q.pageSize).offset((q.page - 1) * q.pageSize);
    return { items, total, page: q.page, pageSize: q.pageSize };
  }

  // The next n customer codes of a shop. One statement on the shop's row, inside the
  // transaction that uses them: two tills adding a customer at once get different codes.
  // The counter is the group's: it lives on the group's first shop, whose id IS the group's id.
  private async codes(tx: Tx, groupId: string, n: number) {
    const [shop] = await tx.update(shops).set({ customerSeq: sql`${shops.customerSeq} + ${n}` }).where(eq(shops.id, groupId)).returning({ last: shops.customerSeq });
    return Array.from({ length: n }, (_, i) => formatCustomerCode(shop!.last - n + 1 + i));
  }

  private async phoneTaken(groupId: string, phone: string): Promise<never> {
    const [existing] = await this.db.select({ id: customers.id, name: customers.name }).from(customers).where(and(this.live(groupId), eq(customers.phone, phone)));
    throw new AppError('CUSTOMER_PHONE_TAKEN', { customerId: existing?.id, name: existing?.name });
  }

  async create(ctx: RequestContext, dto: CustomerDto) {
    const groupId = await this.group(ctx.shopId!);
    try {
      return await this.db.transaction(async (tx) => {
        const [code] = await this.codes(tx, groupId, 1);
        const [customer] = await tx.insert(customers).values({ ...dto, code: code!, groupId, shopId: ctx.shopId! }).returning();
        await this.audit.record(ctx, { action: 'customer.create', entity: 'customer', entityId: customer!.id, after: customer }, tx);
        return customer!;
      });
    } catch (e) {
      if (uniqueViolation(e) === 'customers_group_phone') return this.phoneTaken(groupId, dto.phone);
      throw e;
    }
  }

  // The code and the balance are not among the fields: a code is given once, and a balance
  // changes only through the ledger.
  async update(ctx: RequestContext, id: string, dto: UpdateCustomerDto) {
    const { version, ...patch } = dto;
    const groupId = await this.group(ctx.shopId!);
    const mine = and(eq(customers.id, id), this.live(groupId));
    const [before] = await this.db.select().from(customers).where(mine);
    if (!before) throw new AppError('NOT_FOUND');
    try {
      const [after] = await this.db.update(customers).set({ ...patch, version: sql`${customers.version} + 1`, updatedAt: new Date() }).where(and(mine, eq(customers.version, version))).returning();
      if (!after) throw new AppError('VERSION_CONFLICT');
      await this.audit.record(ctx, { action: 'customer.update', entity: 'customer', entityId: id, before, after });
      return after;
    } catch (e) {
      if (uniqueViolation(e) === 'customers_group_phone') return this.phoneTaken(groupId, patch.phone!);
      throw e;
    }
  }

  // A customer who holds credit is not taken off the list: the shop owes them. One UPDATE
  // decides it, so credit that arrives at the same moment cannot slip past the check.
  async remove(ctx: RequestContext, id: string) {
    const mine = and(eq(customers.id, id), this.live(await this.group(ctx.shopId!)));
    const [gone] = await this.db.update(customers).set({ deletedAt: new Date() }).where(and(mine, eq(customers.creditBalance, 0))).returning();
    if (!gone) {
      const [customer] = await this.db.select({ id: customers.id }).from(customers).where(mine);
      throw new AppError(customer ? 'CUSTOMER_HAS_CREDIT' : 'NOT_FOUND');
    }
    await this.audit.record(ctx, { action: 'customer.delete', entity: 'customer', entityId: id, before: gone });
    return { deleted: true };
  }

  // WS-070: the customer with what they have bought so far. Added up from the sales when asked.
  async get(shopId: string, id: string) {
    const [customer] = await this.db.select().from(customers).where(and(eq(customers.id, id), this.live(await this.group(shopId))));
    if (!customer) throw new AppError('NOT_FOUND');
    const [bought] = await this.db
      .select({ purchases: count(), spent: sql<number>`coalesce(sum(${sales.total}), 0)::bigint`.mapWith(Number), lastSoldAt: sql<string | null>`max(${sales.soldAt})` })
      .from(sales).where(eq(sales.customerId, id));
    const [back] = await this.db
      .select({ refunded: sql<number>`coalesce(sum(${refunds.total}), 0)::bigint`.mapWith(Number) })
      .from(refunds).innerJoin(sales, eq(sales.id, refunds.saleId)).where(eq(sales.customerId, id));
    return { ...customer, purchases: bought!.purchases, spent: bought!.spent, refunded: back!.refunded, lastSoldAt: bought!.lastSoldAt ? new Date(bought!.lastSoldAt).toISOString() : null };
  }

  // WS-081: every issue and every use, newest first, each with the document it came from,
  // the shop it happened in and who did it.
  async ledger(shopId: string, id: string, q: { page: number; pageSize: number }) {
    const [customer] = await this.db.select({ id: customers.id, creditBalance: customers.creditBalance }).from(customers).where(and(eq(customers.id, id), this.live(await this.group(shopId))));
    if (!customer) throw new AppError('NOT_FOUND');
    const [{ total }] = (await this.db.select({ total: count() }).from(storeCreditEntries).where(eq(storeCreditEntries.customerId, id))) as [{ total: number }];
    const items = await this.db
      .select({
        id: storeCreditEntries.id, type: storeCreditEntries.type, amount: storeCreditEntries.amount, balanceAfter: storeCreditEntries.balanceAfter, at: storeCreditEntries.at, reason: storeCreditEntries.reason,
        saleId: storeCreditEntries.saleId, invoiceNo: sales.invoiceNo, refundId: storeCreditEntries.refundId, creditNoteNo: refunds.creditNoteNo,
        shopId: storeCreditEntries.shopId, shopCode: shops.code, shopName: shops.name, employeeName: employees.name, accountName: accounts.name,
      })
      .from(storeCreditEntries)
      .leftJoin(sales, eq(sales.id, storeCreditEntries.saleId)).leftJoin(refunds, eq(refunds.id, storeCreditEntries.refundId))
      .leftJoin(shops, eq(shops.id, storeCreditEntries.shopId)).leftJoin(employees, eq(employees.id, storeCreditEntries.employeeId)).leftJoin(accounts, eq(accounts.id, storeCreditEntries.accountId))
      .where(eq(storeCreditEntries.customerId, id)).orderBy(desc(storeCreditEntries.createdAt), desc(storeCreditEntries.id)).limit(q.pageSize).offset((q.page - 1) * q.pageSize);
    return { balance: customer.creditBalance, 
      // `here`: it happened in the shop that asks. Its document can be opened there; a document of
      // the owner's other shop is named by its number only (chapter 37).
      items: items.map(({ employeeName, accountName, ...e }) => ({ ...e, here: e.shopId === shopId, by: employeeName ?? accountName ?? null })), total, page: q.page, pageSize: q.pageSize };
  }

  // WS-081: an adjustment by hand, with a reason. It is an entry in the ledger like any other,
  // and it cannot take a balance below zero.
  async adjust(ctx: RequestContext, id: string, dto: AdjustCreditDto) {
    const groupId = await this.group(ctx.shopId!);
    const [customer] = await this.db.select({ id: customers.id }).from(customers).where(and(eq(customers.id, id), this.live(groupId)));
    if (!customer) throw new AppError('NOT_FOUND');
    const balance = await this.db.transaction(async (tx) => {
      const after = await this.credit.change(tx, { shopId: ctx.shopId!, groupId, customerId: id, type: 'adjustment', amount: dto.amount, at: new Date(), reason: dto.reason, employeeId: ctx.employeeId, accountId: ctx.accountId });
      await this.audit.record(ctx, { action: 'store_credit.adjust', entity: 'customer', entityId: id, after: { amount: dto.amount, reason: dto.reason, balance: after } }, tx);
      return after;
    });
    return { customerId: id, amount: dto.amount, balance };
  }

  // Opening data: the customers a shop already had. A row whose phone is no mobile number is
  // reported; a phone the shop already has (or that is in the file twice) is skipped; the rest
  // are added in one transaction, with codes in the order of the file.
  async import(ctx: RequestContext, dto: ImportCustomersDto) {
    const problems: { row: number; reason: 'name' | 'phone' }[] = [];
    const fresh = new Map<string, { name: string; phone: string; note: string | null }>();
    let skipped = 0;
    for (const [i, r] of dto.rows.entries()) {
      const phone = normalisePhone(r.phone);
      if (!r.name) problems.push({ row: i + 1, reason: 'name' });
      else if (!phone) problems.push({ row: i + 1, reason: 'phone' });
      else if (fresh.has(phone)) skipped += 1;
      else fresh.set(phone, { name: r.name, phone, note: r.note || null });
    }
    const groupId = await this.group(ctx.shopId!);
    const created = await this.db.transaction(async (tx) => {
      // The row of the group's first shop is taken first and held to the end: two imports of the
      // same file, in either shop, cannot both find the phones free. (Selling never touches it.)
      const all = [...fresh.values()];
      await tx.execute(sql`select 1 from shops where id = ${groupId} for update`);
      const have = all.length ? await tx.select({ phone: customers.phone }).from(customers).where(and(this.live(groupId), inArray(customers.phone, all.map((c) => c.phone)))) : [];
      const taken = new Set(have.map((h) => h.phone));
      const wanted = all.filter((c) => !taken.has(c.phone));
      const codes = await this.codes(tx, groupId, wanted.length);
      const rows = wanted.map((c, i) => ({ ...c, code: codes[i]!, groupId, shopId: ctx.shopId! }));
      if (rows.length) await tx.insert(customers).values(rows);
      await this.audit.record(ctx, { action: 'customer.import', entity: 'customer', after: { created: rows.length, skipped: skipped + taken.size, problems: problems.length } }, tx);
      return rows.length;
    });
    return { created, skipped: skipped + (fresh.size - created), problems };
  }
}

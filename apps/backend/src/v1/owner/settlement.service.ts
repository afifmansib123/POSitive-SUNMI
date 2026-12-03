import { Injectable } from '@nestjs/common';
import { and, asc, eq, gte, inArray, isNotNull, lt, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { type Db, InjectDb } from '../../db/db.module.js';
import { customers, storeCreditEntries } from '../customers/schemas/customer.schema.js';
import type { Range } from '../reports/range.js';
import { refundPayments, refunds } from '../sales/refund/schemas/refund.schema.js';
import { sales } from '../sales/sale/schemas/sale.schema.js';
import { creditCrossings } from './credit-crossings.js';

type OwnedShop = { id: string; code: string; name: string; nameBn: string | null; groupId: string };
const part = () => ({ returns: 0, credit: 0, total: 0 });

// What the shops of one owner owe each other for the chosen days (HQ-023, AC-18, AC-36).
//
// Two things make one shop owe another, and both are read from what is stored:
//   a return   a sale of shop A taken back in shop B. A holds the money of the sale; B gave it
//              back (in cash, as store credit it now stands for, or as goods in an exchange).
//              A owes B the credit note's total, whatever way it went back.
//   credit     store credit issued in shop A and spent in shop B. A kept the money when it
//              issued the credit; B gave goods for it. A owes B what was spent
//              (`creditCrossings`, oldest credit first).
// A return in shop B paid as store credit is BOTH in turn: A owes B for the return, and if the
// credit is later spent back in A, B owes A for that: together nothing, which is right.
// Nothing here is marked as settled: the figures are for the days asked, like every report.
@Injectable()
export class SettlementService {
  constructor(@InjectDb() private readonly db: Db) {}

  async of(mine: OwnedShop[], range: Range) {
    const ids = mine.map((s) => s.id);
    const shopOf = (id: string) => { const s = mine.find((x) => x.id === id)!; return { id: s.id, code: s.code, name: s.name, nameBn: s.nameBn }; };

    // Returns taken at another shop than the one that sold: the credit notes say so themselves.
    const cn = await this.db
      .select({ id: refunds.id, creditNoteNo: refunds.creditNoteNo, at: refunds.refundedAt, kind: refunds.kind, total: refunds.total, shopId: refunds.shopId, otherShopId: refunds.otherShopId, invoiceNo: sales.invoiceNo, soldAt: sales.soldAt })
      .from(refunds).innerJoin(sales, eq(sales.id, refunds.saleId))
      .where(and(isNotNull(refunds.otherShopId), inArray(refunds.shopId, ids), inArray(refunds.otherShopId, ids), gte(refunds.refundedAt, range.start), lt(refunds.refundedAt, range.end)))
      .orderBy(asc(refunds.refundedAt), asc(refunds.creditNoteNo));
    const how = cn.length ? await this.db.select({ refundId: refundPayments.refundId, method: refundPayments.method, name: refundPayments.methodName, amount: refundPayments.amount }).from(refundPayments).where(inArray(refundPayments.refundId, cn.map((r) => r.id))) : [];
    const returns = cn.map((r) => ({
      id: r.id, creditNoteNo: r.creditNoteNo, invoiceNo: r.invoiceNo, at: r.at, soldAt: r.soldAt, kind: r.kind, total: r.total,
      soldIn: shopOf(r.otherShopId!), returnedIn: shopOf(r.shopId),
      paid: how.filter((p) => p.refundId === r.id).map((p) => ({ method: p.method, name: p.name, amount: p.amount })),
    }));

    // Store credit: only customers whose ledger touches more than one shop can cross. Their
    // whole ledger is read (the oldest credit is spent first, so the past decides), and what
    // was SPENT within the days is listed.
    const groups = [...new Set(mine.map((s) => s.groupId))];
    const e = alias(storeCreditEntries, 'e');
    const entries = await this.db
      .select({ id: e.id, customerId: e.customerId, shopId: e.shopId, type: e.type, amount: e.amount, at: e.at, saleId: e.saleId })
      .from(e).innerJoin(customers, eq(customers.id, e.customerId))
      .where(and(inArray(customers.groupId, groups), sql`${e.customerId} in (select customer_id from store_credit_entries group by customer_id having count(distinct shop_id) > 1)`))
      .orderBy(asc(e.createdAt), asc(e.id));
    const crossed = creditCrossings(entries).filter((c) => c.at >= range.start && c.at < range.end && ids.includes(c.issuedShopId) && ids.includes(c.spentShopId));
    const people = crossed.length ? await this.db.select({ id: customers.id, code: customers.code, name: customers.name }).from(customers).where(inArray(customers.id, [...new Set(crossed.map((c) => c.customerId))])) : [];
    const spent = crossed.length ? await this.db.select({ id: sales.id, invoiceNo: sales.invoiceNo }).from(sales).where(inArray(sales.id, crossed.flatMap((c) => (c.saleId ? [c.saleId] : [])))) : [];
    const credit = crossed.map((c) => ({
      entryId: c.entryId, at: c.at, amount: c.amount, customer: people.find((p) => p.id === c.customerId) ?? null,
      invoiceNo: spent.find((s) => s.id === c.saleId)?.invoiceNo ?? null, issuedIn: shopOf(c.issuedShopId), spentIn: shopOf(c.spentShopId),
    })).sort((a, b) => a.at.getTime() - b.at.getTime());

    // Each two shops: what the first owes the second, what the second owes the first, and
    // what is left when the two are set against each other.
    const pairs = mine.flatMap((a, i) => mine.slice(i + 1).map((b) => {
      const aOwesB = part(), bOwesA = part();
      for (const r of returns) {
        if (r.soldIn.id === a.id && r.returnedIn.id === b.id) aOwesB.returns += r.total;
        if (r.soldIn.id === b.id && r.returnedIn.id === a.id) bOwesA.returns += r.total;
      }
      for (const c of credit) {
        if (c.issuedIn.id === a.id && c.spentIn.id === b.id) aOwesB.credit += c.amount;
        if (c.issuedIn.id === b.id && c.spentIn.id === a.id) bOwesA.credit += c.amount;
      }
      aOwesB.total = aOwesB.returns + aOwesB.credit;
      bOwesA.total = bOwesA.returns + bOwesA.credit;
      const net = aOwesB.total - bOwesA.total;
      return { a: shopOf(a.id), b: shopOf(b.id), aOwesB, bOwesA, net: net === 0 ? null : { from: shopOf(net > 0 ? a.id : b.id), to: shopOf(net > 0 ? b.id : a.id), amount: Math.abs(net) } };
    }));
    return { pairs, returns, credit };
  }
}

import { Injectable } from '@nestjs/common';
import { and, eq, gte, isNull, sql } from 'drizzle-orm';
import { AppError } from '../../common/app-error.js';
import type { Tx } from '../catalogue/catalogue-writer.js';
import { customers, storeCreditEntries, type StoreCreditEntry } from './schemas/customer.schema.js';

export interface CreditChange {
  shopId: string; // where it happens: written on the ledger entry
  groupId: string; // whose customers these are: the shop's group (chapter 37)
  customerId: string;
  type: StoreCreditEntry['type'];
  amount: number; // + issued, - used
  at: Date;
  saleId?: string;
  refundId?: string;
  employeeId?: string | null;
  accountId?: string | null;
  reason?: string | null;
  // A sale that was already paid offline is stored as sold: its credit is taken even if the
  // balance does not cover it, and the sale is flagged. Everything else stops at zero.
  mayGoBelowZero?: boolean;
}

// The one place a customer's store credit changes.
//
// It runs inside the transaction of the document that causes it (a sale, a credit note) and
// does two things: ONE statement that changes the balance and says what it became, and one
// ledger row carrying that figure. The balance is never read and then written: two sales
// spending the same credit at the same moment both run "balance = balance - x where
// balance >= x", the second waits for the first, and then finds the balance as the first
// left it.
//
// The row that is locked is the CUSTOMER's, and only until the transaction ends. Sales that
// use no store credit never come here, so nothing a shop sells waits in line for this.
// It must be the LAST thing a transaction locks (after the sale's row and the stock rows).
@Injectable()
export class StoreCreditService {
  async change(tx: Tx, c: CreditChange): Promise<number> {
    const [after] = await tx
      .update(customers)
      .set({ creditBalance: sql`${customers.creditBalance} + ${c.amount}` })
      .where(and(
        eq(customers.id, c.customerId), eq(customers.groupId, c.groupId),
        // Spending needs a customer who is still on the list and a balance that covers it.
        // Credit that is GIVEN (a credit note that arrives late) is never turned away.
        c.amount < 0 && !c.mayGoBelowZero ? and(isNull(customers.deletedAt), gte(customers.creditBalance, -c.amount)) : undefined,
      ))
      .returning({ balance: customers.creditBalance });
    if (!after) {
      const [customer] = await tx.select({ balance: customers.creditBalance }).from(customers).where(and(eq(customers.id, c.customerId), eq(customers.groupId, c.groupId), isNull(customers.deletedAt)));
      if (!customer) throw new AppError('CUSTOMER_NOT_FOUND');
      throw new AppError('STORE_CREDIT_INSUFFICIENT', { balance: customer.balance, wanted: -c.amount });
    }
    await tx.insert(storeCreditEntries).values({
      shopId: c.shopId, customerId: c.customerId, type: c.type, amount: c.amount, balanceAfter: after.balance, at: c.at,
      saleId: c.saleId ?? null, refundId: c.refundId ?? null, employeeId: c.employeeId ?? null, accountId: c.accountId ?? null, reason: c.reason ?? null,
    });
    return after.balance;
  }
}

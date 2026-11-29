import { Inject, Injectable } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import type { Tx } from '../../catalogue/catalogue-writer.js';
import { PushService } from '../../platform/push/push.service.js';
import { ActorService } from '../../sales/actor.js';
import { paymentMethods, PROVIDER_TYPES } from '../method/schemas/payment-method.schema.js';
import { PAYMENT_PROVIDER, type PaymentProvider } from './payment-provider.js';
import { type ProviderPayment, providerPayments } from './schemas/provider-payment.schema.js';

// Payments that are collected by the provider: the customer pays FIRST, the sale is stored after.
//
//   terminal: PUT /payments/<id>      "collect 415.00 for sale <saleId>"   -> a code to show
//   customer: pays the code
//   provider: tells us (a notification), or we ask (GET /payments/<id>)    -> status paid
//   terminal: PUT /sales/<saleId> with providerPaymentId                   -> the sale is stored
@Injectable()
export class ProviderPaymentService {
  constructor(
    @InjectDb() private readonly db: Db,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider | null,
    private readonly actor: ActorService,
    private readonly push: PushService,
  ) {}

  // Every call to the provider goes through here: no provider, or one that does not answer,
  // is the same thing to a cashier - "use another method".
  private async ask<T>(call: (p: PaymentProvider) => Promise<T>): Promise<T> {
    if (!this.provider) throw new AppError('PAYMENT_PROVIDER_UNAVAILABLE');
    try {
      return await call(this.provider);
    } catch {
      throw new AppError('PAYMENT_PROVIDER_UNAVAILABLE');
    }
  }

  private async find(shopId: string, id: string) {
    const [payment] = await this.db.select().from(providerPayments).where(and(eq(providerPayments.id, id), eq(providerPayments.shopId, shopId)));
    if (!payment) throw new AppError('NOT_FOUND');
    return payment;
  }

  async create(ctx: RequestContext, id: string, dto: { methodId: string; saleId: string; amount: number; employeeId: string }) {
    const terminal = await this.actor.terminal(ctx);
    const [existing] = await this.db.select().from(providerPayments).where(eq(providerPayments.id, id));
    if (existing) {
      if (existing.shopId !== ctx.shopId) throw new AppError('NOT_FOUND');
      return existing; // the same request again: the same code, not a second one
    }
    await this.actor.check(ctx, { employeeId: dto.employeeId, offline: false }, 'SELL');
    const [method] = await this.db.select().from(paymentMethods).where(and(eq(paymentMethods.id, dto.methodId), eq(paymentMethods.shopId, ctx.shopId!), isNull(paymentMethods.deletedAt)));
    if (!method || !method.enabled || !PROVIDER_TYPES.includes(method.type)) throw new AppError('PAYMENT_METHOD_INVALID');

    const created = await this.ask((p) => p.create({ amount: dto.amount, reference: dto.saleId, methodType: method.type }));
    const [payment] = await this.db
      .insert(providerPayments)
      .values({
        id, shopId: ctx.shopId!, terminalId: terminal.id, methodId: method.id, employeeId: dto.employeeId, saleId: dto.saleId, amount: dto.amount,
        providerRef: created.ref, display: created.display ?? null, expiresAt: created.expiresAt ?? null,
      })
      .onConflictDoNothing({ target: providerPayments.id })
      .returning();
    return payment ?? this.find(ctx.shopId!, id);
  }

  // Bring our row up to date with the provider's word. Only a pending payment can change.
  private async refresh(payment: ProviderPayment): Promise<ProviderPayment> {
    if (payment.status !== 'pending') return payment;
    const state = await this.ask((p) => p.status(payment.providerRef));
    if (state.status === 'pending') return payment;
    const [updated] = await this.db
      .update(providerPayments)
      .set({ status: state.status, paidAt: state.paidAt ?? null })
      .where(and(eq(providerPayments.id, payment.id), eq(providerPayments.status, 'pending')))
      .returning();
    if (!updated) return this.find(payment.shopId, payment.id); // another request got there first
    // "The result returns to the POS by itself": the terminal showing the code is told at once.
    this.push.publish(payment.shopId, 'payment.updated', { id: payment.id, saleId: payment.saleId, status: updated.status });
    return updated;
  }

  // GET /payments/:id - also the status check of PAY-03.
  async get(shopId: string, id: string) {
    return this.refresh(await this.find(shopId, id));
  }

  // The provider told us something changed about one of its references.
  // A real provider's notification endpoint calls this; so does the test provider's "pay" button.
  async notified(providerRef: string) {
    const [payment] = await this.db.select().from(providerPayments).where(eq(providerPayments.providerRef, providerRef));
    return payment ? this.refresh(payment) : null;
  }

  // Cancel asks for the status FIRST. If the customer paid in the meantime the answer is
  // "already paid": the cashier completes the sale instead of taking the money a second time.
  async cancel(shopId: string, id: string) {
    const payment = await this.refresh(await this.find(shopId, id));
    if (payment.status === 'paid') throw new AppError('PAYMENT_ALREADY_PAID');
    if (payment.status !== 'pending') return payment;
    const state = await this.ask((p) => p.cancel(payment.providerRef));
    if (state.status === 'paid') {
      await this.refresh(payment);
      throw new AppError('PAYMENT_ALREADY_PAID');
    }
    const [cancelled] = await this.db.update(providerPayments).set({ status: 'cancelled' }).where(and(eq(providerPayments.id, id), eq(providerPayments.status, 'pending'))).returning();
    return cancelled ?? this.find(shopId, id);
  }

  // ----- used by refunds -----

  // Send money back through the provider. `key` makes it safe to try again after a lost answer.
  async refund(shopId: string, providerPaymentId: string, amount: number, key: string) {
    const payment = await this.find(shopId, providerPaymentId);
    return this.ask((p) => p.refund(payment.providerRef, amount, key));
  }

  // ----- used when a sale is stored -----

  // Is this payment good for settling `amount` of this sale by this method?
  async usableFor(shopId: string, id: string, sale: { id: string; methodId: string; amount: number }) {
    const [row] = await this.db.select().from(providerPayments).where(and(eq(providerPayments.id, id), eq(providerPayments.shopId, shopId)));
    if (!row || row.saleId !== sale.id || row.methodId !== sale.methodId || row.amount !== sale.amount) throw new AppError('PAYMENT_NOT_PAID', { reason: 'not this sale\'s payment' });
    const payment = await this.refresh(row);
    if (payment.status !== 'paid') throw new AppError('PAYMENT_NOT_PAID', { status: payment.status });
    if (payment.attachedAt) throw new AppError('PAYMENT_ALREADY_USED');
    return payment;
  }

  // Inside the sale's transaction: mark it used. One UPDATE checks and marks together, so of two
  // sales that try to use one payment only the first succeeds; the other is rolled back.
  async attach(tx: Tx, id: string) {
    const [attached] = await tx.update(providerPayments).set({ attachedAt: new Date() }).where(and(eq(providerPayments.id, id), isNull(providerPayments.attachedAt), eq(providerPayments.status, 'paid'))).returning({ id: providerPayments.id });
    if (!attached) throw new AppError('PAYMENT_ALREADY_USED');
  }
}

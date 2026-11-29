import { Injectable } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import type { ErrorKey } from '@positive/error-codes';
import { cashRounding, expectedFee } from '@positive/pricing';
import { AppError } from '../../common/app-error.js';
import { type Db, InjectDb } from '../../db/db.module.js';
import { SettingsService } from '../platform/settings/settings.service.js';
import type { SaleFlag } from '../sales/sale/schemas/sale.schema.js';
import { paymentMethods, PROVIDER_TYPES } from './method/schemas/payment-method.schema.js';
import { ProviderPaymentService } from './provider/provider-payment.service.js';

export interface PaymentInput {
  methodId: string;
  amount: number;
  tendered?: number;
  change?: number;
  rounding: number;
  reference?: string;
  approvalCode?: string;
  last4?: string;
  providerPaymentId?: string;
}

// Checks the payments of a sale against the shop's methods, and turns them into the rows to store.
// `wrong` is the sale's own: it refuses an online sale and flags an offline one (chapter 5).
@Injectable()
export class SalePaymentService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly settings: SettingsService,
    private readonly provider: ProviderPaymentService,
  ) {}

  async prepare(shopId: string, sale: { id: string; offline: boolean }, payments: PaymentInput[], wrong: (error: ErrorKey, flag: SaleFlag) => void) {
    if (!payments.length) return { rows: [], attach: [] as string[] };
    const methods = await this.db.select().from(paymentMethods).where(and(eq(paymentMethods.shopId, shopId), inArray(paymentMethods.id, [...new Set(payments.map((p) => p.methodId))])));
    const unit = (await this.settings.all(shopId)).find((s) => s.key === 'payment.cash_rounding_unit')!.value as number;
    const attach: string[] = [];

    const rows = [];
    for (const [i, p] of payments.entries()) {
      const method = methods.find((m) => m.id === p.methodId);
      const where = { payment: i + 1, method: method?.name ?? p.methodId };
      if (!method || method.deletedAt || !method.enabled) wrong('PAYMENT_METHOD_INVALID', { code: 'payment_method_invalid', detail: where });
      const type = method?.type ?? 'unknown';

      if (type === 'cash') {
        // The drawer receives tendered - change. That must be the amount, cash-rounded.
        const rounding = cashRounding(p.amount, unit);
        if (p.tendered === undefined || p.change === undefined || p.rounding !== rounding || p.tendered - p.change !== p.amount + rounding) {
          wrong('SALE_PAYMENT_MISMATCH', { code: 'payment_mismatch', detail: { ...where, amount: p.amount, rounding, roundingUnit: unit } });
        }
      } else {
        if (p.rounding !== 0 || p.tendered !== undefined || p.change !== undefined) wrong('SALE_PAYMENT_MISMATCH', { code: 'payment_mismatch', detail: { ...where, reason: 'only cash is rounded, tendered and given change' } });
        if (type === 'record' && method!.requiresReference && !p.reference) wrong('PAYMENT_DETAILS_MISSING', { code: 'payment_details_missing', detail: { ...where, missing: 'reference' } });
        if (type === 'card_manual' && (!p.approvalCode || !p.last4)) wrong('PAYMENT_DETAILS_MISSING', { code: 'payment_details_missing', detail: { ...where, missing: 'approvalCode, last4' } });
        if (method && PROVIDER_TYPES.includes(method.type)) {
          // The provider collected this money, so the backend must have seen it happen. That cannot be offline.
          if (sale.offline) wrong('PAYMENT_NEEDS_CONNECTION', { code: 'payment_needs_connection', detail: where });
          else if (!p.providerPaymentId) throw new AppError('PAYMENT_NOT_PAID', where);
          else {
            await this.provider.usableFor(shopId, p.providerPaymentId, { id: sale.id, methodId: method.id, amount: p.amount });
            attach.push(p.providerPaymentId);
          }
        }
      }

      // The fee is fixed now, from the rate of this moment: a later change of the rate does not reach back.
      const feeRate = method?.feeRate ?? 0;
      const fee = expectedFee(p.amount, feeRate);
      rows.push({
        methodId: method?.id ?? null, method: type, methodName: method?.name ?? '(unknown method)',
        amount: p.amount, tendered: p.tendered ?? null, change: p.change ?? null, rounding: p.rounding,
        reference: p.reference ?? null, approvalCode: p.approvalCode ?? null, last4: p.last4 ?? null, providerPaymentId: p.providerPaymentId ?? null,
        feeRate, expectedFee: fee, net: p.amount - fee,
      });
    }
    return { rows, attach };
  }
}

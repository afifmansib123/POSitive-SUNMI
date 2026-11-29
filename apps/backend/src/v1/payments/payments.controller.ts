import { Body, Controller, Delete, Get, HttpCode, Inject, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { AppError } from '../../common/app-error.js';
import { Ctx, Idempotent, type RequestContext, RequirePermission } from '../../common/request-context.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { PaymentMethodService } from './method/payment-method.service.js';
import { METHOD_TYPES } from './method/schemas/payment-method.schema.js';
import { PAYMENT_PROVIDER, type PaymentProvider } from './provider/payment-provider.js';
import { ProviderPaymentService } from './provider/provider-payment.service.js';
import { TestProvider } from './provider/test-provider.js';
import { ReconciliationService } from './reconciliation/reconciliation.service.js';

const rate = z.number().int().min(0).max(10_000);
const methodFields = {
  name: z.string().trim().min(1).max(60),
  nameBn: z.string().trim().max(60).nullish(),
  enabled: z.boolean(),
  sortOrder: z.number().int().min(1).max(999),
  feeRate: rate, // no default on purpose (PAY-10): it must be entered, and 0 is allowed
  feeReturnedOnRefund: z.boolean(),
  requiresReference: z.boolean(),
};
const createMethodDto = z.object({
  ...methodFields,
  type: z.enum(METHOD_TYPES).exclude(['cash']), // a shop has exactly one cash method, made with the shop
  enabled: z.boolean().default(true),
  sortOrder: methodFields.sortOrder.optional(),
  feeReturnedOnRefund: z.boolean().default(false),
  requiresReference: z.boolean().default(false),
});
const updateMethodDto = z.object(methodFields).partial().extend({ version: z.number().int().min(1) });

const createPaymentDto = z.object({ methodId: z.uuid(), saleId: z.uuid(), amount: z.number().int().min(1).max(9_999_999_999), employeeId: z.uuid() });
const day = z.iso.date(); // YYYY-MM-DD
const reconcileDto = z.object({ methodId: z.uuid(), day, csv: z.string().max(5_000_000).optional() });
const listReconciliationsDto = z.object({ day: day.optional(), methodId: z.uuid().optional() });
const testControlDto = z.object({ down: z.boolean().optional(), feeRate: rate.optional() });

const shop = (ctx: RequestContext) => {
  if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
  return ctx.shopId;
};
const Id = () => Param('id', ParseUUIDPipe);

@Controller()
export class PaymentsController {
  constructor(
    private readonly methods: PaymentMethodService,
    private readonly payments: ProviderPaymentService,
    private readonly reconciliation: ReconciliationService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider | null,
  ) {}

  // ----- methods -----
  @Get('payment-methods')
  listMethods(@Ctx() ctx: RequestContext) {
    return this.methods.list(shop(ctx));
  }
  @Post('payment-methods') @Idempotent() @RequirePermission('PAYMENTS_EDIT')
  createMethod(@Ctx() ctx: RequestContext, @Body(new ZodPipe(createMethodDto)) dto: z.infer<typeof createMethodDto>) {
    return this.methods.create(ctx, dto);
  }
  @Patch('payment-methods/:id') @RequirePermission('PAYMENTS_EDIT')
  updateMethod(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(updateMethodDto)) dto: z.infer<typeof updateMethodDto>) {
    return this.methods.update(ctx, id, dto);
  }
  @Delete('payment-methods/:id') @RequirePermission('PAYMENTS_EDIT')
  removeMethod(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.methods.remove(ctx, id);
  }

  // ----- payments collected by the provider -----
  @Put('payments/:id')
  createPayment(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(createPaymentDto)) dto: z.infer<typeof createPaymentDto>) {
    return this.payments.create(ctx, id, dto);
  }
  @Get('payments/:id')
  getPayment(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.payments.get(shop(ctx), id);
  }
  @Post('payments/:id/cancel') @HttpCode(200)
  cancelPayment(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.payments.cancel(shop(ctx), id);
  }

  // ----- reconciliation -----
  @Post('reconciliations') @HttpCode(200) @RequirePermission('RECONCILE')
  reconcile(@Ctx() ctx: RequestContext, @Body(new ZodPipe(reconcileDto)) dto: z.infer<typeof reconcileDto>) {
    return this.reconciliation.run(ctx, dto);
  }
  @Get('reconciliations') @RequirePermission('RECONCILE')
  listReconciliations(@Ctx() ctx: RequestContext, @Query(new ZodPipe(listReconciliationsDto)) q: z.infer<typeof listReconciliationsDto>) {
    return this.reconciliation.list(shop(ctx), q);
  }

  // ----- the test provider's buttons. They answer 404 when another provider is configured. -----
  private test(): TestProvider {
    if (!(this.provider instanceof TestProvider)) throw new AppError('NOT_FOUND');
    return this.provider;
  }
  // The customer scans the code and pays. A real provider would now send us its notification.
  @Post('payments/:id/test-pay') @HttpCode(200)
  async testPay(@Ctx() ctx: RequestContext, @Id() id: string) {
    const test = this.test();
    const payment = await this.payments.get(shop(ctx), id);
    test.pay(payment.providerRef);
    return this.payments.notified(payment.providerRef);
  }
  @Post('payments/test-provider') @HttpCode(200)
  testControl(@Ctx() ctx: RequestContext, @Body(new ZodPipe(testControlDto)) dto: z.infer<typeof testControlDto>) {
    shop(ctx);
    const test = this.test();
    if (dto.down !== undefined) test.down = dto.down;
    if (dto.feeRate !== undefined) test.feeRate = dto.feeRate;
    return { down: test.down, feeRate: test.feeRate };
  }
}

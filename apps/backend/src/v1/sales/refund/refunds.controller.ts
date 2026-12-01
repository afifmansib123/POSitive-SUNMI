import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { AppError } from '../../../common/app-error.js';
import { Ctx, type RequestContext, RequirePermission } from '../../../common/request-context.js';
import { ZodPipe } from '../../../common/zod.pipe.js';
import { reviewDto } from '../sale/dto/sale.dto.js';
import { type AbandonedDto, abandonedDto, listRefundsDto, type RefundDto, refundDto, type VoidDto, voidDto } from './dto/refund.dto.js';
import { RefundService } from './refund.service.js';
import { VoidService } from './void.service.js';

const shop = (ctx: RequestContext) => {
  if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
  return ctx.shopId;
};
const Id = (name = 'id') => Param(name, ParseUUIDPipe);

// Like sales: PUT with the terminal's own id, who acted in the body.
@Controller()
export class RefundsController {
  constructor(
    private readonly refunds: RefundService,
    private readonly voids: VoidService,
  ) {}

  @Get('refunds')
  list(@Ctx() ctx: RequestContext, @Query(new ZodPipe(listRefundsDto)) q: z.infer<typeof listRefundsDto>) {
    return this.refunds.list(shop(ctx), q);
  }
  @Get('refunds/sequences')
  sequences(@Ctx() ctx: RequestContext) {
    return this.refunds.sequences(shop(ctx));
  }
  @Get('refunds/:id')
  get(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.refunds.get(shop(ctx), id);
  }
  @Put('refunds/:id')
  submit(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(refundDto)) dto: RefundDto) {
    return this.refunds.submit(ctx, id, dto);
  }
  // Send a refund that is waiting for the provider once more.
  @Post('refunds/:id/payments/:paymentId/retry') @HttpCode(200) @RequirePermission('REFUND')
  retry(@Ctx() ctx: RequestContext, @Id() id: string, @Id('paymentId') paymentId: string) {
    return this.refunds.retry(ctx, id, paymentId);
  }
  @Post('refunds/:id/review') @HttpCode(200) @RequirePermission('REPORTS_VIEW')
  review(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(reviewDto)) dto: z.infer<typeof reviewDto>) {
    return this.refunds.review(ctx, id, dto.note);
  }

  @Put('sales/abandoned/:id')
  abandoned(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(abandonedDto)) dto: AbandonedDto) {
    return this.voids.abandon(ctx, id, dto);
  }
  @Get('voids')
  listVoids(@Ctx() ctx: RequestContext) {
    return this.voids.list(shop(ctx));
  }
  @Put('voids/:id')
  reportVoid(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(voidDto)) dto: VoidDto) {
    return this.voids.report(ctx, id, dto);
  }
}

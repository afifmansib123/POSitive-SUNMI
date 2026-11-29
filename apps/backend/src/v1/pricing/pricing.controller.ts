import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { AppError } from '../../common/app-error.js';
import { Ctx, Idempotent, type RequestContext, RequirePermission } from '../../common/request-context.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { type CheckDto, checkDto } from './check/pricing.dto.js';
import { PricingService } from './check/pricing.service.js';
import { createPromotionDto, listPromotionsDto, type PromotionDto, type UpdatePromotionDto, updatePromotionDto } from './promotion/dto/promotion.dto.js';
import { PromotionService } from './promotion/promotion.service.js';
import { VatItemService } from './vat-item/vat-item.service.js';

const rate = z.number().int().min(0).max(10_000); // basis points: 10000 = 100%
const vatItemFields = { name: z.string().trim().min(1).max(60), nameBn: z.string().trim().max(60).nullish(), rate, sdRate: rate };
const createVatItemDto = z.object({ ...vatItemFields, sdRate: rate.default(0), exempt: z.boolean().default(false) });
const updateVatItemDto = z.object(vatItemFields).partial().extend({ version: z.number().int().min(1) });

const shop = (ctx: RequestContext) => {
  if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
  return ctx.shopId;
};
const Id = () => Param('id', ParseUUIDPipe);

// Reading needs a shop only. Changing VAT needs TAX_EDIT, changing promotions PROMOTIONS_EDIT.
@Controller()
export class PricingController {
  constructor(
    private readonly vatItems: VatItemService,
    private readonly promotions: PromotionService,
    private readonly pricing: PricingService,
  ) {}

  // ----- price check -----
  // A POST that changes nothing, so it answers 200 and needs no Idempotency-Key.
  @Post('pricing/check') @HttpCode(200)
  check(@Ctx() ctx: RequestContext, @Body(new ZodPipe(checkDto)) dto: CheckDto) {
    shop(ctx);
    return this.pricing.check(ctx, dto);
  }

  // ----- VAT items -----
  @Get('vat-items')
  listVatItems(@Ctx() ctx: RequestContext) {
    return this.vatItems.list(shop(ctx));
  }
  @Post('vat-items') @Idempotent() @RequirePermission('TAX_EDIT')
  createVatItem(@Ctx() ctx: RequestContext, @Body(new ZodPipe(createVatItemDto)) dto: z.infer<typeof createVatItemDto>) {
    return this.vatItems.create(ctx, dto);
  }
  @Patch('vat-items/:id') @RequirePermission('TAX_EDIT')
  updateVatItem(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(updateVatItemDto)) dto: z.infer<typeof updateVatItemDto>) {
    return this.vatItems.update(ctx, id, dto);
  }
  @Delete('vat-items/:id') @RequirePermission('TAX_EDIT')
  removeVatItem(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.vatItems.remove(ctx, id);
  }

  // ----- promotions -----
  @Get('promotions')
  listPromotions(@Ctx() ctx: RequestContext, @Query(new ZodPipe(listPromotionsDto)) q: z.infer<typeof listPromotionsDto>) {
    return this.promotions.list(shop(ctx), q.status);
  }
  @Get('promotions/:id')
  getPromotion(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.promotions.get(shop(ctx), id);
  }
  @Post('promotions') @Idempotent() @RequirePermission('PROMOTIONS_EDIT')
  createPromotion(@Ctx() ctx: RequestContext, @Body(new ZodPipe(createPromotionDto)) dto: PromotionDto) {
    return this.promotions.create(ctx, dto);
  }
  @Patch('promotions/:id') @RequirePermission('PROMOTIONS_EDIT')
  updatePromotion(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(updatePromotionDto)) dto: UpdatePromotionDto) {
    return this.promotions.update(ctx, id, dto);
  }
  @Post('promotions/:id/end') @HttpCode(200) @RequirePermission('PROMOTIONS_EDIT')
  endPromotion(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.promotions.end(ctx, id);
  }
  @Delete('promotions/:id') @RequirePermission('PROMOTIONS_EDIT')
  removePromotion(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.promotions.remove(ctx, id);
  }
}

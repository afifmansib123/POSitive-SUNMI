import { Body, Controller, Get, Patch, Post } from '@nestjs/common';
import { AppError } from '../../../common/app-error.js';
import { Ctx, Idempotent, type RequestContext, RequirePermission } from '../../../common/request-context.js';
import { ZodPipe } from '../../../common/zod.pipe.js';
import { type CreateShopDto, createShopDto, type UpdateShopDto, updateShopDto } from './dto/shop.dto.js';
import { ShopService } from './shop.service.js';

@Controller('shops')
export class ShopController {
  constructor(private readonly shops: ShopService) {}

  @Post()
  @Idempotent()
  create(@Ctx() ctx: RequestContext, @Body(new ZodPipe(createShopDto)) dto: CreateShopDto) {
    return this.shops.create(ctx, dto);
  }

  @Get('current')
  current(@Ctx() ctx: RequestContext) {
    if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
    return this.shops.get(ctx.shopId);
  }

  @Patch('current')
  @RequirePermission('SHOP_EDIT')
  update(@Ctx() ctx: RequestContext, @Body(new ZodPipe(updateShopDto)) dto: UpdateShopDto) {
    return this.shops.update(ctx, dto);
  }
}

import { Controller, Get } from '@nestjs/common';
import { AppError } from '../../../common/app-error.js';
import { Ctx, type RequestContext } from '../../../common/request-context.js';
import { PushService } from './push.service.js';

// Where and how a device of the shop listens for "something changed" (PL-002, chapter 41).
// Whoever may enter the shop may ask; the answer is good for that shop's topic only.
@Controller('push')
export class PushController {
  constructor(private readonly push: PushService) {}

  @Get('access')
  access(@Ctx() ctx: RequestContext) {
    if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
    return this.push.access(ctx.shopId);
  }
}

import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import { Ctx, type RequestContext } from '../../common/request-context.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { rangeOf } from '../reports/range.js';
import { OwnerService } from './owner.service.js';

// from and to: a day (2026-11-29) or a month (2026-11). Left out: today. See reports/range.ts.
const rangeDto = z.object({ from: z.string().max(10).optional(), to: z.string().max(10).optional() });

// The owner's view is asked for without a shop: it is about all the shops the account owns.
// So there is no permission to check: what is answered is decided by `account_shops.is_owner`,
// and an account that owns nothing is answered NO_SHOP_ACCESS.
@Controller('owner')
export class OwnerController {
  constructor(private readonly owner: OwnerService) {}

  @Get('shops')
  shops(@Ctx() ctx: RequestContext) {
    return this.owner.shops(ctx.accountId);
  }

  @Get('view')
  view(@Ctx() ctx: RequestContext, @Query(new ZodPipe(rangeDto)) q: z.infer<typeof rangeDto>) {
    return this.owner.view(ctx.accountId, rangeOf(q.from, q.to));
  }
}

import { Body, Controller, Get, Param, ParseUUIDPipe, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { Ctx, type RequestContext } from '../../common/request-context.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { rangeOf } from '../reports/range.js';
import { CataloguePushService } from './catalogue-push.service.js';
import { OwnerService } from './owner.service.js';

// from and to: a day (2026-11-29) or a month (2026-11). Left out: today. See reports/range.ts.
// A push into one shop: with the prices of the list, or only what the products are.
const pushDto = z.object({ targetShopId: z.uuid(), prices: z.boolean().default(true) });
const checkDto = z.object({ target: z.uuid(), prices: z.enum(['true', 'false']).default('true') });
const stockDto = z.object({ search: z.string().trim().min(1).max(60).optional(), page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(50) });
const rangeDto = z.object({ from: z.string().max(10).optional(), to: z.string().max(10).optional() });

// The owner's view is asked for without a shop: it is about all the shops the account owns.
// So there is no permission to check: what is answered is decided by `account_shops.is_owner`,
// and an account that owns nothing is answered NO_SHOP_ACCESS.
@Controller('owner')
export class OwnerController {
  constructor(
    private readonly owner: OwnerService,
    private readonly pushes: CataloguePushService,
  ) {}

  @Get('shops')
  shops(@Ctx() ctx: RequestContext) {
    return this.owner.shops(ctx.accountId);
  }

  // ----- the shared catalogue (chapter 38) -----
  @Get('catalogue')
  catalogue(@Ctx() ctx: RequestContext) {
    return this.pushes.summary(ctx.accountId);
  }
  @Get('catalogue/check')
  check(@Ctx() ctx: RequestContext, @Query(new ZodPipe(checkDto)) q: z.infer<typeof checkDto>) {
    return this.pushes.check(ctx.accountId, q.target, q.prices === 'true');
  }
  @Get('catalogue/pushes')
  listPushes(@Ctx() ctx: RequestContext) {
    return this.pushes.list(ctx.accountId);
  }
  @Get('catalogue/pushes/:id')
  getPush(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.pushes.get(ctx.accountId, id);
  }
  // PUT with an id the page made up: starting the same push twice starts it once.
  @Put('catalogue/pushes/:id')
  startPush(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(pushDto)) dto: z.infer<typeof pushDto>) {
    return this.pushes.start(ctx.accountId, id, dto);
  }

  // Each thing in every shop, and what is on the way between them (chapter 39).
  @Get('stock')
  stock(@Ctx() ctx: RequestContext, @Query(new ZodPipe(stockDto)) q: z.infer<typeof stockDto>) {
    return this.owner.stock(ctx.accountId, q);
  }

  // What the shops owe each other for the chosen days (HQ-023, chapter 40): the pairs, and the
  // returns and the store credit they are made of, listed.
  @Get('settlement')
  settle(@Ctx() ctx: RequestContext, @Query(new ZodPipe(rangeDto)) q: z.infer<typeof rangeDto>) {
    return this.owner.settle(ctx.accountId, rangeOf(q.from, q.to));
  }

  @Get('view')
  view(@Ctx() ctx: RequestContext, @Query(new ZodPipe(rangeDto)) q: z.infer<typeof rangeDto>) {
    return this.owner.view(ctx.accountId, rangeOf(q.from, q.to));
  }
}

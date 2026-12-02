import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import { AppError } from '../../common/app-error.js';
import { Ctx, type RequestContext, RequirePermission } from '../../common/request-context.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { rangeOf } from './range.js';
import { ReportService } from './report.service.js';

// from and to: a day (2026-11-29) or a month (2026-11). Left out: today. See range.ts.
const rangeDto = z.object({ from: z.string().max(10).optional(), to: z.string().max(10).optional() });
const itemsDto = rangeDto.extend({ by: z.enum(['item', 'category']).default('item') });
const vatDto = rangeDto.extend({ format: z.enum(['json', 'csv']).default('json') });
const dayDto = z.object({ day: z.string().max(10).optional() });
type RangeQuery = z.infer<typeof rangeDto>;

const shop = (ctx: RequestContext) => {
  if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
  return ctx.shopId;
};

// Every report needs REPORTS_VIEW, which exists on the POS and in the back office.
@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportService) {}

  @Get('overview') @RequirePermission('REPORTS_VIEW')
  overview(@Ctx() ctx: RequestContext, @Query(new ZodPipe(rangeDto)) q: RangeQuery) {
    return this.reports.overview(shop(ctx), rangeOf(q.from, q.to));
  }
  @Get('items') @RequirePermission('REPORTS_VIEW')
  items(@Ctx() ctx: RequestContext, @Query(new ZodPipe(itemsDto)) q: z.infer<typeof itemsDto>) {
    return this.reports.items(shop(ctx), rangeOf(q.from, q.to), q.by);
  }
  @Get('payments') @RequirePermission('REPORTS_VIEW')
  payments(@Ctx() ctx: RequestContext, @Query(new ZodPipe(rangeDto)) q: RangeQuery) {
    return this.reports.payments(shop(ctx), rangeOf(q.from, q.to));
  }
  // format=csv answers { filename, csv }: one line per invoice, void and credit note, for the VAT return.
  @Get('vat') @RequirePermission('REPORTS_VIEW')
  vat(@Ctx() ctx: RequestContext, @Query(new ZodPipe(vatDto)) q: z.infer<typeof vatDto>) {
    const range = rangeOf(q.from, q.to);
    return q.format === 'csv' ? this.reports.vatCsv(shop(ctx), range) : this.reports.vat(shop(ctx), range);
  }
  @Get('store-credit') @RequirePermission('REPORTS_VIEW')
  storeCredit(@Ctx() ctx: RequestContext, @Query(new ZodPipe(rangeDto)) q: RangeQuery) {
    return this.reports.storeCredit(shop(ctx), rangeOf(q.from, q.to));
  }
  @Get('attention') @RequirePermission('REPORTS_VIEW')
  attention(@Ctx() ctx: RequestContext, @Query(new ZodPipe(rangeDto)) q: RangeQuery) {
    return this.reports.attention(shop(ctx), rangeOf(q.from, q.to));
  }
  @Get('daily-close') @RequirePermission('REPORTS_VIEW')
  dailyClose(@Ctx() ctx: RequestContext, @Query(new ZodPipe(dayDto)) q: z.infer<typeof dayDto>) {
    return this.reports.dailyClose(shop(ctx), rangeOf(q.day, q.day));
  }
  @Get('stock') @RequirePermission('REPORTS_VIEW')
  stock(@Ctx() ctx: RequestContext, @Query(new ZodPipe(rangeDto)) q: RangeQuery) {
    return this.reports.stock(shop(ctx), rangeOf(q.from, q.to));
  }
}

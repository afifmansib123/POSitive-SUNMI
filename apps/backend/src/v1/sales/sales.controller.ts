import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { AppError } from '../../common/app-error.js';
import { Ctx, type RequestContext, RequirePermission } from '../../common/request-context.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { listSalesDto, reviewDto, type SaleDto, saleDto } from './sale/dto/sale.dto.js';
import { SaleService } from './sale/sale.service.js';
import { type CashMovementDto, cashMovementDto, type CloseShiftDto, closeShiftDto, listShiftsDto, type OpenShiftDto, openShiftDto } from './shift/dto/shift.dto.js';
import { ShiftService } from './shift/shift.service.js';
import { type HoldDto, holdDto, type TakeDto, takeDto } from './held/dto/held-sale.dto.js';
import { HeldSaleService } from './held/held-sale.service.js';

const shop = (ctx: RequestContext) => {
  if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
  return ctx.shopId;
};
const Id = (name = 'id') => Param(name, ParseUUIDPipe);

// The writing routes are PUT with an id the terminal made up: PUT /sales/<id>.
// "Put this sale there" can be said any number of times and means the same thing, which is
// exactly what a terminal on a bad connection needs. So none of them needs an Idempotency-Key.
//
// None has @RequirePermission either. Who acted is in the body, because an offline record is
// uploaded later by whoever is at the terminal then; ActorService checks it (see actor.ts).
@Controller()
export class SalesController {
  constructor(
    private readonly shifts: ShiftService,
    private readonly sales: SaleService,
    private readonly held: HeldSaleService,
  ) {}

  // ----- shifts -----
  @Get('shifts')
  listShifts(@Ctx() ctx: RequestContext, @Query(new ZodPipe(listShiftsDto)) q: z.infer<typeof listShiftsDto>) {
    return this.shifts.list(shop(ctx), q);
  }
  @Get('shifts/current')
  currentShift(@Ctx() ctx: RequestContext) {
    return this.shifts.current(ctx);
  }
  @Get('shifts/:id')
  getShift(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.shifts.summary(shop(ctx), id);
  }
  @Put('shifts/:id')
  openShift(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(openShiftDto)) dto: OpenShiftDto) {
    return this.shifts.open(ctx, id, dto);
  }
  @Put('shifts/:id/close')
  closeShift(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(closeShiftDto)) dto: CloseShiftDto) {
    return this.shifts.close(ctx, id, dto);
  }
  @Put('shifts/:id/movements/:movementId')
  cashMovement(@Ctx() ctx: RequestContext, @Id() id: string, @Id('movementId') movementId: string, @Body(new ZodPipe(cashMovementDto)) dto: CashMovementDto) {
    return this.shifts.move(ctx, id, movementId, dto);
  }

  // ----- sales -----
  @Get('sales')
  listSales(@Ctx() ctx: RequestContext, @Query(new ZodPipe(listSalesDto)) q: z.infer<typeof listSalesDto>) {
    return this.sales.list(shop(ctx), q);
  }
  @Get('sales/sequences')
  sequences(@Ctx() ctx: RequestContext) {
    return this.sales.sequences(shop(ctx));
  }
  @Get('sales/by-invoice/:invoiceNo')
  byInvoiceNo(@Ctx() ctx: RequestContext, @Param('invoiceNo') invoiceNo: string) {
    return this.sales.byInvoiceNo(shop(ctx), invoiceNo);
  }
  @Get('sales/:id')
  getSale(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.sales.get(shop(ctx), id);
  }
  @Put('sales/:id')
  submitSale(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(saleDto)) dto: SaleDto) {
    return this.sales.submit(ctx, id, dto);
  }
  // ----- parked sales -----
  @Get('held-sales')
  listHeld(@Ctx() ctx: RequestContext) {
    return this.held.list(ctx);
  }
  @Put('held-sales/:id')
  hold(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(holdDto)) dto: HoldDto) {
    return this.held.hold(ctx, id, dto);
  }
  @Put('held-sales/:id/take')
  takeHeld(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(takeDto)) dto: TakeDto) {
    return this.held.take(ctx, id, dto);
  }

  @Post('sales/:id/review') @HttpCode(200) @RequirePermission('REPORTS_VIEW')
  review(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(reviewDto)) dto: z.infer<typeof reviewDto>) {
    return this.sales.review(ctx, id, dto.note);
  }
}

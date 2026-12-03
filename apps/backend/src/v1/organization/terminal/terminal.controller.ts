import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { VERSION_PATTERN } from '@positive/documents';
import { z } from 'zod';
import { AppError } from '../../../common/app-error.js';
import { Ctx, Idempotent, type RequestContext, RequirePermission } from '../../../common/request-context.js';
import { ZodPipe } from '../../../common/zod.pipe.js';
import { TerminalService } from './terminal.service.js';

const bindDto = z.object({
  serial: z.string().trim().min(4).max(40),
  name: z.string().trim().min(1).max(60),
  deviceType: z.enum(['counter', 'handheld']),
});
// An edit: what is not sent stays. `stationId` null: back to no station (chapter 29).
const editDto = z.object({ name: z.string().trim().min(1).max(60).optional(), stationId: z.uuid().nullable().optional(), version: z.number().int().min(1) });
// What a terminal says about itself. At most five errors a hello: a terminal in a loop of
// errors must not fill the table.
const helloDto = z.object({
  appVersion: z.string().regex(VERSION_PATTERN),
  waiting: z.number().int().min(0).max(1_000_000),
  waitingSince: z.iso.datetime().nullish(),
  errors: z.array(z.object({ id: z.uuid(), at: z.iso.datetime(), fatal: z.boolean().default(false), message: z.string().min(1).max(2000), stack: z.string().max(20_000).optional() })).max(5).default([]),
});

@Controller('terminals')
export class TerminalController {
  constructor(private readonly terminals: TerminalService) {}

  @Get()
  list(@Ctx() ctx: RequestContext) {
    if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
    return this.terminals.list(ctx.shopId);
  }

  // The terminals with what each last said about itself, and what needs a look (chapter 41).
  // Declared before the routes with a parameter: a route is matched in the order it is written.
  @Get('health')
  health(@Ctx() ctx: RequestContext) {
    if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
    return this.terminals.health(ctx.shopId);
  }

  // The terminal's hello. No permission: it is the terminal speaking about itself, and the
  // guard has already made sure it is a terminal of this shop.
  @Put('current/state')
  hello(@Ctx() ctx: RequestContext, @Body(new ZodPipe(helloDto)) dto: z.infer<typeof helloDto>) {
    return this.terminals.hello(ctx, dto);
  }

  @Get('by-serial/:serial')
  bySerial(@Ctx() ctx: RequestContext, @Param('serial') serial: string) {
    return this.terminals.bySerial(ctx.accountId, serial);
  }

  @Post()
  @Idempotent()
  @RequirePermission('DEVICES_EDIT')
  bind(@Ctx() ctx: RequestContext, @Body(new ZodPipe(bindDto)) dto: z.infer<typeof bindDto>) {
    return this.terminals.bind(ctx, dto);
  }

  @Patch(':id')
  @RequirePermission('DEVICES_EDIT')
  edit(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(editDto)) dto: z.infer<typeof editDto>) {
    return this.terminals.edit(ctx, id, dto);
  }

  // PUT, not POST: said twice, the second sign-in simply replaces the first. No idempotency
  // key, so that the token is never kept in the table of repeated answers.
  @Put(':id/activation')
  @RequirePermission('DEVICES_EDIT')
  activate(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.terminals.activate(ctx, id);
  }

  @Delete(':id/activation')
  @RequirePermission('DEVICES_EDIT')
  signOut(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.terminals.signOut(ctx, id);
  }
}

import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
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
const renameDto = z.object({ name: z.string().trim().min(1).max(60), version: z.number().int().min(1) });

@Controller('terminals')
export class TerminalController {
  constructor(private readonly terminals: TerminalService) {}

  @Get()
  list(@Ctx() ctx: RequestContext) {
    if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
    return this.terminals.list(ctx.shopId);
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
  rename(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(renameDto)) dto: z.infer<typeof renameDto>) {
    return this.terminals.rename(ctx, id, dto.name, dto.version);
  }
}

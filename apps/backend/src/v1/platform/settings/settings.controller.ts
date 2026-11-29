import { Body, Controller, Get, Param, Put } from '@nestjs/common';
import { z } from 'zod';
import { AppError } from '../../../common/app-error.js';
import { Ctx, type RequestContext, RequirePermission } from '../../../common/request-context.js';
import { ZodPipe } from '../../../common/zod.pipe.js';
import { SettingsService } from './settings.service.js';

const setDto = z.object({ value: z.unknown(), version: z.number().int().min(0) });

@Controller('settings')
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get()
  all(@Ctx() ctx: RequestContext) {
    if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
    return this.settings.all(ctx.shopId);
  }

  @Put(':key')
  @RequirePermission('SETTINGS_EDIT')
  set(@Ctx() ctx: RequestContext, @Param('key') key: string, @Body(new ZodPipe(setDto)) body: z.infer<typeof setDto>) {
    return this.settings.set(ctx, key, body.value, body.version);
  }
}

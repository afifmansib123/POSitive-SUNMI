import { Body, Controller, Get, Post } from '@nestjs/common';
import { z } from 'zod';
import { Ctx, type RequestContext } from '../../../common/request-context.js';
import { ZodPipe } from '../../../common/zod.pipe.js';
import { PERMISSIONS } from '../permission/permissions.js';
import { PinService } from './pin.service.js';

const pin = z.string().regex(/^\d{4}$/, 'PIN is 4 digits');
const checkDto = z.object({ pin });
const authoriseDto = z.object({ pin, permission: z.enum(Object.keys(PERMISSIONS) as [string, ...string[]]) });

@Controller('pin')
export class PinController {
  constructor(private readonly pins: PinService) {}

  @Get('staff')
  staff(@Ctx() ctx: RequestContext) {
    return this.pins.staff(ctx);
  }

  @Post('check')
  check(@Ctx() ctx: RequestContext, @Body(new ZodPipe(checkDto)) body: z.infer<typeof checkDto>) {
    return this.pins.check(ctx, body.pin);
  }

  @Post('authorise')
  authorise(@Ctx() ctx: RequestContext, @Body(new ZodPipe(authoriseDto)) body: z.infer<typeof authoriseDto>) {
    return this.pins.authorise(ctx, body.pin, body.permission);
  }
}

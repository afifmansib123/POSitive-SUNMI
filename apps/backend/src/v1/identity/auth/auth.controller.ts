import { Body, Controller, Get, Post } from '@nestjs/common';
import { z } from 'zod';
import { Ctx, Public, type RequestContext } from '../../../common/request-context.js';
import { ZodPipe } from '../../../common/zod.pipe.js';
import { AppError } from '../../../common/app-error.js';
import { AuthService } from './auth.service.js';

const signUpDto = z
  .object({
    name: z.string().trim().min(1).max(120),
    phone: z.string().regex(/^01[3-9]\d{8}$/, 'Bangladesh mobile number, e.g. 01712345678').optional(),
    email: z.email().optional(),
    password: z.string().min(8).max(100),
  })
  .refine((v) => v.phone || v.email, { message: 'phone or email is required', path: ['phone'] });

const signInDto = z.object({ login: z.string().min(3), password: z.string().min(1) });

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('sign-up')
  @Public()
  signUp(@Body(new ZodPipe(signUpDto)) body: z.infer<typeof signUpDto>) {
    return this.auth.signUp(body);
  }

  @Post('sign-in')
  @Public()
  signIn(@Body(new ZodPipe(signInDto)) body: z.infer<typeof signInDto>) {
    return this.auth.signIn(body.login, body.password);
  }

  @Get('me')
  me(@Ctx() ctx: RequestContext) {
    return this.auth.me(ctx.accountId);
  }

  // What the caller may do in the shop named by X-Shop-Id, from the client it calls from. The
  // back office builds its menu from this (WS-003); the guard decides again at every request.
  @Get('access')
  access(@Ctx() ctx: RequestContext) {
    if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
    return this.auth.access(ctx);
  }
}

import { Body, Controller, Get, Post } from '@nestjs/common';
import { z } from 'zod';
import { Ctx, Public, type RequestContext } from '../../../common/request-context.js';
import { ZodPipe } from '../../../common/zod.pipe.js';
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
}

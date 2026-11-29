import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { ERRORS, type ErrorKey, type Lang } from '@positive/error-codes';
import type { Request, Response } from 'express';
import { ZodError } from 'zod';
import { AppError } from './app-error.js';

@Catch()
export class AppErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger('Error');

  catch(exception: unknown, host: ArgumentsHost) {
    const req = host.switchToHttp().getRequest<Request>();
    const res = host.switchToHttp().getResponse<Response>();
    const lang: Lang = (req.headers['accept-language'] ?? '').startsWith('bn') ? 'bn' : 'en';

    let key: ErrorKey = 'INTERNAL';
    let details: unknown;
    if (exception instanceof AppError) {
      key = exception.key;
      details = exception.details;
    } else if (exception instanceof ZodError) {
      key = 'VALIDATION';
      details = exception.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    } else if (exception instanceof HttpException) {
      const status = exception.getStatus();
      key = status === 404 ? 'NOT_FOUND' : status === 401 ? 'UNAUTHENTICATED' : status < 500 ? 'VALIDATION' : 'INTERNAL';
    }
    if (key === 'INTERNAL') this.logger.error(exception);

    const def = ERRORS[key];
    res.status(def.http).json({ ok: false, code: def.code, error: key, message: def[lang], details });
  }
}

import type { INestApplication } from '@nestjs/common';
import { json, raw, type NextFunction, type Request, type Response } from 'express';
import { AppError } from './common/app-error.js';
import { AppErrorFilter } from './common/app-error.filter.js';
import { EnvelopeInterceptor } from './common/envelope.interceptor.js';

// Shared by main.ts and the tests, so tests run the app exactly as production does.
export function setupApp(app: INestApplication) {
  app.setGlobalPrefix('v1');
  // A shop's whole product list is checked in one request (chapter 23): 20,000 rows are about
  // 5 MB of JSON, far above the 100 kB every other route accepts. Registered here it runs before
  // Nest's own parser, which then finds the body already read. It is wrapped in a function of
  // another name on purpose: Nest looks for a middleware called 'jsonParser' and, finding one,
  // would not add its own, leaving every other route without a body.
  const wholeList = json({ limit: '24mb' });
  app.use('/v1/products/import', (req: Request, res: Response, next: NextFunction) => wholeList(req, res, next));
  // 5,000 prices changed at once (chapter 26) are about 500 kB.
  const priceList = json({ limit: '2mb' });
  app.use('/v1/products/batch/price', (req: Request, res: Response, next: NextFunction) => priceList(req, res, next));
  // A picture is sent as its own bytes (chapter 29), whatever the sender calls their type.
  // 3 MB is above the largest picture any use allows (2 MB): what is too large for its use is
  // told so by the service, in words; only something far too large is cut off here.
  const picture = raw({ type: () => true, limit: '3mb' });
  app.use('/v1/pictures', (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'PUT') return next();
    picture(req, res, (err?: unknown) => next((err as { type?: string } | undefined)?.type === 'entity.too.large' ? new AppError('PICTURE_TOO_LARGE') : err));
  });
  app.useGlobalFilters(new AppErrorFilter());
  app.useGlobalInterceptors(new EnvelopeInterceptor());
  app.enableShutdownHooks();
  return app;
}

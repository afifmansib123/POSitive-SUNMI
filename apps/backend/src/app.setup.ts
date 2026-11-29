import type { INestApplication } from '@nestjs/common';
import { AppErrorFilter } from './common/app-error.filter.js';
import { EnvelopeInterceptor } from './common/envelope.interceptor.js';

// Shared by main.ts and the tests, so tests run the app exactly as production does.
export function setupApp(app: INestApplication) {
  app.setGlobalPrefix('v1');
  app.useGlobalFilters(new AppErrorFilter());
  app.useGlobalInterceptors(new EnvelopeInterceptor());
  app.enableShutdownHooks();
  return app;
}

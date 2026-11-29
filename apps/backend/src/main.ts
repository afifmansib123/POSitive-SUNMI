import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { env } from './config/env.js';

const app = await NestFactory.create(AppModule);
// Every route lives under /v1, so a later /v2 can run beside it.
app.setGlobalPrefix('v1');
await app.listen(env.PORT);
console.log(`POSitive backend on http://localhost:${env.PORT}/v1 (${env.NODE_ENV})`);

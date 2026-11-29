import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { setupApp } from './app.setup.js';
import { env } from './config/env.js';

const app = setupApp(await NestFactory.create(AppModule));
await app.listen(env.PORT);
console.log(`POSitive backend on http://localhost:${env.PORT}/v1 (${env.NODE_ENV})`);

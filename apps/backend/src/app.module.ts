import { Module } from '@nestjs/common';
import { HealthController } from './v1/platform/health/health.controller.js';

@Module({ controllers: [HealthController] })
export class AppModule {}

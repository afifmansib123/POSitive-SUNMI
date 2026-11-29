import { Module } from '@nestjs/common';
import { DbModule } from './db/db.module.js';
import { V1Module } from './v1/v1.module.js';

@Module({ imports: [DbModule, V1Module] })
export class AppModule {}

import { Controller, Get } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { Public } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';

@Controller('health')
export class HealthController {
  constructor(@InjectDb() private readonly db: Db) {}

  @Get()
  @Public()
  async health() {
    await this.db.execute(sql`select 1`);
    return { status: 'up', time: new Date().toISOString() };
  }
}

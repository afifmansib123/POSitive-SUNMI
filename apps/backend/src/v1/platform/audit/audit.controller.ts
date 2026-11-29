import { Controller, Get, Query } from '@nestjs/common';
import { desc, eq } from 'drizzle-orm';
import { AppError } from '../../../common/app-error.js';
import { Ctx, type RequestContext, RequirePermission } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { auditLog } from './schemas/audit-log.schema.js';

@Controller('audit')
export class AuditController {
  constructor(@InjectDb() private readonly db: Db) {}

  @Get()
  @RequirePermission('REPORTS_VIEW')
  list(@Ctx() ctx: RequestContext, @Query('limit') limit?: string) {
    if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
    const n = Math.min(Math.max(Number(limit) || 50, 1), 200);
    return this.db.select().from(auditLog).where(eq(auditLog.shopId, ctx.shopId)).orderBy(desc(auditLog.at)).limit(n);
  }
}

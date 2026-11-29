import { Injectable } from '@nestjs/common';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { auditLog } from './schemas/audit-log.schema.js';

export interface AuditEntry {
  action: string;
  entity: string;
  entityId?: string;
  before?: unknown;
  after?: unknown;
}

@Injectable()
export class AuditService {
  constructor(@InjectDb() private readonly db: Db) {}

  // Pass tx when the change itself runs in a transaction, so the audit row
  // is saved or rolled back together with the change.
  async record(ctx: Partial<RequestContext>, entry: AuditEntry, tx: Pick<Db, 'insert'> = this.db) {
    await tx.insert(auditLog).values({
      shopId: ctx.shopId,
      accountId: ctx.accountId,
      employeeId: ctx.employeeId,
      terminalId: ctx.terminalId,
      ...entry,
    });
  }
}

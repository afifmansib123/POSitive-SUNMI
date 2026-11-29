import { Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { employeeRoles } from '../../organization/employee/schemas/employee.schema.js';
import { AuditService } from '../../platform/audit/audit.service.js';
import { PushService } from '../../platform/push/push.service.js';
import type { RoleDto } from './dto/role.dto.js';
import { roles } from './schemas/role.schema.js';

@Injectable()
export class RoleService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly push: PushService,
  ) {}

  list(shopId: string) {
    return this.db.select().from(roles).where(eq(roles.shopId, shopId)).orderBy(roles.createdAt);
  }

  async create(ctx: RequestContext, dto: RoleDto) {
    const [role] = await this.db
      .insert(roles)
      .values({ shopId: ctx.shopId!, key: `custom_${randomUUID().slice(0, 8)}`, ...dto })
      .returning();
    await this.audit.record(ctx, { action: 'role.create', entity: 'role', entityId: role!.id, after: role });
    return role!;
  }

  async update(ctx: RequestContext, id: string, dto: Partial<RoleDto> & { version: number }) {
    const { version, ...patch } = dto;
    const mine = and(eq(roles.id, id), eq(roles.shopId, ctx.shopId!));
    const [before] = await this.db.select().from(roles).where(mine);
    if (!before) throw new AppError('NOT_FOUND');
    const [after] = await this.db
      .update(roles)
      .set({ ...patch, version: sql`${roles.version} + 1`, updatedAt: new Date() })
      .where(and(mine, eq(roles.version, version)))
      .returning();
    if (!after) throw new AppError('VERSION_CONFLICT');
    await this.audit.record(ctx, { action: 'role.update', entity: 'role', entityId: id, before, after });
    // Devices hold permissions for offline use, so they must reload them.
    this.push.publish(ctx.shopId!, 'permissions.changed', { roleId: id });
    return after;
  }

  async remove(ctx: RequestContext, id: string) {
    const mine = and(eq(roles.id, id), eq(roles.shopId, ctx.shopId!));
    const [role] = await this.db.select().from(roles).where(mine);
    if (!role) throw new AppError('NOT_FOUND');
    if (role.isSystem) throw new AppError('ROLE_SYSTEM');
    const [used] = await this.db.select().from(employeeRoles).where(eq(employeeRoles.roleId, id)).limit(1);
    if (used) throw new AppError('ROLE_IN_USE');
    await this.db.delete(roles).where(mine);
    await this.audit.record(ctx, { action: 'role.delete', entity: 'role', entityId: id, before: role });
    return { deleted: true };
  }
}

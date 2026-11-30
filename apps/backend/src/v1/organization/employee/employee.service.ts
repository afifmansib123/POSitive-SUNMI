import { Injectable } from '@nestjs/common';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { hashPassword, pinColumns } from '../../identity/auth/password.js';
import { accounts, accountShops } from '../../identity/auth/schemas/account.schema.js';
import { roles } from '../../identity/role/schemas/role.schema.js';
import { AuditService } from '../../platform/audit/audit.service.js';
import { PushService } from '../../platform/push/push.service.js';
import type { CreateEmployeeDto, UpdateEmployeeDto } from './dto/employee.dto.js';
import { employeeRoles, employees } from './schemas/employee.schema.js';

const MANAGER_NO = '00001';
// Postgres error code for "unique constraint violated"
const isUniqueViolation = (e: unknown, constraint: string) => {
  const err = (e as { cause?: unknown }).cause ?? e;
  return (err as { code?: string }).code === '23505' && String((err as { constraint?: string }).constraint).includes(constraint);
};

@Injectable()
export class EmployeeService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly push: PushService,
  ) {}

  // The PIN hash never leaves the backend through this API.
  private view(e: typeof employees.$inferSelect, roleIds: string[]) {
    const { pinHmac: _hidden, pinSalt: _salt, pinVerifier: _verifier, ...rest } = e;
    return { ...rest, roleIds };
  }

  async list(shopId: string) {
    const rows = await this.db.select().from(employees).where(eq(employees.shopId, shopId)).orderBy(employees.staffNo);
    const links = rows.length
      ? await this.db.select().from(employeeRoles).where(inArray(employeeRoles.employeeId, rows.map((r) => r.id)))
      : [];
    return rows.map((e) => this.view(e, links.filter((l) => l.employeeId === e.id).map((l) => l.roleId)));
  }

  private async assertRolesBelongToShop(tx: Pick<Db, 'select'>, shopId: string, roleIds: string[]) {
    const found = await tx.select({ id: roles.id }).from(roles).where(and(eq(roles.shopId, shopId), inArray(roles.id, roleIds)));
    if (found.length !== new Set(roleIds).size) throw new AppError('VALIDATION', [{ path: 'roleIds', message: 'unknown role' }]);
  }

  async create(ctx: RequestContext, dto: CreateEmployeeDto) {
    const shopId = ctx.shopId!;
    try {
      const created = await this.db.transaction(async (tx) => {
        await this.assertRolesBelongToShop(tx, shopId, dto.roleIds);
        // Lock the shop row so two creations cannot take the same staff number.
        await tx.execute(sql`select id from shops where id = ${shopId} for update`);
        const [{ last }] = (await tx
          .select({ last: sql<number>`coalesce(max(${employees.staffNo}::int), 0)` })
          .from(employees)
          .where(eq(employees.shopId, shopId))) as [{ last: number }];

        let accountId: string | undefined;
        if (dto.login) {
          const [account] = await tx
            .insert(accounts)
            .values({ name: dto.name, phone: dto.login.phone, email: dto.login.email?.toLowerCase(), passwordHash: await hashPassword(dto.login.password) })
            .onConflictDoNothing()
            .returning();
          if (!account) throw new AppError('ACCOUNT_TAKEN');
          accountId = account.id;
          await tx.insert(accountShops).values({ accountId, shopId, isOwner: false });
        }

        const [employee] = await tx
          .insert(employees)
          .values({ shopId, accountId, name: dto.name, staffNo: String(last + 1).padStart(5, '0'), ...pinColumns(shopId, dto.pin) })
          .returning();
        await tx.insert(employeeRoles).values(dto.roleIds.map((roleId) => ({ employeeId: employee!.id, roleId })));
        const view = this.view(employee!, dto.roleIds);
        await this.audit.record(ctx, { action: 'employee.create', entity: 'employee', entityId: employee!.id, after: view }, tx);
        return view;
      });
      this.push.publish(shopId, 'employees.changed', { employeeId: created.id });
      return created;
    } catch (e) {
      if (isUniqueViolation(e, 'employees_shop_pin')) throw new AppError('PIN_TAKEN');
      throw e;
    }
  }

  async update(ctx: RequestContext, id: string, dto: UpdateEmployeeDto) {
    const shopId = ctx.shopId!;
    const mine = and(eq(employees.id, id), eq(employees.shopId, shopId));
    try {
      const updated = await this.db.transaction(async (tx) => {
        const [before] = await tx.select().from(employees).where(mine);
        if (!before) throw new AppError('NOT_FOUND');
        if (dto.status === 'disabled' && before.staffNo === MANAGER_NO) throw new AppError('MANAGER_PROTECTED');
        if (dto.roleIds) await this.assertRolesBelongToShop(tx, shopId, dto.roleIds);

        const [after] = await tx
          .update(employees)
          .set({
            name: dto.name,
            status: dto.status,
            ...(dto.pin ? pinColumns(shopId, dto.pin) : {}),
            version: sql`${employees.version} + 1`,
            updatedAt: new Date(),
          })
          .where(and(mine, eq(employees.version, dto.version)))
          .returning();
        if (!after) throw new AppError('VERSION_CONFLICT');

        if (dto.roleIds) {
          await tx.delete(employeeRoles).where(eq(employeeRoles.employeeId, id));
          await tx.insert(employeeRoles).values(dto.roleIds.map((roleId) => ({ employeeId: id, roleId })));
        }
        const roleIds = (await tx.select().from(employeeRoles).where(eq(employeeRoles.employeeId, id))).map((l) => l.roleId);
        const view = this.view(after, roleIds);
        // The audit trail says THAT the PIN changed, never what it is.
        await this.audit.record(
          ctx,
          { action: 'employee.update', entity: 'employee', entityId: id, before: this.view(before, []), after: { ...view, pinChanged: Boolean(dto.pin) } },
          tx,
        );
        return view;
      });
      this.push.publish(shopId, 'employees.changed', { employeeId: id });
      return updated;
    } catch (e) {
      if (isUniqueViolation(e, 'employees_shop_pin')) throw new AppError('PIN_TAKEN');
      throw e;
    }
  }

  async remove(ctx: RequestContext, id: string) {
    const mine = and(eq(employees.id, id), eq(employees.shopId, ctx.shopId!));
    const [employee] = await this.db.select().from(employees).where(mine);
    if (!employee) throw new AppError('NOT_FOUND');
    if (employee.staffNo === MANAGER_NO) throw new AppError('MANAGER_PROTECTED');
    if (employee.status !== 'disabled') throw new AppError('EMPLOYEE_NOT_DISABLED');
    await this.db.delete(employees).where(mine);
    await this.audit.record(ctx, { action: 'employee.delete', entity: 'employee', entityId: id, before: this.view(employee, []) });
    this.push.publish(ctx.shopId!, 'employees.changed', { employeeId: id });
    return { deleted: true };
  }
}

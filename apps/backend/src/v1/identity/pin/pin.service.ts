import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { AppError } from '../../../common/app-error.js';
import { permissionCode } from '../permission/permissions.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { employeeRoles, employees } from '../../organization/employee/schemas/employee.schema.js';
import { terminals } from '../../organization/terminal/schemas/terminal.schema.js';
import { AuditService } from '../../platform/audit/audit.service.js';
import { PIN_OFFLINE_ITERATIONS, pinHmac } from '../auth/password.js';
import { roles } from '../role/schemas/role.schema.js';
import { pinAuthorisations } from './schemas/pin-authorisation.schema.js';

const MAX_WRONG_PINS = 5;
const LOCK_SECONDS = 60;
const AUTHORISATION_SECONDS = 120;

@Injectable()
export class PinService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly jwt: JwtService,
    private readonly audit: AuditService,
  ) {}

  // The permissions and discount limits an employee has through all of their roles.
  async grants(employeeId: string) {
    const rows = await this.db
      .select({ role: roles })
      .from(employeeRoles)
      .innerJoin(roles, eq(roles.id, employeeRoles.roleId))
      .where(eq(employeeRoles.employeeId, employeeId));
    const permissions = [...new Set(rows.flatMap((r) => r.role.permissions))];
    // With several roles the most generous limit wins; null means no limit.
    const most = (pick: (r: typeof roles.$inferSelect) => number | null) =>
      rows.length === 0 ? 0 : rows.some((r) => pick(r.role) === null) ? null : Math.max(...rows.map((r) => pick(r.role)!));
    return {
      permissions,
      discountLimits: {
        itemPercent: most((r) => r.itemDiscountPercent),
        itemAmount: most((r) => r.itemDiscountAmount),
        orderPercent: most((r) => r.orderDiscountPercent),
        orderAmount: most((r) => r.orderDiscountAmount),
      },
    };
  }

  // Find the enabled employee with this PIN in the shop. Counts wrong tries per terminal.
  private async identify(ctx: RequestContext, pin: string) {
    if (!ctx.shopId || !ctx.terminalId) throw new AppError('TERMINAL_NOT_BOUND');
    const [terminal] = await this.db.select().from(terminals).where(eq(terminals.id, ctx.terminalId));
    if (terminal!.pinLockedUntil && terminal!.pinLockedUntil > new Date()) throw new AppError('PIN_LOCKED');

    const [employee] = await this.db
      .select()
      .from(employees)
      .where(and(eq(employees.shopId, ctx.shopId), eq(employees.pinHmac, pinHmac(ctx.shopId, pin))));

    if (!employee) {
      const fails = terminal!.pinFailCount + 1;
      const lock = fails >= MAX_WRONG_PINS;
      await this.db
        .update(terminals)
        .set({ pinFailCount: lock ? 0 : fails, pinLockedUntil: lock ? new Date(Date.now() + LOCK_SECONDS * 1000) : null })
        .where(eq(terminals.id, terminal!.id));
      if (lock) await this.audit.record(ctx, { action: 'pin.locked', entity: 'terminal', entityId: terminal!.id });
      throw new AppError(lock ? 'PIN_LOCKED' : 'PIN_WRONG', { triesLeft: MAX_WRONG_PINS - fails });
    }
    if (terminal!.pinFailCount > 0) await this.db.update(terminals).set({ pinFailCount: 0 }).where(eq(terminals.id, terminal!.id));
    if (employee.status !== 'enabled') throw new AppError('EMPLOYEE_DISABLED');
    return employee;
  }

  // GET /pin/staff: everyone who works in this shop, as a terminal must know them to let them
  // sign in and to decide what they may do with no connection (OFF-03). Asked by a bound
  // terminal before anyone has typed a PIN, so it needs a terminal and no permission.
  // It carries the offline proof of each PIN (salt and verifier), never the PIN and never the
  // keyed hash the backend itself looks employees up by.
  async staff(ctx: RequestContext) {
    if (!ctx.shopId || !ctx.terminalId) throw new AppError('TERMINAL_NOT_BOUND');
    const all = await this.db.select().from(employees).where(eq(employees.shopId, ctx.shopId)).orderBy(employees.staffNo);
    return Promise.all(
      all.map(async (e) => ({
        id: e.id, staffNo: e.staffNo, name: e.name, status: e.status,
        ...(await this.grants(e.id)),
        pin: e.pinSalt && e.pinVerifier ? { salt: e.pinSalt, verifier: e.pinVerifier, iterations: PIN_OFFLINE_ITERATIONS } : null,
      })),
    );
  }

  // PIN page: who is this, and what may they do.
  async check(ctx: RequestContext, pin: string) {
    const employee = await this.identify(ctx, pin);
    const employeeToken = await this.jwt.signAsync({ sub: employee.id, shopId: ctx.shopId, typ: 'emp' }, { expiresIn: '16h' });
    return {
      employeeToken,
      employee: { id: employee.id, staffNo: employee.staffNo, name: employee.name },
      ...(await this.grants(employee.id)),
    };
  }

  // A senior employee types their PIN to allow one action by someone else.
  async authorise(ctx: RequestContext, pin: string, permission: string) {
    const authoriser = await this.identify(ctx, pin);
    const code = permissionCode(ctx.client, permission);
    const { permissions } = await this.grants(authoriser.id);
    if (!permissions.includes(code)) throw new AppError('NO_PERMISSION');
    const [row] = await this.db
      .insert(pinAuthorisations)
      .values({ shopId: ctx.shopId!, authorisedBy: authoriser.id, permission: code, expiresAt: new Date(Date.now() + AUTHORISATION_SECONDS * 1000) })
      .returning();
    await this.audit.record(ctx, { action: 'pin.authorise', entity: 'pin_authorisation', entityId: row!.id, after: { permission: code, authorisedBy: authoriser.staffNo } });
    return { authorisationId: row!.id, expiresAt: row!.expiresAt, authorisedBy: { staffNo: authoriser.staffNo, name: authoriser.name } };
  }

  // Use an authorisation. One UPDATE does the check and the "mark used" together,
  // so two requests can never both use the same authorisation.
  async consume(shopId: string, authorisationId: string, permissionCodeNeeded: string): Promise<boolean> {
    const used = await this.db
      .update(pinAuthorisations)
      .set({ usedAt: sql`now()` })
      .where(
        and(
          eq(pinAuthorisations.id, authorisationId),
          eq(pinAuthorisations.shopId, shopId),
          eq(pinAuthorisations.permission, permissionCodeNeeded),
          isNull(pinAuthorisations.usedAt),
          gt(pinAuthorisations.expiresAt, sql`now()`),
        ),
      )
      .returning({ id: pinAuthorisations.id });
    return used.length === 1;
  }
}

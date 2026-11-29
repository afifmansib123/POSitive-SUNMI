import { Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { AppError } from '../../common/app-error.js';
import type { RequestContext } from '../../common/request-context.js';
import { type Db, InjectDb } from '../../db/db.module.js';
import { permissionCode } from '../identity/permission/permissions.js';
import { PinService } from '../identity/pin/pin.service.js';
import { employees } from '../organization/employee/schemas/employee.schema.js';
import { terminals } from '../organization/terminal/schemas/terminal.schema.js';

// "Who did this, and were they allowed to?" for things that happen at a terminal.
//
// Online and offline get different answers to a failed check, and that difference is the whole
// design of this chapter (requirements section 10):
//   online   the thing has not happened yet       -> refuse it
//   offline  it happened hours ago, cash has moved -> record it, and say what was wrong with it
@Injectable()
export class ActorService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly pins: PinService,
  ) {}

  // The terminal the request came from. Everything in this chapter happens at one.
  async terminal(ctx: RequestContext) {
    if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
    if (!ctx.terminalId) throw new AppError('TERMINAL_NOT_BOUND');
    const [terminal] = await this.db.select().from(terminals).where(eq(terminals.id, ctx.terminalId));
    return terminal!;
  }

  // What this employee may do. null: no such employee in this shop.
  async grantsOf(shopId: string, employeeId: string) {
    const [employee] = await this.db.select({ id: employees.id }).from(employees).where(and(eq(employees.id, employeeId), eq(employees.shopId, shopId)));
    return employee ? this.pins.grants(employeeId) : null;
  }

  // Returns the problems found: none means allowed.
  //   online:  never returns a problem; it throws NO_PERMISSION instead.
  //   offline: returns 'employee_unknown' or 'no_permission' for the caller to record.
  async check(ctx: RequestContext, body: { employeeId: string; offline: boolean }, permission: string): Promise<string[]> {
    const code = permissionCode(ctx.client, permission);
    if (!body.offline) {
      // The PIN token says who is at the terminal right now. Nobody may act under another name.
      if (ctx.employeeId !== body.employeeId) throw new AppError('NO_PERMISSION', { permission: code });
      const { permissions } = await this.pins.grants(body.employeeId);
      if (!permissions.includes(code)) throw new AppError('NO_PERMISSION', { permission: code });
      return [];
    }
    const grants = await this.grantsOf(ctx.shopId!, body.employeeId);
    if (!grants) return ['employee_unknown'];
    return grants.permissions.includes(code) ? [] : ['no_permission'];
  }

  // The same question for things a manager can lend their permission to (refund, void):
  // allowed when the employee holds the permission, or when the request carries a manager's go-ahead.
  //   online:  an authorisationId from POST /pin/authorise, used up here. Without one: APPROVAL_REQUIRED.
  //   offline: the name of the manager whose PIN the terminal checked. If that person does not
  //            hold the permission, the problem 'approval_missing' is returned for the caller to record.
  async allowed(
    ctx: RequestContext,
    body: { employeeId: string; offline: boolean; approvals?: { permission: string; authorisationId?: string; approvedBy?: string }[] },
    permission: string,
  ): Promise<string[]> {
    const code = permissionCode(ctx.client, permission);
    const approval = body.approvals?.find((a) => a.permission === permission);
    if (!body.offline) {
      if (ctx.employeeId !== body.employeeId) throw new AppError('NO_PERMISSION', { permission: code });
      const { permissions } = await this.pins.grants(body.employeeId);
      if (permissions.includes(code)) return [];
      if (approval?.authorisationId && (await this.pins.consume(ctx.shopId!, approval.authorisationId, code))) return [];
      throw new AppError('APPROVAL_REQUIRED', { permission: code });
    }
    const grants = await this.grantsOf(ctx.shopId!, body.employeeId);
    if (!grants) return ['employee_unknown'];
    if (grants.permissions.includes(code)) return [];
    const approver = approval?.approvedBy ? await this.grantsOf(ctx.shopId!, approval.approvedBy) : null;
    return approver?.permissions.includes(code) ? [] : ['approval_missing'];
  }
}

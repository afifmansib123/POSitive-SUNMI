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
}

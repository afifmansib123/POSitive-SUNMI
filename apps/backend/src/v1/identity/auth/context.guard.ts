import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { and, eq } from 'drizzle-orm';
import { AppError } from '../../../common/app-error.js';
import { type Client, IS_PUBLIC, type RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { employees } from '../../organization/employee/schemas/employee.schema.js';
import { terminals } from '../../organization/terminal/schemas/terminal.schema.js';
import { accountShops } from './schemas/account.schema.js';

const CLIENTS: Record<string, Client> = { counter: 'POS', handheld: 'HANDHELD', web: 'WEB' };
const UUID = /^[0-9a-f-]{36}$/i;

// Runs before every request. It answers: who is calling, for which shop, from which device,
// and which employee is acting. The answer is put on req.ctx for everything after it.
//   Authorization: Bearer <account token>   who signed in
//   X-Shop-Id                               which shop
//   X-Device-Type                           counter | handheld | web
//   X-Terminal-Serial                       the Sunmi serial (POS only)
//   X-Employee-Token                        from the PIN check (POS only)
//
// A terminal that a manager activated (chapter 41) sends a token of its own instead of a
// person's. It is an account token like any other, of an account made for that one device,
// and it also names the terminal (`term`) and the number of its sign-in (`tv`). Such a token
// is good only together with that terminal's shop and serial, only while the number on the
// terminal's row is still the same, and only as the kind of device the row says it is: it can
// never speak as the back office, whatever header it sends.
@Injectable()
export class ContextGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    @InjectDb() private readonly db: Db,
  ) {}

  async canActivate(ec: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ec.getHandler(), ec.getClass()])) return true;
    const req = ec.switchToHttp().getRequest();
    const header = (name: string): string | undefined => {
      const v = req.headers[name];
      return typeof v === 'string' && v.length > 0 ? v : undefined;
    };

    // 1. The account
    const bearer = header('authorization')?.replace(/^Bearer /, '');
    const account = bearer ? await this.jwt.verifyAsync(bearer).catch(() => null) : null;
    if (!account || account.typ !== 'acc') throw new AppError('UNAUTHENTICATED');

    const ctx: RequestContext = {
      accountId: account.sub,
      client: CLIENTS[header('x-device-type') ?? 'web'] ?? 'WEB',
      isOwner: false,
    };
    const ownTerminal: string | undefined = typeof account.term === 'string' ? account.term : undefined;
    if (ownTerminal && !(header('x-shop-id') && header('x-terminal-serial'))) throw new AppError('TERMINAL_SIGNED_OUT');

    // 2. The shop: the account must be allowed in
    const shopId = header('x-shop-id');
    if (shopId) {
      if (!UUID.test(shopId)) throw new AppError('NO_SHOP_ACCESS');
      const [access] = await this.db
        .select()
        .from(accountShops)
        .where(and(eq(accountShops.accountId, ctx.accountId), eq(accountShops.shopId, shopId)));
      if (!access) throw new AppError('NO_SHOP_ACCESS');
      ctx.shopId = shopId;
      ctx.isOwner = access.isOwner;

      // 3. The terminal: must be bound to this shop
      const serial = header('x-terminal-serial');
      if (serial) {
        const [terminal] = await this.db
          .select({ id: terminals.id, deviceType: terminals.deviceType, tokenVersion: terminals.tokenVersion })
          .from(terminals)
          .where(and(eq(terminals.serial, serial), eq(terminals.shopId, shopId)));
        if (!terminal) throw new AppError('TERMINAL_NOT_BOUND');
        ctx.terminalId = terminal.id;
        if (ownTerminal) {
          if (terminal.id !== ownTerminal || terminal.tokenVersion !== account.tv) throw new AppError('TERMINAL_SIGNED_OUT');
          ctx.client = CLIENTS[terminal.deviceType] ?? 'POS';
        }
      }

      // 4. The employee: on the POS from the PIN token, on the web from the account
      const employeeToken = header('x-employee-token');
      if (employeeToken) {
        const emp = await this.jwt.verifyAsync(employeeToken).catch(() => null);
        if (!emp || emp.typ !== 'emp' || emp.shopId !== shopId) throw new AppError('UNAUTHENTICATED');
        ctx.employeeId = emp.sub;
      } else if (ctx.client === 'WEB') {
        const [emp] = await this.db
          .select({ id: employees.id })
          .from(employees)
          .where(and(eq(employees.shopId, shopId), eq(employees.accountId, ctx.accountId), eq(employees.status, 'enabled')));
        ctx.employeeId = emp?.id;
        // Whoever is not the owner is in a shop's back office as its employee. Disabled or
        // deleted, the account stays (other records name it) but this shop is closed to it:
        // without this line it could still read everything a request needs no permission for.
        if (!emp && !access.isOwner) throw new AppError('NO_SHOP_ACCESS');
      }
    }

    req.ctx = ctx;
    return true;
  }
}

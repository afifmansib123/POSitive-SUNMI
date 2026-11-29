import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AppError } from '../../../common/app-error.js';
import { REQUIRED_PERMISSION, type RequestContext } from '../../../common/request-context.js';
import { PinService } from '../pin/pin.service.js';
import { permissionCode } from './permissions.js';

// Runs after ContextGuard, on routes marked @RequirePermission('X').
// Allowed when: the caller owns the shop, or the acting employee has the permission,
// or the request carries a manager's one-time PIN authorisation for exactly this permission.
@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly pins: PinService,
  ) {}

  async canActivate(ec: ExecutionContext): Promise<boolean> {
    const needed = this.reflector.get<string>(REQUIRED_PERMISSION, ec.getHandler());
    if (!needed) return true;

    const req = ec.switchToHttp().getRequest();
    const ctx: RequestContext = req.ctx;
    if (!ctx?.shopId) throw new AppError('NO_SHOP_ACCESS');
    // The owner may do everything in the back office. On a POS the person acting is the
    // employee who typed the PIN, whoever's account the terminal is signed in with.
    if (ctx.isOwner && ctx.client === 'WEB') return true;

    const code = permissionCode(ctx.client, needed);
    if (ctx.employeeId) {
      const { permissions } = await this.pins.grants(ctx.employeeId);
      if (permissions.includes(code)) return true;
    }

    const authorisationId = req.headers['x-pin-authorisation'];
    if (typeof authorisationId === 'string') {
      if (/^[0-9a-f-]{36}$/i.test(authorisationId) && (await this.pins.consume(ctx.shopId, authorisationId, code))) return true;
      throw new AppError('PIN_AUTH_INVALID');
    }
    throw new AppError('NO_PERMISSION', { permission: code });
  }
}

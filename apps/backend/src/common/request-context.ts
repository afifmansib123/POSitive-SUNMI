import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';

export type Client = 'WEB' | 'POS' | 'HANDHELD';

// What the backend knows about the caller of this request.
export interface RequestContext {
  accountId: string;
  client: Client;
  shopId?: string;
  isOwner: boolean;
  terminalId?: string;
  employeeId?: string;
}

export const Ctx = createParamDecorator((_: unknown, ec: ExecutionContext): RequestContext => {
  return ec.switchToHttp().getRequest().ctx;
});

export const IS_PUBLIC = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC, true);

export const REQUIRED_PERMISSION = 'requiredPermission';
// @RequirePermission('STAFF_EDIT') checks WEB_STAFF_EDIT, POS_STAFF_EDIT or HANDHELD_STAFF_EDIT,
// depending on the client that sent the request.
export const RequirePermission = (permission: string) => SetMetadata(REQUIRED_PERMISSION, permission);

export const IDEMPOTENT = 'idempotent';
export const Idempotent = () => SetMetadata(IDEMPOTENT, true);

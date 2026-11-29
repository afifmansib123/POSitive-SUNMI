import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { z } from 'zod';
import { AppError } from '../../../common/app-error.js';
import { Ctx, Idempotent, type RequestContext, RequirePermission } from '../../../common/request-context.js';
import { ZodPipe } from '../../../common/zod.pipe.js';
import { PERMISSIONS } from '../permission/permissions.js';
import { type RoleDto, roleDto, updateRoleDto } from './dto/role.dto.js';
import { RoleService } from './role.service.js';

@Controller()
export class RoleController {
  constructor(private readonly roles: RoleService) {}

  @Get('permissions')
  catalogue() {
    return PERMISSIONS;
  }

  @Get('roles')
  list(@Ctx() ctx: RequestContext) {
    if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
    return this.roles.list(ctx.shopId);
  }

  @Post('roles')
  @Idempotent()
  @RequirePermission('ROLES_EDIT')
  create(@Ctx() ctx: RequestContext, @Body(new ZodPipe(roleDto)) dto: RoleDto) {
    return this.roles.create(ctx, dto);
  }

  @Patch('roles/:id')
  @RequirePermission('ROLES_EDIT')
  update(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateRoleDto)) dto: z.infer<typeof updateRoleDto>) {
    return this.roles.update(ctx, id, dto);
  }

  @Delete('roles/:id')
  @RequirePermission('ROLES_EDIT')
  remove(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.roles.remove(ctx, id);
  }
}

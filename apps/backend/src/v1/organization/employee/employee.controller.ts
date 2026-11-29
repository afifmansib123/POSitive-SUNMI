import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { AppError } from '../../../common/app-error.js';
import { Ctx, Idempotent, type RequestContext, RequirePermission } from '../../../common/request-context.js';
import { ZodPipe } from '../../../common/zod.pipe.js';
import { type CreateEmployeeDto, createEmployeeDto, type UpdateEmployeeDto, updateEmployeeDto } from './dto/employee.dto.js';
import { EmployeeService } from './employee.service.js';

@Controller('employees')
export class EmployeeController {
  constructor(private readonly employees: EmployeeService) {}

  @Get()
  @RequirePermission('STAFF_EDIT')
  list(@Ctx() ctx: RequestContext) {
    if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
    return this.employees.list(ctx.shopId);
  }

  @Post()
  @Idempotent()
  @RequirePermission('STAFF_EDIT')
  create(@Ctx() ctx: RequestContext, @Body(new ZodPipe(createEmployeeDto)) dto: CreateEmployeeDto) {
    return this.employees.create(ctx, dto);
  }

  @Patch(':id')
  @RequirePermission('STAFF_EDIT')
  update(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateEmployeeDto)) dto: UpdateEmployeeDto) {
    return this.employees.update(ctx, id, dto);
  }

  @Delete(':id')
  @RequirePermission('STAFF_EDIT')
  remove(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.employees.remove(ctx, id);
  }
}

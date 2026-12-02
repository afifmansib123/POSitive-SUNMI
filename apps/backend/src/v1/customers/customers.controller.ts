import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import { AppError } from '../../common/app-error.js';
import { Ctx, Idempotent, type RequestContext, RequirePermission } from '../../common/request-context.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { type AdjustCreditDto, adjustCreditDto, type CustomerDto, customerDto, type ImportCustomersDto, importCustomersDto, type ListCustomersDto, listCustomersDto, pageDto, type UpdateCustomerDto, updateCustomerDto } from './customer.dto.js';
import { CustomerService } from './customer.service.js';

const shop = (ctx: RequestContext) => {
  if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
  return ctx.shopId;
};
const Id = () => Param('id', ParseUUIDPipe);

// Reading needs a shop only: whoever sells may look a customer up. Adding and changing one
// needs CUSTOMERS_EDIT, which a cashier has. Changing a balance by hand needs
// STORE_CREDIT_ADJUST, which exists in the back office only and which a cashier has not.
// What a customer bought is GET /sales?customerId=.
@Controller('customers')
export class CustomersController {
  constructor(private readonly customers: CustomerService) {}

  @Get()
  list(@Ctx() ctx: RequestContext, @Query(new ZodPipe(listCustomersDto)) q: ListCustomersDto) {
    return this.customers.list(shop(ctx), q);
  }
  @Post() @Idempotent() @RequirePermission('CUSTOMERS_EDIT')
  create(@Ctx() ctx: RequestContext, @Body(new ZodPipe(customerDto)) dto: CustomerDto) {
    return this.customers.create(ctx, dto);
  }
  @Post('import') @Idempotent() @RequirePermission('CUSTOMERS_EDIT')
  import(@Ctx() ctx: RequestContext, @Body(new ZodPipe(importCustomersDto)) dto: ImportCustomersDto) {
    return this.customers.import(ctx, dto);
  }
  @Get(':id')
  get(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.customers.get(shop(ctx), id);
  }
  @Patch(':id') @RequirePermission('CUSTOMERS_EDIT')
  update(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(updateCustomerDto)) dto: UpdateCustomerDto) {
    return this.customers.update(ctx, id, dto);
  }
  @Delete(':id') @RequirePermission('CUSTOMERS_EDIT')
  remove(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.customers.remove(ctx, id);
  }

  @Get(':id/credit')
  ledger(@Ctx() ctx: RequestContext, @Id() id: string, @Query(new ZodPipe(pageDto)) q: z.infer<typeof pageDto>) {
    return this.customers.ledger(shop(ctx), id, q);
  }
  @Post(':id/credit') @Idempotent() @RequirePermission('STORE_CREDIT_ADJUST')
  adjust(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(adjustCreditDto)) dto: AdjustCreditDto) {
    return this.customers.adjust(ctx, id, dto);
  }
}

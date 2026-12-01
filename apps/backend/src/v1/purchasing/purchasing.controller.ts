import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { AppError } from '../../common/app-error.js';
import { Ctx, Idempotent, type RequestContext, RequirePermission } from '../../common/request-context.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { listOrdersDto, listReturnsDto, type OrderDto, orderDto, productSupplierDto, type SupplierReturnDto, supplierReturnDto, type ReceiveDto, receiveDto, type SupplierDto, supplierDto, type UpdateOrderDto, updateOrderDto, type UpdateSupplierDto, updateSupplierDto, versionDto } from './purchasing.dto.js';
import { PurchasingService } from './purchasing.service.js';
import { ReorderService } from './reorder.service.js';
import { SupplierReturnService } from './supplier-return.service.js';

const shop = (ctx: RequestContext) => {
  if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
  return ctx.shopId;
};
const Id = (name = 'id') => Param(name, ParseUUIDPipe);

// Reading needs a shop only. Whatever changes something needs STOCK_DOCUMENTS: an order ends in
// stock coming in, and whoever may write a stock-in may order and receive.
@Controller()
export class PurchasingController {
  constructor(
    private readonly purchasing: PurchasingService,
    private readonly reorder: ReorderService,
    private readonly returns: SupplierReturnService,
  ) {}

  @Get('suppliers')
  suppliers(@Ctx() ctx: RequestContext) {
    return this.purchasing.suppliers(shop(ctx));
  }
  @Post('suppliers') @Idempotent() @RequirePermission('STOCK_DOCUMENTS')
  createSupplier(@Ctx() ctx: RequestContext, @Body(new ZodPipe(supplierDto)) dto: SupplierDto) {
    return this.purchasing.createSupplier(ctx, dto);
  }
  @Patch('suppliers/:id') @RequirePermission('STOCK_DOCUMENTS')
  updateSupplier(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(updateSupplierDto)) dto: UpdateSupplierDto) {
    return this.purchasing.updateSupplier(ctx, id, dto);
  }
  @Delete('suppliers/:id') @RequirePermission('STOCK_DOCUMENTS')
  removeSupplier(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.purchasing.removeSupplier(ctx, id);
  }

  @Get('purchase-orders')
  orders(@Ctx() ctx: RequestContext, @Query(new ZodPipe(listOrdersDto)) q: z.infer<typeof listOrdersDto>) {
    return this.purchasing.orders(shop(ctx), q);
  }
  @Get('purchase-orders/:id')
  order(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.purchasing.order(shop(ctx), id);
  }
  @Post('purchase-orders') @Idempotent() @RequirePermission('STOCK_DOCUMENTS')
  createOrder(@Ctx() ctx: RequestContext, @Body(new ZodPipe(orderDto)) dto: OrderDto) {
    return this.purchasing.createOrder(ctx, dto);
  }
  @Patch('purchase-orders/:id') @RequirePermission('STOCK_DOCUMENTS')
  updateOrder(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(updateOrderDto)) dto: UpdateOrderDto) {
    return this.purchasing.updateOrder(ctx, id, dto);
  }
  // Creates nothing: answers 200, like ending a promotion.
  @Post('purchase-orders/:id/send') @HttpCode(200) @RequirePermission('STOCK_DOCUMENTS')
  send(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(versionDto)) dto: z.infer<typeof versionDto>) {
    return this.purchasing.setState(ctx, id, dto.version, 'sent');
  }
  @Post('purchase-orders/:id/cancel') @HttpCode(200) @RequirePermission('STOCK_DOCUMENTS')
  cancel(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(versionDto)) dto: z.infer<typeof versionDto>) {
    return this.purchasing.setState(ctx, id, dto.version, 'cancelled');
  }
  @Delete('purchase-orders/:id') @RequirePermission('STOCK_DOCUMENTS')
  removeOrder(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.purchasing.removeOrder(ctx, id);
  }
  // A receipt has an id its sender made, like every document that moves stock: sent twice, it
  // is stored once.
  @Put('purchase-orders/:id/receipts/:receiptId') @RequirePermission('STOCK_DOCUMENTS')
  receive(@Ctx() ctx: RequestContext, @Id() id: string, @Id('receiptId') receiptId: string, @Body(new ZodPipe(receiveDto)) dto: ReceiveDto) {
    return this.purchasing.receive(ctx, id, receiptId, dto);
  }

  // ---------- chapter 31: what to order, and goods going back ----------

  @Get('products/:id/supplier')
  supplierOf(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.reorder.supplierOf(shop(ctx), id);
  }
  // Whose product it is belongs to the product: the right to edit products.
  @Put('products/:id/supplier') @RequirePermission('PRODUCTS_EDIT')
  setSupplier(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(productSupplierDto)) dto: z.infer<typeof productSupplierDto>) {
    return this.reorder.setSupplier(ctx, id, dto.supplierId);
  }
  @Get('purchasing/reorder')
  suggestions(@Ctx() ctx: RequestContext) {
    return this.reorder.suggestions(shop(ctx));
  }
  @Post('purchasing/reorder/:supplierId/order') @Idempotent() @RequirePermission('STOCK_DOCUMENTS')
  draft(@Ctx() ctx: RequestContext, @Id('supplierId') supplierId: string) {
    return this.reorder.draft(ctx, supplierId);
  }
  @Get('supplier-returns')
  listReturns(@Ctx() ctx: RequestContext, @Query(new ZodPipe(listReturnsDto)) q: z.infer<typeof listReturnsDto>) {
    return this.returns.list(shop(ctx), q);
  }
  @Get('supplier-returns/:id')
  oneReturn(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.returns.get(shop(ctx), id);
  }
  @Put('supplier-returns/:id') @RequirePermission('STOCK_DOCUMENTS')
  putReturn(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(supplierReturnDto)) dto: SupplierReturnDto) {
    return this.returns.put(ctx, id, dto);
  }
}

import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { AppError } from '../../common/app-error.js';
import { Ctx, type RequestContext, RequirePermission } from '../../common/request-context.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { expiringDto, levelPatchDto, levelsSinceDto, listStockDto, type StockDocumentDto, stockDocumentDto } from './dto/stock.dto.js';
import { listTransfersDto, type ListTransfersDto, type ReceiveDto, receiveDto, type TransferDto, transferDto } from './dto/transfer.dto.js';
import { StockDocumentService } from './stock-document.service.js';
import { StockQueryService } from './stock-query.service.js';
import { TransferService } from './transfer.service.js';

const listDocumentsDto = z.object({
  type: z.enum(['in', 'out', 'loss', 'stocktake', 'opening']).optional(), status: z.enum(['held', 'submitted', 'wiped']).optional(),
  page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
const shop = (ctx: RequestContext) => {
  if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
  return ctx.shopId;
};
const Id = (name = 'id') => Param(name, ParseUUIDPipe);

// Reading stock needs a shop only: every terminal shows it. Stock documents need
// STOCK_DOCUMENTS (handheld and back office). They wait for a connection (OFF-02), so unlike
// sales they carry no `offline` field and the ordinary permission guard is enough.
@Controller()
export class StockController {
  constructor(
    private readonly documents: StockDocumentService,
    private readonly stock: StockQueryService,
    private readonly transfers: TransferService,
  ) {}

  @Get('stock')
  list(@Ctx() ctx: RequestContext, @Query(new ZodPipe(listStockDto)) q: z.infer<typeof listStockDto>) {
    return this.stock.list(shop(ctx), q);
  }
  @Get('stock/levels')
  levels(@Ctx() ctx: RequestContext, @Query(new ZodPipe(levelsSinceDto)) q: z.infer<typeof levelsSinceDto>) {
    return this.stock.levelsSince(shop(ctx), q.since, q.limit, q.cursor);
  }
  @Get('stock/expiring')
  expiring(@Ctx() ctx: RequestContext, @Query(new ZodPipe(expiringDto)) q: z.infer<typeof expiringDto>) {
    return this.stock.expiring(shop(ctx), q.days);
  }
  @Get('stock/:variantId')
  one(@Ctx() ctx: RequestContext, @Id('variantId') variantId: string) {
    return this.stock.one(shop(ctx), variantId);
  }
  @Get('stock/:variantId/movements')
  movements(@Ctx() ctx: RequestContext, @Id('variantId') variantId: string) {
    return this.stock.movements(shop(ctx), variantId);
  }
  @Get('stock/:variantId/batches')
  batches(@Ctx() ctx: RequestContext, @Id('variantId') variantId: string) {
    return this.stock.batches(shop(ctx), variantId);
  }
  // Sold out is marked at the till by whoever sells; the low-stock level is a stock keeper's.
  @Patch('stock/:variantId/sold-out') @RequirePermission('SELL')
  soldOut(@Ctx() ctx: RequestContext, @Id('variantId') variantId: string, @Body(new ZodPipe(levelPatchDto.pick({ soldOut: true }).required())) dto: { soldOut: boolean }) {
    return this.stock.patch(ctx, variantId, dto);
  }
  @Patch('stock/:variantId') @RequirePermission('STOCK_DOCUMENTS')
  patch(@Ctx() ctx: RequestContext, @Id('variantId') variantId: string, @Body(new ZodPipe(levelPatchDto)) dto: z.infer<typeof levelPatchDto>) {
    return this.stock.patch(ctx, variantId, dto);
  }

  @Get('stock-documents')
  listDocuments(@Ctx() ctx: RequestContext, @Query(new ZodPipe(listDocumentsDto)) q: z.infer<typeof listDocumentsDto>) {
    return this.documents.list(shop(ctx), q);
  }
  @Get('stock-documents/:id')
  getDocument(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.documents.get(shop(ctx), id);
  }
  @Put('stock-documents/:id') @RequirePermission('STOCK_DOCUMENTS')
  putDocument(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(stockDocumentDto)) dto: StockDocumentDto) {
    return this.documents.put(ctx, id, dto);
  }

  // ----- between the shops of one owner (chapter 39) -----
  // 'shops' is declared before ':id': a route is matched in the order it is written.
  @Get('stock-transfers/shops')
  transferShops(@Ctx() ctx: RequestContext) {
    return this.transfers.shops(shop(ctx));
  }
  @Get('stock-transfers')
  listTransfers(@Ctx() ctx: RequestContext, @Query(new ZodPipe(listTransfersDto)) q: ListTransfersDto) {
    return this.transfers.list(shop(ctx), q);
  }
  @Get('stock-transfers/:id')
  getTransfer(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.transfers.get(shop(ctx), id);
  }
  @Put('stock-transfers/:id') @RequirePermission('STOCK_DOCUMENTS')
  sendTransfer(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(transferDto)) dto: TransferDto) {
    return this.transfers.send(ctx, id, dto);
  }
  @Put('stock-transfers/:id/receive') @RequirePermission('STOCK_DOCUMENTS')
  receiveTransfer(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(receiveDto)) dto: ReceiveDto) {
    return this.transfers.receive(ctx, id, dto);
  }
  @Put('stock-transfers/:id/cancel') @RequirePermission('STOCK_DOCUMENTS')
  cancelTransfer(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.transfers.cancel(ctx, id);
  }
}

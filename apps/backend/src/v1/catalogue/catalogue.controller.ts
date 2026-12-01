import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { AppError } from '../../common/app-error.js';
import { Ctx, Idempotent, type RequestContext, RequirePermission } from '../../common/request-context.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { CategoryService } from './category/category.service.js';
import { importDto } from './import/import.dto.js';
import { ImportService } from './import/import.service.js';
import { BARCODE_PATTERN } from './product/barcode.js';
import {
  addVariantDto, barcodeDto, batchPriceDto, batchStatusDto, createProductDto, listProductsDto, updateProductDto, updateVariantDto,
} from './product/dto/product.dto.js';
import { ProductService } from './product/product.service.js';
import { CatalogueSyncService } from './sync/catalogue-sync.service.js';
import { UnitService } from './unit/unit.service.js';

const unitDto = z.object({
  name: z.string().trim().min(1).max(30),
  nameBn: z.string().trim().max(30).nullish(),
  symbol: z.string().trim().min(1).max(10),
  allowsDecimal: z.boolean().default(false),
  gramsPerUnit: z.number().int().min(1).max(1_000_000).nullish(),
});
const categoryDto = z.object({ name: z.string().trim().min(1).max(60), nameBn: z.string().trim().max(60).nullish(), vatItemId: z.uuid().nullish() });
const versioned = { version: z.number().int().min(1) };
const reorderDto = z.object({ ids: z.array(z.uuid()).min(1).max(500) });
const changesDto = z.object({ cursor: z.string().max(2000).optional(), limit: z.coerce.number().int().min(1).max(5000).default(2000) });

const shop = (ctx: RequestContext) => {
  if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
  return ctx.shopId;
};
const Id = (name = 'id') => Param(name, ParseUUIDPipe);

// Reading the catalogue needs a shop only: every employee and every terminal reads it.
// Changing it needs PRODUCTS_EDIT.
@Controller()
export class CatalogueController {
  constructor(
    private readonly units: UnitService,
    private readonly categories: CategoryService,
    private readonly products: ProductService,
    private readonly sync: CatalogueSyncService,
    private readonly imports: ImportService,
  ) {}

  // ----- sync -----
  @Get('catalogue/changes')
  changes(@Ctx() ctx: RequestContext, @Query(new ZodPipe(changesDto)) q: z.infer<typeof changesDto>) {
    return this.sync.changes(shop(ctx), q.cursor, q.limit);
  }

  @Get('catalogue/lookup/:code')
  lookup(@Ctx() ctx: RequestContext, @Param('code') code: string) {
    if (!BARCODE_PATTERN.test(code)) throw new AppError('NOT_FOUND');
    return this.products.lookup(shop(ctx), code);
  }

  // ----- units -----
  @Get('units')
  listUnits(@Ctx() ctx: RequestContext) {
    return this.units.list(shop(ctx));
  }
  @Post('units') @Idempotent() @RequirePermission('PRODUCTS_EDIT')
  createUnit(@Ctx() ctx: RequestContext, @Body(new ZodPipe(unitDto)) dto: z.infer<typeof unitDto>) {
    return this.units.create(ctx, dto);
  }
  @Patch('units/:id') @RequirePermission('PRODUCTS_EDIT')
  updateUnit(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(unitDto.partial().extend(versioned))) dto: any) {
    return this.units.update(ctx, id, dto);
  }
  @Delete('units/:id') @RequirePermission('PRODUCTS_EDIT')
  removeUnit(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.units.remove(ctx, id);
  }

  // ----- categories -----
  @Get('categories')
  listCategories(@Ctx() ctx: RequestContext) {
    return this.categories.list(shop(ctx));
  }
  @Post('categories') @Idempotent() @RequirePermission('PRODUCTS_EDIT')
  createCategory(@Ctx() ctx: RequestContext, @Body(new ZodPipe(categoryDto)) dto: z.infer<typeof categoryDto>) {
    return this.categories.create(ctx, dto);
  }
  @Put('categories/order') @RequirePermission('PRODUCTS_EDIT')
  reorder(@Ctx() ctx: RequestContext, @Body(new ZodPipe(reorderDto)) dto: z.infer<typeof reorderDto>) {
    return this.categories.reorder(ctx, dto.ids);
  }
  @Patch('categories/:id') @RequirePermission('PRODUCTS_EDIT')
  updateCategory(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(categoryDto.partial().extend(versioned))) dto: any) {
    return this.categories.update(ctx, id, dto);
  }
  @Delete('categories/:id') @RequirePermission('PRODUCTS_EDIT')
  removeCategory(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.categories.remove(ctx, id);
  }

  // ----- products -----
  @Get('products')
  listProducts(@Ctx() ctx: RequestContext, @Query(new ZodPipe(listProductsDto)) q: z.infer<typeof listProductsDto>) {
    return this.products.list(shop(ctx), q);
  }
  @Post('products/batch/price') @RequirePermission('PRODUCTS_EDIT')
  batchPrice(@Ctx() ctx: RequestContext, @Body(new ZodPipe(batchPriceDto)) dto: z.infer<typeof batchPriceDto>) {
    return this.products.batchPrice(ctx, dto.items);
  }
  @Post('products/batch/status') @RequirePermission('PRODUCTS_EDIT')
  batchStatus(@Ctx() ctx: RequestContext, @Body(new ZodPipe(batchStatusDto)) dto: z.infer<typeof batchStatusDto>) {
    return this.products.batchStatus(ctx, dto.productIds, dto.status);
  }
  // The shop's own list, as rows of text (chapter 23). The check keeps nothing and answers 200;
  // the import is safe to repeat twice over: by its key, and because a row that is found is not made again.
  @Post('products/import/check') @HttpCode(200) @RequirePermission('PRODUCTS_EDIT')
  checkImport(@Ctx() ctx: RequestContext, @Body(new ZodPipe(importDto)) dto: z.infer<typeof importDto>) {
    return this.imports.check(ctx, dto);
  }
  @Post('products/import') @Idempotent() @RequirePermission('PRODUCTS_EDIT')
  import(@Ctx() ctx: RequestContext, @Body(new ZodPipe(importDto)) dto: z.infer<typeof importDto>) {
    return this.imports.import(ctx, dto);
  }
  @Get('products/imports')
  listImports(@Ctx() ctx: RequestContext) {
    return this.imports.list(shop(ctx));
  }
  @Delete('products/imports/:id') @RequirePermission('PRODUCTS_EDIT')
  wipeImport(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.imports.wipe(ctx, id);
  }
  @Get('products/:id')
  getProduct(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.products.get(shop(ctx), id);
  }
  @Post('products') @Idempotent() @RequirePermission('PRODUCTS_EDIT')
  createProduct(@Ctx() ctx: RequestContext, @Body(new ZodPipe(createProductDto)) dto: z.infer<typeof createProductDto>) {
    return this.products.create(ctx, dto);
  }
  @Patch('products/:id') @RequirePermission('PRODUCTS_EDIT')
  updateProduct(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(updateProductDto)) dto: z.infer<typeof updateProductDto>) {
    return this.products.update(ctx, id, dto);
  }
  @Delete('products/:id') @RequirePermission('PRODUCTS_EDIT')
  removeProduct(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.products.remove(ctx, id);
  }

  // ----- variants and barcodes -----
  @Post('products/:id/variants') @Idempotent() @RequirePermission('PRODUCTS_EDIT')
  addVariant(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(addVariantDto)) dto: z.infer<typeof addVariantDto>) {
    return this.products.addVariant(ctx, id, dto);
  }
  @Patch('variants/:id') @RequirePermission('PRODUCTS_EDIT')
  updateVariant(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(updateVariantDto)) dto: z.infer<typeof updateVariantDto>) {
    return this.products.updateVariant(ctx, id, dto);
  }
  @Delete('variants/:id') @RequirePermission('PRODUCTS_EDIT')
  removeVariant(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.products.removeVariant(ctx, id);
  }
  @Post('variants/:id/barcodes') @Idempotent() @RequirePermission('PRODUCTS_EDIT')
  addBarcode(@Ctx() ctx: RequestContext, @Id() id: string, @Body(new ZodPipe(barcodeDto)) dto: z.infer<typeof barcodeDto>) {
    return this.products.addBarcode(ctx, id, dto);
  }
  @Delete('barcodes/:id') @RequirePermission('PRODUCTS_EDIT')
  removeBarcode(@Ctx() ctx: RequestContext, @Id() id: string) {
    return this.products.removeBarcode(ctx, id);
  }
}

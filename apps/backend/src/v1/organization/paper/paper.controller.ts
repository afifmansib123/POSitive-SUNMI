import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Put, Query, Res } from '@nestjs/common';
import { PICTURE_USES, STATION_COPIES_MAX, TEMPLATE_DOCUMENTS, TEMPLATE_QR_MAX, TEMPLATE_TEXT_MAX } from '@positive/documents';
import type { Response } from 'express';
import { z } from 'zod';
import { AppError } from '../../../common/app-error.js';
import { Ctx, type RequestContext, RequirePermission } from '../../../common/request-context.js';
import { ZodPipe } from '../../../common/zod.pipe.js';
import { PaperService } from './paper.service.js';
import { PictureService } from './picture.service.js';

// A text of a template: null takes it off the paper, an empty one is refused (chapter 25's rule).
const text = (max: number) => z.string().trim().min(1).max(max).nullable();
const templateDto = z.strictObject({
  logo: z.boolean(),
  header: text(TEMPLATE_TEXT_MAX),
  footer: text(TEMPLATE_TEXT_MAX),
  hidden: z.array(z.string().max(20)).max(10),
  footPictureId: z.uuid().nullable(),
  footQr: text(TEMPLATE_QR_MAX),
  version: z.number().int().min(0),
});
const which = z.object({ document: z.enum(TEMPLATE_DOCUMENTS), paper: z.enum(['58', '80']).transform((p) => Number(p) as 58 | 80) });

const copies = (min: number) => z.number().int().min(min).max(STATION_COPIES_MAX);
const stationDto = z.strictObject({
  name: z.string().trim().min(1).max(60),
  rules: z.strictObject({
    sale: z.strictObject({ auto: z.boolean(), copies: copies(1) }),
    credit_note: z.strictObject({ copies: copies(1) }),
    shift: z.strictObject({ copies: copies(0) }),
  }),
  version: z.number().int().min(0),
});

const uploadDto = z.object({ use: z.enum(PICTURE_USES), name: z.string().trim().min(1).max(120) });
const moveDto = z.strictObject({ sortOrder: z.number().int().min(0).max(1000), version: z.number().int().min(1) });

// Chapter 29. Reading needs no permission beyond belonging to the shop (the guard has seen to
// that): a terminal reads all of it. Changing any of it is changing how the shop is set up.
@Controller()
export class PaperController {
  constructor(private readonly paper: PaperService, private readonly pictures: PictureService) {}

  // ----- what a terminal fetches -----
  @Get('paper/current')
  current(@Ctx() ctx: RequestContext) {
    if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
    return this.paper.current(ctx);
  }

  // ----- pictures -----
  @Get('pictures')
  list(@Ctx() ctx: RequestContext) {
    if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
    return this.pictures.list(ctx.shopId);
  }

  // The body IS the file (app.setup.ts reads it as bytes); what it is for and what it was
  // called are in the address. PUT under an id of the sender's: safe to say twice.
  @Put('pictures/:id')
  @RequirePermission('SETTINGS_EDIT')
  upload(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Query(new ZodPipe(uploadDto)) q: z.infer<typeof uploadDto>, @Body() body: Buffer) {
    return this.pictures.put(ctx, id, q.use, q.name, body);
  }

  // The picture itself, as a browser's <img> wants it. Not wrapped like every other answer.
  // "private": the shop's own people may keep it, nothing between them and us may.
  @Get('pictures/:id/content')
  async content(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
    const { contentType, bytes } = await this.pictures.content(ctx.shopId, id);
    res.status(200).set({ 'Content-Type': contentType, 'Content-Length': String(bytes.length), 'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' }).end(bytes);
  }

  // The same picture as text, for a terminal: its requests are JSON through one function
  // (api.ts), and what arrives is written to a file on the device.
  @Get('pictures/:id/data')
  async data(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
    const { contentType, bytes } = await this.pictures.content(ctx.shopId, id);
    return { id, contentType, base64: bytes.toString('base64') };
  }

  @Patch('pictures/:id')
  @RequirePermission('SETTINGS_EDIT')
  move(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(moveDto)) dto: z.infer<typeof moveDto>) {
    return this.pictures.move(ctx, id, dto.sortOrder, dto.version);
  }

  @Delete('pictures/:id')
  @RequirePermission('SETTINGS_EDIT')
  remove(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.pictures.remove(ctx, id);
  }

  // ----- templates -----
  @Get('receipt-templates')
  templates(@Ctx() ctx: RequestContext) {
    if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
    return this.paper.templates(ctx.shopId);
  }

  @Put('receipt-templates/:document/:paper')
  @RequirePermission('SETTINGS_EDIT')
  saveTemplate(@Ctx() ctx: RequestContext, @Param(new ZodPipe(which)) p: z.infer<typeof which>, @Body(new ZodPipe(templateDto)) dto: z.infer<typeof templateDto>) {
    return this.paper.saveTemplate(ctx, p.document, p.paper, dto);
  }

  @Delete('receipt-templates/:document/:paper')
  @RequirePermission('SETTINGS_EDIT')
  restoreTemplate(@Ctx() ctx: RequestContext, @Param(new ZodPipe(which)) p: z.infer<typeof which>) {
    return this.paper.restoreTemplate(ctx, p.document, p.paper);
  }

  // ----- stations -----
  @Get('receipt-stations')
  stations(@Ctx() ctx: RequestContext) {
    if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
    return this.paper.stations(ctx.shopId);
  }

  @Put('receipt-stations/:id')
  @RequirePermission('SETTINGS_EDIT')
  saveStation(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(stationDto)) dto: z.infer<typeof stationDto>) {
    return this.paper.saveStation(ctx, id, dto);
  }

  @Delete('receipt-stations/:id')
  @RequirePermission('SETTINGS_EDIT')
  removeStation(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.paper.removeStation(ctx, id);
  }
}

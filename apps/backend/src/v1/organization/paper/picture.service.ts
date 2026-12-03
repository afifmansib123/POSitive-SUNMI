import { Inject, Injectable, Logger } from '@nestjs/common';
import { PICTURE_LIMITS, pictureInfo, type PictureUse } from '@positive/documents';
import { and, asc, eq, sql } from 'drizzle-orm';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { AuditService } from '../../platform/audit/audit.service.js';
import { PushService } from '../../platform/push/push.service.js';
import { shops } from '../shop/schemas/shop.schema.js';
import { PICTURE_STORE, type PictureStore } from './picture-store.js';
import { type Picture, pictures, receiptTemplates } from './schemas/paper.schema.js';

// A picture as it is listed. Where its bytes are kept is nobody's business but this file's.
const listed = (picture: Picture) => { const { storageKey: _key, shopId: _shop, ...p } = picture; return p; };
export type ListedPicture = ReturnType<typeof listed>;

@Injectable()
export class PictureService {
  private readonly logger = new Logger('Pictures');
  constructor(
    @InjectDb() private readonly db: Db,
    @Inject(PICTURE_STORE) private readonly store: PictureStore,
    private readonly audit: AuditService,
    private readonly push: PushService,
  ) {}

  async list(shopId: string) {
    return (await this.db.select().from(pictures).where(eq(pictures.shopId, shopId)).orderBy(asc(pictures.use), asc(pictures.sortOrder), asc(pictures.createdAt), asc(pictures.id))).map(listed);
  }

  // A picture is handed over whole, under an id its sender made: the same id again changes
  // nothing and answers with what is stored (a page that did not hear the first answer).
  //
  // The order: judged, kept in the store, then written down. The bytes go first because a row
  // without its bytes would be a picture every terminal tries to fetch and cannot; bytes
  // without a row are only an unused file, which is removed again when the row cannot be written.
  async put(ctx: RequestContext, id: string, use: PictureUse, name: string, bytes: Buffer) {
    const shopId = ctx.shopId!;
    const [existing] = await this.db.select().from(pictures).where(eq(pictures.id, id));
    if (existing) {
      if (existing.shopId !== shopId) throw new AppError('NOT_FOUND');
      return listed(existing);
    }
    // What the file is, is read from the file. An SVG, a GIF or a page of script named
    // "logo.png" is not a picture here.
    const info = Buffer.isBuffer(bytes) ? pictureInfo(bytes) : null;
    if (!info) throw new AppError('PICTURE_NOT_A_PICTURE');
    const limit = PICTURE_LIMITS[use];
    if (bytes.length > limit.bytes) throw new AppError('PICTURE_TOO_LARGE', [{ path: 'bytes', message: `at most ${limit.bytes} bytes for ${use}` }]);

    const [shop] = await this.db.select({ code: shops.code }).from(shops).where(eq(shops.id, shopId));
    const storageKey = `positive/${shop!.code}/${id}.${info.type === 'image/png' ? 'png' : 'jpg'}`;
    await this.store.put(storageKey, bytes, info.type).catch((e: Error) => { this.logger.warn(`store put: ${e.message}`); throw new AppError('PICTURES_UNAVAILABLE'); });

    try {
      const { picture, replaced } = await this.db.transaction(async (tx) => {
        // Two uploads at one moment must not both find room for "one more": they take turns,
        // per shop. (Not the shop's row: sales hold a share of that.)
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'pictures:' + shopId}))`);
        const same = await tx.select().from(pictures).where(and(eq(pictures.shopId, shopId), eq(pictures.use, use))).orderBy(asc(pictures.sortOrder));
        let replaced: Picture[] = [];
        if (same.length >= limit.count) {
          // Where there is only ever one (the logo, the payment background), a new one takes
          // the old one's place. Where there are several, the person decides which goes.
          if (limit.count !== 1) throw new AppError('PICTURE_LIMIT');
          replaced = same;
          await tx.delete(pictures).where(and(eq(pictures.shopId, shopId), eq(pictures.use, use)));
        }
        const sortOrder = replaced.length ? 1 : (same.at(-1)?.sortOrder ?? 0) + 1;
        const [picture] = await tx.insert(pictures).values({ id, shopId, use, name, contentType: info.type, bytes: bytes.length, width: info.width, height: info.height, sortOrder, storageKey }).returning();
        await this.audit.record(ctx, { action: 'picture.add', entity: 'picture', entityId: id, after: listed(picture!), ...(replaced.length ? { before: replaced.map(listed) } : {}) }, tx);
        return { picture: picture!, replaced };
      });
      for (const old of replaced) await this.forget(old.storageKey);
      this.push.publish(shopId, 'paper.changed', { pictureId: id });
      return listed(picture);
    } catch (e) {
      // Said twice at the same moment: the other request wrote the row, with these same bytes
      // under this same key. Answer with it, and leave the file alone.
      const [stored] = await this.db.select().from(pictures).where(and(eq(pictures.id, id), eq(pictures.shopId, shopId)));
      if (stored) return listed(stored);
      await this.forget(storageKey);
      throw e;
    }
  }

  // The bytes, for someone of the shop: a page of the back office, a terminal.
  async content(shopId: string, id: string) {
    const [picture] = await this.db.select().from(pictures).where(and(eq(pictures.id, id), eq(pictures.shopId, shopId)));
    if (!picture) throw new AppError('NOT_FOUND');
    const bytes = await this.store.get(picture.storageKey).catch((e: Error) => { this.logger.warn(`store get: ${e.message}`); throw new AppError('PICTURES_UNAVAILABLE'); });
    if (!bytes) throw new AppError('NOT_FOUND');
    return { contentType: picture.contentType, bytes };
  }

  // The order the customer's display shows its pictures in.
  async move(ctx: RequestContext, id: string, sortOrder: number, version: number) {
    const mine = and(eq(pictures.id, id), eq(pictures.shopId, ctx.shopId!));
    const [after] = await this.db.update(pictures).set({ sortOrder, version: sql`${pictures.version} + 1`, updatedAt: new Date() }).where(and(mine, eq(pictures.version, version))).returning();
    if (!after) {
      const [exists] = await this.db.select({ id: pictures.id }).from(pictures).where(mine);
      throw new AppError(exists ? 'VERSION_CONFLICT' : 'NOT_FOUND');
    }
    await this.audit.record(ctx, { action: 'picture.move', entity: 'picture', entityId: id, after: { sortOrder } });
    this.push.publish(ctx.shopId!, 'paper.changed', { pictureId: id });
    return listed(after);
  }

  async remove(ctx: RequestContext, id: string) {
    const shopId = ctx.shopId!;
    const gone = await this.db.transaction(async (tx) => {
      const [picture] = await tx.select().from(pictures).where(and(eq(pictures.id, id), eq(pictures.shopId, shopId))).for('update');
      if (!picture) throw new AppError('NOT_FOUND');
      // A template that prints it would print a hole. The person takes it off the template first.
      const [used] = await tx.select({ document: receiptTemplates.document, paper: receiptTemplates.paper }).from(receiptTemplates).where(eq(receiptTemplates.footPictureId, id));
      if (used) throw new AppError('PICTURE_IN_USE', [{ path: 'template', message: `${used.document} ${used.paper}` }]);
      await tx.delete(pictures).where(eq(pictures.id, id));
      await this.audit.record(ctx, { action: 'picture.remove', entity: 'picture', entityId: id, before: listed(picture) }, tx);
      return picture;
    });
    await this.forget(gone.storageKey);
    this.push.publish(shopId, 'paper.changed', { pictureId: id });
    return { deleted: true };
  }

  // The row is gone; the bytes should follow. When the store does not answer they stay behind
  // as a file nothing points to, which costs a few kilobytes and breaks nothing: said in the
  // log, never to the person.
  private async forget(storageKey: string) {
    await this.store.remove(storageKey).catch((e: Error) => this.logger.warn(`left behind in the store: ${storageKey} (${e.message})`));
  }
}

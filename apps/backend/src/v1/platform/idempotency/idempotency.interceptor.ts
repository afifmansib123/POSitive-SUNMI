import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { and, eq } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { catchError, from, mergeMap, switchMap, throwError } from 'rxjs';
import { AppError } from '../../../common/app-error.js';
import { IDEMPOTENT } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { idempotencyKeys } from './schemas/idempotency-key.schema.js';

// For routes marked @Idempotent(): the client sends an Idempotency-Key header it made up.
// The first request runs. A repeat with the same key gets the first answer back
// and nothing is created twice.
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    @InjectDb() private readonly db: Db,
  ) {}

  intercept(ec: ExecutionContext, next: CallHandler) {
    if (!this.reflector.get<boolean>(IDEMPOTENT, ec.getHandler())) return next.handle();

    const req = ec.switchToHttp().getRequest();
    const key = req.headers['idempotency-key'];
    if (typeof key !== 'string' || key.length < 8 || key.length > 80) {
      throw new AppError('VALIDATION', [{ path: 'Idempotency-Key', message: 'header required (8-80 characters)' }]);
    }
    const scope: string = req.ctx?.shopId ?? req.ctx?.accountId ?? 'public';
    const requestHash = createHash('sha256')
      .update(`${req.method} ${req.path} ${JSON.stringify(req.body ?? {})}`)
      .digest('hex');
    const where = and(eq(idempotencyKeys.scope, scope), eq(idempotencyKeys.key, key));

    // Try to claim the key. Only one request can insert the row; the database decides who.
    const claim = this.db
      .insert(idempotencyKeys)
      .values({ scope, key, requestHash, status: 'in_progress' })
      .onConflictDoNothing()
      .returning();

    return from(claim).pipe(
      switchMap(([claimed]) => {
        if (!claimed) return from(this.replay(where, requestHash));
        return next.handle().pipe(
          mergeMap(async (body) => {
            await this.db
              .update(idempotencyKeys)
              .set({ status: 'done', responseStatus: 200, responseBody: body ?? null })
              .where(where);
            return body;
          }),
          // The request failed: free the key so the client can try again.
          catchError((err) => from(this.db.delete(idempotencyKeys).where(where)).pipe(switchMap(() => throwError(() => err)))),
        );
      }),
    );
  }

  private async replay(where: ReturnType<typeof and>, requestHash: string) {
    const [row] = await this.db.select().from(idempotencyKeys).where(where);
    if (!row || row.status === 'in_progress') throw new AppError('DUPLICATE_IN_PROGRESS');
    if (row.requestHash !== requestHash) throw new AppError('IDEMPOTENCY_KEY_REUSED');
    return row.responseBody;
  }
}

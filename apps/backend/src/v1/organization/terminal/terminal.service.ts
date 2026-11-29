import { Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { accountShops } from '../../identity/auth/schemas/account.schema.js';
import { AuditService } from '../../platform/audit/audit.service.js';
import { PushService } from '../../platform/push/push.service.js';
import { shops } from '../shop/schemas/shop.schema.js';
import { terminals } from './schemas/terminal.schema.js';

@Injectable()
export class TerminalService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly push: PushService,
  ) {}

  list(shopId: string) {
    return this.db.select().from(terminals).where(eq(terminals.shopId, shopId)).orderBy(terminals.code);
  }

  // Bind a device to the shop. It gets the next free code: T1, T2, ...
  // A code is never given out twice, even after a terminal is replaced,
  // because the code is part of that terminal's invoice numbers.
  async bind(ctx: RequestContext, dto: { serial: string; name: string; deviceType: 'counter' | 'handheld' }) {
    const shopId = ctx.shopId!;
    return this.db.transaction(async (tx) => {
      // Lock the shop row so two binds at the same moment cannot take the same code.
      await tx.execute(sql`select id from shops where id = ${shopId} for update`);
      const [{ count }] = (await tx.select({ count: sql<number>`count(*)::int` }).from(terminals).where(eq(terminals.shopId, shopId))) as [{ count: number }];
      const [terminal] = await tx
        .insert(terminals)
        .values({ shopId, ...dto, code: `T${count + 1}` })
        .onConflictDoNothing({ target: terminals.serial })
        .returning();
      if (!terminal) throw new AppError('SERIAL_TAKEN');
      await this.audit.record(ctx, { action: 'terminal.bind', entity: 'terminal', entityId: terminal.id, after: terminal }, tx);
      return terminal;
    }).then((t) => {
      this.push.publish(shopId, 'terminals.changed', { terminalId: t.id });
      return t;
    });
  }

  // "Which shop does this device belong to?" Asked by the POS right after sign-in.
  async bySerial(accountId: string, serial: string) {
    const [row] = await this.db
      .select({ terminal: terminals, shop: shops })
      .from(terminals)
      .innerJoin(shops, eq(shops.id, terminals.shopId))
      .innerJoin(accountShops, and(eq(accountShops.shopId, shops.id), eq(accountShops.accountId, accountId)))
      .where(eq(terminals.serial, serial));
    // Unknown serial and "bound to a shop you cannot enter" give the same answer.
    if (!row) throw new AppError('TERMINAL_NOT_BOUND');
    return row;
  }

  async rename(ctx: RequestContext, id: string, name: string, version: number) {
    const [after] = await this.db
      .update(terminals)
      .set({ name, version: sql`${terminals.version} + 1`, updatedAt: new Date() })
      .where(and(eq(terminals.id, id), eq(terminals.shopId, ctx.shopId!), eq(terminals.version, version)))
      .returning();
    if (!after) {
      const [exists] = await this.db.select({ id: terminals.id }).from(terminals).where(and(eq(terminals.id, id), eq(terminals.shopId, ctx.shopId!)));
      throw new AppError(exists ? 'VERSION_CONFLICT' : 'NOT_FOUND');
    }
    await this.audit.record(ctx, { action: 'terminal.rename', entity: 'terminal', entityId: id, after: { name } });
    this.push.publish(ctx.shopId!, 'terminals.changed', { terminalId: id });
    return after;
  }
}

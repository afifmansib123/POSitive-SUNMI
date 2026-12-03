import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { isOlder } from '@positive/documents';
import { and, desc, eq, sql } from 'drizzle-orm';
import { env } from '../../../config/env.js';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { accounts, accountShops } from '../../identity/auth/schemas/account.schema.js';
import { sequenceReport } from '../../sales/sequence.js';
import { AuditService } from '../../platform/audit/audit.service.js';
import { PushService } from '../../platform/push/push.service.js';
import { shops } from '../shop/schemas/shop.schema.js';
import { receiptStations } from '../paper/schemas/paper.schema.js';
import { terminalErrors, terminals } from './schemas/terminal.schema.js';

export interface Hello { appVersion: string; waiting: number; waitingSince?: string | null; errors: { id: string; at: string; fatal: boolean; message: string; stack?: string }[] }
const DAY_MS = 24 * 3_600_000;

@Injectable()
export class TerminalService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly push: PushService,
    private readonly jwt: JwtService,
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

  // What a person may change about a terminal: what it is called, and the receipt station it
  // prints by (chapter 29; null: none). What is not sent stays as it is.
  async edit(ctx: RequestContext, id: string, dto: { name?: string; stationId?: string | null; version: number }) {
    const shopId = ctx.shopId!;
    const { version, ...patch } = dto;
    if (patch.stationId) {
      // A station of this shop. Another shop's and one that does not exist: the same answer.
      const [station] = await this.db.select({ id: receiptStations.id }).from(receiptStations).where(and(eq(receiptStations.id, patch.stationId), eq(receiptStations.shopId, shopId)));
      if (!station) throw new AppError('VALIDATION', [{ path: 'stationId', message: 'not a station of this shop' }]);
    }
    const [after] = await this.db
      .update(terminals)
      .set({ ...patch, version: sql`${terminals.version} + 1`, updatedAt: new Date() })
      .where(and(eq(terminals.id, id), eq(terminals.shopId, shopId), eq(terminals.version, version)))
      .returning();
    if (!after) {
      const [exists] = await this.db.select({ id: terminals.id }).from(terminals).where(and(eq(terminals.id, id), eq(terminals.shopId, shopId)));
      throw new AppError(exists ? 'VERSION_CONFLICT' : 'NOT_FOUND');
    }
    if (patch.name !== undefined) await this.audit.record(ctx, { action: 'terminal.rename', entity: 'terminal', entityId: id, after: { name: patch.name } });
    if (patch.stationId !== undefined) await this.audit.record(ctx, { action: 'terminal.station', entity: 'terminal', entityId: id, after: { stationId: patch.stationId } });
    this.push.publish(shopId, 'terminals.changed', { terminalId: id });
    // Which station a terminal has is part of what it fetches about paper.
    if (patch.stationId !== undefined) this.push.publish(shopId, 'paper.changed', { terminalId: id });
    return after;
  }

  // ---------- the terminal's own sign-in (chapter 41) ----------

  // A manager, signed in on the device as themselves, makes it a terminal of the shop: the
  // answer is a token the device keeps. It does not expire; it stops working when someone
  // activates the device again or signs it out, because both raise `tokenVersion`.
  //
  // The token is of an account made for this one device: it can enter this shop only, owns
  // nothing, and has no phone, e-mail or usable password, so nobody can sign in as it. That
  // keeps the rule of the whole backend (a request comes from an account that may enter the
  // shop) without a second kind of caller.
  // The token is in this answer and nowhere else: not in the audit trail, not in a log.
  async activate(ctx: RequestContext, id: string) {
    const shopId = ctx.shopId!;
    const issued = await this.db.transaction(async (tx) => {
      const [terminal] = await tx.select().from(terminals).where(and(eq(terminals.id, id), eq(terminals.shopId, shopId))).for('update');
      if (!terminal) throw new AppError('NOT_FOUND');
      let deviceAccountId = terminal.deviceAccountId;
      if (!deviceAccountId) {
        const [account] = await tx.insert(accounts).values({ name: `Terminal ${terminal.serial}`, passwordHash: '-' }).returning({ id: accounts.id });
        deviceAccountId = account!.id;
        await tx.insert(accountShops).values({ accountId: deviceAccountId, shopId, isOwner: false });
      }
      const [after] = await tx.update(terminals)
        .set({ deviceAccountId, tokenVersion: terminal.tokenVersion + 1, activatedAt: new Date(), updatedAt: new Date() })
        .where(eq(terminals.id, id)).returning();
      await this.audit.record(ctx, { action: 'terminal.activate', entity: 'terminal', entityId: id, after: { serial: terminal.serial, signIn: after!.tokenVersion } }, tx);
      return after!;
    });
    // A device that held the sign-in before this one hears it and finds itself refused.
    this.push.publish(shopId, 'terminals.changed', { terminalId: id });
    const token = await this.jwt.signAsync({ sub: issued.deviceAccountId, typ: 'acc', term: issued.id, tv: issued.tokenVersion });
    return { token, terminal: { id: issued.id, serial: issued.serial, code: issued.code, name: issued.name, deviceType: issued.deviceType } };
  }

  // The device's token stops working at once. What the device still holds is not lost: it
  // waits there until a manager sets the device up again.
  async signOut(ctx: RequestContext, id: string) {
    const [after] = await this.db.update(terminals)
      .set({ tokenVersion: sql`${terminals.tokenVersion} + 1`, activatedAt: null, updatedAt: new Date() })
      .where(and(eq(terminals.id, id), eq(terminals.shopId, ctx.shopId!))).returning();
    if (!after) throw new AppError('NOT_FOUND');
    await this.audit.record(ctx, { action: 'terminal.sign_out', entity: 'terminal', entityId: id, after: { serial: after.serial } });
    // Said at once, so that the terminal asks, is refused, and shows that it was signed out.
    this.push.publish(ctx.shopId!, 'terminals.changed', { terminalId: id });
    return { id: after.id, activated: false };
  }

  // ---------- what a terminal says about itself, and what the shop is told (REL-03, REL-04, REL-09) ----------

  // The terminal's hello: the app it runs, what it still holds, the errors it caught. Stored
  // on its row without raising `version` (nobody edited the terminal). The answer tells it
  // the oldest app that may still sell.
  async hello(ctx: RequestContext, dto: Hello) {
    if (!ctx.shopId || !ctx.terminalId) throw new AppError('TERMINAL_NOT_BOUND');
    await this.db.update(terminals)
      .set({ appVersion: dto.appVersion, lastSeenAt: new Date(), waiting: dto.waiting, waitingSince: dto.waiting && dto.waitingSince ? new Date(dto.waitingSince) : null })
      .where(eq(terminals.id, ctx.terminalId));
    if (dto.errors.length) {
      await this.db.insert(terminalErrors)
        .values(dto.errors.map((e) => ({ id: e.id, shopId: ctx.shopId!, terminalId: ctx.terminalId!, appVersion: dto.appVersion, at: new Date(e.at), fatal: e.fatal, message: e.message.slice(0, 500), stack: e.stack?.slice(0, 4000) })))
        .onConflictDoNothing({ target: terminalErrors.id });
    }
    return { minAppVersion: env.MIN_APP_VERSION, received: dto.errors.map((e) => e.id) };
  }

  // Each terminal of the shop as the back office shows it, with what somebody should look at:
  //   old      its app is older than the oldest that may sell
  //   unsent   it said it holds documents made more than a day ago
  //   silent   a shift is open on it and it has not been heard for a day (it cannot tell us
  //            what it holds, so this is the only sign of a terminal selling with no connection)
  //   gap      numbers are missing or repeated in its invoices or credit notes (TAX-05, TAX-06)
  // It only reads.
  async health(shopId: string) {
    const list = await this.list(shopId);
    const open = new Set(((await this.db.execute(sql`select terminal_id from shifts where shop_id = ${shopId} and closed_at is null`)).rows as { terminal_id: string }[]).map((r) => r.terminal_id));
    const broken = new Set<string>();
    for (const kind of ['invoices', 'creditNotes'] as const) {
      for (const s of await sequenceReport(this.db, shopId, kind)) if (s.gaps.length || s.repeats.length) broken.add(s.terminalId);
    }
    const errors = await this.db.select().from(terminalErrors).where(eq(terminalErrors.shopId, shopId)).orderBy(desc(terminalErrors.at)).limit(50);
    const now = Date.now();
    return {
      minAppVersion: env.MIN_APP_VERSION,
      terminals: list.map((t) => {
        const alerts: ('old' | 'unsent' | 'silent' | 'gap')[] = [];
        if (env.MIN_APP_VERSION !== '0.0.0' && t.appVersion && isOlder(t.appVersion, env.MIN_APP_VERSION)) alerts.push('old');
        if (t.waiting > 0 && t.waitingSince && now - t.waitingSince.getTime() > DAY_MS) alerts.push('unsent');
        if (open.has(t.id) && (!t.lastSeenAt || now - t.lastSeenAt.getTime() > DAY_MS)) alerts.push('silent');
        if (broken.has(t.id)) alerts.push('gap');
        return {
          id: t.id, version: t.version, code: t.code, name: t.name, serial: t.serial, deviceType: t.deviceType, stationId: t.stationId,
          appVersion: t.appVersion, lastSeenAt: t.lastSeenAt, waiting: t.waiting, waitingSince: t.waitingSince,
          activated: t.activatedAt !== null, shiftOpen: open.has(t.id), alerts,
          errors: errors.filter((e) => e.terminalId === t.id).slice(0, 5).map((e) => ({ id: e.id, at: e.at, appVersion: e.appVersion, fatal: e.fatal, message: e.message, stack: e.stack })),
        };
      }),
    };
  }
}

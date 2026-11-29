import { Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { AuditService } from '../audit/audit.service.js';
import { PushService } from '../push/push.service.js';
import { shopSettings } from './schemas/shop-setting.schema.js';
import { isSettingKey, SETTINGS, type SettingKey } from './settings.registry.js';

@Injectable()
export class SettingsService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly push: PushService,
    private readonly audit: AuditService,
  ) {}

  // Every setting with its value (stored, or the default) and its version (0 = never changed).
  async all(shopId: string) {
    const rows = await this.db.select().from(shopSettings).where(eq(shopSettings.shopId, shopId));
    const stored = new Map(rows.map((r) => [r.key, r]));
    return (Object.keys(SETTINGS) as SettingKey[]).map((key) => ({
      key,
      value: stored.get(key)?.value ?? SETTINGS[key].default,
      version: stored.get(key)?.version ?? 0,
    }));
  }

  async set(ctx: RequestContext, key: string, value: unknown, version: number) {
    if (!isSettingKey(key)) throw new AppError('SETTING_UNKNOWN');
    const parsed = SETTINGS[key].schema.parse(value);
    const shopId = ctx.shopId!;
    const where = and(eq(shopSettings.shopId, shopId), eq(shopSettings.key, key));
    const [before] = await this.db.select().from(shopSettings).where(where);

    let saved;
    if (version === 0) {
      // First change: the insert only succeeds if nobody else created the row meanwhile.
      [saved] = await this.db.insert(shopSettings).values({ shopId, key, value: parsed }).onConflictDoNothing().returning();
    } else {
      [saved] = await this.db
        .update(shopSettings)
        .set({ value: parsed, version: sql`${shopSettings.version} + 1`, updatedAt: new Date() })
        .where(and(where, eq(shopSettings.version, version)))
        .returning();
    }
    if (!saved) throw new AppError('VERSION_CONFLICT');

    await this.audit.record(ctx, { action: 'setting.set', entity: 'setting', entityId: key, before: before?.value ?? SETTINGS[key].default, after: parsed });
    this.push.publish(shopId, 'settings.changed', { key, value: parsed, version: saved.version });
    return { key, value: saved.value, version: saved.version };
  }
}

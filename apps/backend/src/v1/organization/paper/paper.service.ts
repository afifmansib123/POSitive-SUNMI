import { Injectable } from '@nestjs/common';
import { STATION_COPIES_MAX, SYSTEM_TEMPLATE, systemStation, TEMPLATE_DOCUMENTS, TEMPLATE_FIELDS, TEMPLATE_PAPERS, type StationRules, type Template, type TemplateDocument } from '@positive/documents';
import { and, asc, eq, sql } from 'drizzle-orm';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { uniqueViolation } from '../../catalogue/catalogue-writer.js';
import { AuditService } from '../../platform/audit/audit.service.js';
import { PushService } from '../../platform/push/push.service.js';
import { SettingsService } from '../../platform/settings/settings.service.js';
import { terminals } from '../terminal/schemas/terminal.schema.js';
import { PictureService } from './picture.service.js';
import { pictures, receiptStations, receiptTemplates } from './schemas/paper.schema.js';

export type TemplateInput = Template & { version: number };
export interface StationInput { name: string; rules: StationRules; version: number }

// What a shop's paper looks like (templates) and which of it prints where (stations).
@Injectable()
export class PaperService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly push: PushService,
    private readonly settings: SettingsService,
    private readonly pictureService: PictureService,
  ) {}

  // ---------- templates ----------

  // Every document on every paper: the shop's own copy where it has one (`own`), the system's
  // where it has not (version 0: there is nothing stored to have a version).
  async templates(shopId: string) {
    const stored = await this.db.select().from(receiptTemplates).where(eq(receiptTemplates.shopId, shopId));
    return TEMPLATE_DOCUMENTS.flatMap((document) => TEMPLATE_PAPERS.map((paper) => {
      const row = stored.find((r) => r.document === document && r.paper === paper);
      const t: Template = row ? { logo: row.logo, header: row.header, footer: row.footer, hidden: row.hidden, footPictureId: row.footPictureId, footQr: row.footQr } : SYSTEM_TEMPLATE;
      return { document, paper, own: Boolean(row), version: row?.version ?? 0, ...t, fields: TEMPLATE_FIELDS[document] };
    }));
  }
  private async template(shopId: string, document: TemplateDocument, paper: number) {
    return (await this.templates(shopId)).find((t) => t.document === document && t.paper === paper)!;
  }

  // The shop saves its copy. Version 0 says "I was looking at the system's": it makes the
  // copy, and finds one already made by someone else as a conflict, like any other edit.
  async saveTemplate(ctx: RequestContext, document: TemplateDocument, paper: 58 | 80, dto: TemplateInput) {
    const shopId = ctx.shopId!;
    const { version, ...t } = dto;
    const unknown = t.hidden.filter((f) => !(TEMPLATE_FIELDS[document] as readonly string[]).includes(f));
    if (unknown.length) throw new AppError('VALIDATION', [{ path: 'hidden', message: `not a line of this document that can be left out: ${unknown.join(', ')}` }]);
    if (t.footPictureId) {
      // Only a picture of this shop that was uploaded for receipts. Another shop's id and one
      // that does not exist get the same answer.
      const [p] = await this.db.select({ use: pictures.use }).from(pictures).where(and(eq(pictures.id, t.footPictureId), eq(pictures.shopId, shopId)));
      if (p?.use !== 'receipt') throw new AppError('VALIDATION', [{ path: 'footPictureId', message: 'not a picture of this shop for receipts' }]);
    }
    const values = { ...t, hidden: [...new Set(t.hidden)] };
    const mine = and(eq(receiptTemplates.shopId, shopId), eq(receiptTemplates.document, document), eq(receiptTemplates.paper, paper));
    const before = await this.template(shopId, document, paper);
    if (version === 0) {
      const made = await this.db.insert(receiptTemplates).values({ shopId, document, paper, ...values }).onConflictDoNothing().returning();
      if (!made.length) throw new AppError('VERSION_CONFLICT');
    } else {
      const changed = await this.db.update(receiptTemplates).set({ ...values, version: sql`${receiptTemplates.version} + 1`, updatedAt: new Date() }).where(and(mine, eq(receiptTemplates.version, version))).returning();
      if (!changed.length) throw new AppError('VERSION_CONFLICT');
    }
    const after = await this.template(shopId, document, paper);
    await this.audit.record(ctx, { action: 'receipt_template.save', entity: 'receipt_template', before, after });
    this.push.publish(shopId, 'paper.changed', { document, paper });
    return after;
  }

  // Back to the system's template: the shop's copy is removed. Said twice, or for a document
  // that never had a copy, the answer is the same: the system's template.
  async restoreTemplate(ctx: RequestContext, document: TemplateDocument, paper: 58 | 80) {
    const shopId = ctx.shopId!;
    const gone = await this.db.delete(receiptTemplates).where(and(eq(receiptTemplates.shopId, shopId), eq(receiptTemplates.document, document), eq(receiptTemplates.paper, paper))).returning();
    if (gone.length) {
      await this.audit.record(ctx, { action: 'receipt_template.restore', entity: 'receipt_template', before: gone[0] });
      this.push.publish(shopId, 'paper.changed', { document, paper });
    }
    return this.template(shopId, document, paper);
  }

  // ---------- stations ----------

  async stations(shopId: string) {
    const [list, used] = [
      await this.db.select().from(receiptStations).where(eq(receiptStations.shopId, shopId)).orderBy(asc(receiptStations.name)),
      await this.db.select({ stationId: terminals.stationId, code: terminals.code }).from(terminals).where(eq(terminals.shopId, shopId)).orderBy(asc(terminals.code)),
    ];
    return list.map((station) => { const { shopId: _shop, ...s } = station; return { ...s, terminals: used.filter((t) => t.stationId === s.id).map((t) => t.code) }; });
  }

  // The rules a terminal without a station prints by. The shop's old switch "print the
  // receipt by itself" is what they follow, so a shop that never makes a station loses nothing.
  async systemRules(shopId: string): Promise<StationRules> {
    const auto = (await this.settings.all(shopId)).find((s) => s.key === 'selling.auto_print_receipt')?.value;
    return systemStation(auto !== false);
  }

  // A station is made and changed under an id the page made. Version 0: make it.
  async saveStation(ctx: RequestContext, id: string, dto: StationInput) {
    const shopId = ctx.shopId!;
    const { version, name, rules } = dto;
    const copies = [rules.sale.copies, rules.credit_note.copies, rules.shift.copies];
    if (copies.some((c) => c > STATION_COPIES_MAX)) throw new AppError('VALIDATION', [{ path: 'rules', message: `at most ${STATION_COPIES_MAX} copies` }]);
    try {
      const [existing] = await this.db.select().from(receiptStations).where(eq(receiptStations.id, id));
      if (existing && existing.shopId !== shopId) throw new AppError('NOT_FOUND');
      let after;
      if (!existing) {
        if (version !== 0) throw new AppError('NOT_FOUND');
        [after] = await this.db.insert(receiptStations).values({ id, shopId, name, rules }).onConflictDoNothing({ target: receiptStations.id }).returning();
        // made by the same request arriving twice at one moment: answer with what is stored
        if (!after) [after] = await this.db.select().from(receiptStations).where(and(eq(receiptStations.id, id), eq(receiptStations.shopId, shopId)));
      } else if (version === 0) {
        // The page did not hear the first answer and says it again: nothing changes.
        after = existing;
      } else {
        [after] = await this.db.update(receiptStations).set({ name, rules, version: sql`${receiptStations.version} + 1`, updatedAt: new Date() }).where(and(eq(receiptStations.id, id), eq(receiptStations.version, version))).returning();
        if (!after) throw new AppError('VERSION_CONFLICT');
      }
      if (after !== existing) {
        await this.audit.record(ctx, { action: existing ? 'receipt_station.update' : 'receipt_station.create', entity: 'receipt_station', entityId: id, before: existing, after });
        this.push.publish(shopId, 'paper.changed', { stationId: id });
      }
      return (await this.stations(shopId)).find((s) => s.id === id)!;
    } catch (e) {
      if (uniqueViolation(e) === 'receipt_stations_shop_name') throw new AppError('STATION_NAME_TAKEN');
      throw e;
    }
  }

  async removeStation(ctx: RequestContext, id: string) {
    const shopId = ctx.shopId!;
    await this.db.transaction(async (tx) => {
      const [station] = await tx.select().from(receiptStations).where(and(eq(receiptStations.id, id), eq(receiptStations.shopId, shopId))).for('update');
      if (!station) throw new AppError('NOT_FOUND');
      const [used] = await tx.select({ code: terminals.code }).from(terminals).where(eq(terminals.stationId, id)).orderBy(asc(terminals.code));
      if (used) throw new AppError('STATION_IN_USE', [{ path: 'terminal', message: used.code }]);
      await tx.delete(receiptStations).where(eq(receiptStations.id, id));
      await this.audit.record(ctx, { action: 'receipt_station.delete', entity: 'receipt_station', entityId: id, before: station }, tx);
    });
    this.push.publish(shopId, 'paper.changed', { stationId: id });
    return { deleted: true };
  }

  // ---------- what a terminal needs ----------

  // Everything about paper and pictures for the terminal that asks, already decided: ITS
  // station's rules (or the system's), every template as it applies now, and the pictures to
  // hold. Small and whole, like the settings: a terminal fetches it and replaces what it had.
  async current(ctx: RequestContext) {
    const shopId = ctx.shopId!;
    const [terminal] = ctx.terminalId ? await this.db.select({ stationId: terminals.stationId }).from(terminals).where(eq(terminals.id, ctx.terminalId)) : [];
    const [station] = terminal?.stationId ? await this.db.select().from(receiptStations).where(eq(receiptStations.id, terminal.stationId)) : [];
    const list = await this.pictureService.list(shopId);
    return {
      station: station ? { id: station.id, name: station.name, rules: station.rules } : { id: null, name: null, rules: await this.systemRules(shopId) },
      templates: (await this.templates(shopId)).map((template) => { const { fields: _fields, ...t } = template; return t; }),
      logoId: list.find((p) => p.use === 'logo')?.id ?? null,
      pictures: list.map((p) => ({ id: p.id, use: p.use, contentType: p.contentType, bytes: p.bytes, width: p.width, height: p.height, sortOrder: p.sortOrder })),
    };
  }
}

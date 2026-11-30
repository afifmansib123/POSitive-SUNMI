import { Injectable } from '@nestjs/common';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { terminals } from '../../organization/terminal/schemas/terminal.schema.js';
import { AuditService } from '../../platform/audit/audit.service.js';
import { ActorService } from '../actor.js';
import type { HoldDto, TakeDto } from './dto/held-sale.dto.js';
import { heldSales } from './schemas/held-sale.schema.js';

// Parked sales (POS-059): "kept on the terminal and copied to the backend when online, so the
// other terminal can retrieve it; the first terminal to retrieve it takes it."
//
// Three things can be said, and each can be said twice without harm:
//   PUT /held-sales/:id        here is a basket I parked
//   GET /held-sales            what is parked in this shop and not yet taken
//   PUT /held-sales/:id/take   I am taking it
// No permission beyond being a bound terminal of the shop: parking a basket moves no money and
// no stock. Who did it is recorded when the shop knows them.
@Injectable()
export class HeldSaleService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly actor: ActorService,
    private readonly audit: AuditService,
  ) {}

  private async known(shopId: string, employeeId: string) {
    return (await this.actor.grantsOf(shopId, employeeId)) ? employeeId : null;
  }

  async hold(ctx: RequestContext, id: string, dto: HoldDto) {
    const terminal = await this.actor.terminal(ctx);
    const [existing] = await this.db.select().from(heldSales).where(eq(heldSales.id, id));
    if (existing) {
      if (existing.shopId !== ctx.shopId) throw new AppError('NOT_FOUND');
      return existing; // said before: the first telling stands
    }
    const [held] = await this.db
      .insert(heldSales)
      .values({
        id, shopId: ctx.shopId!, terminalId: terminal.id, heldBy: await this.known(ctx.shopId!, dto.employeeId), name: dto.name,
        basket: { cart: dto.cart, ...(dto.buyer ? { buyer: dto.buyer } : {}) }, lines: dto.cart.lines.length, total: dto.total, heldAt: new Date(dto.heldAt),
      })
      .onConflictDoNothing({ target: heldSales.id })
      .returning();
    if (!held) return (await this.db.select().from(heldSales).where(eq(heldSales.id, id)))[0]!;
    await this.audit.record(ctx, { action: 'sale.held', entity: 'held_sale', entityId: id, after: { name: held.name, lines: held.lines, total: held.total } });
    return held;
  }

  // What waits in the shop, oldest first, with the name of the terminal it was parked at.
  async list(ctx: RequestContext) {
    if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
    return this.db
      .select({ id: heldSales.id, name: heldSales.name, lines: heldSales.lines, total: heldSales.total, heldAt: heldSales.heldAt, terminalId: heldSales.terminalId, terminalCode: terminals.code })
      .from(heldSales)
      .innerJoin(terminals, eq(terminals.id, heldSales.terminalId))
      .where(and(eq(heldSales.shopId, ctx.shopId), isNull(heldSales.takenAt)))
      .orderBy(asc(heldSales.heldAt))
      .limit(200);
  }

  // The first terminal to say "take" gets it. One UPDATE that matches only an untaken row: of
  // two terminals asking in the same instant, the database lets exactly one through.
  async take(ctx: RequestContext, id: string, dto: TakeDto) {
    const terminal = await this.actor.terminal(ctx);
    const [taken] = await this.db
      .update(heldSales)
      .set({ takenByTerminalId: terminal.id, takenBy: await this.known(ctx.shopId!, dto.employeeId), takenAt: new Date(dto.takenAt) })
      .where(and(eq(heldSales.id, id), eq(heldSales.shopId, ctx.shopId!), isNull(heldSales.takenAt)))
      .returning();
    if (taken) {
      await this.audit.record(ctx, { action: 'sale.held_taken', entity: 'held_sale', entityId: id, after: { name: taken.name, heldAt: taken.terminalId, takenAt: terminal.id } });
      return taken;
    }
    const [row] = await this.db.select().from(heldSales).where(and(eq(heldSales.id, id), eq(heldSales.shopId, ctx.shopId!)));
    if (!row) throw new AppError('HELD_SALE_NOT_FOUND');
    if (row.takenByTerminalId === terminal.id) return row; // this terminal, saying it again
    const [by] = await this.db.select({ code: terminals.code, name: terminals.name }).from(terminals).where(eq(terminals.id, row.takenByTerminalId!));
    throw new AppError('HELD_SALE_TAKEN', { terminal: by?.code ?? null, takenAt: row.takenAt });
  }
}

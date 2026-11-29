import { Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { type Db, InjectDb } from '../../db/db.module.js';
import { shops } from '../organization/shop/schemas/shop.schema.js';
import { PushService } from '../platform/push/push.service.js';

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

// Every change to the catalogue goes through write().
//
// It opens a transaction and raises the shop's catalogueRev by 1. That UPDATE also locks the
// shop row until the transaction ends, so catalogue changes of one shop happen one after another
// and their revs are in the order they were saved. The change stamps each row it touches with
// this rev. A terminal that has everything up to rev 41 asks for "rev > 41" and can never miss
// a row, because no change can finish later with a smaller rev.
@Injectable()
export class CatalogueWriter {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly push: PushService,
  ) {}

  async write<T>(shopId: string, change: (tx: Tx, rev: number) => Promise<T>): Promise<T> {
    let rev = 0;
    const result = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(shops)
        .set({ catalogueRev: sql`${shops.catalogueRev} + 1` })
        .where(eq(shops.id, shopId))
        .returning({ rev: shops.catalogueRev });
      rev = row!.rev;
      return change(tx, rev);
    });
    // Only after the change is saved: tell the shop's devices to fetch what is new.
    this.push.publish(shopId, 'catalogue.changed', { rev });
    return result;
  }
}

// Postgres error code 23505 = a unique index refused the row.
export function uniqueViolation(e: unknown): string | undefined {
  const err = ((e as { cause?: unknown }).cause ?? e) as { code?: string; constraint?: string };
  return err.code === '23505' ? err.constraint : undefined;
}

import { Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { type NewShop, type Shop, shops } from './schemas/shop.schema.js';

// The only file that talks to the shops table.
@Injectable()
export class ShopRepository {
  constructor(@InjectDb() private readonly db: Db) {}

  async findById(id: string): Promise<Shop | undefined> {
    const [row] = await this.db.select().from(shops).where(eq(shops.id, id));
    return row;
  }

  // The group a shop belongs to: every lookup of a customer starts here (chapter 37).
  async groupOf(shopId: string): Promise<string> {
    const [row] = await this.db.select({ groupId: shops.groupId }).from(shops).where(eq(shops.id, shopId));
    return row!.groupId;
  }

  async insert(values: NewShop, tx: Pick<Db, 'insert'> = this.db): Promise<Shop | undefined> {
    // A taken shop code gives no row back instead of a database error.
    const [row] = await tx.insert(shops).values(values).onConflictDoNothing({ target: shops.code }).returning();
    return row;
  }

  // The version check. The WHERE only matches when the version the editor loaded
  // is still the one in the database; then the row is saved with version + 1.
  // No row back = someone else saved first (or the shop does not exist).
  async update(id: string, version: number, patch: Partial<NewShop>): Promise<Shop | undefined> {
    const [row] = await this.db
      .update(shops)
      .set({ ...patch, version: sql`${shops.version} + 1`, updatedAt: new Date() })
      .where(and(eq(shops.id, id), eq(shops.version, version)))
      .returning();
    return row;
  }
}

import { sql } from 'drizzle-orm';
import type { Tx } from '../catalogue-writer.js';
import { units } from './schemas/unit.schema.js';

export interface UnitInput {
  name: string;
  nameBn?: string | null;
  symbol: string;
  allowsDecimal: boolean;
  gramsPerUnit?: number | null;
}

// The units every new shop starts with.
export const DEFAULT_UNITS: UnitInput[] = [
  { name: 'Piece', nameBn: 'পিস', symbol: 'pc', allowsDecimal: false },
  { name: 'Kilogram', nameBn: 'কেজি', symbol: 'kg', allowsDecimal: true, gramsPerUnit: 1000 },
  { name: 'Gram', nameBn: 'গ্রাম', symbol: 'g', allowsDecimal: true, gramsPerUnit: 1 },
  { name: 'Litre', nameBn: 'লিটার', symbol: 'l', allowsDecimal: true },
  { name: 'Dozen', nameBn: 'ডজন', symbol: 'dz', allowsDecimal: false },
];

// Called while a shop is being created, inside that transaction. The shop's first revision is 1.
export async function insertDefaultUnits(tx: Tx, shopId: string) {
  await tx.insert(units).values(DEFAULT_UNITS.map((u) => ({ ...u, shopId, rev: 1 })));
  await tx.execute(sql`update shops set catalogue_rev = 1 where id = ${shopId}`);
}

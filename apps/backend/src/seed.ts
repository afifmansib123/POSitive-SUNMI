import { randomUUID } from 'node:crypto';
// Fills an empty development database with one test shop. Safe to run again: it stops if the shop exists.
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { env } from './config/env.js';
import * as schema from './db/schema.js';
import { hashPassword, pinColumns } from './v1/identity/auth/password.js';
import { DEFAULT_ROLES } from './v1/identity/permission/permissions.js';
import { insertDefaultUnits } from './v1/catalogue/unit/unit.defaults.js';
import { insertDefaultVatItems } from './v1/pricing/vat-item/vat-item.defaults.js';
import { insertDefaultPaymentMethods } from './v1/payments/method/payment-method.defaults.js';

const pool = new pg.Pool({ connectionString: env.DATABASE_URL });
const db = drizzle(pool, { schema, casing: 'snake_case' });

const [existing] = await db.select().from(schema.shops).where(eq(schema.shops.code, 'DH01'));
if (existing) {
  console.log('Shop DH01 already exists. Nothing to do.');
} else {
  await db.transaction(async (tx) => {
    const [owner] = await tx
      .insert(schema.accounts)
      .values({ name: 'Test Owner', email: 'owner@positive.test', phone: '01700000001', passwordHash: await hashPassword('owner-password') })
      .returning();
    const shopId = randomUUID(); // a first shop is a group of its own (chapter 37)
    const [shop] = await tx
      .insert(schema.shops)
      .values({ id: shopId, groupId: shopId, code: 'DH01', name: 'GPOS Feature and Drivers Test', nameBn: null, address: null, phone: '01700000001', bin: '0000000000001' })
      .returning();
    await tx.insert(schema.accountShops).values({ accountId: owner!.id, shopId: shop!.id, isOwner: true });
    await insertDefaultUnits(tx, shop!.id);
    await insertDefaultVatItems(tx, shop!.id);
    await insertDefaultPaymentMethods(tx, shop!.id);

    const roles = await tx
      .insert(schema.roles)
      .values(
        DEFAULT_ROLES.map((r) => ({
          shopId: shop!.id, key: r.key, name: r.name, isSystem: true, permissions: [...r.permissions],
          itemDiscountPercent: r.limits[0], itemDiscountAmount: r.limits[1],
          orderDiscountPercent: r.limits[2], orderDiscountAmount: r.limits[3],
        })),
      )
      .returning();
    const roleId = (key: string) => roles.find((r) => r.key === key)!.id;

    await tx.insert(schema.terminals).values([
      { shopId: shop!.id, serial: 'TEST-D3PRO-0001', code: 'T1', name: 'Counter 1', deviceType: 'counter' },
      { shopId: shop!.id, serial: 'TEST-V3-0001', code: 'T2', name: 'Handheld 1', deviceType: 'handheld' },
    ]);

    const staff = await tx
      .insert(schema.employees)
      .values([
        { shopId: shop!.id, staffNo: '00001', name: 'Rahim (manager)', ...pinColumns(shop!.id, '1111') },
        { shopId: shop!.id, staffNo: '00002', name: 'Karim (cashier)', ...pinColumns(shop!.id, '2222') },
        { shopId: shop!.id, staffNo: '00003', name: 'Salma (floor)', ...pinColumns(shop!.id, '3333') },
      ])
      .returning();
    await tx.insert(schema.employeeRoles).values([
      { employeeId: staff[0]!.id, roleId: roleId('shop_manager') },
      { employeeId: staff[1]!.id, roleId: roleId('cashier') },
      { employeeId: staff[2]!.id, roleId: roleId('floor_staff') },
    ]);
    console.log(`Seeded shop DH01 (${shop!.id})`);
    console.log('  sign in: owner@positive.test / owner-password');
    console.log('  terminals: TEST-D3PRO-0001 (T1, counter), TEST-V3-0001 (T2, handheld)');
    console.log('  PINs: 1111 manager, 2222 cashier, 3333 floor staff');
  });
}
await pool.end();

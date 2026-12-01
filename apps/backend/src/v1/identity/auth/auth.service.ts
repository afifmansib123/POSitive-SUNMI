import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { and, eq, or, sql } from 'drizzle-orm';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { employees } from '../../organization/employee/schemas/employee.schema.js';
import { shops } from '../../organization/shop/schemas/shop.schema.js';
import { PERMISSIONS, permissionCode } from '../permission/permissions.js';
import { PinService } from '../pin/pin.service.js';
import { hashPassword, verifyPassword } from './password.js';
import { accounts, accountShops } from './schemas/account.schema.js';

@Injectable()
export class AuthService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly jwt: JwtService,
    private readonly pins: PinService,
  ) {}

  async signUp(input: { name: string; phone?: string; email?: string; password: string }) {
    const [account] = await this.db
      .insert(accounts)
      .values({ name: input.name, phone: input.phone, email: input.email?.toLowerCase(), passwordHash: await hashPassword(input.password) })
      .onConflictDoNothing()
      .returning();
    if (!account) throw new AppError('ACCOUNT_TAKEN');
    return this.session(account.id);
  }

  async signIn(login: string, password: string) {
    const [account] = await this.db
      .select()
      .from(accounts)
      .where(or(eq(accounts.phone, login), eq(accounts.email, login.toLowerCase())));
    // The same answer for "no such account" and "wrong password", so nobody can test which phones are registered.
    if (!account || !(await verifyPassword(password, account.passwordHash))) throw new AppError('BAD_CREDENTIALS');
    return this.session(account.id);
  }

  async me(accountId: string) {
    const [account] = await this.db.select().from(accounts).where(eq(accounts.id, accountId));
    if (!account) throw new AppError('UNAUTHENTICATED');
    const myShops = await this.db
      .select({ id: shops.id, code: shops.code, name: shops.name, isOwner: accountShops.isOwner })
      .from(accountShops)
      .innerJoin(shops, eq(shops.id, accountShops.shopId))
      // an owner's shops, and the shops where this account is an employee who is enabled
      .where(and(
        eq(accountShops.accountId, accountId),
        or(eq(accountShops.isOwner, true), sql`exists (select 1 from employees e where e.account_id = ${accountId} and e.shop_id = ${shops.id} and e.status = 'enabled')`),
      ));
    return { account: { id: account.id, name: account.name, phone: account.phone, email: account.email }, shops: myShops };
  }

  // The same answer the permission guard would give, for every permission at once: an owner in
  // the back office may do everything; anyone else what the roles of their employee record say.
  async access(ctx: RequestContext) {
    const [shop] = await this.db.select({ id: shops.id, code: shops.code, name: shops.name, nameBn: shops.nameBn }).from(shops).where(eq(shops.id, ctx.shopId!));
    const [employee] = ctx.employeeId ? await this.db.select({ id: employees.id, name: employees.name, staffNo: employees.staffNo }).from(employees).where(eq(employees.id, ctx.employeeId)) : [];
    const all = Object.entries(PERMISSIONS).filter(([, clients]) => (clients as readonly string[]).includes(ctx.client)).map(([key]) => permissionCode(ctx.client, key));
    const granted = ctx.employeeId ? (await this.pins.grants(ctx.employeeId)).permissions : [];
    const permissions = ctx.isOwner && ctx.client === 'WEB' ? all : all.filter((code) => granted.includes(code));
    return { shop: shop!, isOwner: ctx.isOwner, employee: employee ?? null, permissions };
  }

  private async session(accountId: string) {
    const token = await this.jwt.signAsync({ sub: accountId, typ: 'acc' }, { expiresIn: '12h' });
    return { token, ...(await this.me(accountId)) };
  }
}

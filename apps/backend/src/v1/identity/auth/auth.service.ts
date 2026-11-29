import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { eq, or } from 'drizzle-orm';
import { AppError } from '../../../common/app-error.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { shops } from '../../organization/shop/schemas/shop.schema.js';
import { hashPassword, verifyPassword } from './password.js';
import { accounts, accountShops } from './schemas/account.schema.js';

@Injectable()
export class AuthService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly jwt: JwtService,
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
      .where(eq(accountShops.accountId, accountId));
    return { account: { id: account.id, name: account.name, phone: account.phone, email: account.email }, shops: myShops };
  }

  private async session(accountId: string) {
    const token = await this.jwt.signAsync({ sub: accountId, typ: 'acc' }, { expiresIn: '12h' });
    return { token, ...(await this.me(accountId)) };
  }
}

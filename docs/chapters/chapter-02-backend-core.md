# Chapter 2: Backend core

Shops, terminals, staff, roles, PIN, permissions, settings, duplicate protection, push and audit trail: what every later chapter stands on. No selling yet. Built on the workspace of chapter 1.

Tag `ch02`. 26 end-to-end tests and 3 unit tests.

**How to read this chapter.** Each step says why it exists, gives the commands in the order they were run, shows one file in full so you can see how that kind of file is written, then lists the files written the same way so you can open and compare them. Each step ends with a check.

Three ways to look at the finished code while you read:

```bash
git diff --stat ch01 ch02      # every file this chapter added or changed
git show ch02:apps/backend/src/v1/identity/pin/pin.service.ts    # one file as this chapter left it
git checkout ch02              # the whole repository as of this chapter (git checkout main to come back)
```

All paths below are inside `apps/backend/` unless they start with `packages/`.

| Step | What it does | The file to understand |
| --- | --- | --- |
| 2.1 | Database and the first model | `shop.schema.ts` |
| 2.2 | The rest of the data model | `employee.schema.ts` |
| 2.3 | Errors and answers | `packages/error-codes/src/index.ts` |
| 2.4 | Sign-up and sign-in | `password.ts` |
| 2.5 | Permission catalogue and seed data | `permissions.ts` |
| 2.6 | Who is calling | `context.guard.ts` |
| 2.7 | Audit trail and push | `audit.service.ts`, `push.service.ts` |
| 2.8 | PIN check | `pin.service.ts` |
| 2.9 | PIN authorisation | two methods in `pin.service.ts` |
| 2.10 | Permission guard | `permission.guard.ts` |
| 2.11 | Settings | `settings.registry.ts` |
| 2.12 | Duplicate protection | `idempotency.interceptor.ts` |
| 2.13 | Shops: the first full module | `shop.repository.ts` |
| 2.14 | Terminals | `bind()` in `terminal.service.ts` |
| 2.15 | Roles | `role.dto.ts` |
| 2.16 | Employees | `employee.dto.ts` |
| 2.17 | The tests | `core.e2e-spec.ts` |

---

## 2.1 Database and the first model

**Why.** With Drizzle a table is a TypeScript file, like a Mongoose schema, but the database is Postgres: sales, stock and invoice numbers need real transactions and unique constraints. Two ideas start here and are used by every table: `version` (two people cannot overwrite each other) and money as whole minor units.

**Commands**

```bash
cd apps/backend
pnpm add drizzle-orm@0.45.4 pg@8.23.1
pnpm add -D drizzle-kit@0.31.11 @types/pg@8.23.1 tsx@4.23.15
```

**The files to understand**

`src/db/columns.ts`: the columns every table gets. Spreading `...baseColumns` into a table adds all four.

```ts
import { integer, timestamp, uuid } from 'drizzle-orm/pg-core';

// Columns every table gets.
// version: raised by 1 on every edit; an edit that carries an old version is rejected,
// so two people cannot overwrite each other.
export const baseColumns = {
  id: uuid().primaryKey().defaultRandom(),
  version: integer().notNull().default(1),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
};
```

`src/v1/organization/shop/schemas/shop.schema.ts`: the first model. There are no column names in quotes: the option `casing: 'snake_case'` turns `nameBn` into `name_bn` in the database. The last two lines give you the TypeScript types of a row for free.

```ts
import { pgTable, varchar } from 'drizzle-orm/pg-core';
import { baseColumns } from '../../../../db/columns.js';

export const shops = pgTable('shops', {
  ...baseColumns,
  // Short code printed in every invoice number, e.g. DH01-T2-2627-000123
  code: varchar({ length: 8 }).notNull().unique(),
  name: varchar({ length: 120 }).notNull(),
  nameBn: varchar({ length: 120 }),
  address: varchar({ length: 300 }),
  phone: varchar({ length: 20 }),
  // 13-digit Business Identification Number, printed on every invoice
  bin: varchar({ length: 13 }),
  status: varchar({ length: 16 }).notNull().default('active'),
});

export type Shop = typeof shops.$inferSelect;
export type NewShop = typeof shops.$inferInsert;
```

**Written around them**

| File | What it does |
| --- | --- |
| `src/db/schema.ts` | One list of every table. Drizzle reads it to build migrations |
| `drizzle.config.ts` | Tells drizzle-kit where the schema is, where migrations go, and to use snake_case |
| `src/db/db.module.ts` | A global Nest module. Creates the connection pool and the Drizzle instance, and offers `@InjectDb()` so any service can ask for the database |
| `src/db/migrate.ts` | A script that applies the migrations in `drizzle/` |
| `package.json` | Scripts `db:generate` and `db:migrate` |

The health endpoint now runs `select 1` before answering, so "up" means the database is reachable too.

**Commands**

```bash
pnpm db:generate --name init     # compares schema.ts with the last migration and writes the SQL for the difference
pnpm db:migrate                  # applies it
```

Open `drizzle/0000_init.sql` to see the SQL that Drizzle wrote from the TypeScript.

**Check**

```bash
docker compose exec postgres psql -U positive -d positive_dev -c '\d shops'
# id, version, created_at, updated_at, code, name, name_bn, address, phone, bin, status
```

---

## 2.2 The rest of the data model

**Why.** All tables of this chapter in one go, so later steps only add behaviour.

**The file to understand:** `src/v1/organization/employee/schemas/employee.schema.ts`. It shows everything a schema can do here: a foreign key (`references`), named unique constraints over two columns, and a second table for a many-to-many link with a composite primary key. Read the comment on `pinHmac` twice; step 2.8 depends on it.

```ts
import { pgTable, primaryKey, unique, uuid, varchar } from 'drizzle-orm/pg-core';
import { baseColumns } from '../../../../db/columns.js';
import { accounts } from '../../../identity/auth/schemas/account.schema.js';
import { roles } from '../../../identity/role/schemas/role.schema.js';
import { shops } from '../../shop/schemas/shop.schema.js';

export const employees = pgTable(
  'employees',
  {
    ...baseColumns,
    shopId: uuid().notNull().references(() => shops.id),
    // Set when the employee can also sign in to the back office. Fixed once created.
    accountId: uuid().references(() => accounts.id),
    // 5 characters, counted per shop. 00001 is the manager.
    staffNo: varchar({ length: 5 }).notNull(),
    name: varchar({ length: 120 }).notNull(),
    // The PIN is never stored. This is HMAC(pepper, shopId:pin): the same PIN always gives
    // the same value, so the database can keep PINs unique in a shop and find the employee by PIN.
    pinHmac: varchar({ length: 64 }).notNull(),
    status: varchar({ length: 12 }).notNull().default('enabled'), // inactive | enabled | disabled
  },
  (t) => [unique('employees_shop_staff_no').on(t.shopId, t.staffNo), unique('employees_shop_pin').on(t.shopId, t.pinHmac)],
);

export const employeeRoles = pgTable(
  'employee_roles',
  {
    employeeId: uuid().notNull().references(() => employees.id, { onDelete: 'cascade' }),
    roleId: uuid().notNull().references(() => roles.id),
  },
  (t) => [primaryKey({ columns: [t.employeeId, t.roleId] })],
);

export type Employee = typeof employees.$inferSelect;
```

**Written the same way.** Open each one next to the file above; they use the same building blocks.

| File | Table | Worth noticing |
| --- | --- | --- |
| `organization/terminal/schemas/terminal.schema.ts` | `terminals` | `serial` unique across all shops; `code` unique inside a shop; the wrong-PIN counter lives here |
| `identity/auth/schemas/account.schema.ts` | `accounts`, `account_shops` | An account is a sign-in identity, not an employee; the comment says why |
| `identity/role/schemas/role.schema.ts` | `roles` | `permissions` is a JSON list of codes; four nullable discount limits, where null means "no limit" |
| `identity/pin/schemas/pin-authorisation.schema.ts` | `pin_authorisations` | `usedAt` is empty until the authorisation is used |
| `platform/settings/schemas/shop-setting.schema.ts` | `shop_settings` | Primary key is (shop, key); only changed settings have a row |
| `platform/idempotency/schemas/idempotency-key.schema.ts` | `idempotency_keys` | Primary key is (scope, key) |
| `platform/audit/schemas/audit-log.schema.ts` | `audit_log` | No foreign keys on purpose: the log must outlive what it describes |

All were added to `src/db/schema.ts`, and one migration covers them (`drizzle/0000_init.sql`).

**Check**

```bash
docker compose exec postgres psql -U positive -d positive_dev -c '\dt'
# 11 tables: account_shops accounts audit_log employee_roles employees idempotency_keys
#            pin_authorisations roles shop_settings shops terminals
```

---

## 2.3 Errors and answers

**Why.** The apps must react to errors by code ("version conflict: reload") and show the cashier a sentence in Bangla or English. One shared package holds every code and both sentences; the Android and web apps will import the same package.

**Commands**

```bash
mkdir -p packages/error-codes/src
# after writing the package:
cd apps/backend && pnpm add @positive/error-codes@workspace:*
```

**The file to understand:** `packages/error-codes/src/index.ts`. One object, one entry per error. `as const satisfies Record<string, ErrorDef>` does two jobs: every entry must have all four fields, and the keys become a type (`ErrorKey`), so `new AppError('VERSON_CONFLICT')` with a typo does not compile.

```ts
// Every error the backend can return, in one place.
// code: what the apps switch on. http: the HTTP status. en / bn: what the user reads.
export interface ErrorDef {
  code: string;
  http: number;
  en: string;
  bn: string;
}

export const ERRORS = {
  // 10xxxx platform
  VALIDATION: { code: '100001', http: 400, en: 'Check the values and try again.', bn: 'তথ্যগুলো দেখে আবার চেষ্টা করুন।' },
  NOT_FOUND: { code: '100002', http: 404, en: 'Not found.', bn: 'পাওয়া যায়নি।' },
  VERSION_CONFLICT: { code: '100003', http: 409, en: 'Someone else changed this. Reload and try again.', bn: 'অন্য কেউ এটি পরিবর্তন করেছে। রিলোড করে আবার চেষ্টা করুন।' },
  DUPLICATE_IN_PROGRESS: { code: '100004', http: 409, en: 'This request is already being processed.', bn: 'এই অনুরোধটি ইতিমধ্যে প্রক্রিয়াধীন।' },
  IDEMPOTENCY_KEY_REUSED: { code: '100005', http: 422, en: 'This request key was already used for a different request.', bn: 'এই কী অন্য অনুরোধে ব্যবহৃত হয়েছে।' },
  INTERNAL: { code: '100999', http: 500, en: 'Something went wrong. Try again.', bn: 'কিছু একটা সমস্যা হয়েছে। আবার চেষ্টা করুন।' },
  // 11xxxx sign-in and access
  UNAUTHENTICATED: { code: '110001', http: 401, en: 'Sign in again.', bn: 'আবার সাইন ইন করুন।' },
  BAD_CREDENTIALS: { code: '110002', http: 401, en: 'Wrong phone, e-mail or password.', bn: 'ফোন, ই-মেইল বা পাসওয়ার্ড ভুল।' },
  NO_SHOP_ACCESS: { code: '110003', http: 403, en: 'You have no access to this shop.', bn: 'এই দোকানে আপনার প্রবেশাধিকার নেই।' },
  NO_PERMISSION: { code: '110004', http: 403, en: 'You are not allowed to do this.', bn: 'এটি করার অনুমতি আপনার নেই।' },
  ACCOUNT_TAKEN: { code: '110005', http: 409, en: 'This phone or e-mail is already registered.', bn: 'এই ফোন বা ই-মেইল ইতিমধ্যে নিবন্ধিত।' },
  // 12xxxx shops and terminals
  SHOP_CODE_TAKEN: { code: '120001', http: 409, en: 'This shop code is already used.', bn: 'এই দোকান কোড ইতিমধ্যে ব্যবহৃত।' },
  TERMINAL_NOT_BOUND: { code: '120002', http: 404, en: 'This device is not bound to a shop.', bn: 'এই ডিভাইসটি কোনো দোকানের সাথে যুক্ত নয়।' },
  SERIAL_TAKEN: { code: '120003', http: 409, en: 'This device is already bound to a shop.', bn: 'এই ডিভাইসটি ইতিমধ্যে একটি দোকানের সাথে যুক্ত।' },
  // 13xxxx staff, roles, PIN
  PIN_WRONG: { code: '130001', http: 401, en: 'Wrong PIN.', bn: 'পিন ভুল।' },
  PIN_LOCKED: { code: '130002', http: 429, en: 'Too many wrong PINs. Wait a minute.', bn: 'অনেকবার ভুল পিন। এক মিনিট অপেক্ষা করুন।' },
  PIN_TAKEN: { code: '130003', http: 409, en: 'Another employee already uses this PIN.', bn: 'অন্য একজন কর্মী এই পিন ব্যবহার করছেন।' },
  PIN_AUTH_INVALID: { code: '130004', http: 403, en: 'The authorisation has expired or was already used.', bn: 'অনুমোদনের মেয়াদ শেষ বা ইতিমধ্যে ব্যবহৃত।' },
  EMPLOYEE_DISABLED: { code: '130005', http: 403, en: 'This employee is disabled.', bn: 'এই কর্মী নিষ্ক্রিয়।' },
  MANAGER_PROTECTED: { code: '130006', http: 409, en: 'The manager (00001) cannot be disabled or deleted.', bn: 'ম্যানেজার (০০০০১) নিষ্ক্রিয় বা মুছে ফেলা যাবে না।' },
  EMPLOYEE_NOT_DISABLED: { code: '130007', http: 409, en: 'Only a disabled employee can be deleted.', bn: 'শুধু নিষ্ক্রিয় কর্মী মুছে ফেলা যায়।' },
  ROLE_IN_USE: { code: '130008', http: 409, en: 'This role is still given to employees.', bn: 'এই ভূমিকা এখনও কর্মীদের দেওয়া আছে।' },
  ROLE_SYSTEM: { code: '130009', http: 409, en: 'A built-in role cannot be deleted.', bn: 'বিল্ট-ইন ভূমিকা মুছে ফেলা যাবে না।' },
  // 14xxxx settings
  SETTING_UNKNOWN: { code: '140001', http: 404, en: 'Unknown setting.', bn: 'অজানা সেটিং।' },
} as const satisfies Record<string, ErrorDef>;

export type ErrorKey = keyof typeof ERRORS;
export type Lang = 'en' | 'bn';

export function errorMessage(key: ErrorKey, lang: Lang = 'en'): string {
  return ERRORS[key][lang];
}
```

`src/common/app-error.ts`: the one way the backend reports a problem.

```ts
import { ERRORS, type ErrorKey } from '@positive/error-codes';

// Throw this anywhere in the backend. The filter turns it into the HTTP answer.
export class AppError extends Error {
  constructor(
    public readonly key: ErrorKey,
    public readonly details?: unknown,
  ) {
    super(ERRORS[key].en);
  }
}
```

**Written around them**

| File | What it does |
| --- | --- |
| `packages/error-codes/package.json`, `tsconfig.json` | Make it a package that compiles to `dist/`. The backend imports the compiled output |
| `src/common/app-error.filter.ts` | Catches everything thrown. `AppError` becomes its code; a zod failure becomes `VALIDATION` with the list of fields; anything unknown becomes `INTERNAL` and is logged. Picks Bangla when the request says `Accept-Language: bn` |
| `src/common/envelope.interceptor.ts` | Wraps every successful answer as `{ ok: true, data }` |
| `src/common/zod.pipe.ts` | `@Body(new ZodPipe(schema))` validates a request body |
| `src/app.setup.ts` | Applies the prefix, filter and interceptor in one function, used by `main.ts` and by the tests, so tests run the app exactly as production does |

Because the backend imports the package's compiled output, the backend's `dev`, `build`, `start`, `test`, `test:e2e` and `typecheck` scripts build the package first. (A `postinstall` was tried first and was not enough: pnpm skips it when nothing needs installing. That was found on the first run on the Mac.)

**Check**

```bash
curl localhost:3000/v1/health   # {"ok":true,"data":{"status":"up","time":"..."}}
curl localhost:3000/v1/nope     # {"ok":false,"code":"100002","error":"NOT_FOUND","message":"Not found."}
curl -H 'accept-language: bn' localhost:3000/v1/nope    # the same with "পাওয়া যায়নি।"
```

---

## 2.4 Sign-up and sign-in

**Why.** An account is a person who signs in with phone or e-mail and a password: the owner, a manager. This step is about how secrets are stored. Passwords get a slow hash with a random salt. PINs get something different, on purpose, and the comment says why.

**Commands**

```bash
pnpm add @nestjs/jwt@12.0.5
```

`JWT_SECRET` and `PIN_PEPPER` were added to `src/config/env.ts` and `.env.example`.

**The file to understand:** `src/v1/identity/auth/password.ts`. Only Node's own `crypto` is used, so there is no native package to compile.

```ts
import { createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { env } from '../../../config/env.js';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

// Passwords: scrypt with a random salt per password. Stored as "salt:hash" in hex.
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, 32);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [saltHex, hashHex] = stored.split(':');
  if (!saltHex || !hashHex) return false;
  const hash = await scrypt(password, Buffer.from(saltHex, 'hex'), 32);
  return timingSafeEqual(hash, Buffer.from(hashHex, 'hex'));
}

// PINs: a keyed hash, the same every time for the same shop and PIN (see employee.schema.ts).
// Without PIN_PEPPER the value cannot be reversed by trying all 10,000 PINs.
export function pinHmac(shopId: string, pin: string): string {
  return createHmac('sha256', env.PIN_PEPPER).update(`${shopId}:${pin}`).digest('hex');
}
```

**Written around it**

| File | What it does |
| --- | --- |
| `identity/auth/auth.service.ts` | `signUp`, `signIn`, `me`. Unknown login and wrong password give the same answer, so nobody can test which phones are registered. A session is a 12-hour token plus the account and its shops |
| `identity/auth/auth.controller.ts` | The three routes, with the input rules written in zod at the top of the file. This is the pattern every controller follows |
| `identity/auth/password.spec.ts` | Unit tests for the file above |
| `src/v1/v1.module.ts` | The module that holds every v1 controller and service. Each later step adds a line here |

**Check**

```bash
curl -s -X POST localhost:3000/v1/auth/sign-up -H 'content-type: application/json' \
  -d '{"name":"Me","email":"me@test.dev","password":"password-1"}'       # ok:true with a token
curl -s -X POST localhost:3000/v1/auth/sign-in -H 'content-type: application/json' \
  -d '{"login":"me@test.dev","password":"wrong"}'                        # BAD_CREDENTIALS, code 110002
docker compose exec postgres psql -U positive -d positive_dev -c 'select email, password_hash from accounts'
# the hash is salt:hash in hex, never the password
pnpm test                                                                # the password tests pass
```

---

## 2.5 Permission catalogue and seed data

**Why.** A permission is a thing someone may do (`REFUND`), on a client (`POS_REFUND`, `WEB_REFUND`). A role is a list of those codes plus the four discount limits. The catalogue is one file, so adding a permission later is one line.

**The file to understand:** `src/v1/identity/permission/permissions.ts`. The discount limits are `[item %, item amount, order %, order amount]`; amounts are in poisha, so `10000` is 100 taka.

```ts
import type { Client } from '../../../common/request-context.js';

// The catalogue: every permission, and the clients it exists on.
// A role stores full codes such as POS_REFUND or WEB_STAFF_EDIT.
export const PERMISSIONS = {
  SELL: ['POS', 'HANDHELD'],
  REFUND: ['POS', 'HANDHELD', 'WEB'],
  VOID: ['POS', 'HANDHELD'],
  PRICE_CHANGE: ['POS', 'HANDHELD'],
  DISCOUNT_OVER_LIMIT: ['POS', 'HANDHELD'],
  OPEN_DRAWER: ['POS'],
  SHIFT_CLOSE: ['POS', 'HANDHELD'],
  STOCK_DOCUMENTS: ['HANDHELD', 'WEB'],
  PRODUCTS_EDIT: ['WEB'],
  REPORTS_VIEW: ['POS', 'WEB'],
  STAFF_EDIT: ['WEB'],
  ROLES_EDIT: ['WEB'],
  SETTINGS_EDIT: ['POS', 'WEB'],
  DEVICES_EDIT: ['POS', 'WEB'],
  SHOP_EDIT: ['WEB'],
} as const satisfies Record<string, readonly Client[]>;

export type PermissionKey = keyof typeof PERMISSIONS;

export function permissionCode(client: Client, key: string): string {
  return `${client}_${key}`;
}

export const ALL_PERMISSION_CODES: string[] = Object.entries(PERMISSIONS).flatMap(([key, clients]) =>
  clients.map((c) => permissionCode(c, key)),
);

const codes = (...keys: PermissionKey[]) =>
  keys.flatMap((k) => PERMISSIONS[k].map((c) => permissionCode(c, k)));

// The roles every new shop starts with. The owner is not a role: an owner may do everything.
export const DEFAULT_ROLES = [
  { key: 'shop_manager', name: 'Shop manager', permissions: ALL_PERMISSION_CODES, limits: [null, null, null, null] },
  { key: 'cashier', name: 'Cashier', permissions: codes('SELL', 'OPEN_DRAWER', 'SHIFT_CLOSE'), limits: [10, 10000, 5, 20000] },
  { key: 'floor_staff', name: 'Floor staff', permissions: codes('SELL').concat('HANDHELD_STOCK_DOCUMENTS'), limits: [5, 5000, 0, 0] },
  { key: 'stock_keeper', name: 'Stock keeper', permissions: codes('STOCK_DOCUMENTS'), limits: [0, 0, 0, 0] },
] as const;
```

**Written with it:** `src/seed.ts`, a script that fills an empty development database with one shop so there is something to try everything on. It is a good example of using Drizzle outside Nest, and of doing several inserts in one transaction.

**Commands**

```bash
pnpm seed
```

**Check**

```bash
pnpm seed     # shop DH01, owner@positive.test / owner-password, terminals TEST-D3PRO-0001 and TEST-V3-0001, PINs 1111 2222 3333
pnpm seed     # "Shop DH01 already exists. Nothing to do."
```

---

## 2.6 Who is calling

**Why.** Every request must answer four questions before any rule runs: which account, which shop, which device, which employee. One guard answers them from the request headers and puts the result on `req.ctx`. Nothing after it reads a header again.

**The files to understand**

`src/common/request-context.ts`: the shape of the answer, and the small decorators routes use (`@Ctx()`, `@Public()`, `@RequirePermission()`, `@Idempotent()`). A decorator like `@Public()` only attaches a label to a route; a guard reads the label later.

```ts
import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';

export type Client = 'WEB' | 'POS' | 'HANDHELD';

// What the backend knows about the caller of this request.
export interface RequestContext {
  accountId: string;
  client: Client;
  shopId?: string;
  isOwner: boolean;
  terminalId?: string;
  employeeId?: string;
}

export const Ctx = createParamDecorator((_: unknown, ec: ExecutionContext): RequestContext => {
  return ec.switchToHttp().getRequest().ctx;
});

export const IS_PUBLIC = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC, true);

export const REQUIRED_PERMISSION = 'requiredPermission';
// @RequirePermission('STAFF_EDIT') checks WEB_STAFF_EDIT, POS_STAFF_EDIT or HANDHELD_STAFF_EDIT,
// depending on the client that sent the request.
export const RequirePermission = (permission: string) => SetMetadata(REQUIRED_PERMISSION, permission);

export const IDEMPOTENT = 'idempotent';
export const Idempotent = () => SetMetadata(IDEMPOTENT, true);
```

`src/v1/identity/auth/context.guard.ts`: read it top to bottom; the four numbered comments are the four questions.

```ts
import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { and, eq } from 'drizzle-orm';
import { AppError } from '../../../common/app-error.js';
import { type Client, IS_PUBLIC, type RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { employees } from '../../organization/employee/schemas/employee.schema.js';
import { terminals } from '../../organization/terminal/schemas/terminal.schema.js';
import { accountShops } from './schemas/account.schema.js';

const CLIENTS: Record<string, Client> = { counter: 'POS', handheld: 'HANDHELD', web: 'WEB' };
const UUID = /^[0-9a-f-]{36}$/i;

// Runs before every request. It answers: who is calling, for which shop, from which device,
// and which employee is acting. The answer is put on req.ctx for everything after it.
//   Authorization: Bearer <account token>   who signed in
//   X-Shop-Id                               which shop
//   X-Device-Type                           counter | handheld | web
//   X-Terminal-Serial                       the Sunmi serial (POS only)
//   X-Employee-Token                        from the PIN check (POS only)
@Injectable()
export class ContextGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    @InjectDb() private readonly db: Db,
  ) {}

  async canActivate(ec: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ec.getHandler(), ec.getClass()])) return true;
    const req = ec.switchToHttp().getRequest();
    const header = (name: string): string | undefined => {
      const v = req.headers[name];
      return typeof v === 'string' && v.length > 0 ? v : undefined;
    };

    // 1. The account
    const bearer = header('authorization')?.replace(/^Bearer /, '');
    const account = bearer ? await this.jwt.verifyAsync(bearer).catch(() => null) : null;
    if (!account || account.typ !== 'acc') throw new AppError('UNAUTHENTICATED');

    const ctx: RequestContext = {
      accountId: account.sub,
      client: CLIENTS[header('x-device-type') ?? 'web'] ?? 'WEB',
      isOwner: false,
    };

    // 2. The shop: the account must be allowed in
    const shopId = header('x-shop-id');
    if (shopId) {
      if (!UUID.test(shopId)) throw new AppError('NO_SHOP_ACCESS');
      const [access] = await this.db
        .select()
        .from(accountShops)
        .where(and(eq(accountShops.accountId, ctx.accountId), eq(accountShops.shopId, shopId)));
      if (!access) throw new AppError('NO_SHOP_ACCESS');
      ctx.shopId = shopId;
      ctx.isOwner = access.isOwner;

      // 3. The terminal: must be bound to this shop
      const serial = header('x-terminal-serial');
      if (serial) {
        const [terminal] = await this.db
          .select({ id: terminals.id })
          .from(terminals)
          .where(and(eq(terminals.serial, serial), eq(terminals.shopId, shopId)));
        if (!terminal) throw new AppError('TERMINAL_NOT_BOUND');
        ctx.terminalId = terminal.id;
      }

      // 4. The employee: on the POS from the PIN token, on the web from the account
      const employeeToken = header('x-employee-token');
      if (employeeToken) {
        const emp = await this.jwt.verifyAsync(employeeToken).catch(() => null);
        if (!emp || emp.typ !== 'emp' || emp.shopId !== shopId) throw new AppError('UNAUTHENTICATED');
        ctx.employeeId = emp.sub;
      } else if (ctx.client === 'WEB') {
        const [emp] = await this.db
          .select({ id: employees.id })
          .from(employees)
          .where(and(eq(employees.shopId, shopId), eq(employees.accountId, ctx.accountId), eq(employees.status, 'enabled')));
        ctx.employeeId = emp?.id;
      }
    }

    req.ctx = ctx;
    return true;
  }
}
```

**Written around them.** The guard is registered once in `v1.module.ts` as a global guard (`APP_GUARD`), so it runs before every route. Health, sign-up and sign-in are marked `@Public()`. `GET /auth/me` uses `@Ctx()` to learn who is asking.

**Check.** These two lines put a token and the seeded shop id into your terminal; later checks reuse them.

```bash
TOKEN=$(curl -s -X POST localhost:3000/v1/auth/sign-in -H 'content-type: application/json' \
  -d '{"login":"owner@positive.test","password":"owner-password"}' \
  | node -pe 'JSON.parse(require("fs").readFileSync(0)).data.token')
SHOP=$(curl -s localhost:3000/v1/auth/me -H "authorization: Bearer $TOKEN" \
  | node -pe 'JSON.parse(require("fs").readFileSync(0)).data.shops[0].id')
echo $SHOP                                  # a uuid
curl -s localhost:3000/v1/auth/me           # UNAUTHENTICATED, code 110001
curl -s localhost:3000/v1/auth/me -H "authorization: Bearer $TOKEN" \
  -H "x-shop-id: 00000000-0000-0000-0000-000000000000"       # NO_SHOP_ACCESS, code 110003
curl -s localhost:3000/v1/health            # still open without a token
```

---

## 2.7 Audit trail and push

**Why.** Two helpers every later module calls. The audit trail records who did what from which device; the requirements ask for it on every order change, refund, void, price change and stock document. Push tells the shop's devices that something changed, over MQTT on the topic `shop/<shop id>`.

**Commands**

```bash
pnpm add mqtt@5.16.1
```

**The files to understand**

`src/v1/platform/audit/audit.service.ts`. Notice the `tx` parameter: when a change runs in a transaction, the audit row is written in the same transaction, so both are saved or neither.

```ts
import { Injectable } from '@nestjs/common';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { auditLog } from './schemas/audit-log.schema.js';

export interface AuditEntry {
  action: string;
  entity: string;
  entityId?: string;
  before?: unknown;
  after?: unknown;
}

@Injectable()
export class AuditService {
  constructor(@InjectDb() private readonly db: Db) {}

  // Pass tx when the change itself runs in a transaction, so the audit row
  // is saved or rolled back together with the change.
  async record(ctx: Partial<RequestContext>, entry: AuditEntry, tx: Pick<Db, 'insert'> = this.db) {
    await tx.insert(auditLog).values({
      shopId: ctx.shopId,
      accountId: ctx.accountId,
      employeeId: ctx.employeeId,
      terminalId: ctx.terminalId,
      ...entry,
    });
  }
}
```

`src/v1/platform/push/push.service.ts`. Notice that `publish` never throws: a broker that is down must not stop a sale.

```ts
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import mqtt, { type MqttClient } from 'mqtt';
import { env } from '../../../config/env.js';

export type PushAction =
  | 'settings.changed'
  | 'permissions.changed'
  | 'employees.changed'
  | 'terminals.changed'
  | 'shop.changed';

@Injectable()
export class PushService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Push');
  private client?: MqttClient;

  onModuleInit() {
    // connect() returns at once and keeps retrying in the background.
    this.client = mqtt.connect(env.MQTT_URL, { reconnectPeriod: 2000 });
    this.client.on('connect', () => this.logger.log(`connected to ${env.MQTT_URL}`));
    this.client.on('error', (e) => this.logger.warn(`broker: ${e.message}`));
  }

  // Tell every device of a shop that something changed. Never throws: if the broker
  // is down the change is still saved, and devices catch up by polling.
  publish(shopId: string, action: PushAction, payload: Record<string, unknown> = {}) {
    const message = JSON.stringify({ id: randomUUID(), action, at: new Date().toISOString(), payload });
    this.client?.publish(`shop/${shopId}`, message, { qos: 1 }, (err) => {
      if (err) this.logger.warn(`publish ${action} failed: ${err.message}`);
    });
  }

  async onModuleDestroy() {
    await this.client?.endAsync(true);
  }
}
```

**Written with them:** `scripts/push-listen.ts` (`pnpm push:listen`), which prints every message the backend sends, as a device would receive it.

**Check**

```bash
pnpm dev                   # the log shows "[Push] connected to mqtt://localhost:1883"
docker compose stop mqtt   # the backend keeps running and logs a warning every 2 seconds
docker compose start mqtt  # "connected" again, by itself
```

---

## 2.8 PIN check

**Why.** On a terminal the 4-digit PIN alone says who is selling. So the backend must find an employee from a PIN without ever storing the PIN: that is what `pinHmac` was for. Wrong tries are counted per terminal, because with a wrong PIN there is no employee to count them against.

**The file to understand:** `src/v1/identity/pin/pin.service.ts`, the first three methods. `grants` collects what an employee may do through all their roles. `identify` finds the employee and counts wrong tries. `check` is what the PIN page calls.

```ts
import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { AppError } from '../../../common/app-error.js';
import { permissionCode } from '../permission/permissions.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { employeeRoles, employees } from '../../organization/employee/schemas/employee.schema.js';
import { terminals } from '../../organization/terminal/schemas/terminal.schema.js';
import { AuditService } from '../../platform/audit/audit.service.js';
import { pinHmac } from '../auth/password.js';
import { roles } from '../role/schemas/role.schema.js';
import { pinAuthorisations } from './schemas/pin-authorisation.schema.js';

const MAX_WRONG_PINS = 5;
const LOCK_SECONDS = 60;
const AUTHORISATION_SECONDS = 120;

@Injectable()
export class PinService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly jwt: JwtService,
    private readonly audit: AuditService,
  ) {}

  // The permissions and discount limits an employee has through all of their roles.
  async grants(employeeId: string) {
    const rows = await this.db
      .select({ role: roles })
      .from(employeeRoles)
      .innerJoin(roles, eq(roles.id, employeeRoles.roleId))
      .where(eq(employeeRoles.employeeId, employeeId));
    const permissions = [...new Set(rows.flatMap((r) => r.role.permissions))];
    // With several roles the most generous limit wins; null means no limit.
    const most = (pick: (r: typeof roles.$inferSelect) => number | null) =>
      rows.length === 0 ? 0 : rows.some((r) => pick(r.role) === null) ? null : Math.max(...rows.map((r) => pick(r.role)!));
    return {
      permissions,
      discountLimits: {
        itemPercent: most((r) => r.itemDiscountPercent),
        itemAmount: most((r) => r.itemDiscountAmount),
        orderPercent: most((r) => r.orderDiscountPercent),
        orderAmount: most((r) => r.orderDiscountAmount),
      },
    };
  }

  // Find the enabled employee with this PIN in the shop. Counts wrong tries per terminal.
  private async identify(ctx: RequestContext, pin: string) {
    if (!ctx.shopId || !ctx.terminalId) throw new AppError('TERMINAL_NOT_BOUND');
    const [terminal] = await this.db.select().from(terminals).where(eq(terminals.id, ctx.terminalId));
    if (terminal!.pinLockedUntil && terminal!.pinLockedUntil > new Date()) throw new AppError('PIN_LOCKED');

    const [employee] = await this.db
      .select()
      .from(employees)
      .where(and(eq(employees.shopId, ctx.shopId), eq(employees.pinHmac, pinHmac(ctx.shopId, pin))));

    if (!employee) {
      const fails = terminal!.pinFailCount + 1;
      const lock = fails >= MAX_WRONG_PINS;
      await this.db
        .update(terminals)
        .set({ pinFailCount: lock ? 0 : fails, pinLockedUntil: lock ? new Date(Date.now() + LOCK_SECONDS * 1000) : null })
        .where(eq(terminals.id, terminal!.id));
      if (lock) await this.audit.record(ctx, { action: 'pin.locked', entity: 'terminal', entityId: terminal!.id });
      throw new AppError(lock ? 'PIN_LOCKED' : 'PIN_WRONG', { triesLeft: MAX_WRONG_PINS - fails });
    }
    if (terminal!.pinFailCount > 0) await this.db.update(terminals).set({ pinFailCount: 0 }).where(eq(terminals.id, terminal!.id));
    if (employee.status !== 'enabled') throw new AppError('EMPLOYEE_DISABLED');
    return employee;
  }

  // PIN page: who is this, and what may they do.
  async check(ctx: RequestContext, pin: string) {
    const employee = await this.identify(ctx, pin);
    const employeeToken = await this.jwt.signAsync({ sub: employee.id, shopId: ctx.shopId, typ: 'emp' }, { expiresIn: '16h' });
    return {
      employeeToken,
      employee: { id: employee.id, staffNo: employee.staffNo, name: employee.name },
      ...(await this.grants(employee.id)),
    };
  }

  // authorise() and consume() follow: step 2.9
}
```

**Written around it:** `identity/pin/pin.controller.ts`, with `POST /pin/check`. The body rule is one line of zod: exactly four digits.

**Check**

```bash
POS=(-H "authorization: Bearer $TOKEN" -H "x-shop-id: $SHOP" -H "x-device-type: counter" \
     -H "x-terminal-serial: TEST-D3PRO-0001" -H "content-type: application/json")
curl -s -X POST localhost:3000/v1/pin/check "${POS[@]}" -d '{"pin":"2222"}'
# employee 00002 "Karim (cashier)", permissions [POS_SELL, HANDHELD_SELL, POS_OPEN_DRAWER, ...],
# discountLimits {"itemPercent":10,"itemAmount":10000,"orderPercent":5,"orderAmount":20000}
curl -s -X POST localhost:3000/v1/pin/check "${POS[@]}" -d '{"pin":"9999"}'
# PIN_WRONG with details {"triesLeft":4}. Four more and it answers PIN_LOCKED for one minute,
# also for the right PIN. The handheld (TEST-V3-0001) is not locked.
```

---

## 2.9 PIN authorisation

**Why.** A cashier asks for a refund; the manager types their PIN on the cashier's terminal; that allows one refund. The authorisation is a row that can be used exactly once. The single `UPDATE ... WHERE used_at IS NULL` is the important line: the database, not our code, guarantees that two requests arriving together cannot both use it.

**The code to understand:** the last two methods of `pin.service.ts`.

```ts
  // A senior employee types their PIN to allow one action by someone else.
  async authorise(ctx: RequestContext, pin: string, permission: string) {
    const authoriser = await this.identify(ctx, pin);
    const code = permissionCode(ctx.client, permission);
    const { permissions } = await this.grants(authoriser.id);
    if (!permissions.includes(code)) throw new AppError('NO_PERMISSION');
    const [row] = await this.db
      .insert(pinAuthorisations)
      .values({ shopId: ctx.shopId!, authorisedBy: authoriser.id, permission: code, expiresAt: new Date(Date.now() + AUTHORISATION_SECONDS * 1000) })
      .returning();
    await this.audit.record(ctx, { action: 'pin.authorise', entity: 'pin_authorisation', entityId: row!.id, after: { permission: code, authorisedBy: authoriser.staffNo } });
    return { authorisationId: row!.id, expiresAt: row!.expiresAt, authorisedBy: { staffNo: authoriser.staffNo, name: authoriser.name } };
  }

  // Use an authorisation. One UPDATE does the check and the "mark used" together,
  // so two requests can never both use the same authorisation.
  async consume(shopId: string, authorisationId: string, permissionCodeNeeded: string): Promise<boolean> {
    const used = await this.db
      .update(pinAuthorisations)
      .set({ usedAt: sql`now()` })
      .where(
        and(
          eq(pinAuthorisations.id, authorisationId),
          eq(pinAuthorisations.shopId, shopId),
          eq(pinAuthorisations.permission, permissionCodeNeeded),
          isNull(pinAuthorisations.usedAt),
          gt(pinAuthorisations.expiresAt, sql`now()`),
        ),
      )
      .returning({ id: pinAuthorisations.id });
    return used.length === 1;
  }
```

**Written around it:** `POST /pin/authorise` in the PIN controller. Its body takes a PIN and the name of a permission from the catalogue.

**Check**

```bash
curl -s -X POST localhost:3000/v1/pin/authorise "${POS[@]}" -d '{"pin":"1111","permission":"REFUND"}'
# authorisationId, expiresAt two minutes from now, authorisedBy 00001
curl -s -X POST localhost:3000/v1/pin/authorise "${POS[@]}" -d '{"pin":"2222","permission":"REFUND"}'
# NO_PERMISSION: the cashier cannot authorise a refund
```

---

## 2.10 Permission guard

**Why.** A route says what it needs with `@RequirePermission('REFUND')`. The guard decides. Note the rule about the owner: on the POS the person acting is whoever typed the PIN, even when the terminal is signed in with the owner's account. The first version got this wrong and the tests caught it: a cashier on an owner-signed terminal could do everything.

**The file to understand:** `src/v1/identity/permission/permission.guard.ts`.

```ts
import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AppError } from '../../../common/app-error.js';
import { REQUIRED_PERMISSION, type RequestContext } from '../../../common/request-context.js';
import { PinService } from '../pin/pin.service.js';
import { permissionCode } from './permissions.js';

// Runs after ContextGuard, on routes marked @RequirePermission('X').
// Allowed when: the caller owns the shop, or the acting employee has the permission,
// or the request carries a manager's one-time PIN authorisation for exactly this permission.
@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly pins: PinService,
  ) {}

  async canActivate(ec: ExecutionContext): Promise<boolean> {
    const needed = this.reflector.get<string>(REQUIRED_PERMISSION, ec.getHandler());
    if (!needed) return true;

    const req = ec.switchToHttp().getRequest();
    const ctx: RequestContext = req.ctx;
    if (!ctx?.shopId) throw new AppError('NO_SHOP_ACCESS');
    // The owner may do everything in the back office. On a POS the person acting is the
    // employee who typed the PIN, whoever's account the terminal is signed in with.
    if (ctx.isOwner && ctx.client === 'WEB') return true;

    const code = permissionCode(ctx.client, needed);
    if (ctx.employeeId) {
      const { permissions } = await this.pins.grants(ctx.employeeId);
      if (permissions.includes(code)) return true;
    }

    const authorisationId = req.headers['x-pin-authorisation'];
    if (typeof authorisationId === 'string') {
      if (/^[0-9a-f-]{36}$/i.test(authorisationId) && (await this.pins.consume(ctx.shopId, authorisationId, code))) return true;
      throw new AppError('PIN_AUTH_INVALID');
    }
    throw new AppError('NO_PERMISSION', { permission: code });
  }
}
```

**Written around it.** It is registered in `v1.module.ts` as the second global guard, after the context guard. The order matters: first find out who is calling, then check what they may do.

---

## 2.11 Settings

**Why.** Shop behaviour (tax regime, timeouts, receipt language) is settings, not code, so the shop changes it without a release. The registry is the list of what exists: a key that is not there cannot be saved, and every value is validated.

**The file to understand:** `src/v1/platform/settings/settings.registry.ts`. Adding a setting later is adding one line here.

```ts
import { z } from 'zod';

// Every shop setting, its allowed values and its default.
// A key that is not here does not exist. Adding a setting = adding one line.
export const SETTINGS = {
  'selling.merge_identical_lines': { schema: z.boolean(), default: true },
  'selling.auto_print_receipt': { schema: z.boolean(), default: true },
  'selling.request_timeout_seconds': { schema: z.number().int().min(1).max(30), default: 5 },
  'stock.oversell_policy': { schema: z.enum(['allow', 'warn', 'pin', 'block']), default: 'warn' },
  'tax.regime': { schema: z.enum(['standard', 'trading_stage']), default: 'standard' },
  'tax.prices_include_vat': { schema: z.boolean(), default: true },
  // BDT 25,000 in poisha: above this the POS asks for the buyer's name and BIN
  'tax.buyer_details_threshold': { schema: z.number().int().min(0), default: 2_500_000 },
  'offline.price_age_warning_hours': { schema: z.number().int().min(1).max(168), default: 24 },
  'format.numerals': { schema: z.enum(['western', 'bangla']), default: 'western' },
  'format.grouping': { schema: z.enum(['lakh', 'thousands']), default: 'lakh' },
  'receipt.language': { schema: z.enum(['bn', 'en', 'both']), default: 'both' },
} as const;

export type SettingKey = keyof typeof SETTINGS;

export function isSettingKey(key: string): key is SettingKey {
  return key in SETTINGS;
}
```

**Written around it**

| File | What it does |
| --- | --- |
| `platform/settings/settings.service.ts` | `all` returns every setting with its value (stored, or the default) and version (0 = never changed). `set` validates with the registry, saves with the version check, records the audit entry and pushes `settings.changed` |
| `platform/settings/settings.controller.ts` | `GET /settings`, and `PUT /settings/:key`, the first route that uses `@RequirePermission` |

**Check.** Run `pnpm push:listen` in a third terminal first.

```bash
EMP=$(curl -s -X POST localhost:3000/v1/pin/check "${POS[@]}" -d '{"pin":"2222"}' \
  | node -pe 'JSON.parse(require("fs").readFileSync(0)).data.employeeToken')
SET=(-X PUT localhost:3000/v1/settings/receipt.language "${POS[@]}" -H "x-employee-token: $EMP")

curl -s "${SET[@]}" -d '{"value":"bn","version":0}'
# NO_PERMISSION, details {"permission":"POS_SETTINGS_EDIT"}: the cashier may not

AUTH=$(curl -s -X POST localhost:3000/v1/pin/authorise "${POS[@]}" -H "x-employee-token: $EMP" \
  -d '{"pin":"1111","permission":"SETTINGS_EDIT"}' \
  | node -pe 'JSON.parse(require("fs").readFileSync(0)).data.authorisationId')
curl -s "${SET[@]}" -H "x-pin-authorisation: $AUTH" -d '{"value":"bn","version":0}'
# {"ok":true,"data":{"key":"receipt.language","value":"bn","version":1}}
# and the push:listen terminal prints: shop/<id> {"action":"settings.changed",...}
curl -s "${SET[@]}" -H "x-pin-authorisation: $AUTH" -d '{"value":"en","version":1}'
# PIN_AUTH_INVALID: the authorisation was used
```

---

## 2.12 Duplicate protection

**Why.** On a bad connection the POS sends a request, gets no answer and sends it again. Without protection that is two sales. The client makes up a key per action and sends it in the `Idempotency-Key` header; the first request claims the key in the database, a repeat gets the first answer back. Offline sync in a later chapter rests on exactly this.

**The file to understand:** `src/v1/platform/idempotency/idempotency.interceptor.ts`. The claim is an INSERT with `onConflictDoNothing`: only one request can insert the row, and the database decides which.

```ts
import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { and, eq } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { catchError, from, mergeMap, switchMap, throwError } from 'rxjs';
import { AppError } from '../../../common/app-error.js';
import { IDEMPOTENT } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { idempotencyKeys } from './schemas/idempotency-key.schema.js';

// For routes marked @Idempotent(): the client sends an Idempotency-Key header it made up.
// The first request runs. A repeat with the same key gets the first answer back
// and nothing is created twice.
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    @InjectDb() private readonly db: Db,
  ) {}

  intercept(ec: ExecutionContext, next: CallHandler) {
    if (!this.reflector.get<boolean>(IDEMPOTENT, ec.getHandler())) return next.handle();

    const req = ec.switchToHttp().getRequest();
    const key = req.headers['idempotency-key'];
    if (typeof key !== 'string' || key.length < 8 || key.length > 80) {
      throw new AppError('VALIDATION', [{ path: 'Idempotency-Key', message: 'header required (8-80 characters)' }]);
    }
    const scope: string = req.ctx?.shopId ?? req.ctx?.accountId ?? 'public';
    const requestHash = createHash('sha256')
      .update(`${req.method} ${req.path} ${JSON.stringify(req.body ?? {})}`)
      .digest('hex');
    const where = and(eq(idempotencyKeys.scope, scope), eq(idempotencyKeys.key, key));

    // Try to claim the key. Only one request can insert the row; the database decides who.
    const claim = this.db
      .insert(idempotencyKeys)
      .values({ scope, key, requestHash, status: 'in_progress' })
      .onConflictDoNothing()
      .returning();

    return from(claim).pipe(
      switchMap(([claimed]) => {
        if (!claimed) return from(this.replay(where, requestHash));
        return next.handle().pipe(
          mergeMap(async (body) => {
            await this.db
              .update(idempotencyKeys)
              .set({ status: 'done', responseStatus: 200, responseBody: body ?? null })
              .where(where);
            return body;
          }),
          // The request failed: free the key so the client can try again.
          catchError((err) => from(this.db.delete(idempotencyKeys).where(where)).pipe(switchMap(() => throwError(() => err)))),
        );
      }),
    );
  }

  private async replay(where: ReturnType<typeof and>, requestHash: string) {
    const [row] = await this.db.select().from(idempotencyKeys).where(where);
    if (!row || row.status === 'in_progress') throw new AppError('DUPLICATE_IN_PROGRESS');
    if (row.requestHash !== requestHash) throw new AppError('IDEMPOTENCY_KEY_REUSED');
    return row.responseBody;
  }
}
```

**Written around it.** Registered in `v1.module.ts` as a global interceptor. It only acts on routes marked `@Idempotent()`; from here on every creating route is.

---

## 2.13 Shops: the first full module

**Why.** The first module in the layout every module follows: `schemas/`, `dto/`, repository, service, controller. The repository holds the version check that the whole product uses for "someone else changed this".

**The file to understand:** `src/v1/organization/shop/shop.repository.ts`.

```ts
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
```

**Written around it.** Read them in this order; together they are the pattern for a module.

| File | What it does |
| --- | --- |
| `organization/shop/dto/shop.dto.ts` | What may come in. The shop code is not in the edit rules: it is printed in invoice numbers and can never change |
| `organization/shop/shop.service.ts` | `create` does four things in one transaction: the shop, its owner, its four starting roles, the audit entry. `update` turns "no row came back" into `VERSION_CONFLICT` |
| `organization/shop/shop.controller.ts` | `POST /shops` (`@Idempotent()`), `GET /shops/current`, `PATCH /shops/current` (`@RequirePermission('SHOP_EDIT')`) |

**Check**

```bash
WEB=(-H "authorization: Bearer $TOKEN" -H "content-type: application/json")
KEY=$(uuidgen)
curl -s -X POST localhost:3000/v1/shops "${WEB[@]}" -H "idempotency-key: $KEY" -d '{"code":"CT01","name":"Chattogram Shop"}'
curl -s -X POST localhost:3000/v1/shops "${WEB[@]}" -H "idempotency-key: $KEY" -d '{"code":"CT01","name":"Chattogram Shop"}'
# the same shop id both times; the database has one CT01
curl -s -X POST localhost:3000/v1/shops "${WEB[@]}" -H "idempotency-key: $(uuidgen)" -d '{"code":"CT01","name":"Again"}'
# SHOP_CODE_TAKEN
curl -s -X PATCH localhost:3000/v1/shops/current "${WEB[@]}" -H "x-shop-id: $SHOP" -d '{"version":1,"name":"Dhaka Shop"}'  # version 2
curl -s -X PATCH localhost:3000/v1/shops/current "${WEB[@]}" -H "x-shop-id: $SHOP" -d '{"version":1,"name":"Too late"}'    # VERSION_CONFLICT
```

---

## 2.14 Terminals

**Why.** A device is bound to a shop by its Sunmi serial number and gets a short code (T1, T2). That code becomes part of every invoice number the terminal issues (`DH01-T2-2627-000123`), so two terminals must never get the same code, even when both are added in the same second. The row lock is how.

**The code to understand:** `list()` and `bind()` in `src/v1/organization/terminal/terminal.service.ts`. `select ... for update` locks the shop's row until the transaction ends, so a second bind waits for the first.

```ts
import { Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { AppError } from '../../../common/app-error.js';
import type { RequestContext } from '../../../common/request-context.js';
import { type Db, InjectDb } from '../../../db/db.module.js';
import { accountShops } from '../../identity/auth/schemas/account.schema.js';
import { AuditService } from '../../platform/audit/audit.service.js';
import { PushService } from '../../platform/push/push.service.js';
import { shops } from '../shop/schemas/shop.schema.js';
import { terminals } from './schemas/terminal.schema.js';

@Injectable()
export class TerminalService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly push: PushService,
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

  // bySerial() and rename() follow
}
```

**Written the same way,** in the same file and its controller:

| What | Worth noticing |
| --- | --- |
| `bySerial` | "Which shop does this device belong to?" An unknown serial and a shop you cannot enter give the same answer, so nobody can probe which serials exist |
| `rename` | Version-checked, like the shop |
| `organization/terminal/terminal.controller.ts` | Four routes; binding and renaming need `DEVICES_EDIT` |

**Check**

```bash
curl -s localhost:3000/v1/terminals/by-serial/TEST-D3PRO-0001 -H "authorization: Bearer $TOKEN"
# the terminal (code T1) and shop DH01
curl -s -X POST localhost:3000/v1/terminals "${WEB[@]}" -H "x-shop-id: $SHOP" -H "idempotency-key: $(uuidgen)" \
  -d '{"serial":"TEST-D3PRO-0002","name":"Counter 2","deviceType":"counter"}'      # code T3
curl -s -X POST localhost:3000/v1/terminals "${WEB[@]}" -H "x-shop-id: $SHOP" -H "idempotency-key: $(uuidgen)" \
  -d '{"serial":"TEST-D3PRO-0002","name":"Again","deviceType":"counter"}'          # SERIAL_TAKEN
```

---

## 2.15 Roles

**Why.** The owner edits what each role may do and its four discount limits. The input rules are the interesting part: a role can only hold permission codes that exist in the catalogue, and a limit is either a number or `null` for "no limit".

**The file to understand:** `src/v1/identity/role/dto/role.dto.ts`. `z.enum(ALL_PERMISSION_CODES)` ties the input rule to the catalogue from step 2.5, so the two can never disagree.

```ts
import { z } from 'zod';
import { ALL_PERMISSION_CODES } from '../../permission/permissions.js';

const percent = z.number().int().min(0).max(100).nullable();
const amount = z.number().int().min(0).nullable();

export const roleDto = z.object({
  name: z.string().trim().min(1).max(60),
  permissions: z.array(z.enum(ALL_PERMISSION_CODES as [string, ...string[]])),
  itemDiscountPercent: percent,
  itemDiscountAmount: amount,
  orderDiscountPercent: percent,
  orderDiscountAmount: amount,
});
export const updateRoleDto = roleDto.partial().extend({ version: z.number().int().min(1) });

export type RoleDto = z.infer<typeof roleDto>;
```

**Written the same way as the shop module**

| File | Worth noticing |
| --- | --- |
| `identity/role/role.service.ts` | A built-in role and a role still given to an employee cannot be deleted. An edit pushes `permissions.changed`, because terminals keep permissions for offline use |
| `identity/role/role.controller.ts` | Also serves `GET /permissions`, the catalogue itself |

**Check**

```bash
curl -s localhost:3000/v1/roles "${WEB[@]}" -H "x-shop-id: $SHOP"     # four roles, isSystem true
curl -s -X POST localhost:3000/v1/roles "${WEB[@]}" -H "x-shop-id: $SHOP" -H "idempotency-key: $(uuidgen)" \
  -d '{"name":"Supervisor","permissions":["POS_FLY"],"itemDiscountPercent":20,"itemDiscountAmount":null,"orderDiscountPercent":10,"orderDiscountAmount":null}'
# VALIDATION: POS_FLY is not in the catalogue. Change it to POS_REFUND and it is created.
```

---

## 2.16 Employees

**Why.** The module with the most rules a person can run into: PIN taken, the manager who cannot be disabled, delete only after disable, an optional back-office login.

**The file to understand:** `src/v1/organization/employee/dto/employee.dto.ts`. Two DTOs, one for creating and one for editing; the edit one has `version` and everything else optional.

```ts
import { z } from 'zod';

const pin = z.string().regex(/^\d{4}$/, 'PIN is 4 digits');

export const createEmployeeDto = z.object({
  name: z.string().trim().min(1).max(120),
  pin,
  roleIds: z.array(z.uuid()).min(1),
  // Optional back-office login. Fixed once created.
  login: z
    .object({
      phone: z.string().regex(/^01[3-9]\d{8}$/).optional(),
      email: z.email().optional(),
      password: z.string().min(8).max(100),
    })
    .refine((v) => v.phone || v.email, { message: 'phone or email is required' })
    .optional(),
});

export const updateEmployeeDto = z.object({
  version: z.number().int().min(1),
  name: z.string().trim().min(1).max(120).optional(),
  pin: pin.optional(),
  roleIds: z.array(z.uuid()).min(1).optional(),
  status: z.enum(['enabled', 'disabled']).optional(),
});

export type CreateEmployeeDto = z.infer<typeof createEmployeeDto>;
export type UpdateEmployeeDto = z.infer<typeof updateEmployeeDto>;
```

**Written around it**

| File | Worth noticing |
| --- | --- |
| `organization/employee/employee.service.ts` | Staff numbers are given out under the same shop row lock as terminal codes. The PIN hash is removed from everything that leaves the service (`view`). A unique-constraint error from the database is turned into `PIN_TAKEN`. The audit entry says that the PIN changed, never what it is |
| `organization/employee/employee.controller.ts` | Every route needs `STAFF_EDIT` |
| `platform/audit/audit.controller.ts` | `GET /audit`, newest first, for the shop of the caller |

**Check**

```bash
curl -s localhost:3000/v1/employees "${WEB[@]}" -H "x-shop-id: $SHOP"     # 00001, 00002, 00003; no pinHmac anywhere
ROLE=$(curl -s localhost:3000/v1/roles "${WEB[@]}" -H "x-shop-id: $SHOP" \
  | node -pe 'JSON.parse(require("fs").readFileSync(0)).data.find(r=>r.key==="cashier").id')
curl -s -X POST localhost:3000/v1/employees "${WEB[@]}" -H "x-shop-id: $SHOP" -H "idempotency-key: $(uuidgen)" \
  -d "{\"name\":\"New\",\"pin\":\"1111\",\"roleIds\":[\"$ROLE\"]}"          # PIN_TAKEN
curl -s "localhost:3000/v1/audit?limit=5" "${WEB[@]}" -H "x-shop-id: $SHOP"   # the last things you did
```

---

## 2.17 The tests

**Why.** A feature is done when every outcome a person can reach has been tried, not when the happy path works. The 26 tests are those outcomes.

**Commands**

```bash
pnpm add -D aedes@1.2.0     # an MQTT broker that runs inside the test process
pnpm test:e2e
```

**The file to understand:** `test/core.e2e-spec.ts`. Read it top to bottom once: it is the chapter told as a story, from sign-up to the audit trail. The helper `call()` near the top builds a request as a given caller, which keeps each test to a line or two.

**Written with it**

| File | What it does |
| --- | --- |
| `test/global-setup.ts` | Runs once before the tests: creates the database `positive_test` if needed, applies the migrations, empties the tables |
| `vitest.config.e2e.ts` | Points the tests at their own database and their own broker (port 1884), so they never touch your development data |

**What the 26 tests cover**

| Area | Outcomes |
| --- | --- |
| Sign-in | sign-up, sign-in; registered e-mail refused; wrong password and unknown login give the same answer; missing or broken token; validation message in Bangla |
| Shops | created once when the request is sent twice at the same moment; key reused for another body; missing key; code taken; four starting roles; a stranger cannot enter; edit on an old version rejected |
| Terminals | two bound at the same moment get T1 and T2; serial taken; device finds its shop; unknown serial and foreign shop look the same |
| Employees | numbered from 00001, also under a race; PIN unique on create and on edit; bad PIN format; manager cannot be disabled or deleted; delete only after disable; login gives access with that role only |
| PIN | identifies the employee with permissions and limits; needs a bound terminal; disabled employee refused; five wrong tries lock that terminal only, then it opens |
| Permissions | cashier blocked on an owner-signed terminal; cashier cannot authorise; manager authorises once; reuse refused; five simultaneous uses, one succeeds; wrong permission and expired authorisation refused |
| Settings and push | defaults; version check; bad value; unknown key; devices receive the change |
| Roles and audit | custom role created, edited, protected when in use; built-in role protected; rights follow the role at once; every action is in the audit trail and no PIN is |

**Check for the whole chapter**

```bash
pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e
```

---

## Routes added in this chapter

| Route | Needs | Notes |
| --- | --- | --- |
| `GET /v1/health` | nothing | Also checks the database |
| `POST /v1/auth/sign-up`, `POST /v1/auth/sign-in` | nothing | Wrong password and unknown login give the same answer |
| `GET /v1/auth/me` | sign-in | The account and its shops |
| `POST /v1/shops` | sign-in | Creates the shop, makes the caller owner, adds the starting roles |
| `GET /v1/shops/current` | shop | |
| `PATCH /v1/shops/current` | `SHOP_EDIT` | Version-checked; the shop code never changes |
| `GET /v1/terminals` | shop | |
| `GET /v1/terminals/by-serial/:serial` | sign-in | "Which shop is this device bound to?" |
| `POST /v1/terminals`, `PATCH /v1/terminals/:id` | `DEVICES_EDIT` | Bind by serial; rename |
| `GET /v1/permissions` | sign-in | The permission catalogue |
| `GET /v1/roles` | shop | |
| `POST /v1/roles`, `PATCH`, `DELETE /v1/roles/:id` | `ROLES_EDIT` | Built-in and in-use roles cannot be deleted |
| `GET`, `POST /v1/employees`, `PATCH`, `DELETE /v1/employees/:id` | `STAFF_EDIT` | |
| `POST /v1/pin/check` | shop and terminal | Returns the employee token, permissions and discount limits |
| `POST /v1/pin/authorise` | shop and terminal | Returns a one-time authorisation id, valid 2 minutes |
| `GET /v1/settings` | shop | Every setting with its value and version |
| `PUT /v1/settings/:key` | `SETTINGS_EDIT` | |
| `GET /v1/audit` | `REPORTS_VIEW` | Newest first |

## How a request is identified

| Header | Meaning |
| --- | --- |
| `Authorization: Bearer <token>` | The account that signed in (12-hour token from sign-in) |
| `X-Shop-Id` | The shop; the account must have access |
| `X-Device-Type` | `counter`, `handheld` or `web` (default); decides which permission codes apply |
| `X-Terminal-Serial` | The Sunmi serial; must be bound to that shop |
| `X-Employee-Token` | From `POST /pin/check`; the employee acting on a POS |
| `X-Pin-Authorisation` | A one-time authorisation id from `POST /pin/authorise` |
| `Idempotency-Key` | Required on creating routes |
| `Accept-Language: bn` | Error messages in Bangla |

## Versions pinned in this chapter, and why

| What | Version | Why this one |
| --- | --- | --- |
| drizzle-orm / drizzle-kit | 0.45.4 / 0.31.11 | Latest stable. 1.0 is still a release candidate; not for a POS backend yet |
| pg | 8.23.1 | The standard Postgres driver |
| @nestjs/jwt | 12.0.5 | Matches NestJS 12 |
| mqtt | 5.16.1 | Client for the push broker |
| tsx | 4.23.15 | Runs the TypeScript scripts (migrate, seed) directly |
| aedes | 1.2.0 | An MQTT broker inside the test process, so tests need no Docker |

## Alternatives rejected

| Instead of | I considered | Why not |
| --- | --- | --- |
| Drizzle | Prisma | Drizzle tables are TypeScript files per module, close to the Mongoose schema files of the owner's other backend, and the SQL it runs is the SQL you read. Prisma keeps one large schema file and hides the queries |
| Drizzle 0.45 | Drizzle 1.0 RC | Not final |
| zod DTOs | class-validator | zod schemas can move into a shared package that the web and Android apps also use; decorator classes cannot |
| Node `crypto` (scrypt, HMAC) | bcrypt or argon2 packages | No native code to compile; scrypt is a sound password hash |
| HMAC for PINs | A salted slow hash per PIN | A salted hash cannot be looked up, and the PIN alone must find the employee. With only 10,000 possible PINs the protection is the server-side secret (`PIN_PEPPER`), not the hash speed |
| Wrong-PIN count per terminal | Per employee | A wrong PIN matches no employee, so there is nobody to count against |
| Idempotency key in a table | In Redis | One fewer service to run; the claim and the sale will share one database transaction later |

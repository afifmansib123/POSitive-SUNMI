# Chapter 25: The shop's people and its settings in the back office

Since chapter 2 the backend has had employees with PINs, roles with permissions and discount limits, a shop with a BIN, a registry of settings, VAT items (chapter 4), payment methods (chapter 6) and terminals. Until now a shop got them from a seed script or from tests. This chapter gives an owner or a manager the pages: who works here and what they may do, what the shop is called, how it sells, what it charges and what it takes. Reading the backend for these pages found two holes in it, and they are closed first.

Tag `ch25`. No table and no migration. The backend gained no route; three of its routes do more, one of its guards refuses more, and there are three new errors.

This chapter is the first third of what the plan called chapter 25. The owner had said to go on by myself; I cut it and told him so at the start: promotions, batch price change and receipt templates are chapter 26 now, reports, export and reconciliation chapter 27, and every later chapter moved up by two (the plan in `HANDOFF.md` has the new numbers). He can regroup them: nothing here depends on the cut.

**How to read this chapter.** As chapters 23 and 24: no device; Docker and Google Chrome.

```bash
git diff --stat ch24 ch25
git show ch25:apps/web/src/ui/rows.tsx
```

Paths are inside `apps/web/` unless they start with another top folder.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| Employees; roles with permissions and discount limits; shop details (WS-120 to WS-122) | 25.1 to 25.3, 25.5 to 25.7 |
| Business settings: selling switches, settings pushed to devices (WS-110, WS-116); the stock policy (WS-052) | 25.8 |
| VAT regime per shop, VAT items with rates, tax mode, BIN and taxpayer details (WS-094, WS-095, WS-097) | 25.7 to 25.9 |
| Payment methods: cash, card and custom methods; fee rate per method, taken from the provider contract and allowed to be zero (WS-090, WS-092) | 25.9 |
| Device list (WS-100) | 25.7 |
| Menu by permission, Bangla and English, phone layout (WS-003, WS-005), for the new pages | 25.4, 25.10 |

Not in this chapter, and why:

- **Promotions and batch price change** (WS-075, WS-077, WS-022), **receipt stations, templates and their editor, customer-display pictures** (WS-101 to WS-104): chapter 26.
- **Reports, Excel export, reconciliation, invoices, a page for a sale and for a return** (WS-130 to WS-152, WS-021, WS-048): chapter 27.
- **Checkout layout and shift mode** (WS-111, WS-113): the registry of settings has no key for either, because no till reads one yet. The page draws whatever the registry holds, so they appear here the day they exist (step 25.8).
- **Refund routes and provider set-up** (WS-091, part of WS-092): they belong to the payment gateways, the last chapter of the plan. A method's kind and whether its provider gives the fee back on a refund are set here.
- **Binding a terminal from the back office.** A terminal binds itself at its first sign-in (chapter 2); the page lists and renames.
- **A person changing their own password, and an owner's forgotten password.** Whoever may edit staff can set an employee's password again (step 25.2). Nothing here lets an account change its own, and nothing recovers an owner's: "Left open".

| Step | What it does | The file to understand |
| --- | --- | --- |
| 25.1 | A disabled or deleted employee is shut out of the back office | `apps/backend/src/v1/identity/auth/context.guard.ts` |
| 25.2 | An employee's login: shown, given later, its password set again; who is on records stays | `apps/backend/src/v1/organization/employee/employee.service.ts` |
| 25.3 | A detail of the shop can be taken away again | `apps/backend/src/v1/organization/shop/dto/shop.dto.ts` |
| 25.4 | Rows that are saved one by one | `src/ui/rows.tsx` |
| 25.5 | The staff page | `src/app/(office)/staff/Staff.tsx` |
| 25.6 | The roles page | `src/app/(office)/staff/roles/Roles.tsx` |
| 25.7 | The shop's details, and its terminals | `src/app/(office)/shop/ShopDetails.tsx` |
| 25.8 | Settings: the registry as a form | `src/lib/setup.ts`, `src/app/(office)/shop/settings/Settings.tsx` |
| 25.9 | VAT items and payment methods: a rate as it is typed | `src/lib/setup.ts`, `parseRate` |
| 25.10 | Checked in a browser | `e2e/6-setup.spec.ts` |

---

## 25.1 A disabled or deleted employee is shut out of the back office

**Why.** An employee with a login is an account that was let into the shop (`account_shops`) plus an employee row that names the account. Disabling the employee stopped their PIN at the till (chapter 2). In the back office it only took their permissions away: the account was still let in, so every route that needs no permission still answered it. Products, stock, settings, roles, the shop's details: all readable by someone who was dismissed last week, with the session they still held or a new one. And deleting an employee left the account's way into the shop behind for ever. I found this reading the guard before writing the staff page, not from a failing test: no test had asked.

**Commands.** None: no schema change.

**The file: the last step of the guard** (`apps/backend/src/v1/identity/auth/context.guard.ts`):

```ts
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
        // Whoever is not the owner is in a shop's back office as its employee. Disabled or
        // deleted, the account stays (other records name it) but this shop is closed to it:
        // without this line it could still read everything a request needs no permission for.
        if (!emp && !access.isOwner) throw new AppError('NO_SHOP_ACCESS');
      }
    }
```

What to notice:

- One line was added, the last `if`. An owner is not an employee and passes; anyone else needs an enabled employee row in this shop, or the answer is `NO_SHOP_ACCESS`, the same answer a stranger gets.
- Only for the web. At a terminal the person is whoever typed the PIN, and the PIN check already refuses a disabled employee; the account a terminal is signed in with is the shop's, not a person's.
- Enabling the employee again lets them back in with nothing else to do.

**Written around it**

| File | What to notice |
| --- | --- |
| `apps/backend/src/v1/identity/auth/auth.service.ts`, `me` | The shops of an account are now those it owns and those where it is an enabled employee. Signing in after being disabled gives a session with no shop |
| `apps/backend/src/v1/organization/employee/employee.service.ts`, `remove` | Deleting an employee deletes the account's way into this shop in the same transaction. The account itself stays: its phone or e-mail is not free for someone else |
| `src/lib/backend.ts`, `load(path, noShop)` and `src/app/shops/page.tsx` | The shop picker now asks "which shops?" without naming the shop in the cookie. It used to name it; for someone just shut out of that shop the answer was "not your shop", which sends to the shop picker, which asked again: a circle. Found by the first run of the new backend test, before any page was written |

**Check**

```bash
cd apps/backend && pnpm test:e2e test/office-setup.e2e-spec.ts
```

```text
 ✓ test/office-setup.e2e-spec.ts (16 tests) 1373ms
 Test Files  1 passed (1)
      Tests  16 passed (16)
```

## 25.2 An employee's login: shown, given later, its password set again

**Why.** The staff page must show whether someone can sign in to the back office and with what. The backend's list said only `accountId`. And two things a shop needs had no route at all: giving a login to someone who was made without one (the manager, usually, on the shop's first day), and a new password for someone who forgot theirs. A third thing was a crash waiting: deleting an employee whose name is on a sale.

**The method** (`apps/backend/src/v1/organization/employee/employee.service.ts`):

```ts
  async update(ctx: RequestContext, id: string, dto: UpdateEmployeeDto) {
    const shopId = ctx.shopId!;
    const mine = and(eq(employees.id, id), eq(employees.shopId, shopId));
    try {
      const updated = await this.db.transaction(async (tx) => {
        const [before] = await tx.select().from(employees).where(mine);
        if (!before) throw new AppError('NOT_FOUND');
        if (dto.status === 'disabled' && before.staffNo === MANAGER_NO) throw new AppError('MANAGER_PROTECTED');
        if (dto.roleIds) await this.assertRolesBelongToShop(tx, shopId, dto.roleIds);
        if (dto.login && before.accountId) throw new AppError('EMPLOYEE_HAS_LOGIN');
        if (dto.password && !before.accountId) throw new AppError('EMPLOYEE_NO_LOGIN');
        const accountId = dto.login ? await this.makeLogin(tx, shopId, dto.name ?? before.name, dto.login) : undefined;
        // The password of an account that owns a shop is its owner's alone. No employee's account
        // is such an account today; if one ever is, this route must not be the way in.
        if (dto.password) {
          const [owns] = await tx.select({ shopId: accountShops.shopId }).from(accountShops).where(and(eq(accountShops.accountId, before.accountId!), eq(accountShops.isOwner, true))).limit(1);
          if (owns) throw new AppError('NO_PERMISSION');
          await tx.update(accounts).set({ passwordHash: await hashPassword(dto.password) }).where(eq(accounts.id, before.accountId!));
        }

        const [after] = await tx
          .update(employees)
          .set({
            name: dto.name,
            status: dto.status,
            accountId,
            ...(dto.pin ? pinColumns(shopId, dto.pin) : {}),
            version: sql`${employees.version} + 1`,
            updatedAt: new Date(),
          })
          .where(and(mine, eq(employees.version, dto.version)))
          .returning();
        if (!after) throw new AppError('VERSION_CONFLICT');

        if (dto.roleIds) {
          await tx.delete(employeeRoles).where(eq(employeeRoles.employeeId, id));
          await tx.insert(employeeRoles).values(dto.roleIds.map((roleId) => ({ employeeId: id, roleId })));
        }
        const roleIds = (await tx.select().from(employeeRoles).where(eq(employeeRoles.employeeId, id))).map((l) => l.roleId);
        const view = this.view(after, roleIds);
        // The audit trail says THAT the PIN or the password changed, never what it is.
        await this.audit.record(
          ctx,
          { action: 'employee.update', entity: 'employee', entityId: id, before: this.view(before, []), after: { ...view, pinChanged: Boolean(dto.pin), loginGiven: Boolean(dto.login), passwordChanged: Boolean(dto.password) } },
          tx,
        );
        return { ...view, login: (await this.logins(tx, [after.accountId]))(after.accountId) };
      });
      this.push.publish(shopId, 'employees.changed', { employeeId: id });
      return updated;
    } catch (e) {
      if (isUniqueViolation(e, 'employees_shop_pin')) throw new AppError('PIN_TAKEN');
      throw e;
    }
  }
```

What to notice:

- `login` is for an employee who has none (`EMPLOYEE_HAS_LOGIN` otherwise): the phone or e-mail stays fixed once given, as chapter 2 decided. `password` is for one who has (`EMPLOYEE_NO_LOGIN` otherwise).
- Everything is inside the one transaction with the version check at its end: a taken e-mail, or an old version, leaves the name, the roles and the password as they were. The test asks exactly that.
- The password of an account that owns a shop cannot be set through an employee. No employee's account is an owner's today (an owner's e-mail is refused as taken); the line is there so that the day one is, this route is not a way to take over a shop.
- The audit trail records `loginGiven` and `passwordChanged`, as it records `pinChanged`: that it happened, never the value.

**Written around it**

| File | What to notice |
| --- | --- |
| the same file, `logins` and `list` | Each employee comes with `login: { phone, email }` or `null`. Never the hash: the test reads the whole answer for the word |
| the same file, `makeLogin` | What `create` did inline, now used by `create` and `update` |
| the same file, `remove` | Sales, shifts and approvals point at the employee who made them. Deleting such an employee ran into the database's refusal, which no code caught. Now it is `EMPLOYEE_HAS_RECORDS`: the person stays, disabled, which since step 25.1 shuts them out everywhere |
| `apps/backend/src/v1/organization/employee/dto/employee.dto.ts` | `login` and `password` on the update, both optional: a field that is not sent stays as it is |
| `packages/error-codes/src/index.ts` | `EMPLOYEE_HAS_LOGIN`, `EMPLOYEE_NO_LOGIN`, `EMPLOYEE_HAS_RECORDS`, English and Bangla |

**Check.** The same file as step 25.1: its first two groups.

## 25.3 A detail of the shop can be taken away again

**Why.** The shop's BIN is printed on every invoice. A shop that typed a wrong one could correct it but never remove it: the update took a text of 13 digits or nothing, and "nothing" means "leave it". The same for the address, the phone and the Bangla name, which could at least be set to an empty text: a second way of saying "none" that every reader would have to know about.

**The file** (`apps/backend/src/v1/organization/shop/dto/shop.dto.ts`):

```ts
import { z } from 'zod';

const fields = {
  code: z.string().regex(/^[A-Z0-9]{2,8}$/, '2 to 8 capital letters or digits, e.g. DH01'),
  name: z.string().trim().min(1).max(120),
  // null takes a detail away again: a shop that printed a wrong BIN must be able to remove it
  nameBn: z.string().trim().min(1).max(120).nullish(),
  address: z.string().trim().min(1).max(300).nullish(),
  phone: z.string().trim().min(1).max(20).nullish(),
  bin: z.string().regex(/^\d{13}$/, 'BIN is 13 digits').nullish(),
};

export const createShopDto = z.object(fields);
// The code is printed in invoice numbers, so it cannot change after creation.
export const updateShopDto = z.object({ ...fields, version: z.number().int().min(1) }).omit({ code: true }).partial({ name: true });

export type CreateShopDto = z.infer<typeof createShopDto>;
export type UpdateShopDto = z.infer<typeof updateShopDto>;
```

What to notice:

- `null` takes a detail away; a field that is not sent stays; an empty text is refused. Three different things, as everywhere else in the API.
- The code is not in the update at all. Sent anyway, it is dropped, and the test shows the shop keeping its code.

**Check.** The third group of the same test file.

## 25.4 Rows that are saved one by one

**Why.** Staff, roles, VAT items, payment methods and terminals are all the same kind of page as chapter 23's categories: a short list where each row is saved by itself, the list fetched again after every change, what happened said at the row it happened to, and a change made by someone else meanwhile noticed. Chapter 23 wrote that inside the categories page. Five more pages copying it would be five places to get it wrong.

**The file** (`src/ui/rows.tsx`):

```tsx
'use client';

import { type ReactNode, useState } from 'react';
import Link from 'next/link';
import { ApiError, explain } from '@/lib/api';
import type { Word } from '@/lib/words';
import { Button, Notice, useReady } from './bits';
import { useWords } from './Words';

// A page of rows, each saved by itself (staff, roles, VAT items, payment methods, devices). One
// change at a time: while it runs every row is busy; when it is done the list is fetched again,
// because the order and the versions the next change must carry are the backend's. What
// happened is said at the row it happened to: `at` is that row's own id.
export function useActs(fetchAgain: () => Promise<void>) {
  const { t, lang } = useWords();
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ at: string; bad: boolean; text: string; conflict?: boolean } | null>(null);
  const act = async (at: string, change: () => Promise<unknown>) => {
    setBusy(true);
    setSaid(null);
    try {
      await change();
      await fetchAgain();
      setSaid({ at, bad: false, text: t('saved') });
    } catch (e) {
      setSaid({ at, bad: true, text: explain(e, lang), conflict: e instanceof ApiError && e.key === 'VERSION_CONFLICT' });
    }
    setBusy(false);
  };
  const saidAt = (at: string): ReactNode => (said?.at === at ? (
    <Notice id={`${at}-said`} bad={said.bad}>{said.text} {said.conflict ? <Button id={`${at}-reload`} kind="quiet" onClick={() => { setSaid(null); void fetchAgain(); }}>{t('reload')}</Button> : null}</Notice>
  ) : null);
  return { busy, act, saidAt };
}

// The parts of one area of the back office, as tabs under the menu.
export function Tabs({ tabs, here }: { tabs: { href: string; word: Word; id: string }[]; here: string }) {
  const { t } = useWords();
  return (
    <nav className="tabs">
      {tabs.map((tab) => <Link key={tab.id} href={tab.href} data-testid={`tab-${tab.id}`} className={here === tab.id ? 'here' : ''}>{t(tab.word)}</Link>)}
    </nav>
  );
}

// A tick with its words. Like every control it is not offered before the page is awake.
// `aria`: what it is, for a tick in a table whose words are the row's and the column's.
export function Tick({ id, label, checked, onChange, disabled, aria }: { id: string; label: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; aria?: string }) {
  const ready = useReady();
  return (
    <label className="check">
      <input type="checkbox" id={id} data-testid={id} aria-label={aria} checked={checked} disabled={disabled || !ready} onChange={(e) => onChange(e.target.checked)} /> {label}
    </label>
  );
}
```

What to notice:

- `useActs` takes one thing from the page: how to fetch its list again. It gives back `act` (do this change, for this row), `busy` and `saidAt` (what to show under a row).
- A row is keyed by its id AND its version (`key={`${e.id}:${e.version}`}` in every page). After a save the list comes back with a new version, the row is made anew from what the backend stored, and what was typed is gone: a PIN field is empty again without a line of code that empties it.
- `Tick` is disabled until the page is awake, like every control since chapter 24.
- The categories page was left as it is: working, and covered by its checks.

**Written around it**

| File | What to notice |
| --- | --- |
| `src/app/(office)/staff/tabs.ts`, `src/app/(office)/shop/tabs.ts` | The tabs of the two new areas, in files without `'use client'`: a list a server page imports from a client file arrives as a reference, not as the list |
| `src/ui/Frame.tsx` | The menu grows by "Staff" (for whoever may edit staff or roles) and "Shop" (for everyone: reading it needs no right) |
| `src/lib/words.ts` | 150 new words in English and Bangla; `hasWord` for a word whose key is put together from data (a permission, a setting) |

## 25.5 The staff page

**Why.** WS-120. One row per employee: the name, a new PIN, the roles as ticks, working or disabled, and the login.

**The file's heart: what a row sends** (`src/app/(office)/staff/Staff.tsx`):

```tsx
  const save = () => {
    const found: typeof problems = {};
    if (!f.name.trim()) found.name = 'needAName';
    if (e ? f.pin !== '' && !/^\d{4}$/.test(f.pin) : !/^\d{4}$/.test(f.pin)) found.pin = 'badPin';
    if (f.roleIds.length === 0) found.roles = 'needRole';
    // A login is both or neither; a password alone is a new password for the login there is.
    const login = loginOf(f.loginId);
    const giving = !e?.login && (f.loginId.trim() !== '' || f.password !== '');
    if (giving && !f.loginId.trim()) found.loginId = 'loginNeedsBoth';
    else if (giving && !login) found.loginId = 'badLoginId';
    if (giving && f.password === '') found.password = 'loginNeedsBoth';
    else if (f.password !== '' && f.password.length < 8) found.password = 'badPassword';
    setProblems(found);
    if (Object.keys(found).length) return;
    onSave({
      name: f.name.trim(),
      roleIds: f.roleIds,
      ...(f.pin ? { pin: f.pin } : {}),
      // the manager's status is not sent: it cannot change, and a field that is not sent stays
      ...(e && !manager ? { status: f.status } : {}),
      ...(giving ? { login: { ...login!, password: f.password } } : {}),
      ...(e?.login && f.password ? { password: f.password } : {}),
    });
  };
```

What to notice:

- A PIN and a password are sent only when typed. An edit that does not mention them leaves them.
- "A login is both or neither" is decided here, beside the fields; the backend would answer `VALIDATION` with a path, which says less.
- The manager (00001) has no status to pick and no delete button, and the status is not sent for them: the backend protects the manager (chapter 2), and the page does not offer what would be refused.
- `staffNo` is in every control's id (`employee-00002-name`): the checks find a row by the number the shop knows the person by.

**Written around it**

| File | What to notice |
| --- | --- |
| `src/app/(office)/staff/page.tsx` | The backend shows the list only to whoever may edit staff. Someone who may only edit roles gets the tabs and "You are not allowed to use this page" |
| `src/lib/setup.ts`, `loginOf` | A Bangladeshi mobile number or an e-mail address, told apart the way the backend's DTO does |

## 25.6 The roles page

**Why.** WS-121. A role is a name, a set of permissions, and four discount limits. What there is to allow is the backend's list (`GET /permissions`: each permission and the clients it exists on); the page gives each a name in two languages and an order.

**The file's heart** (`src/app/(office)/staff/roles/Roles.tsx`):

```tsx
// One role, or (without `r`) the card that makes a new one. A role is folded until it is opened:
// twenty permissions on three clients, for every role at once, is more than a screen holds.
function RoleCard({ r, keys, catalogue, edit, busy, said, onSave, onRemove }: {
  r?: Role; keys: string[]; catalogue: PermissionCatalogue; edit: boolean; busy: boolean; said: ReactNode; onSave: (r: object) => void; onRemove?: () => void;
}) {
  const { t } = useWords();
  const all = keys.flatMap((k) => catalogue[k]!.map((c) => `${c}_${k}`));
  const [name, setName] = useState(r?.name ?? '');
  const [granted, setGranted] = useState(() => new Set((r?.permissions ?? []).filter((p) => all.includes(p))));
  const [limits, setLimits] = useState<Record<Limit, string>>(() => Object.fromEntries(LIMITS.map((l) => {
    const v = r ? r[l] : 0; // a new role gives no discount until someone says it may
    return [l, v === null ? '' : isPercent(l) ? String(v) : moneyText(v)];
  })) as Record<Limit, string>);
  const [problems, setProblems] = useState<Partial<Record<'name' | Limit, Word>>>({});
  const id = r ? `role-${r.key}` : 'new-role';

  const save = () => {
    const found: typeof problems = {};
    const values: Partial<Record<Limit, number | null>> = {};
    if (!name.trim()) found.name = 'needAName';
    for (const l of LIMITS) {
      const text = limits[l].trim();
      if (text === '') values[l] = null;
      else if (isPercent(l)) { if (/^\d{1,3}$/.test(text) && Number(text) <= 100) values[l] = Number(text); else found[l] = 'badPercent'; }
      else { const poisha = parseMoney(text); if (poisha === null) found[l] = 'badLimitAmount'; else values[l] = poisha; }
    }
    setProblems(found);
    if (!Object.keys(found).length) onSave({ name: name.trim(), permissions: all.filter((p) => granted.has(p)), ...values });
  };
  const tick = (code: string, on: boolean) => setGranted((was) => { const now = new Set(was); if (on) now.add(code); else now.delete(code); return now; });
```

What to notice:

- A tick exists only where the permission exists: nobody sells from the back office, so "Sell" has no tick in that column.
- A limit is text until it is saved. Empty is "no limit" (`null`), 0 is "none at all", and an amount goes through `parseMoney`: the same three meanings the backend's `checkDiscountLimits` reads at the till.
- A new role starts with every limit at 0, not empty: a role nobody thought about should give no discount, not any discount.
- A permission the backend has and this page has no word for is shown by its key, after the others (`hasWord`). The page does not hide what it does not know.
- A role is folded (`<details>`) until it is opened, and opens by itself when it has something to say.

**A mistake of mine here.** The first check expected the cashier's role to hold 3 permissions. It holds 5: selling and closing a shift exist at the counter and on the handheld, and the role has both. The page was right and my arithmetic was not; the check now says 5 and looks at one tick of each kind.

## 25.7 The shop's details, and its terminals

**The file** (`src/app/(office)/shop/ShopDetails.tsx`):

```tsx
'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import type { Shop } from '@/lib/types';
import type { Word } from '@/lib/words';
import { Button, Field, Notice } from '@/ui/bits';
import { Tabs, useActs } from '@/ui/rows';
import { useWords } from '@/ui/Words';
import { SHOP_TABS } from './tabs';

// What the shop is called and where it is; its BIN is printed on every invoice (WS-097). A
// detail that is emptied is taken away (sent as null), not stored as an empty text.
export function ShopDetails(props: { shop: Shop }) {
  const { t, can } = useWords();
  const edit = can('SHOP_EDIT');
  const [shop, setShop] = useState(props.shop);
  const router = useRouter();
  // the frame above shows the shop's name: have it drawn again with the new one
  const { busy, act, saidAt } = useActs(async () => { setShop(await api<Shop>('GET', '/shops/current')); router.refresh(); });
  return (
    <>
      <Tabs tabs={SHOP_TABS} here="details" />
      {edit ? null : <Notice id="read-only" bad={false}>{t('notAllowedHere')}</Notice>}
      <Form key={shop.version} shop={shop} edit={edit} busy={busy} onSave={(patch) => act('shop', () => api('PATCH', '/shops/current', { ...patch, version: shop.version }))} />
      {saidAt('shop')}
    </>
  );
}

function Form({ shop, edit, busy, onSave }: { shop: Shop; edit: boolean; busy: boolean; onSave: (patch: object) => void }) {
  const { t } = useWords();
  const [f, setF] = useState({ name: shop.name, nameBn: shop.nameBn ?? '', address: shop.address ?? '', phone: shop.phone ?? '', bin: shop.bin ?? '' });
  const [problems, setProblems] = useState<Partial<Record<keyof typeof f, Word>>>({});
  const save = () => {
    const found: typeof problems = {};
    if (!f.name.trim()) found.name = 'needAName';
    if (f.bin.trim() && !/^\d{13}$/.test(f.bin.trim())) found.bin = 'badBin';
    if (f.phone.trim().length > 20) found.phone = 'tooLong';
    if (f.address.trim().length > 300) found.address = 'tooLong';
    setProblems(found);
    if (!Object.keys(found).length) onSave({ name: f.name.trim(), nameBn: f.nameBn.trim() || null, address: f.address.trim() || null, phone: f.phone.trim() || null, bin: f.bin.trim() || null });
  };
  const field = (key: keyof typeof f, label: Word, more: { hint?: Word; width?: 'long'; numeric?: boolean } = {}) => (
    <Field id={`details-${key}`} label={t(label)} value={f[key]} onChange={(v) => setF({ ...f, [key]: v })} hint={more.hint ? t(more.hint) : undefined} error={problems[key] ? t(problems[key]!) : null} disabled={!edit || busy} width={more.width} numeric={more.numeric} />
  );
  return (
    <section className="card">
      <div className="grid">
        <div className="field long"><span>{t('shopCode')}</span><output data-testid="details-code">{shop.code}</output></div>
        {field('name', 'shopName')}
        {field('nameBn', 'nameBn')}
        {field('address', 'address', { width: 'long' })}
        {field('phone', 'phone')}
        {field('bin', 'bin', { hint: 'binHint', numeric: true })}
        {edit ? <div className="field actions"><Button id="details-save" kind="main" disabled={busy} onClick={save}>{t('save')}</Button></div> : null}
      </div>
    </section>
  );
}
```

What to notice:

- An emptied field is sent as `null` (step 25.3).
- After a save the page asks the frame to be drawn again (`router.refresh()`): the shop's name stands at the top of every page.
- The code is shown and has no field.

**Written the same way**

| File | What to notice |
| --- | --- |
| `src/app/(office)/shop/devices/Devices.tsx` | The terminals with code, kind, serial number and app version; only the name has a field |

## 25.8 Settings: the registry as a form

**Why.** The backend's registry (`settings.registry.ts`) says what each setting may be. A page that listed the settings by hand would forget the next one. This page draws whatever `GET /settings` returns, in that order, grouped by the first part of the key; what it adds for each key is how a person gives the value.

**The file** (`src/lib/setup.ts`):

```ts
import { parseMoney } from '@positive/pricing';
import { moneyText } from './money';

// What the pages for staff and for the shop need besides words: rates as they are typed, and
// what each setting of the backend's registry looks like in a form.

// "15" -> 1500, "7.5" -> 750, "0" -> 0: a rate as it is typed, in basis points. At most two
// decimals, from 0 to 100, and never through a floating-point number.
export function parseRate(text: string): number | null {
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!m) return null;
  const points = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return points <= 10_000 ? points : null;
}

// 750 -> "7.5": what a rate field starts with.
export const rateText = (basisPoints: number) => {
  const rest = String(basisPoints % 100).padStart(2, '0').replace(/0+$/, '');
  return `${Math.trunc(basisPoints / 100)}${rest ? `.${rest}` : ''}`;
};

// What an employee signs in with: a Bangladeshi mobile number, or an e-mail address.
export const PHONE = /^01[3-9]\d{8}$/;
export const loginOf = (typed: string): { phone: string } | { email: string } | null => {
  const text = typed.trim();
  if (PHONE.test(text)) return { phone: text };
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text) ? { email: text } : null;
};

// The form of a setting. The backend's registry (settings.registry.ts) says what a value may
// be; this says how a person gives it. A key the registry has and this has not is shown as it
// is, without a control, and a check in the browser fails until it is added here.
export type SettingForm =
  | { kind: 'yesNo' }
  | { kind: 'pick'; options: readonly (string | number)[] }
  | { kind: 'whole'; min: number; max: number }
  | { kind: 'money' };

export const SETTING_FORMS: Record<string, SettingForm> = {
  'selling.merge_identical_lines': { kind: 'yesNo' },
  'selling.auto_print_receipt': { kind: 'yesNo' },
  'selling.request_timeout_seconds': { kind: 'whole', min: 1, max: 30 },
  'stock.oversell_policy': { kind: 'pick', options: ['allow', 'warn', 'pin', 'block'] },
  'tax.regime': { kind: 'pick', options: ['standard', 'trading_stage'] },
  'tax.prices_include_vat': { kind: 'yesNo' },
  'tax.buyer_details_threshold': { kind: 'money' },
  'payment.cash_rounding_unit': { kind: 'pick', options: [1, 25, 50, 100, 500] },
  'scale.weight_label_prefix': { kind: 'pick', options: ['', '20', '21', '22', '23', '24', '25', '26', '27', '28'] },
  'scale.weight_label_item_digits': { kind: 'pick', options: [5, 6] },
  'offline.price_age_warning_hours': { kind: 'whole', min: 1, max: 168 },
  'format.numerals': { kind: 'pick', options: ['western', 'bangla'] },
  'format.grouping': { kind: 'pick', options: ['lakh', 'thousands'] },
  'receipt.language': { kind: 'pick', options: ['bn', 'en', 'both'] },
};

// A stored value as the text a control holds...
export function settingText(form: SettingForm, value: unknown): string {
  if (form.kind === 'yesNo') return value ? 'yes' : 'no';
  if (form.kind === 'money') return moneyText(Number(value));
  return String(value);
}

// ...and the text of a control as the value to store: null when it is not one.
export function settingValue(form: SettingForm, text: string): { value: unknown } | null {
  if (form.kind === 'yesNo') return { value: text === 'yes' };
  if (form.kind === 'pick') {
    const found = form.options.find((o) => String(o) === text);
    return found === undefined ? null : { value: found };
  }
  if (form.kind === 'money') {
    const poisha = parseMoney(text);
    return poisha === null ? null : { value: poisha };
  }
  if (!/^\d{1,4}$/.test(text.trim())) return null;
  const n = Number(text.trim());
  return n >= form.min && n <= form.max ? { value: n } : null;
}

// The permissions in the order a person thinks of them: the till, the stock room, the office.
// The backend's catalogue (GET /permissions) says on which clients each exists; a key it has and
// this list has not is shown after these.
export const PERMISSION_ORDER = [
  'SELL', 'REFUND', 'VOID', 'PRICE_CHANGE', 'DISCOUNT_OVER_LIMIT', 'OVERSELL', 'OPEN_DRAWER', 'SHIFT_CLOSE',
  'STOCK_DOCUMENTS', 'PRODUCTS_EDIT', 'PROMOTIONS_EDIT', 'TAX_EDIT', 'PAYMENTS_EDIT', 'RECONCILE', 'REPORTS_VIEW',
  'STAFF_EDIT', 'ROLES_EDIT', 'SETTINGS_EDIT', 'DEVICES_EDIT', 'SHOP_EDIT',
];
export const CLIENTS = ['POS', 'HANDHELD', 'WEB'] as const;
```

What to notice:

- Four kinds of control are enough for the fourteen settings: yes or no, one of a list, a whole number in a range, an amount.
- `settingValue` gives back the value in the type the registry wants: the rounding unit `25` is a number, the label prefix `'25'` a text. Chapter 21 met the same difference from the other side (`asStored`).
- An amount is read by `parseMoney`. No setting passes through a fraction.
- A key the registry has and `SETTING_FORMS` has not is shown with its raw value and "this page has no control for this setting yet" (`data-testid="setting-unknown"`), and the browser check fails on any such element. So a setting added to the registry cannot be forgotten here without a red check.

**Written around it** (`src/app/(office)/shop/settings/Settings.tsx`):

```tsx
  const save = async () => {
    const found: Record<string, string> = {};
    const changes: { s: Setting; value: unknown }[] = [];
    for (const s of settings) {
      const form = SETTING_FORMS[s.key];
      if (!form || text[s.key] === settingText(form, s.value)) continue;
      const read = settingValue(form, text[s.key] ?? '');
      if (read) changes.push({ s, value: read.value }); else found[s.key] = refusal(form);
    }
    setProblems(found);
    setSaid(null);
    if (Object.keys(found).length) return;
    if (!changes.length) return setSaid({ bad: false, text: t('nothingChanged') });
    setBusy(true);
    let saved = 0;
    for (const { s, value } of changes) {
      try {
        await api('PUT', `/settings/${s.key}`, { value, version: s.version });
        saved += 1;
      } catch (e) {
        found[s.key] = explain(e, lang);
      }
    }
    // What is stored now, with the versions the next change must carry. What was refused keeps
    // the text that was typed, beside the reason.
    try {
      const now = await api<Setting[]>('GET', '/settings');
      setSettings(now);
      setText((was) => ({ ...start(now), ...Object.fromEntries(Object.keys(found).map((k) => [k, was[k] ?? ''])) }));
    } catch (e) {
      found[''] = explain(e, lang);
    }
    const failed = Object.keys(found).length;
    setProblems(found);
    setSaid(failed ? { bad: true, text: found[''] ?? t('someNotSaved', { n: failed }) } : { bad: false, text: t('savedN', { n: saved }) });
    setBusy(false);
    // the frame writes numbers the way two of these settings say: have it drawn again
    if (saved) router.refresh();
  };
```

- One button. Nothing is sent while anything typed is not a value. Then each CHANGED setting is sent by itself with the version it was loaded at: that is how the backend keeps them (chapter 2), and it is why one setting changed by someone else meanwhile is refused alone while the rest are saved.
- What was refused keeps what was typed, beside the reason, and the versions are fetched again: pressing the button once more sends it on today's version.

**Check**

```bash
cd apps/web && pnpm test
```

```text
 ✓ test/sheet.test.ts (9 tests) 22ms
 ✓ test/money.test.ts (3 tests) 3ms
 ✓ test/setup.test.ts (8 tests) 4ms
 Test Files  3 passed (3)
      Tests  20 passed (20)
```

## 25.9 VAT items and payment methods: a rate as it is typed

**Why.** Both pages hold a rate: VAT, supplementary duty, a provider's fee. Rates are basis points everywhere (1.85% is 185). `parseRate` in the file above reads "1.85" to 185 without a floating-point number, and refuses a third decimal instead of rounding it: a fee of 1.855% does not exist in this system, and a page that quietly made it 1.86 would put a number in the books that nobody typed.

**Written with it**

| File | What to notice |
| --- | --- |
| `src/app/(office)/shop/vat/VatItems.tsx` | "Exempt" is ticked when an item is made and never after (the backend's update has no such field); an exempt item has no rate fields at all. The three built-in items can have their rate changed and have no delete button |
| `src/app/(office)/shop/payments/PaymentMethods.tsx` | The fee field of a new method starts empty and an empty fee is refused with "Type the fee, 0 if there is none": no default anywhere (PAY-10). Cash shows only its names and its place: nothing else about it can change, so nothing else is offered or sent |
| the same file | The kind is picked when a method is made and is text afterwards: payments already taken were checked by its rules (chapter 6) |

## 25.10 Checked in a browser

```bash
cd apps/web && pnpm typecheck && pnpm test:browser
```

The new checks (`e2e/6-setup.spec.ts`), as they printed on the MacBook Air in Google Chrome, in the full run with the 31 of chapters 23 and 24:

```text
  ✓  32 e2e/6-setup.spec.ts:20:1 › staff: an employee is made, with what is wrong said beside each field; then renamed, given a role, a PIN and a login (1.6s)
  ✓  33 e2e/6-setup.spec.ts:106:1 › a login given later, a password set again, an employee disabled while signed in, and deleted (2.5s)
  ✓  34 e2e/6-setup.spec.ts:177:1 › roles: made with what it may do and its limits, changed, deleted; a change made elsewhere is noticed (1.6s)
  ✓  35 e2e/6-setup.spec.ts:256:1 › who may: a stock keeper reads roles and the shop, changes nothing, and is not shown the staff (1.1s)
  ✓  36 e2e/6-setup.spec.ts:290:1 › the shop's details: changed, a wrong BIN said, a detail taken away again (861ms)
  ✓  37 e2e/6-setup.spec.ts:327:1 › settings: every one has a control; the changed ones are saved, a wrong value is said, a change made elsewhere is refused by itself (1.3s)
  ✓  38 e2e/6-setup.spec.ts:400:1 › VAT items: made, a rate to the hundredth of a percent, exempt by itself, changed, deleted unless a category uses it (1.2s)
  ✓  39 e2e/6-setup.spec.ts:465:1 › payment methods: cash is only renamed and moved; a method is made with its fee typed, changed, switched off, deleted (1.2s)
  ✓  40 e2e/6-setup.spec.ts:533:1 › devices: the terminals bound to the shop, each with a name that can be changed (832ms)
  ✓  41 e2e/6-setup.spec.ts:565:1 › staff and the shop in Bangla, and on a phone (1.2s)
  41 passed (3.0m)
```

Every check does its work through the page's controls and reads the result back from the backend. Among what they hold: a PIN in use refused in the backend's words; a login made on the page signing in; an employee disabled while signed in landing on "This account belongs to no shop yet" at her next click, in a second browser of her own; a role and a terminal changed elsewhere meanwhile noticed and loaded again; a setting changed elsewhere refused by itself while another is saved; numerals switched to Bangla and the product list written in them at once.

**Mistakes in my checks, found by running them.** Three of the ten failed the first time, none because of the pages: the cashier's 5 permissions (step 25.6), and twice the check read the backend in the instant after the click, before the save had arrived. Those now wait for the page to say "Saved" and then read. Chapter 24's rule (wait to see a change before going on) is the same rule; it is in `CLAUDE.md` in wider words now.

**What was looked at by eye.** Screenshots of the production build at 1280 and 390 pixels: staff with its errors showing, a role opened, settings, VAT items, payment methods, devices. Two things changed after looking: the titles of the three tick columns of a role wrap, so that all three are on a phone's screen (the third was off it); and the VAT regime's first option said "Standard rate (15%)" although the rate can be changed two tabs away: it says "Standard rate".

**The whole run at the end**, as the finishing script printed it (its lines of package builds left out):

```text
== lint
apps/web lint: Found 0 warnings and 0 errors.
apps/backend lint: Found 8 warnings and 0 errors.
== documents
      Tests  24 passed (24)
== pricing
      Tests  82 passed (82)
== web unit
      Tests  20 passed (20)
== e2e 1
 Test Files  14 passed (14)
      Tests  268 passed (268)
== e2e 2
 Test Files  14 passed (14)
      Tests  268 passed (268)
== e2e 3
     × never carries the PIN, or the keyed hash the backend finds employees by 8ms
 FAIL  test/staff.e2e-spec.ts > GET /pin/staff, what a terminal holds about its staff > never carries the PIN, or the keyed hash the backend finds employees by
 Test Files  1 failed | 13 passed (14)
      Tests  1 failed | 267 passed (268)
== backend unit
      Tests  19 passed (19)
== browser
  41 passed (3.0m)
```

**The third run failed, and it was a test of chapter 17 that was wrong.** A test that fails once is a bug until proven otherwise, so it was not run again to see it pass. The test asks that what a terminal is given about the staff never holds a PIN, and looked for the digits `4711`, `4722` and `4733` in the whole answer. The answer holds, for three employees, an id, a random salt and a verifier: some 400 random hex digits. Any four given digits turn up among them by chance about once in fifty runs, and this was the one. No PIN leaked; nothing of this chapter was involved. The test now looks for the PINs in everything except the random hex, and still for the names of the columns in all of it. It is its own commit, `ch17 fix: a test that failed when a random salt spelled a PIN`, made before this chapter's. Then the three runs again, in a row:

```text
== e2e 1
 Test Files  14 passed (14)
      Tests  268 passed (268)
== e2e 2
 Test Files  14 passed (14)
      Tests  268 passed (268)
== e2e 3
 Test Files  14 passed (14)
      Tests  268 passed (268)
```

The rehearsal of the import in that browser run: checked in 5.8 s, imported in 39.0 s, the third import 50.7 s; the slow first check of chapters 23 and 24 did not show.

**What was staged or not done.** Chrome driven by a script. Nothing was tried with a terminal: that a PIN set here opens a till, that a setting changed here changes how a till sells, that a payment method added here appears on the payment screen, is known from the backend's tests and not from a device. Hand tests 21 to 23.

## Routes added

None. Changed:

| Route | What changed |
| --- | --- |
| `GET /v1/employees` | each employee with `login: { phone, email }` or `null` |
| `PATCH /v1/employees/:id` | takes `login` (for someone without one) and `password` (for someone with one) |
| `DELETE /v1/employees/:id` | also removes the account's way into the shop; `EMPLOYEE_HAS_RECORDS` instead of a crash |
| `PATCH /v1/shops/current` | `nameBn`, `address`, `phone`, `bin` take `null`; an empty text is refused |
| `GET /v1/auth/me`, sign-in | only shops the account owns or works in as an enabled employee |
| every route, from the web | `NO_SHOP_ACCESS` for a non-owner without an enabled employee in the shop |

Pages: `/staff`, `/staff/roles`, `/shop`, `/shop/settings`, `/shop/vat`, `/shop/payments`, `/shop/devices`.

## Mistakes found while building

| What | How it showed | What was done |
| --- | --- | --- |
| A disabled or deleted employee could still read the shop in the back office (since chapter 2) | Reading the guard for the staff page | Step 25.1 |
| The shop picker went round in a circle for someone shut out of the shop in their cookie | The new backend test asked `/auth/me` as the picker did and got "not your shop" | The picker asks without a shop |
| Deleting an employee who had opened a shift would have ended in an error of the database that no code caught (since chapter 5). I read it; I did not run it before the fix | Reading the schemas for what points at an employee | `EMPLOYEE_HAS_RECORDS`, tested with a shift |
| A test of chapter 17 that fails by chance about once in fifty runs | The third e2e run of the finishing script (step 25.10) | `ch17 fix`, its own commit |
| A BIN could never be removed (since chapter 2) | Writing the details form | Step 25.3 |
| Mine: two words I added had keys that existed (`status`, `badAmount`) | `pnpm typecheck` | One reused, one renamed |
| Mine: a field of the details form had the id of the shop's name in the frame | Reading my own check before running it | The form's ids start with `details-` |
| Mine: the tabs of an area exported from a client file to a server page | Caught before running: such a value arrives as a reference | `tabs.ts` beside each area |
| Mine: three checks wrong on the first run | See step 25.10 | Corrected, with the reason |

## Versions pinned in this chapter

None.

## Alternatives rejected

| Instead of | I considered | Why not |
| --- | --- | --- |
| Shutting a disabled employee out in the guard | Removing the `account_shops` row when someone is disabled | Enabling again would have to put it back, and "disabled" would live in two tables |
| A password set by whoever may edit staff | A link by e-mail or a code by SMS | The backend sends neither yet, and many employees sign in with a phone number and have no e-mail. It is how a shop does it: the manager sets it and tells them |
| An employee on records kept, disabled | Deleting and leaving the sales pointing at nobody | A sale must say who sold |
| One `useActs` for the five new pages | Copying the categories page five times | Five places for the next mistake |
| The settings page drawing the registry's answer | A form written by hand | It would forget the next setting; this one fails a check instead |
| One button for all settings, each changed one sent by itself | A button per setting; or one request with all of them | Fourteen buttons; and the backend versions each setting alone, so one request would need a new route to do what fourteen small ones already do |
| A third decimal of a rate refused | Rounded | A number in the books that nobody typed |
| The cut of the chapter | Building all of the planned chapter 25 | Reports, exports, promotions and templates are each as large as this |

## Left open

- **A person's own password, and an owner's forgotten one.** Nothing changes or recovers them. An employee's is set by whoever may edit staff. For an owner it needs e-mail or SMS, which the backend does not send yet: a question for the owner, before a real shop depends on one account.
- **Whoever may edit staff can set the password of someone with more rights than their own** (a second manager's). Roles do not rank, so the backend cannot tell "more"; the audit trail records who did it. The owner's own account is out of reach.
- **Checkout layout and shift mode** (WS-111, WS-113) have no setting yet.
- **A terminal cannot be unbound or retired** from the back office; the backend has no route for it.
- **The Bangla** of the 150 new words is mine.
- From chapters 23 and 24 and still open: the slow first check of the import's rehearsal; a real phone; a real shop's list.

## The prompt that builds this chapter

For a Claude session with a terminal on the Mac, the repository at tag `ch24`, Docker running and Google Chrome installed:

```text
Read HANDOFF.md, CLAUDE.md, docs/chapters/chapter-02 (employees, roles, settings, terminals),
chapter-04 (VAT items), chapter-06 (payment methods), chapter-23 and chapter-24 (the back office);
the Product Requirements WS-090 to WS-097, WS-100, WS-110 to WS-122. Read context.guard.ts,
auth.service.ts, employee.service.ts, role.service.ts, settings.registry.ts, the payment method
and VAT item services, and apps/web/src/app/(office)/categories/CategoriesAndUnits.tsx.

Build chapter 25: the pages for one shop's people and settings. One commit "ch25: the shop's
people and settings in the back office", tagged, in the owner's name, not pushed.

Backend first, with tests in test/office-setup.e2e-spec.ts. (1) From the web, an account that
is not the shop's owner and has no ENABLED employee in the shop gets NO_SHOP_ACCESS on every
route; GET /auth/me and sign-in list only shops the account owns or works in as an enabled
employee; deleting an employee removes the account's account_shops row for the shop, in one
transaction. Terminals are not touched. (2) GET /employees gives login {phone, email} or null,
never a hash. PATCH /employees/:id takes login (only for someone without one: EMPLOYEE_HAS_LOGIN)
and password (only for someone with one: EMPLOYEE_NO_LOGIN; never for an account that owns a
shop), inside the transaction with the version check; the audit trail records loginGiven and
passwordChanged, never a value. Deleting an employee named on a sale, shift or approval answers
EMPLOYEE_HAS_RECORDS, not a 500. (3) PATCH /shops/current takes null for nameBn, address, phone
and bin and refuses an empty text.

apps/web. src/ui/rows.tsx: useActs(fetchAgain) for a page of rows each saved by itself (busy,
act(at, change), saidAt(at) with a "load it again" button on VERSION_CONFLICT), Tabs, Tick. The
shop picker asks /auth/me without a shop. Menu: "Staff" for STAFF_EDIT or ROLES_EDIT, "Shop" for
everyone. /staff (rows keyed id:version; name, PIN typed and never shown, roles as ticks,
working or disabled, login shown or given, a new password; the manager 00001 without status or
delete), /staff/roles (folded cards; ticks only where GET /permissions says a permission exists;
four limits where empty is no limit and 0 is none; a new role starts at 0), /shop (details; an
emptied field is null; the frame refreshed), /shop/settings (drawn from GET /settings with a
form per key in src/lib/setup.ts; an unknown key shown and failing a check; one button, each
changed setting sent with its own version, a refusal said beside its control), /shop/vat
(rates through parseRate, exempt only when made), /shop/payments (the fee typed, never
defaulted; cash only renamed and moved), /shop/devices (renamed). Tab lists in files without
'use client'. Every control with a data-testid; every word in words.ts in English and Bangla.

Checks. test/setup.test.ts for parseRate, loginOf and the setting forms. e2e/6-setup.spec.ts:
one check per page through the page's controls with the result read back from the backend,
including an employee disabled while signed in (a second browser context), changes made
elsewhere meanwhile, who may (a stock keeper reads and changes nothing), Bangla at 390 pixels.
After a click, wait for the page to say what happened before reading the backend.

Finish as chapter 24 did; the chapter document with this prompt and the hand tests at its end.
```

## Hand tests waiting for the owner (all chapters so far)

Carried forward from chapter 24 and added to. None blocks the next chapter. For rows 14 to 24: `docker compose up -d`, `cd apps/backend && pnpm db:migrate && pnpm dev`, and in a second terminal `cd apps/web && pnpm dev`; then http://localhost:3001, `owner@positive.test` / `owner-password`.

| # | From | Do this | Should happen |
| --- | --- | --- | --- |
| 1 | ch20 | Sell something, then scan the code on its printed receipt with the handheld's own scanner or a gun | Returns opens on that sale (after a manager's PIN for a cashier) |
| 2 | ch20 | Refund one item; read the printed credit note on 58 mm and on 80 mm | Its own number and the invoice's number each on one line, minus amounts, "Paid back in cash" |
| 3 | ch20 | Close a shift that had a cash refund; read the printed shift report | A line for cash refunds; expected cash is float + cash sales - cash refunds |
| 4 | ch21 | Give a weighed product the item number the shop's label scale prints (as a barcode), set `scale.weight_label_prefix`, scan a real label | A line with the label's weight to the gram |
| 5 | ch21 | Two real terminals: park a sale on one, open Held on the other, take it; then tap it on the first | The second gets the basket; the first says "Already taken at the other terminal" |
| 6 | ch21 | Sell a weighed item, an item not listed and a buyer in one sale; read the receipt on 58 mm and 80 mm | Weight with its unit, the typed name, the buyer's name and BIN |
| 7 | ch21 | A sale above BDT 25,000 on the counter terminal (AC-07) | Cash asks for name and BIN first; the invoice prints them |
| 8 | ch22 | On the counter terminal with its drawer: pay one sale all by card, then one part card and part cash (AC-06) | The drawer stays shut for the first and opens for the second; the second receipt shows both payments, the card's last four digits and approval code, and the change |
| 9 | ch22 | Add a card part to a sale, then close the app from the recent-apps list and open it again (AC-11) | After the PIN the payment box is back with the card part; finish it; one sale exists |
| 10 | ch22 | Add a card part, press Cancel, give a reason | A manager's PIN for a cashier; the basket is still there; nothing was sold |
| 11 | ch22 | Close a shift that had card and transfer payments; read the printed shift report on 58 mm (again, after the fix) and on 80 mm | Under "Not in the drawer": each method on a line of its own, under it the number of payments and the amount; "Cash out 0.00" when nothing was taken out; expected cash counts cash only |
| 12 | ch22 | Refund a sale that was paid by card, back by card, with a reference; read the credit note | "Paid back", the card method and the reference; no cash line; the drawer stays shut |
| 13 | ch22 | With a real slip from the bank's card terminal: key its approval code and last four digits (AC-22, the POS half) | The sale completes; the slip's figures are on the receipt |
| 14 | ch23 | Sign in to the back office on the Mac; pick the shop; search a product by name and by scanning a barcode into the search box with the gun; switch to Bangla and read a few pages | The product is found both ways; the Bangla reads right (or note what does not) |
| 15 | ch23 | Make a product with a barcode in the back office; on a terminal, wait for the next sync (or sign in again) and scan it. Then change its price in the back office and sell it again | The till sells it at the first price, then at the new one |
| 16 | ch23 | Open the back office on a real phone (same Wi-Fi; start it with `pnpm exec next dev -p 3001 -H 0.0.0.0` and use the Mac's address): the list, a product, categories, the stock list, a stock document | Nothing is cut off; every button can be reached with a thumb |
| 17 | ch23, ch24 | Take the pilot shop's real product list (Excel), with its stock column if it has one, to "Import a list" in a trial shop: match its columns, give the opening day, check, read the rows left out, import, wipe, import again (REL-11, AC-23) | The reasons make sense for that list; after the second import the stock list's value is what it was after the first; note what the list has that the page could not take |
| 18 | ch24 | In the back office write a stock-in of 10 for one product (with the gun in the "Find a product" box). Sell 2 of it at a till. Open the product's line in the stock list | The ledger shows the stock-in and, above it, the sale with the till's time; the level is 8 |
| 19 | ch24 | Count one shelf: Stocktake, add five products by scanning, type what you count, "Keep the count for later"; open it again from the documents, finish, Submit | Held, nothing changes; after Submit each line shows what the books said and the difference, and the stock list shows the counted figures |
| 20 | ch24 | Mark a product "sold out" in the stock list; look at the till after its next sync | The till treats it as sold out (or note what it shows) |
| 21 | ch25 | In the back office give an employee a new PIN (Staff). On a terminal, after its next sync, sign in with the new PIN, then try the old one; the same with the terminal's Wi-Fi off | The new PIN signs in, the old one is refused, with and without a connection |
| 22 | ch25 | In Shop, Settings, change "Cash is rounded to" to 5 taka and "Selling what the books say is not there" to "Refuse". After a terminal's next sync, sell something for cash, and try to sell something with no stock | Cash is rounded to 5 taka; the sale of what is not there is refused |
| 23 | ch25 | In Shop, Payment methods, add "bKash (printed QR)" with its fee and "The cashier must type a reference". Look at the till's payment screen after its next sync; then untick "Offered at the till" and look again | The method is there at its place and asks for a reference; switched off, it is gone |
| 24 | ch25 | Open Staff, Roles (one role opened) and the five tabs of Shop on a real phone, in Bangla; read the words | Nothing wider than the screen; note every word a native reader would change |

# Chapter 37: The owner's two shops

The requirements end with a second shop under the same owner. Until now nothing in the system knew that two shops could belong together: an account could enter several, and that was all. This chapter makes the shops of one owner a **group**, and builds the two things that follow from it without touching a terminal: customers and their store credit belong to the group (one record, one balance, usable in either shop), and the owner can look at both shops side by side and together.

Tag `ch37`. Two columns (migration `0013_shop_groups`), two routes, one page. Nothing in `apps/pos` changes: a till in the second shop finds a customer of the first because the backend now answers for the group.

**How to read this chapter.** No device; Docker and Google Chrome.

```bash
git diff --stat ch36 ch37
git show ch37:apps/backend/src/v1/owner/owner.service.ts
```

Paths in steps 37.1 to 37.3 are inside `apps/backend/`, in 37.4 and 37.5 inside `apps/web/`, unless they start with another top folder.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| Owner sign-in, the two shops, switch into either (HQ-001 to HQ-003; POS-002) | 37.1, 37.4 |
| One customer record serves both shops (POS-154); customers shared by both shops (WS-070) | 37.2 |
| One balance per customer, usable in either shop; each entry records its shop (WS-081) | 37.2 |
| AC-36, the balance: refund to store credit in shop one, spend it in shop two; correct in both shops; the ledger shows the shop of each entry | 37.2 |
| Sales, payments, VAT and stock for both shops together or one at a time (HQ-017) | 37.3, 37.4 |
| AC-20: the owner opens the owner view on a phone: today's sales, payments and stock for both shops | 37.4, 37.5 |

Not in this chapter, and why:

- **One product list for both shops, pushed to each as a tracked task** (HQ-004 to HQ-007, HQ-010, HQ-012). The next chapter. Each shop keeps its own catalogue, revision and feed, as every chapter so far assumes; "shared" will be a list pushed into both.
- **Between the shops**: transfers and stock in transit (HQ-019, AC-29), a return taken at the other shop (AC-18), and "the amount to settle" when credit given in one shop is spent in the other (HQ-023, the rest of AC-36). The chapter after that. The ledger already holds what it needs: the shop of each entry.
- **A manager who works in both shops.** The owner's view is for whoever owns the shops. An employee signs in to one shop at a time.

| Step | What it does | The file to understand |
| --- | --- | --- |
| 37.1 | The shops of one owner are a group | `src/v1/organization/shop/shop.service.ts` |
| 37.2 | Customers and store credit are the group's | `src/v1/customers/customer.service.ts` |
| 37.3 | The owner's figures: each shop's own reports, and their sum | `src/v1/owner/owner.service.ts` |
| 37.4 | The page | `src/app/owner/OwnerView.tsx` |
| 37.5 | Checked in a browser | `e2e/13-owner.spec.ts` |

---

## 37.1 The shops of one owner are a group

**Why.** "Both shops" needs a meaning that code can ask for in one step. Who owns a shop is already known (`account_shops.is_owner`), but asking that at every customer lookup would be a join through accounts each time, and the answer could change under a customer's feet if a second owner were ever added. So the answer is written down once, on the shop.

```bash
cd apps/backend
pnpm db:generate --name shop_groups
# then, by hand, at the end of the generated file: the rows that exist
pnpm db:migrate
```

**Where a group is made** (`src/v1/organization/shop/shop.service.ts`):

```ts
  // A new shop, its owner and its starting roles are created together or not at all.
  async create(ctx: RequestContext, dto: CreateShopDto) {
    return this.db.transaction(async (tx) => {
      // The shops of one owner are a group (chapter 37). An owner's second shop joins the group
      // of their first; a first shop is a group of its own, under its own id.
      const [first] = await tx
        .select({ groupId: shops.groupId })
        .from(accountShops).innerJoin(shops, eq(shops.id, accountShops.shopId))
        .where(and(eq(accountShops.accountId, ctx.accountId), eq(accountShops.isOwner, true)))
        .orderBy(shops.createdAt, shops.id).limit(1);
      const id = randomUUID();
      const shop = await this.repo.insert({ ...dto, id, groupId: first?.groupId ?? id }, tx);
      if (!shop) throw new AppError('SHOP_CODE_TAKEN');
      await tx.insert(accountShops).values({ accountId: ctx.accountId, shopId: shop.id, isOwner: true });
      await tx.insert(roles).values(
        DEFAULT_ROLES.map((r) => ({
          shopId: shop.id,
          key: r.key,
          name: r.name,
          isSystem: true,
          permissions: [...r.permissions],
          itemDiscountPercent: r.limits[0],
          itemDiscountAmount: r.limits[1],
          orderDiscountPercent: r.limits[2],
          orderDiscountAmount: r.limits[3],
        })),
      );
      await insertDefaultUnits(tx, shop.id);
      await insertDefaultVatItems(tx, shop.id);
      await insertDefaultPaymentMethods(tx, shop.id);
      shop.catalogueRev = 1;
      await this.audit.record({ ...ctx, shopId: shop.id }, { action: 'shop.create', entity: 'shop', entityId: shop.id, after: shop }, tx);
      return shop;
    });
  }
```

**What to notice**

- **The group's id is the id of the owner's first shop.** No new table. A shop alone is its own group, so nothing that was true for one shop stops being true.
- **The id is made here**, not by the database, because a first shop needs its own id as its group before it exists.
- An owner's shops are always one group: a second shop joins the group of the first, whatever its own data.

**Written around it**

| File | What to notice |
| --- | --- |
| `src/v1/organization/shop/schemas/shop.schema.ts` | `groupId`, not null, with a default of a random id. The default is only there so the column could be added to a table with rows; the comment says so, and every insert names the group |
| `src/v1/organization/shop/shop.repository.ts` | `groupOf(shopId)`: the one question the rest of the chapter asks |
| `drizzle/0013_shop_groups.sql` | Generated; then three statements marked "Written by hand": a shop's group is the oldest shop of its owner; a customer's group is its shop's; the counter of customer codes moves to the group's first shop. If two shops of one owner both had a customer with the same phone, the second statement stops on the unique index: nothing is merged silently |
| `src/seed.ts`, `scripts/report-timing.ts` | The two places that insert a shop without `ShopService`. Both now name the group |

**Check.** The migration on the development database, which has two shops of one owner (the columns: code, the code of its group's first shop, the counter):

```bash
pnpm db:migrate
```

```text
before:
 BIG1 |            0 | 2026-11-29
 DH01 |            3 | 2026-11-29

     3

Migrations applied to positive_dev
after:
 DH01 | DH01     |            3
 BIG1 | DH01     |            0

 C0000001 | Amina Begum | DH01
 C0000002 | D           | DH01
 C0000003 | Babul Mia   | DH01

Migrations applied to positive_dev
```

`DH01` is the older of the two, so both are its group; the three customers of chapter 36 are the group's. Run again, the migration changes nothing.

## 37.2 Customers and store credit are the group's

**Why.** POS-154: one customer record serves both shops. With the group written on the shop, this is a change of one word in every lookup: a customer is found by `group_id`, not by `shop_id`.

**The rule** (`src/v1/customers/customer.service.ts`):

```ts
  // Customers are the GROUP's (chapter 37): the shops of one owner share them. Every method
  // starts by asking which group the calling shop is in; nothing below names a shop to find a
  // customer. A shop is only named for where something happened.
  private group = (shopId: string) => this.shopsRepo.groupOf(shopId);
  private live(groupId: string) {
    return and(eq(customers.groupId, groupId), isNull(customers.deletedAt));
  }
```

**What to notice**

- **`shop_id` stays on the customer and decides nothing.** It says where they were written down. On a ledger entry it says where the entry happened, which is what WS-081 asks for and what the next chapter will settle money by.
- **The phone and the card code are unique in the group**, so the counter of codes is the group's too: it is the `customer_seq` of the group's first shop, whose id is the group's id. The second shop's first customer is `C0000002`.
- **Nothing changed in how a balance changes.** `StoreCreditService.change` finds the customer by group and writes the calling shop on the entry. Two shops spending the same credit at the same moment wait at the same row, as two tills of one shop do.

**Written around it**

| File | What to notice |
| --- | --- |
| `src/v1/customers/schemas/customer.schema.ts` | `groupId`; the three indexes are now on `(group_id, ...)` |
| `src/v1/customers/store-credit.service.ts` | `groupId` beside `shopId` in a change: whose customer, and where |
| `src/v1/sales/sale/sale.service.ts`, `src/v1/sales/refund/refund.service.ts` | The customer of a sale is one of the shop's group. The shop is read once, earlier, and its group handed on |
| `src/v1/customers/customer.service.ts`, `ledger` | `here`: an entry made in the shop that asks. Its document can be opened there; a document of the other shop is named by its number |
| `src/v1/reports/report.service.ts`, `storeCredit` | What is owed is owed by the group; what moved is what moved in this shop |
| `apps/web/src/app/(office)/customers/CustomerView.tsx` | A ledger entry of the other shop shows its number without a link: the document is that shop's |

**Check.** `pnpm test:e2e test/owner.e2e-spec.ts` (the whole file; the owner's view is 37.3):

```text
✓ test/owner.e2e-spec.ts > the shops of one owner are a group > a second shop joins the group of the first; another owner is another group 448ms
✓ test/owner.e2e-spec.ts > one customer record serves both shops (POS-154) > written down in one shop, found in the other; the phone is one phone and the codes are one sequence 40ms
✓ test/owner.e2e-spec.ts > one customer record serves both shops (POS-154) > she is changed from either shop, under the version rule; a file brought in at the other shop skips her 19ms
✓ test/owner.e2e-spec.ts > one customer record serves both shops (POS-154) > another owner sees none of them, and has a sequence of their own 25ms
✓ test/owner.e2e-spec.ts > AC-36: store credit given in shop one, spent in shop two > she buys in shop one and brings one bar back for credit 62ms
✓ test/owner.e2e-spec.ts > AC-36: store credit given in shop one, spent in shop two > in shop two she pays 30.00 of a sale with it: the balance is right in both shops, and the ledger names the shop of each entry 47ms
✓ test/owner.e2e-spec.ts > AC-36: store credit given in shop one, spent in shop two > what is owed is owed by the group; what moved is reported by the shop it moved in 12ms
✓ test/owner.e2e-spec.ts > AC-36: store credit given in shop one, spent in shop two > the last 10.00, asked for in both shops at the same moment: one sale is stored 37ms
✓ test/owner.e2e-spec.ts > AC-36: store credit given in shop one, spent in shop two > a hand in either shop may put a balance right; the entry says where 18ms
✓ test/owner.e2e-spec.ts > the owner sees both shops, side by side and together (HQ-017) > each shop's figures are those of its own reports, and together is their sum 57ms
✓ test/owner.e2e-spec.ts > the owner sees both shops, side by side and together (HQ-017) > is for the days asked, is refused for a bad range, and shows another owner only their own 31ms
✓ test/owner.e2e-spec.ts > the owner sees both shops, side by side and together (HQ-017) > is not for an employee, whatever their role: only for who owns the shops 94ms
Test Files  1 passed (1)
Tests  12 passed (12)
```

## 37.3 The owner's figures: each shop's own reports, and their sum

**Why.** HQ-017: sales, payments, VAT and stock for both shops together or one at a time. A report only reads (chapter 9), and the reports per shop exist. So the owner's view asks each shop's own report and adds: a figure the owner sees can always be found again in that shop's report for the same days.

**The file** (`src/v1/owner/owner.service.ts`):

```ts
import { Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { AppError } from '../../common/app-error.js';
import { type Db, InjectDb } from '../../db/db.module.js';
import { accountShops } from '../identity/auth/schemas/account.schema.js';
import { shops } from '../organization/shop/schemas/shop.schema.js';
import type { Range } from '../reports/range.js';
import { ReportService } from '../reports/report.service.js';

type Money = Record<string, number>;
const OVERVIEW = ['sales', 'total', 'refunds', 'refundTotal', 'net', 'netVat', 'netBase', 'cost', 'profit', 'promotions', 'discounts', 'offline', 'flagged'] as const;
const PAYMENT = ['payments', 'gross', 'fee', 'net', 'refunds', 'refunded', 'feeReturned', 'expected'] as const;
const VAT = ['salesVat', 'creditNoteVat', 'netVat', 'netSd', 'netBase', 'netTotal'] as const;
const pick = <K extends string>(from: Money, keys: readonly K[]) => Object.fromEntries(keys.map((k) => [k, from[k] ?? 0])) as Record<K, number>;
const add = <K extends string>(all: Record<K, number>[], keys: readonly K[]) => Object.fromEntries(keys.map((k) => [k, all.reduce((t, x) => t + x[k], 0)])) as Record<K, number>;

type ShopFigures = Awaited<ReturnType<OwnerService['figures']>>;

// The owner's view (HQ-001 to HQ-003, HQ-017, AC-20): the shops an account owns, side by side
// and together.
//
// Nothing new is worked out here. Each shop's figures are the figures of that shop's own
// reports (ReportService, chapter 9), asked shop by shop; "together" is those figures added.
// So a number here can always be found again in the shop's own report for the same days.
// An average or a rate is not added: it is left out of "together".
@Injectable()
export class OwnerService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly reports: ReportService,
  ) {}

  // The shops this account OWNS, oldest first. An employee with a login owns none.
  async shops(accountId: string) {
    return this.db
      .select({ id: shops.id, code: shops.code, name: shops.name, nameBn: shops.nameBn, groupId: shops.groupId })
      .from(accountShops).innerJoin(shops, eq(shops.id, accountShops.shopId))
      .where(and(eq(accountShops.accountId, accountId), eq(accountShops.isOwner, true)))
      .orderBy(shops.createdAt, shops.id);
  }

  // One shop's figures, from that shop's own reports.
  private async figures(shop: { id: string; code: string; name: string; nameBn: string | null }, range: Range) {
    const overview = await this.reports.overview(shop.id, range);
    const payments = await this.reports.payments(shop.id, range);
    const vat = await this.reports.vat(shop.id, range, 0); // the totals; no list of documents
    const stock = await this.reports.stock(shop.id, range);
    return {
      shop: { id: shop.id, code: shop.code, name: shop.name, nameBn: shop.nameBn },
      overview: pick(overview as unknown as Money, OVERVIEW),
      payments: payments.rows.map((p) => ({ method: p.method, name: p.name, ...pick(p as unknown as Money, PAYMENT) })),
      vat: { ...pick(vat.totals as unknown as Money, VAT), byRate: vat.byRate.map((r) => ({ vatRate: r.vatRate, sdRate: r.sdRate, exempt: r.exempt, base: r.net.base, vat: r.net.vat })) },
      stock: { variants: stock.now.variants, value: stock.now.value, negative: stock.now.negative },
    };
  }

  async view(accountId: string, range: Range) {
    const mine = await this.shops(accountId);
    if (!mine.length) throw new AppError('NO_SHOP_ACCESS');
    const each: ShopFigures[] = [];
    for (const shop of mine) each.push(await this.figures(shop, range)); // one after another: these are heavy reads
    // Together: the same figures, added. A method is the same method in two shops when its type
    // and its name are the same; a VAT rate when rate, duty and exemption are.
    const methods = [...new Map(each.flatMap((e) => e.payments).map((p) => [`${p.method}|${p.name}`, { method: p.method, name: p.name }])).values()];
    const rates = [...new Map(each.flatMap((e) => e.vat.byRate).map((r) => [`${r.vatRate}|${r.sdRate}|${r.exempt}`, { vatRate: r.vatRate, sdRate: r.sdRate, exempt: r.exempt }])).values()]
      .sort((a, b) => Number(a.exempt) - Number(b.exempt) || b.vatRate - a.vatRate || b.sdRate - a.sdRate);
    const together = {
      overview: add(each.map((e) => e.overview), OVERVIEW),
      payments: methods.map((m) => ({ ...m, ...add(each.flatMap((e) => e.payments.filter((p) => p.method === m.method && p.name === m.name)), PAYMENT) })),
      vat: {
        ...add(each.map((e) => e.vat), VAT),
        byRate: rates.map((r) => {
          const same = each.flatMap((e) => e.vat.byRate.filter((x) => x.vatRate === r.vatRate && x.sdRate === r.sdRate && x.exempt === r.exempt));
          return { ...r, base: same.reduce((t, x) => t + x.base, 0), vat: same.reduce((t, x) => t + x.vat, 0) };
        }),
      },
      stock: add(each.map((e) => e.stock), ['variants', 'value', 'negative'] as const),
    };
    return { from: range.from, to: range.to, shops: each, together };
  }
}
```

**What to notice**

- **No SQL here.** If a report changes, the owner's view changes with it.
- **Only what can be added is added.** Counts and money. An average sale or a fee rate is not in "together".
- **A method is the same method in two shops when its type and its name are the same.** "Cash" in both is one line; "City Bank card" in one shop only is a line with one empty cell.
- **It is asked without a shop.** There is no permission to check: the answer is decided by `account_shops.is_owner`. An employee, whatever their role, owns nothing and is answered `NO_SHOP_ACCESS`.
- The shops are asked one after another. Four reports each; two shops.

**Written around it**

| File | What to notice |
| --- | --- |
| `src/v1/owner/owner.controller.ts` | `GET /owner/shops`, `GET /owner/view?from=&to=`. The days are `rangeOf`'s, as in every report |
| `src/v1/v1.module.ts` | One controller, one service |

## 37.4 The page

**Why.** AC-20: the owner opens it on a phone and sees today for both shops.

**The page** (`src/app/owner/OwnerView.tsx`):

```tsx
'use client';

import Link from 'next/link';
import { useState } from 'react';
import { ERRORS, type ErrorKey } from '@positive/error-codes';
import type { Cell, Table } from '@/lib/export';
import { hasWord, type Word } from '@/lib/words';
import { Button, Notice } from '@/ui/bits';
import { LanguageButton, SignOutButton } from '@/ui/Frame';
import { ExportButton, ReportTable, Tiles } from '@/ui/Report';
import { useWords } from '@/ui/Words';
import type { OwnerFigures, OwnerViewData } from './types';

const M = (money: number): Cell => ({ money });

// The owner's shops side by side and together. A column for each shop, then "Together": every
// figure in a shop's column is that shop's own report for the same days, and the last column
// is the backend's sum of them. Nothing is added up here.
// It is drawn for a phone first (AC-20): tiles for the day, and tables that scroll sideways.
export function OwnerView({ data: d, today, refused }: { data: OwnerViewData; today: string; refused: boolean }) {
  const { t, name, money, rate, lang } = useWords();
  const [problem, setProblem] = useState<string | null>(null);
  // Into one of the shops: the same thing the shop picker does (WS-002).
  const enter = async (shopId: string) => {
    const answer = await fetch('/api/session', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ shopId }) })
      .then((r) => r.json() as Promise<{ ok: boolean; error?: string }>).catch(() => null);
    if (answer?.ok) return window.location.assign('/products');
    setProblem(answer?.error && answer.error in ERRORS ? ERRORS[answer.error as ErrorKey][lang] : t('unreachable'));
  };
  const day = (offset: number) => new Date(Date.parse(`${today}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
  const month = (offset: number) => { const x = new Date(Date.parse(`${today.slice(0, 7)}-01T00:00:00Z`)); x.setUTCMonth(x.getUTCMonth() + offset); return x.toISOString().slice(0, 7); };
  const quick = [['today', `from=${today}&to=${today}`], ['yesterday', `from=${day(-1)}&to=${day(-1)}`], ['thisMonth', `from=${month(0)}&to=${month(0)}`], ['lastMonth', `from=${month(-1)}&to=${month(-1)}`]] as const;
  const head = (
    <>
      <div className="who">
        <h1>{t('oTitle')}</h1><span className="grow" />
        <Link className="quiet" data-testid="to-shops" href="/shops">{t('oPick')}</Link><LanguageButton /><SignOutButton />
      </div>
      <div className="bar">
        <form action="/owner" method="get" className="filters" data-testid="range">
          <input type="date" name="from" data-testid="from" defaultValue={d.from} aria-label={t('rFrom')} key={`f${d.from}`} />
          <input type="date" name="to" data-testid="to" defaultValue={d.to} aria-label={t('rTo')} key={`t${d.to}`} />
          <button type="submit" data-testid="show">{t('rShow')}</button>
        </form>
        <span className="inline">{quick.map(([word, q]) => <Link key={word} className="quiet" data-testid={`quick-${word}`} href={`/owner?${q}`}>{t(`r_${word}`)}</Link>)}</span>
      </div>
      <p className="muted" data-testid="range-said">{d.from === d.to ? t('rOneDay', { day: d.from }) : t('rDays', { from: d.from, to: d.to })}</p>
    </>
  );
  if (refused) return <main className="owner">{head}<Notice id="range-refused" bad>{t('rBadRange')}</Notice></main>;

  const all: { title: string; f: OwnerFigures }[] = [...d.shops.map((s) => ({ title: `${name(s.shop.name, s.shop.nameBn)} (${s.shop.code})`, f: s as OwnerFigures })), ...(d.shops.length > 1 ? [{ title: t('oTogether'), f: d.together }] : [])];
  const across = (pick: (f: OwnerFigures) => Cell) => all.map((x) => pick(x.f));
  const titles = all.map((x) => x.title);
  const figures: Table = {
    id: 'owner-figures', title: t('oFigures'), head: [t('rFigure'), ...titles],
    rows: [
      [t('rSales'), ...across((f) => f.overview.sales)],
      [t('rTotal'), ...across((f) => M(f.overview.total))],
      [t('rRefunds'), ...across((f) => f.overview.refunds)],
      [t('rRefunded'), ...across((f) => M(f.overview.refundTotal))],
      [t('rNet'), ...across((f) => M(f.overview.net))],
      [t('rNetVat'), ...across((f) => M(f.overview.netVat))],
      [t('rCost'), ...across((f) => M(f.overview.cost))],
      [t('rProfit'), ...across((f) => M(f.overview.profit))],
      [t('rOffline'), ...across((f) => f.overview.offline)],
      [t('rFlagged'), ...across((f) => f.overview.flagged)],
      [t('oStockValue'), ...across((f) => M(f.stock.value))],
      [t('oStockItems'), ...across((f) => f.stock.variants)],
      [t('oBelowZero'), ...across((f) => f.stock.negative)],
    ],
  };
  // A method is a row; where a shop has no such method the cell is empty, not zero.
  const type = (method: string) => (hasWord(`type_${method}`) ? t(`type_${method}` as Word) : method);
  const paid = (f: OwnerFigures, m: { method: string; name: string }) => f.payments.find((p) => p.method === m.method && p.name === m.name);
  const payments: Table = {
    id: 'owner-payments', title: t('oPayments'), head: [t('rMethod'), t('methodType'), ...titles, t('oExpected')],
    rows: d.together.payments.map((m) => [m.name, type(m.method), ...all.map((x) => { const p = paid(x.f, m); return p ? M(p.gross) : null; }), M(m.expected)]),
  };
  const vat: Table = {
    id: 'owner-vat', title: t('oVat'), head: [t('rVatCol'), ...titles],
    rows: d.together.vat.byRate.map((r) => [r.exempt ? t('oExempt') : rate(r.vatRate), ...all.map((x) => { const mine = x.f.vat.byRate.find((v) => v.vatRate === r.vatRate && v.sdRate === r.sdRate && v.exempt === r.exempt); return mine ? M(r.exempt ? mine.base : mine.vat) : null; })]),
    foot: d.together.vat.byRate.length ? [t('rNetVat'), ...across((f) => M(f.vat.netVat))] : undefined,
  };
  const signed = (poisha: number) => `${poisha < 0 ? '-' : ''}${money(Math.abs(poisha))}`;
  return (
    <main className="owner">
      {head}
      {problem ? <Notice id="owner-problem" bad>{problem}</Notice> : null}
      <div className="bar">
        {d.shops.map((s) => <Button key={s.shop.id} id={`enter-${s.shop.code}`} onClick={() => void enter(s.shop.id)}>{t('oEnter', { shop: name(s.shop.name, s.shop.nameBn) })}</Button>)}
        <span className="grow" />
        <ExportButton fileName={`owner-${d.from === d.to ? d.from : `${d.from}-to-${d.to}`}.xlsx`} tables={[figures, payments, vat]} />
      </div>
      {all.map((x, i) => (
        <section key={x.title} data-testid={i < d.shops.length ? `shop-${d.shops[i]!.shop.code}` : 'together'}>
          <h2>{x.title}</h2>
          <Tiles tiles={[
            { id: `net-${i}`, label: t('rNet'), value: signed(x.f.overview.net), note: t('rSalesLess', { sales: money(x.f.overview.total), refunds: money(x.f.overview.refundTotal) }) },
            { id: `sales-${i}`, label: t('rSales'), value: String(x.f.overview.sales) },
            { id: `stock-${i}`, label: t('oStockValue'), value: money(x.f.stock.value), note: x.f.stock.negative ? t('oBelowZeroNote', { n: x.f.stock.negative }) : undefined },
          ]} />
        </section>
      ))}
      <ReportTable table={figures} />
      <ReportTable table={payments} empty={t('rNothing')} />
      <ReportTable table={vat} empty={t('rNothing')} />
    </main>
  );
}
```

**What to notice**

- **A column for each shop, then "Together"**: both readings of HQ-017 at once, and no switch to forget.
- **Tiles first, tables after.** On a phone the three tiles of each shop and of "together" are the page; the tables scroll sideways inside their cards.
- **"Open First Shop"** does what the shop picker does and lands in that shop's back office; from there "Your shops" leads back.
- With one shop the page is the same page with one column and nothing called "together".

**Written around it**

| File | What to notice |
| --- | --- |
| `src/app/owner/page.tsx` | Outside `(office)`: it has no shop. The days are in the address. Refused days are said on the page; an account that owns nothing is sent to the shop picker |
| `src/app/shops/Shops.tsx`, `src/ui/Frame.tsx` | The way in: a button on the shop picker and a link beside "Another shop", both only for an owner of more than one shop |
| `src/lib/words.ts` | 14 words, English and Bangla |

## 37.5 Checked in a browser

```bash
cd apps/web && pnpm typecheck && pnpm test:browser
```

The figures were worked out before the checks ran, at the top of `e2e/13-owner.spec.ts`: the day of `e2e/credit.ts` made in each shop for the same customer. In each shop 2 sales for 200.00, one return of 40.00, cash 170.00, store credit 30.00 spent, 96 soap worth 2,880.00; together 400.00, 80.00, 340.00, 60.00, 5,760.00; and she holds 20.00.

The new checks, as they printed on the MacBook Air in Google Chrome, in the full run with the 73 of chapters 23 to 36:

```text
✓  26 e2e/13-owner.spec.ts:33:1 › the owner's view: both shops and together, for any days, as a file, and into either shop (1.8s)
✓  27 e2e/13-owner.spec.ts:85:1 › one customer for both shops: found in either, with one balance and a ledger that names the shop (1.6s)
✓  28 e2e/13-owner.spec.ts:116:1 › the owner's view on a phone and in Bangla; with one shop; and not for an employee (2.1s)
```

The whole finishing run (the second: see "Mistakes" for the first):

```text
== typecheck
== lint
apps/web lint: Found 0 warnings and 0 errors.
apps/backend lint: Found 8 warnings and 0 errors.
== documents
      Tests  44 passed (44)
== pricing
      Tests  82 passed (82)
== web unit
      Tests  37 passed (37)
== e2e 1
 Test Files  18 passed (18)
      Tests  351 passed (351)
== e2e 2
 Test Files  18 passed (18)
      Tests  351 passed (351)
== e2e 3
 Test Files  18 passed (18)
      Tests  351 passed (351)
== backend unit
      Tests  19 passed (19)
== browser
REHEARSAL rows: 26667
REHEARSAL file read in the browser: 0.7 s
REHEARSAL checked: 9.0 s
REHEARSAL imported: 47.6 s
REHEARSAL opening stock: 26667 lines, worth 165299557.42
REHEARSAL at the backend: 20000 products, 26667 variants, 36667 barcodes
REHEARSAL the same file again
REHEARSAL file read in the browser: 0.6 s
REHEARSAL checked: 3.4 s
REHEARSAL imported: 4.3 s
REHEARSAL wiped: 3.9 s
REHEARSAL after the wipe, again
REHEARSAL file read in the browser: 0.5 s
REHEARSAL checked: 9.0 s
REHEARSAL imported: 58.6 s
  76 passed (5.1m)
== finished
```

**What was looked at by eye.** Screenshots of the production build: the owner's view at 1280 pixels (the picture this chapter's figures were read from once more) and at 390.

**What was staged or not done.** Two shops made by a script in a minute, not two shops trading. Nobody opened the page on a real phone: hand test 46. No terminal was involved; that a till in the second shop finds a customer of the first is shown by the backend's test (`GET /customers` as that shop's cashier), not on a device.

## Routes added

| Route | Who | What it does |
| --- | --- | --- |
| `GET /owner/shops` | an account | The shops it owns, oldest first; none for an employee |
| `GET /owner/view?from=&to=` | an owner | Each shop's figures and their sum; `NO_SHOP_ACCESS` for an account that owns nothing |

Routes that answer differently: everything under `/customers` (the group's customers), `PUT /sales/:id` and `PUT /refunds/:id` (a customer of the group), `GET /reports/store-credit` (owed by the group), `GET /customers/:id/credit` (`here` on each entry), `POST /shops` (joins the owner's group).

## Mistakes found while building

- **My arithmetic, not the code.** I had written the net VAT of the scripted day as 20.86: 15.65 + 10.43 − 5.22, a third of 15.65 rounded. The page said 20.87. The page was right: `refundLine` gives the FIRST of three bars the share rounded down, 5.21, and the remainder to the last (chapter 7). The figure at the top of the check was corrected, with the reason beside it.
- **A link into the other shop.** The ledger linked every invoice and credit note. With two shops, an entry made in the other shop led to "404": the document is that shop's. The ledger now says which entries are of the shop that asks (`here`), and the page links only those. Found by writing the check before running it.
- **Two inserts that did not go through `ShopService`**: the seed and the timing script each write a shop directly. With a random default for `group_id`, such a shop would have had a group that is no shop, and its first customer would have found no counter. Found by searching for every insert into `shops` before the first run; both name the group now.
- **A type the compiler could not work out** (`const each = []` filled in a loop): the figures of one shop became a method with a return type.

- **An old check that raced, found because the Mac was slow.** The first finishing run was made minutes after the Mac had restarted (load 4, swapping). In it, and again when it was run by itself, the products list check of chapter 23 failed: "50 selected" where it expected 49. The check clicked "Next" and then waited for two things that read the same on page one and page two (the category filter, "116 products"); on a slow machine it went on while page one was still on the screen, ticked its fifty rows, page two arrived, and "untick the first row" met a row that was never ticked. One line now waits for "Page 2 of 3". The products page did not change. The owner was told before the check was touched.
- **Not explained.** In that same first run the rehearsal of 20,000 products ended with "page closed" in the middle of the import, and the products check once ended with a navigation that was aborted. Run again with the browser's own log on, the rehearsal passed and reported no crash; in the final run everything passed, the rehearsal's import taking 58.6 s where it usually takes 39. A slow, swapping machine is the likely reason and it is not proven. It is written here so that the next time it is not taken for news.

## Versions pinned in this chapter

None.

## Alternatives rejected

- **A table of organisations.** One more table, one more id on everything, and one row in it for every shop that is alone. The id of the first shop says the same.
- **Working the group out at each request** from `account_shops`. A join through accounts at every customer lookup, and an answer that moves if ownership ever does. Customers must not change hands because a row in another table changed.
- **Merging the customers of two shops that already exist** when they share a phone. Two people's balances would become one. The migration stops instead.
- **A switch "this shop / both" on the owner's page.** Columns show both at once.
- **An SQL query over two shops for "together".** It would be a second way of working out every figure, and the day they disagree nobody would know which is right.

## Left open

- **What they bought, across shops.** A customer's page counts purchases in the whole group, and lists the sales of the shop one is in.
- **The amount to settle between the shops** for credit given in one and spent in the other: the chapter after next.
- **An owner view for someone who is not the owner.** Asked of the customer.
- **Numbers on the owner's page** are written with western numerals and lakh grouping: the two shops could have set this differently, and the page belongs to neither.

## The prompt that builds this chapter

```text
Read HANDOFF.md, CLAUDE.md and docs/chapters/chapter-09 (reports), -27 (reports and Excel in the back office) and -35 (customers and store credit).

Build chapter 37: the owner's two shops. Backend and back office; nothing in apps/pos changes.

The group
- shops.groupId: the id of the owner's first shop; a shop alone is its own group. ShopService.create makes the shop's id itself and joins the group of the oldest shop the creating account owns. ShopRepository.groupOf(shopId). Generated migration; by hand at its end: existing shops (the oldest shop of the same owner), existing customers (their shop's group), the customer counter on the group's first shop. Run it on the development database, twice. Find every other insert into shops (seed, scripts) and make it name the group.

Customers and store credit
- customers.groupId; phone and code unique in the group; the code counter is the customer_seq of the group's first shop. Every lookup in CustomerService is by group; shop_id only says where. StoreCreditService.change takes groupId (whose) and shopId (where). SaleService and RefundService check the customer against the shop's group. The ledger says `here` for an entry of the asking shop; the page links only those. GET /reports/store-credit: owed by the group, moved in this shop.

The owner's view
- OwnerService.view(accountId, range): for each shop the account OWNS, that shop's own reports (overview, payments, vat with limit 0, stock) through ReportService, and "together" as their sum: counts and money only, methods merged by type and name, VAT by rate. No SQL of its own. GET /owner/shops, GET /owner/view, asked without a shop; an account that owns nothing: NO_SHOP_ACCESS.
- apps/web/src/app/owner: a page outside (office); days in the address; tiles per shop and together, three tables with a column per shop and "Together", Excel, a button into each shop. Links to it from the shop picker and the frame for an owner of more than one shop. Words in two languages.

Tests
- test/owner.e2e-spec.ts: the group of a second shop and of another owner; a customer found, refused twice, numbered and changed across shops; AC-36's balance (given in one, spent in the other, the ledger naming each shop); the last credit asked for in both shops at once (one sale stored); the owner's figures equal each shop's own reports and their sum, with figures worked out by hand; not for an employee.
- e2e/13-owner.spec.ts on a day worked out by hand in both shops: the view, the file, into a shop and back, a phone, Bangla, one shop, an employee.

Do not: add a table for the group; work the group out per request; merge customers; add an average to "together"; query two shops in one SQL statement for the owner's view.

Finish as CLAUDE.md says; one commit `ch37: ...` in the owner's name, tag, no push.
```

## Hand tests waiting for the owner (all chapters so far)

Carried forward from chapter 36 and added to. By the owner's word these are done together, in a chapter of their own, the last before the payment gateways; none is waited for before then.

| # | From | Do this | Should happen |
| --- | --- | --- | --- |
| 2 | ch20 | Refund one item; read the printed credit note on 58 mm (80 mm: done 2026-12-02) | Its own number and the invoice's number each on one line, minus amounts, "Paid back in cash" |
| 4 | ch21 | Give a weighed product the item number the shop's label scale prints (as a barcode), set `scale.weight_label_prefix`, scan a real label | A line with the label's weight to the gram |
| 5 | ch21 | Two real terminals: park a sale on one, open Held on the other, take it; then tap it on the first | The second gets the basket; the first says "Already taken at the other terminal" |
| 6 | ch21 | Sell a weighed item, an item not listed and a buyer in one sale; read the receipt on 58 mm (80 mm: done 2026-12-02) | Weight with its unit, the typed name, the buyer's name and BIN |
| 11 | ch22 | Close a shift that had card and transfer payments; read the printed shift report on 58 mm (again, after the fix; 80 mm: done 2026-12-02) | Under "Not in the drawer": each method on a line of its own, under it the number of payments and the amount; "Cash out 0.00" when nothing was taken out; expected cash counts cash only |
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
| 25 | ch26 | In the back office make a promotion "10% off" one product, starting now. After a terminal's next sync scan that product; then "End it now" in the back office, and after the next sync scan it again | The till takes 10% off and the receipt shows it; after the end it sells at the full price |
| 26 | ch26 | Products, "Change many prices": raise one category by 5%, rounded to the nearest 1 taka; note two of the new prices shown; change them. After a terminal's next sync scan those two products | The till charges exactly the two prices the page showed |
| 27 | ch27 | On a terminal sell a few things, one of them by card, refund one item, close the shift and keep its printed report. In the back office open Reports for today: Overview, Payments, Daily close | Total, the card's total and the cash expected agree with the printed shift report; the daily close says every shift is closed |
| 28 | ch27 | Download the overview and the product list as Excel; open both in Excel or Numbers on the Mac, and one on a phone | Amounts are numbers that can be added up; Bangla names read right; nothing is cut off |
| 29 | ch28 | Open a real sale that has a buyer's name and BIN (one above BDT 25,000) in Sales, "Invoice on A4", and print it on paper from the Mac. Show it to the accountant | One page, nothing cut off, Bangla names readable; note what the accountant says a VAT invoice must also carry |
| 30 | ch28 | Take one day's real statement for bKash or the bank's card terminal (or type one from that day's slips). In Reconcile pick the method and the day and compare | Payments match by their reference; note what the file's columns are called and whether it could be used without editing |
| 31 | ch30 | In Purchasing add a real supplier, write a real order to them (find two products by scanning their barcodes with a gun into the search box), "Save and mark as sent", "On paper", print it on A4 | The scan puts the product on the order; one page with the shop, the supplier, the lines and the total; Bangla product names readable |
| 32 | ch30 | When goods of that order arrive, open the order with the supplier's bill in hand: receive a part at the bill's costs, with a batch and an expiry for one line; later the rest | The order shows what is still to come; Stock shows the new quantities; the product's ledger shows a stock-in named with the order's number; note whether the bill's costs are with or without VAT |
| 33 | ch31 | In the stock list set a minimum for ten products that really sell; on each product's page choose whom it is bought from. After a week of real sales open Purchasing, "To order" | The products at or below their minimum stand under their suppliers; "Sells a day" looks like what the shop knows; type "Order each time" for two, "Make a draft order", read the draft and send it |
| 34 | ch31 | Send real goods back: open the order they came with, "Send some back" on that delivery, type how much, why; "On paper", print it and let the supplier's man sign | Stock falls by what went back; the paper names the supplier, the goods and "Owed by the supplier"; note whether the amount is what the supplier agrees to credit |
| 35 | ch32 | On the handheld sign in, tap "Price check", pull the scanner's trigger on three things from a shelf, one of them on promotion | Each shows its name, price and stock; the promotion shows both prices; nothing appears in the sale; close the sheet, scan again, and it is added |
| 36 | ch32 | With the counter beside it: on the handheld's price check mark a thing sold out; scan it at the counter; then "Back on sale" and scan again | The counter says it is sold out within seconds, and sells it again after |
| 37 | ch33 | On the handheld as floor staff: "Floor", "Receive", pull the trigger on three real things (one of them twice), tap a line and type its cost, a batch and an expiry, "Send" | Each scan adds one; the stock list in the back office shows the new quantities and the batch |
| 38 | ch33 | Count a real shelf: "Floor", "Count", scan twenty things, "Hold"; close the app; next morning (or on a second handheld) take the count up from "Counts on hold", go on, "Send"; sell one of the counted things at the counter in between | The count is where it was left; the differences are posted; the sale made in between is not undone (AC-15) |
| 39 | ch34 | On the handheld: price check, scan a real thing, "Label"; then scan the printed bars with the gun or the handheld's scanner at the till | A slip with the name, the price and bars; the scan sells that thing |
| 40 | ch34 | Write and send a real order in the back office; when it arrives, on the handheld "Floor", "Against an order", pick it, scan what came (leave one line short), type a batch and expiry, "Send", "Print" | The sheet and the slip say what is still to come; the back office shows the order with the same figures and the stock with the batch (AC-14) |
| 41 | ch35 | In the back office, "Customers", "Customers from a file": choose the shop's real customer list (Excel or CSV with the columns Name, Phone and Note) | The notice says how many were added and which rows could not be read; they are in the list with card codes; the same file again adds nobody |
| 42 | ch36 | Print the code `C0000001` as a barcode (Code 128; any barcode maker), and scan it with the gun at the counter and with the handheld's own scanner, with nothing in the basket and again with the customer sheet open | The customer sheet opens with that customer on the sale; in the open sheet the scan names her; a product's barcode scanned in the open sheet is said not to be a card and is not added |
| 43 | ch36 | With paper in the printer, on 80 mm (D3) and 58 mm (V2s): sell to a customer, take one thing back "As store credit", then sell to her again and pay part with "Store credit" | The credit note says "Given as store credit" and "Store credit now" with the same figure as the back office's ledger; the receipt names her and says "Store credit left"; no label breaks badly on either width |
| 44 | ch36 | With a customer who holds credit on the sale, switch the Wi-Fi off, wait for "No connection", open the payment box and choose "Store credit"; then pay in cash | The box says store credit needs a connection and Confirm stays grey; the cash sale goes through and is sent when the Wi-Fi is back |
| 45 | ch36 | On the counter (D3): open "Customer", find one, write a new one down, and pay a sale partly with store credit | The sheet and the payment box are laid out for the wide screen, nothing is cut off, and the customer's display shows the total as before |
| 46 | ch37 | On your own phone: sign in to the back office with the owner's account (it must own two shops), tap "Your shops side by side", then "Yesterday", then "Open" one of the shops | Today's net sales, number of sales and stock for each shop and together, readable without zooming; the tables scroll sideways inside the page; the shop opens, and "Your shops" leads back (AC-20) |

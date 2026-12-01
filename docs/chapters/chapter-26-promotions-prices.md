# Chapter 26: Promotions and many prices at once in the back office

Chapter 4 gave the backend promotions: four kinds, running between two moments, priced by the shared engine on the terminal and checked by the backend. Chapter 3 gave it a route that changes many prices in one revision. Neither had a page. This chapter gives a manager both: the promotions of the shop listed by state, made, changed while they have not started, ended; and a page that raises or lowers the prices of many products at once, showing every old and new price before anything changes.

Tag `ch26`. No table, no migration, no new route. Two routes answer more and one checks more.

This is the first part of what chapter 25 called chapter 26. Receipt templates and customer-display pictures need a new table, the feed, the terminal and a place to keep files; the owner was asked where pictures should live and had not answered when he said to go on, so they are chapter 27 now and wait for that answer. Reports are chapter 28, and every later chapter moved up by one more (the plan in `HANDOFF.md` has the new numbers).

**How to read this chapter.** As chapters 23 to 25: no device; Docker and Google Chrome.

```bash
git diff --stat ch25 ch26
git show ch26:apps/web/src/lib/prices.ts
```

Paths are inside `apps/web/` unless they start with another top folder.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| Promotions: whole-order, category and product discounts, special price (WS-075) | 26.1, 26.4, 26.5 |
| Promotions pending, running, finished (WS-077) | 26.4 |
| Batch price change (WS-022) | 26.2, 26.3, 26.6 |
| Bangla and English, phone layout, menu by permission (WS-003, WS-005), for the new pages | 26.7 |

Not in this chapter, and why:

- **Receipt stations, templates and their editor; customer-display pictures** (WS-101 to WS-104): chapter 27.
- **Coupons, multi-buy promotions, loyalty**: the requirements leave them out of the pilot.
- **Picture upload, delete and version rules** (the rest of WS-022 to WS-025): pictures wait for the same answer as the customer display's; deleting and versions have been in the product pages since chapter 23.
- **Changing costs or pack prices in a batch.** The page changes the price of a variant and nothing else, and says so. "Left open" has what follows from that.

| Step | What it does | The file to understand |
| --- | --- | --- |
| 26.1 | A promotion read with the names of what it covers | `apps/backend/src/v1/pricing/promotion/promotion.service.ts` |
| 26.2 | A batch of prices that knows what its sender saw | `apps/backend/src/v1/catalogue/product/product.service.ts`, `batchPrice` |
| 26.3 | A price changed with many others; a moment in Dhaka | `src/lib/prices.ts` |
| 26.4 | The promotions list | `src/app/(office)/promotions/PromotionList.tsx` |
| 26.5 | One promotion | `src/app/(office)/promotions/PromotionEditor.tsx` |
| 26.6 | Many prices at once | `src/app/(office)/products/prices/PriceChange.tsx` |
| 26.7 | Checked in a browser | `e2e/7-prices.spec.ts` |

---

## 26.1 A promotion read with the names of what it covers

**Why.** `GET /promotions/:id` gave a promotion's items as ids: this variant, that product, that category. A terminal needs no more. A person reading "what does Shirt week cover?" needs names, and for a special price the price the item normally has. And the list could not say "10% off 2 products" without asking for every promotion one by one.

**Commands.** None: no schema change.

**The methods** (`apps/backend/src/v1/pricing/promotion/promotion.service.ts`):

```ts
  // `covers`: how many variants, products or categories each names (0 for a whole-order one).
  async list(shopId: string, status?: PromotionStatus) {
    const rows = await this.db.select().from(promotions).where(this.live(shopId)).orderBy(desc(promotions.startsAt), promotions.name);
    const counts = await this.db
      .select({ promotionId: promotionItems.promotionId, n: sql<number>`count(*)::int` })
      .from(promotionItems)
      .where(and(eq(promotionItems.shopId, shopId), isNull(promotionItems.deletedAt)))
      .groupBy(promotionItems.promotionId);
    const covers = new Map(counts.map((c) => [c.promotionId, c.n]));
    return rows.map((p) => ({ ...this.withStatus(p), covers: covers.get(p.id) ?? 0 })).filter((p) => !status || p.status === status);
  }

  // One promotion with what it covers, each item with the name a person knows it by. A product
  // or category that was deleted since is still named: the promotion's history stays readable.
  // `normalPrice` is the variant's price today, beside the special one.
  async get(shopId: string, id: string) {
    const [promotion] = await this.db.select().from(promotions).where(and(eq(promotions.id, id), this.live(shopId)));
    if (!promotion) throw new AppError('NOT_FOUND');
    const items = await this.db
      .select({
        id: promotionItems.id, variantId: promotionItems.variantId, productId: promotionItems.productId, categoryId: promotionItems.categoryId, price: promotionItems.price,
        name: sql<string | null>`coalesce(${products.name}, ${categories.name})`,
        nameBn: sql<string | null>`coalesce(${products.nameBn}, ${categories.nameBn})`,
        variantName: variants.name,
        normalPrice: variants.price,
      })
      .from(promotionItems)
      .leftJoin(variants, eq(variants.id, promotionItems.variantId))
      .leftJoin(products, sql`${products.id} = coalesce(${promotionItems.productId}, ${variants.productId})`)
      .leftJoin(categories, eq(categories.id, promotionItems.categoryId))
      .where(and(eq(promotionItems.promotionId, id), isNull(promotionItems.deletedAt)))
      .orderBy(sql`coalesce(${products.name}, ${categories.name})`, variants.name);
    return { ...this.withStatus(promotion), items };
  }
```

What to notice:

- One query with three left joins: an item names a variant, a product or a category, and only one of the three joins finds a row. A variant brings its product's name with it.
- No `deletedAt` filter on the products and categories joined: a promotion that covered a product deleted since still names it. A finished promotion is kept so that old sales can be explained; it must not turn into a list of blanks.
- `normalPrice` is the variant's price today. It is for the page, beside the special price; nothing is priced with it.
- `covers` counts live items per promotion in one grouped query, not one query per promotion.

**Check**

```bash
cd apps/backend && pnpm test:e2e test/prices.e2e-spec.ts
```

```text
 ✓ test/prices.e2e-spec.ts (12 tests) 2149ms
 Test Files  1 passed (1)
      Tests  12 passed (12)
```

## 26.2 A batch of prices that knows what its sender saw

**Why.** `POST /products/batch/price` has changed many prices in one revision since chapter 3: it is given variants and their new prices. The page of this chapter works those prices out from the prices it was shown ("raise by 5%"). If someone edits one of those products between the showing and the pressing of the button, the page's new price for it was worked out from a price that is no longer there, and applying it would silently undo the other person's change. So each item may now say what it replaces.

**The method** (`apps/backend/src/v1/catalogue/product/product.service.ts`):

```ts
  async batchPrice(ctx: RequestContext, items: { variantId: string; price: number; was?: number }[]) {
    const shopId = ctx.shopId!;
    return this.writer.write(shopId, async (tx, rev) => {
      const ids = items.map((i) => i.variantId);
      if (new Set(ids).size !== ids.length) throw new AppError('VALIDATION', [{ path: 'items', message: 'the same variant twice' }]);
      const found = new Map((await tx.select().from(variants).where(and(eq(variants.shopId, shopId), inArray(variants.id, ids), isNull(variants.deletedAt)))).map((v) => [v.id, v]));
      if (found.size !== ids.length) throw new AppError('VALIDATION', [{ path: 'items', message: 'unknown variant in the list' }]);
      // Someone changed a price since the sender looked: its new prices were worked out from old
      // ones. All or nothing: a list half applied is a list nobody saw.
      const moved = items.filter((i) => i.was !== undefined && found.get(i.variantId)!.price !== i.was);
      if (moved.length) throw new AppError('VERSION_CONFLICT', { variants: moved.length });
      const changes = items
        .map((item) => ({ variantId: item.variantId, before: found.get(item.variantId)!.price, after: item.price }))
        .filter((c) => c.before !== c.after);
      // A thousand prices in one statement. Measured on the test database with 5,000 prices:
      // 2.6 s as one update per price, 0.12 s this way.
      for (let i = 0; i < changes.length; i += 1000) {
        const rows = sql.join(changes.slice(i, i + 1000).map((c) => sql`(${c.variantId}::uuid, ${c.after}::bigint)`), sql`, `);
        await tx.execute(sql`update variants set price = n.price, rev = ${rev}, version = version + 1, updated_at = now() from (values ${rows}) as n(id, price) where variants.id = n.id`);
      }
      await this.audit.record(ctx, { action: 'variant.batch_price', entity: 'variant', after: changes }, tx);
      return { changed: changes.length };
    });
  }
```

What to notice:

- `was` is optional: sent, it must still be the price, or `VERSION_CONFLICT` and nothing at all is changed. A list half applied is a list nobody saw. Not sent, the route does what it did since chapter 3, and chapter 3's test still passes untouched.
- The same variant twice is now refused. Before, the second price won without anyone knowing which was second.
- The prices are written a thousand to a statement. I measured before keeping it: 5,000 prices took 2.6 s as one update per price and 0.12 s this way, on the test database. The test prints the time.
- One batch is still one revision of the catalogue: terminals fetch it as one change.

**Written around it**

| File | What to notice |
| --- | --- |
| `apps/backend/src/v1/catalogue/product/dto/product.dto.ts` | Up to 5,000 items (it was 1,000), each with an optional `was` |
| `apps/backend/src/app.setup.ts` | 5,000 items are about 500 kB of JSON; every route but the import takes 100 kB. This route now takes 2 MB, registered the way chapter 23 registered the import's limit |

**Check.** The second group of the same test file; among its lines:

```text
 ✓ test/prices.e2e-spec.ts > many prices at once (POST /products/batch/price) > a price that moved since the sender looked: nothing at all is changed 11ms
 ✓ test/prices.e2e-spec.ts > many prices at once (POST /products/batch/price) > the same variant twice, a variant of another shop, a price that is no price: refused whole 34ms
BATCH 5000 prices: 119 ms
 ✓ test/prices.e2e-spec.ts > many prices at once (POST /products/batch/price) > 5,000 prices in one request and one revision; 5,001 are refused 1618ms
```

## 26.3 A price changed with many others; a moment in Dhaka

**Why.** Two small pieces of arithmetic that must not be done in a component, because a component cannot be tested by a line of numbers: what a price becomes, and which instant "5 December, 9 in the morning" is.

**The file** (`src/lib/prices.ts`):

```ts
import { MAX_AMOUNT, mulDiv } from '@positive/pricing';

// Changing many prices at once (WS-022), and the two moments of a promotion.

// What is done to each price: raised or lowered, by a share of itself or by an amount, and then
// brought to the nearest coin the shop wants its prices in.
export interface PriceChange {
  up: boolean;
  how: 'percent' | 'amount';
  by: number; // basis points for a percentage (250 = 2.5%), poisha for an amount
  roundTo: number; // poisha: 1 leaves the price as it comes out, 100 is the nearest whole taka
}
export const ROUND_TO = [1, 100, 500, 1000] as const;

// The price after the change, in whole poisha; null when what comes out is not a price (nothing,
// less than nothing, or more than an amount can be). Whole numbers all the way: the share is taken by the pricing package's
// own mulDiv, which rounds a half up, as every amount in the system is rounded.
export function newPrice(price: number, change: PriceChange): number | null {
  const step = change.how === 'percent' ? mulDiv(price, change.by, 10_000) : change.by;
  const moved = change.up ? price + step : price - step;
  const rounded = Math.floor((moved + Math.floor(change.roundTo / 2)) / change.roundTo) * change.roundTo;
  return rounded > 0 && rounded <= MAX_AMOUNT ? rounded : null;
}

// A promotion starts and ends at a moment of the shop's day, and the shop is in Dhaka, six
// hours ahead of UTC all year. A moment is typed as "2026-12-05T09:00" (what a date-and-time
// field holds) and sent as that moment in Dhaka, whatever zone the browser is set to.
export const fromDhaka = (typed: string): string | null => {
  const text = typed.trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(text)) return null;
  const iso = `${text}:00+06:00`;
  // 31 February is a text of the right shape and no day
  return Number.isNaN(Date.parse(iso)) || toDhaka(iso) !== text ? null : iso;
};
export const toDhaka = (iso: string): string => new Date(new Date(iso).getTime() + 6 * 60 * 60 * 1000).toISOString().slice(0, 16);
```

What to notice:

- The share of a price is taken by `mulDiv` from `packages/pricing`: whole poisha, a half going up, the same function that takes a percentage off a line at the till. No fraction is held anywhere.
- Rounding to a coin is to the NEAREST one. A shop that wants "always up" or prices ending in 9 is not served; "Left open".
- What comes out as nothing, less than nothing, or more than an amount can be, is `null`: not a price. The page lists such products and leaves them alone, instead of giving a product a price of 0 because 5% off 40 poisha rounds to no taka at all.
- This is not a pricing rule of a sale. Those live in `packages/pricing` and nowhere else; this is a calculator for an edit, and what it works out is sent as plain amounts, so the backend never has to repeat it.
- A promotion's moment is typed in the shop's time and sent as that instant with Dhaka's offset written out. A manager on a laptop set to another zone (or a test machine in Bangkok, as this one is) types 09:00 and means 09:00 in the shop. 31 February has the right shape and is refused: the browser's own parser would have made it 3 March.

**Check**

```bash
cd apps/web && pnpm test
```

```text
 ✓ test/sheet.test.ts (9 tests) 20ms
 ✓ test/money.test.ts (3 tests) 3ms
 ✓ test/prices.test.ts (7 tests) 3ms
 ✓ test/setup.test.ts (8 tests) 3ms
 Test Files  4 passed (4)
      Tests  27 passed (27)
```

## 26.4 The promotions list

**The file** (`src/app/(office)/promotions/PromotionList.tsx`):

```tsx
'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/api';
import type { Promotion } from '@/lib/types';
import { Notice, Remove } from '@/ui/bits';
import { useActs } from '@/ui/rows';
import { useWords } from '@/ui/Words';

type State = 'running' | 'pending' | 'finished';
export const KIND = { special_price: 'kindSpecial', product_percent: 'kindProducts', category_percent: 'kindCategories', order_percent: 'kindOrder' } as const;
const STATE = { running: 'stateRunning', pending: 'statePending', finished: 'stateFinished' } as const;
const COVERS = { special_price: 'coversPrices', product_percent: 'coversProducts', category_percent: 'coversCategories' } as const;

// The promotions of the shop (WS-077). Whether one runs is read off its two dates by the
// backend at the moment of asking; nothing here works it out. A running one can be ended, one
// that has not started deleted; both ask once more on the button.
export function PromotionList({ promotions, status }: { promotions: Promotion[]; status: State | null }) {
  const { t, can, rate, when } = useWords();
  const router = useRouter();
  const edit = can('PROMOTIONS_EDIT');
  // the list is the server's: after a change the page is fetched again
  const { busy, act, saidAt } = useActs(async () => router.refresh());
  const tabs: (State | null)[] = [null, 'running', 'pending', 'finished'];
  return (
    <>
      <div className="bar">
        <nav className="tabs grow">
          {tabs.map((s) => <Link key={s ?? 'all'} href={s ? `/promotions?status=${s}` : '/promotions'} data-testid={`tab-${s ?? 'all'}`} className={status === s ? 'here' : ''}>{t(s ? STATE[s] : 'stateAll')}</Link>)}
        </nav>
        {edit ? <Link className="button main" data-testid="new-promotion" href="/promotions/new">{t('newPromotion')}</Link> : null}
      </div>
      {saidAt('list')}
      {promotions.length === 0 ? <Notice id="empty" bad={false}>{t('noPromotions')}</Notice> : (
        <div className="scroll">
          <table data-testid="promotions">
            <thead><tr><th>{t('promotionName')}</th><th>{t('promotionKind')}</th><th>{t('promotionGives')}</th><th>{t('startsAt')}</th><th>{t('endsAt')}</th><th>{t('status')}</th>{edit ? <th /> : null}</tr></thead>
            <tbody>
              {promotions.map((p) => (
                <tr key={p.id} data-testid="promotion" data-name={p.name}>
                  <td><Link href={`/promotions/${p.id}`} data-testid="promotion-link">{p.name}</Link></td>
                  <td>{t(KIND[p.type])}</td>
                  <td data-testid="gives">
                    {p.percent === null ? null : <>{rate(p.percent * 100)} </>}
                    {p.type === 'order_percent' ? null : <span className="muted">{t(COVERS[p.type], { n: p.covers ?? 0 })}</span>}
                  </td>
                  <td>{when(p.startsAt)}</td>
                  <td data-testid="ends">{p.endsAt ? when(p.endsAt) : t('untilEnded')}</td>
                  <td><span className={`tag ${p.status === 'running' ? 'good' : p.status === 'finished' ? 'off' : ''}`} data-testid="state">{t(STATE[p.status])}</span></td>
                  {edit ? (
                    <td>
                      {p.status === 'running' ? <Remove id={`end-${p.name}`} label={t('endNow')} sure={t('reallyEnd')} disabled={busy} onConfirm={() => act('list', () => api('POST', `/promotions/${p.id}/end`))} /> : null}
                      {p.status === 'pending' ? <Remove id={`remove-${p.name}`} disabled={busy} onConfirm={() => act('list', () => api('DELETE', `/promotions/${p.id}`))} /> : null}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
```

What to notice:

- Whether a promotion runs is the backend's answer (`status`, read off the two dates at the moment of asking, chapter 4). The page compares nothing with a clock.
- Which state is shown is in the address (`?status=running`), like the filters of every list since chapter 23.
- A running promotion offers "End it now", one that has not started "Delete", one that is over nothing: exactly what the backend allows each. Both ask once more on the button (`Remove`, which this chapter taught a second pair of words: `label` and `sure`).
- `useActs` from chapter 25, with `router.refresh()` as its way of fetching the list again: the list is the server page's.

**Written around it**

| File | What to notice |
| --- | --- |
| `src/app/(office)/promotions/page.tsx` | Reads the state from the address and asks the backend for that state only |
| `src/ui/Frame.tsx` | "Promotions" in the menu for everyone: reading them needs no right |
| `src/lib/words.ts` | `{ies}`: "1 category", "2 categories". The 75 new words of this chapter |

## 26.5 One promotion

**Why.** One page for making a promotion, changing one that has not started, and reading one that runs or is over. The backend allows a change only before the start (chapter 4: sales are priced with a running promotion and must stay explainable). So the page has one switch, `open`: nobody may type into a promotion that has started, or into any promotion without the right.

**The heart of it: what is checked and sent** (`src/app/(office)/promotions/PromotionEditor.tsx`):

```tsx
  // What the backend will also check (promotion.dto.ts), said here beside the field it concerns.
  const save = async () => {
    const wrong: Record<string, Word> = {};
    const startsAt = fromDhaka(f.startsAt);
    const endsAt = f.endsAt.trim() ? fromDhaka(f.endsAt) : null;
    const percent = /^\d{1,2}$/.test(f.percent.trim()) ? Number(f.percent.trim()) : 0;
    const priority = /^\d{1,3}$/.test(f.priority.trim()) ? Number(f.priority.trim()) : 0;
    if (!f.name.trim()) wrong.name = 'needAName';
    if (percentKind && percent < 1) wrong.percent = 'badPromotionPercent';
    if (priority < 1) wrong.priority = 'badPosition';
    if (!startsAt) wrong.startsAt = 'needMoment';
    if (f.endsAt.trim() && !endsAt) wrong.endsAt = 'needMoment';
    else if (startsAt && endsAt && Date.parse(endsAt) <= Date.parse(startsAt)) wrong.endsAt = 'endsBeforeStart';
    if (picksProducts && covered.length === 0) wrong.covered = 'needCovered';
    if (f.type === 'category_percent' && categoryIds.length === 0) wrong.covered = 'needCategories';
    if (f.type === 'special_price') covered.forEach((c, i) => { if (parseMoney(c.price) === null) wrong[`price-${i}`] = 'needSpecialPrice'; });
    setProblems(wrong);
    setSaid(null);
    if (Object.keys(wrong).length) return;
    const body = {
      type: f.type, name: f.name.trim(), priority, startsAt, endsAt,
      ...(percentKind ? { percent } : {}),
      ...(f.type === 'special_price' ? { prices: covered.map((c) => ({ variantId: c.id, price: parseMoney(c.price)! })) } : {}),
      ...(f.type === 'product_percent' ? { productIds: covered.map((c) => c.id) } : {}),
      ...(f.type === 'category_percent' ? { categoryIds } : {}),
    };
    setBusy(true);
    try {
      if (p) await api('PATCH', `/promotions/${p.id}`, { ...body, version: p.version });
      else await api('POST', '/promotions', body);
      router.push('/promotions');
      router.refresh();
    } catch (err) {
      setSaid({ bad: true, text: explain(err, lang) });
      setBusy(false);
    }
  };
```

What to notice:

- An edit sends the whole promotion again with the version it was read at: that is the backend's route (chapter 4). The kind is picked when a promotion is made and is text afterwards.
- What a promotion covers depends on its kind: variants with a price each, products, ticked categories, or nothing. Products and variants are found in one box by name, short code or barcode (`GET /products?search=`): a special price is a variant's, so "T-shirt" offers both sizes with what each costs; a percentage is a product's, so it offers the product once.
- A new promotion is offered to start "now", and that "now" comes from the server page as a prop: a value worked out while drawing would differ between the server's drawing and the browser's.
- The moment fields are disabled until the page is awake, like every control (chapter 24).

**Written around it**

| File | What to notice |
| --- | --- |
| `src/app/(office)/promotions/new/page.tsx` | Only for someone who may edit promotions |
| `src/app/(office)/promotions/[id]/page.tsx` | An id that is no promotion is the 404 page, not an error |

## 26.6 Many prices at once

**The heart of it** (`src/app/(office)/products/prices/PriceChange.tsx`):

```tsx
  const show = async () => {
    const by = f.how === 'percent' ? parseRate(f.by) : parseMoney(f.by);
    setProblem(by === null || by === 0 ? (f.how === 'percent' ? 'badChangePercent' : 'badChangeAmount') : null);
    setSaid(null);
    setLines(null);
    setAsked(false);
    if (by === null || by === 0) return;
    const change: Change = { up: f.direction === 'up', how: f.how === 'percent' ? 'percent' : 'amount', by, roundTo: Number(f.roundTo) };
    setBusy(true);
    try {
      const all: Line[] = [];
      for (let page = 1; ; page++) {
        const q = new URLSearchParams({ pageSize: '200', page: String(page) });
        if (f.categoryId) q.set('categoryId', f.categoryId);
        if (f.search.trim()) q.set('search', f.search.trim());
        const got = await api<Paged<Product>>('GET', `/products?${q}`);
        for (const p of got.items) for (const v of p.variants) all.push({ variantId: v.id, label: `${name(p.name, p.nameBn)}${v.name ? ` · ${v.name}` : ''}`, was: v.price, now: newPrice(v.price, change), out: false });
        if (page * got.pageSize >= got.total) break;
      }
      if (all.filter((l) => l.now !== null && l.now !== l.was).length > MOST) setSaid({ bad: true, text: t('tooManyPrices', { n: MOST }) });
      else setLines(all);
    } catch (e) {
      setSaid({ bad: true, text: explain(e, lang) });
    }
    setBusy(false);
  };

  const changing = (lines ?? []).filter((l) => l.now !== null && l.now !== l.was);
  const going = changing.filter((l) => !l.out);
  const same = (lines ?? []).filter((l) => l.now === l.was).length;
  const none = (lines ?? []).filter((l) => l.now === null);

  const apply = async () => {
    if (!asked) return setAsked(true);
    setBusy(true);
    setSaid(null);
    try {
      const { changed } = await api<{ changed: number }>('POST', '/products/batch/price', { items: going.map((l) => ({ variantId: l.variantId, price: l.now, was: l.was })) });
      setLines(null);
      setSaid({ bad: false, text: t('pricesChanged', { n: changed }) });
    } catch (e) {
      // someone changed one of these prices since they were shown: the list is no longer true
      if (e instanceof ApiError && e.key === 'VERSION_CONFLICT') { setLines(null); setSaid({ bad: true, text: t('pricesMoved') }); }
      else setSaid({ bad: true, text: explain(e, lang) });
    }
    setAsked(false);
    setBusy(false);
  };
```

What to notice:

- Three steps: say what, look, change. "Show the new prices" changes nothing; it fetches the products that match, page by page, and works out each new price once.
- Touching anything in the form above throws the shown list away (`set`): a list on the screen always belongs to the form as it stands.
- What is sent is the list as it was shown: each variant, its new price, and the price it replaces (`was`). The backend does no arithmetic, and refuses the whole list if any of those prices moved (step 26.2). The page then says so and shows nothing: shown again, the list starts from today's prices.
- A line can be left out with its tick. Prices that would not change are counted, not listed. Products that would be left with no price are named and never sent.
- More than 5,000 prices at once is refused here with what to do about it (pick a category), because that is what one request takes.
- The button asks once more, with the number, before anything changes.

**Written around it**

| File | What to notice |
| --- | --- |
| `src/app/(office)/products/prices/page.tsx` | Only for someone who may edit products |
| `src/app/(office)/products/ProductList.tsx` | The button "Change many prices" beside "New product", for the same people |

## 26.7 Checked in a browser

```bash
cd apps/web && pnpm typecheck && pnpm test:browser
```

The new checks (`e2e/7-prices.spec.ts`), as they printed on the MacBook Air in Google Chrome, in the full run with the 41 of chapters 23 to 25:

```text
  ✓  42 e2e/7-prices.spec.ts:30:1 › a promotion on named products: made with what is wrong said beside each field, listed, changed, deleted (1.6s)
  ✓  43 e2e/7-prices.spec.ts:113:1 › special prices: a variant found, its price typed; running at once it cannot be changed, only ended (974ms)
  ✓  44 e2e/7-prices.spec.ts:161:1 › categories and the whole sale; the list by state; ended from the list; who may (1.9s)
  ✓  45 e2e/7-prices.spec.ts:238:1 › many prices at once: shown before anything changes, a line left out, changed; a price that moved meanwhile stops it all (1.5s)
  ✓  46 e2e/7-prices.spec.ts:332:1 › promotions and prices in Bangla, and on a phone (1.0s)
  46 passed (3.2m)
```

All five passed the first time they ran. Each does its work through the page's controls and reads the result from the backend: a promotion's start read back as the instant typed, in Dhaka's time; a running promotion that offers no field and is refused by the backend too; a price list raised by 5% to the poisha (10.37 becomes 10.89), rounded to 5 taka with the product that would be left with no price named; one line left out; a price changed by someone else between the showing and the changing, and nothing changed.

**The whole run at the end**: the finishing script's lines (those of package builds left out), with its three e2e runs replaced by the three made after it, for the reason below:

```text
== lint
apps/web lint: Found 0 warnings and 0 errors.
apps/backend lint: Found 8 warnings and 0 errors.
== documents
      Tests  24 passed (24)
== pricing
      Tests  82 passed (82)
== web unit
      Tests  27 passed (27)
== e2e 1
 Test Files  15 passed (15)
      Tests  280 passed (280)
== e2e 2
 Test Files  15 passed (15)
      Tests  280 passed (280)
== e2e 3
 Test Files  15 passed (15)
      Tests  280 passed (280)
== backend unit
      Tests  19 passed (19)
== browser
  46 passed (3.2m)
```

The three e2e runs shown are the second three. In the script's own first three a different file failed each time, and the cause was mine: the new backend test file had taken the e-mail and the shop code of chapter 4's test file ("Mistakes found"). The fix changed only that test file; the three runs were made again, and are the ones above. The other lines, the browser run among them, are from the script's run before that fix.

**What was looked at by eye.** Screenshots of the production build at 1280 and 390 pixels: the list, a new special-price promotion with its errors and its finder open, the price change with its list. Two things changed after looking, both on the phone: the two moments of a promotion each take the full width (the time was cut off at half), and a special price's field keeps a width (it had shrunk to three characters).

**A mistake of mine in the workflow.** Twice a file I had corrected in the session's workspace arrived on the Mac in its older state, because I copied it within seconds of changing it; once that cost a test run with a version I thought was gone. I now check on the Mac that the change is there (`grep`) before running anything. It is in `HANDOFF.md`.

**What was staged or not done.** Chrome driven by a script. Nothing was tried with a terminal: that a promotion made here is applied at a till, and that prices changed here arrive there, is known from the backend's tests of the feed and the engine (chapters 3 and 4) and not from a device. Hand tests 25 and 26.

## Routes added

None. Changed:

| Route | What changed |
| --- | --- |
| `GET /v1/promotions` | each promotion with `covers`: how many variants, products or categories it names |
| `GET /v1/promotions/:id` | each item with `name`, `nameBn`, `variantName`, `normalPrice` |
| `POST /v1/products/batch/price` | up to 5,000 items; an item may carry `was`; the same variant twice is refused; a body up to 2 MB |

Pages: `/promotions`, `/promotions/new`, `/promotions/[id]`, `/products/prices`.

## Mistakes found while building

| What | How it showed | What was done |
| --- | --- | --- |
| A batch of prices could silently undo someone else's edit made a moment before (since chapter 3; nothing used the route from a page until now) | Thinking through what the price page sends | `was`, step 26.2 |
| The same variant twice in a batch: the later price won, unseen (since chapter 3) | Rewriting the method | Refused |
| Mine: a comment claimed one update per price was "slow enough to notice" before I had measured it | Reading my own patch | Measured both ways; the comment has the numbers |
| Mine: a line of a check that asserted only if a request happened to succeed | Reading my check before running it | Taken out: a check that may not check is worse than none |
| Mine: a step of a check expected a line for a product whose price, lowered by 30 taka, was not a price | The same reading | The step raises instead, and asserts the figure |
| Mine: the new backend test file used the e-mail and the shop code of chapter 4's (`price-owner@e2e.test`, `PRC1`). Alone, each file passed; in the whole suite whichever ran second found its shop taken, and a different file failed in each of three runs | The finishing script's three e2e runs | Its own e-mails and codes. Every file's must differ: all files share one database in a run |
| Mine: files copied to the Mac seconds after being changed arrived unchanged, twice | A type error I had already fixed; a line I had already removed | Step 26.7 |

## Versions pinned in this chapter

None.

## Alternatives rejected

| Instead of | I considered | Why not |
| --- | --- | --- |
| New prices worked out by the page and sent as amounts | "Raise category X by 5%" sent to the backend | What the manager saw must be what is stored. A second calculation, a moment later, on prices that may have moved, is a different list |
| Refusing the whole batch when one price moved | Changing the others | A list half applied is a list nobody saw |
| A limit of 5,000 prices, said on the page | Sending in parts | Parts are several revisions, and a failure between them leaves half a price rise in the shop |
| The price arithmetic in `apps/web` | In `packages/pricing` | That package is the rules of a sale, shared with the terminal. No terminal changes list prices |
| A promotion that runs shown without fields | Fields that the backend then refuses | The page should not offer what cannot work |
| The moment typed in the shop's time | The browser's own zone | The shop is in one place; its manager's laptop may not be |
| Promotions and prices alone in this chapter | With receipt templates and pictures | Those need a table, the feed, the terminal, a device, and an answer about files |

## Left open

- **Pack prices are not changed with the price.** A carton with its own price keeps it when its product goes up by 5%. The page says so in its first paragraph; whether a batch should move pack prices too (by the same percentage?) is a question for the owner.
- **Rounding is to the nearest coin.** "Always up" and prices ending in 9 or 5 are not offered.
- **A special price above the normal price does nothing** at the till (the engine takes the saving, never less than zero: `packages/pricing/src/engine.ts`, `bestLinePromotion`). The editor shows the normal price beside the field and does not refuse a higher one, because the normal price can change after the promotion is made.
- **Lowering list prices does not touch running special prices**, for the same reason: they simply stop saving anything if the list price falls below them.
- **A promotion cannot be copied**, and a finished one cannot be started again; "end it and make a new one" is typing it again.
- From earlier chapters and still open: an owner's forgotten password; where pictures live; the Bangla; a real phone; a real shop's list; the slow first check of the import's rehearsal.

## The prompt that builds this chapter

For a Claude session with a terminal on the Mac, the repository at tag `ch25`, Docker running and Google Chrome installed:

```text
Read HANDOFF.md, CLAUDE.md, docs/chapters/chapter-03 (the batch routes), chapter-04 (promotions:
the four kinds, pending/running/finished from the dates, only a pending one is edited),
chapter-23 to chapter-25 (the back office, src/ui/rows.tsx); the Product Requirements WS-022,
WS-075, WS-077. Read promotion.service.ts, promotion.dto.ts, product.service.ts (batchPrice),
packages/pricing/src/engine.ts (bestLinePromotion) and money.ts (mulDiv).

Build chapter 26: promotions and batch price change in the back office. One commit "ch26:
promotions and many prices at once in the back office", tagged, in the owner's name, not pushed.

Backend, with tests in test/prices.e2e-spec.ts. GET /promotions/:id: each item with name,
nameBn, variantName and normalPrice (left joins; a product or category deleted since is still
named). GET /promotions: each with `covers`, counted in one grouped query. POST
/products/batch/price: up to 5,000 items; an item may carry `was`, the price the sender saw:
if any differs, VERSION_CONFLICT and nothing changes; the same variant twice is VALIDATION; the
prices written a thousand to a statement (measure it against one update per price and write
the figures in the comment); a body limit of 2 MB for this route, registered as the import's.

apps/web. src/lib/prices.ts: newPrice(price, {up, how, by, roundTo}) with mulDiv, null when
the result is no price; fromDhaka/toDhaka between a date-and-time field and an instant with
+06:00. Unit tests. Menu "Promotions" for everyone. /promotions (tabs by state in the address;
kind, what it gives with `covers`, the two moments, the state; End on a running one and Delete
on a pending one, each asking once more; nothing on a finished one), /promotions/new and
/promotions/[id] (one editor: name, kind picked once, percent 1 to 99, the two moments in the
shop's time, order among promotions; variants with a special price each, products, or ticked
categories, found by name, short code or barcode; open only while pending and for someone who
may; "now" passed from the server page). /products/prices (which products, raised or lowered,
by a percentage or an amount, rounded to a coin; "Show the new prices" lists every changing
price and changes nothing; a tick leaves a line out; what would be left with no price is named
and not sent; more than 5,000 refused with what to do; the button asks once more and sends
variant, price and was; on VERSION_CONFLICT the list is thrown away and the person told).
Words in English and Bangla; every control with a data-testid.

Checks in e2e/7-prices.spec.ts: each kind of promotion made through the page with its
refusals; changed; changed elsewhere meanwhile; running and finished read-only and refused by
the backend too; ended from the page and from the list; the list by state; who may; prices
raised and lowered with exact figures, rounding, a line left out, a price moved meanwhile;
Bangla at 390 pixels. After copying a file to the Mac, grep for the change before running.

Finish as chapter 25 did; the chapter document with this prompt and the hand tests at its end.
```

## Hand tests waiting for the owner (all chapters so far)

Carried forward from chapter 25 and added to. None blocks the next chapter. For rows 14 to 26: `docker compose up -d`, `cd apps/backend && pnpm db:migrate && pnpm dev`, and in a second terminal `cd apps/web && pnpm dev`; then http://localhost:3001, `owner@positive.test` / `owner-password`.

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
| 25 | ch26 | In the back office make a promotion "10% off" one product, starting now. After a terminal's next sync scan that product; then "End it now" in the back office, and after the next sync scan it again | The till takes 10% off and the receipt shows it; after the end it sells at the full price |
| 26 | ch26 | Products, "Change many prices": raise one category by 5%, rounded to the nearest 1 taka; note two of the new prices shown; change them. After a terminal's next sync scan those two products | The till charges exactly the two prices the page showed |

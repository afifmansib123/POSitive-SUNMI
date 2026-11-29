# HANDOFF

Read this first, whoever you are: the owner coming back after a week, or a Claude session on any account that has never seen this project. This file is updated in every commit, so it always describes the commit you are looking at.

## What this is

POSitive Retail: a retail point of sale for Bangladesh on Sunmi devices. Pilot: one shop, then a second, trading every day. The owner is Afif (tech lead, Alienstacks / SUNMI TH). The scope is fixed by one document: `docs/requirements/POSitive Retail Product Requirements Bangladesh pilot.pdf`. Its last section lists the decisions still open.

This is the production repository. The chapter documents in `docs/chapters/` are written as tutorials, so the owner can rebuild each chapter by hand in a study repository of his own.

## Where it stands

- **Last finished:** Chapter 4 (pricing engine and VAT), tag `ch04`.
- **Tests:** 73 end-to-end tests and 7 unit tests in the backend, 61 tests in `packages/pricing`, all passing on the build machine (Linux, Node 22, Postgres 16). Chapters 1 to 3 also ran on the owner's Mac (Apple silicon, Node 26, Docker through Colima); chapter 4 is to be run there before it is pushed.
- **Built so far:** the backend core, the catalogue with terminal sync, and the shared pricing engine with VAT items, promotions and the price check. No selling yet, no Android app and no web app.

## Run it

Needs Node 22+, pnpm 12.23.0, and Docker running (on the owner's Mac: `colima start`).

```bash
pnpm install
docker compose up -d                # Postgres on 5434, Mosquitto (MQTT) on 1883
cd apps/backend
cp .env.example .env                # once; fine as it is for development
pnpm db:migrate
pnpm seed                           # shop DH01, owner@positive.test / owner-password, PINs 1111 2222 3333
pnpm test                           # unit tests
pnpm --filter @positive/pricing test   # the pricing engine's own tests
pnpm test:e2e                       # end-to-end tests; they use their own database, positive_test
pnpm dev                            # http://localhost:3000/v1/health
```

Useful: `pnpm push:listen` prints what devices would receive. `pnpm seed:catalogue` loads 20,000 products; `pnpm sync:timing` times a terminal's first sync.

A clean database: `docker compose down -v && docker compose up -d`, then migrate and seed again.

## How the work proceeds

1. Read this file, then `CLAUDE.md` (the rules), then the newest file in `docs/chapters/`.
2. Build the next chapter (below). It is finished when every outcome a person can reach has an e2e test, the whole suite passes three times in a row, type-check, lint and unit tests are clean, and `docs/chapters/chapter-NN-<name>.md` is written as a tutorial (see `CLAUDE.md`, "Chapter documents").
3. Update this file: "Where it stands", "Next", the plan table, the log.
4. Every chapter is exactly one commit, `chNN: <title>`, tagged `chNN`. A fix found later goes in its own commit, `chNN fix: <what>`, with a line in the log.
5. Commits carry the owner's name only (`afifmansib123`). No Claude author, and no co-author or session lines in the message.
6. Do not push. The owner runs the tests on his Mac and pushes `main` and the tags.

## Plan

Backend first, then the Android app, then the web. The order may change; scope may not, without the owner.

| # | Chapter | Status |
| --- | --- | --- |
| 1 | Workspace and local environment | done |
| 2 | Backend core | done |
| 3 | Catalogue and terminal sync | done |
| 4 | Pricing engine and VAT | done |
| 5 | Sales: submit, check, settle, invoice numbers; shifts and cash | next |
| 6 | Payments: cash, record-only, printed QR, card fallback, fees, reconciliation | planned |
| 7 | Refunds, void, exchange, credit notes | planned |
| 8 | Stock: documents, batches, moving average, deduction at settlement, stocktake | planned |
| 9 | Reports and the VAT report | planned |
| 10 | Android app foundation: local database, sync, Sunmi hardware module; prototype gates G1 to G3 | planned |
| 11 | POS selling screen, cash sale end to end, printing | planned |
| 12 | Offline queue and slow connection | planned |
| 13 | Back office web: foundation, products, opening data import | planned |
| 14 | Back office: stock, staff, settings, reports | planned |
| 15 | Release pipeline: hosting, CI, Sunmi partner portal, monitoring | planned |
| 16 | Purchasing: suppliers, purchase orders, receiving, supplier returns, reorder suggestions | planned |
| 17 | Handheld shop floor: receive, count, price check, labels | planned |
| 18 | Customers and store credit; integrated card if the acquirer SDK exists | planned |
| 19 | Second shop: owner view, shared catalogue, combined reports | planned |
| 20 | Between shops: transfers, cross-shop returns and store credit | planned |
| 21 | Hardening: every acceptance scenario on real devices | planned |

## Next: chapter 5, sales, shifts and cash

Read the Product Requirements first: section 6.3 (who prices and numbers a sale), the selling requirements (ids starting `POS-`), the offline rules (ids starting `OFF-`), the invoice number format, and shifts and cash. Chapter 5 is backend only, like chapters 2 to 4.

Scope:

- **Shifts.** An employee opens a shift on a terminal with an opening cash float and closes it with a counted amount; the backend computes expected cash and the difference. One open shift per terminal. Cash in and cash out during a shift, with a reason. Permission `SHIFT_CLOSE` exists since chapter 2.
- **Submitting a sale.** `POST /v1/sales` with `@Idempotent()`: the cart, the result the terminal computed (`PricingResult` from `packages/pricing`), the invoice number the terminal issued, the shift, the acting employee, payments (cash only in this chapter; chapter 6 adds the rest), and whether it was made offline.
- **The check.** The backend calls `PricingService.price(shopId, cart)` and `comparePricing`. Online sale that does not match: rejected, nothing stored, the differences returned (same shape as `POST /v1/pricing/check`). Offline sale that does not match: stored as sold with the terminal's numbers and flagged for review, never dropped.
- **Discount limits.** `checkDiscountLimits` with the acting employee's grants. Over the limit needs a manager's one-time PIN authorisation for `DISCOUNT_OVER_LIMIT` (the mechanism of chapter 2); a changed price needs `PRICE_CHANGE`.
- **Invoice numbers.** The terminal issues them: shop code, terminal code, fiscal year, serial. The backend stores them under a unique index, and reports gaps and repeats per terminal and fiscal year; it never assigns or changes one.
- **What a sale stores.** The sale, its lines exactly as priced (every field of `PricedLine`, plus product and variant names as sold), its VAT summary, its payments, and `engine` (the engine version). Chapter 7 refunds from these values, so nothing may be left to recompute.
- **Settling.** Cash: tendered, change. A sale is complete only when payments cover the total.
- **No shop-wide lock.** Sales of one shop must not queue behind one another. Do not use `CatalogueWriter` or lock the shop row; uniqueness comes from indexes and the idempotency key.
- Reading: a sale by id and by invoice number, the sales of a shift, the list of flagged sales.

Not in chapter 5: non-cash payments (6), refunds and voids (7), stock deduction (8; leave one clearly named place where chapter 8 will hook in), receipts and printing (11).

## Decisions already made

| Decision | Why |
| --- | --- |
| One TypeScript monorepo (pnpm, Turborepo) | The requirements need the same pricing engine on the terminal and the backend |
| NestJS 12, Postgres 16, Drizzle | See `docs/chapters/`, "Alternatives rejected" in each chapter |
| Android app in React Native with SQLite and a native Sunmi module | So the shared packages run on the terminal. To be proven by prototype gate G3 before the app is built |
| MQTT for push | Topics, delivery levels and reconnect built in |
| Catalogue sync by a per-shop revision counter | See `docs/chapters/chapter-03-catalogue.md` |
| Pricing in one shared package, proven equal on both sides by golden cases | See `docs/chapters/chapter-04-pricing.md` |
| One best automatic promotion per line; totals are sums of lines | Explainable receipts and exact partial refunds |

## Only the owner can do these

- Anything on real Sunmi devices (prototype gates G1 to G3, printing, scale, scanner).
- Naming the Bangla QR provider and the card acquirer; getting their sandboxes.
- The VAT consultant's answers: the shop's VAT regime, per-terminal invoice sequences, buyer details added later, supplementary duty.
- Confirming that customers and store credit are shared between the two shops.
- Hosting accounts, the Sunmi partner portal, pushing to GitHub.

## Log

| Date | Commit | Note |
| --- | --- | --- |
| 2026-11-29 | ch01 | Workspace, local services, backend skeleton. |
| 2026-11-29 | ch02 | Backend core built and tested. Found and fixed during the build: the owner bypass applied on the POS too, so a cashier on an owner-signed terminal could do everything. |
| 2026-11-29 | ch03 | Catalogue and sync built and tested. Found and fixed during the build: an edit reset fields that have a default. First run on the owner's Mac found two set-up faults, both fixed in the chapters they belong to: the backend scripts now build `packages/error-codes` first (ch02), and the database listens on 5434 because another Postgres on the Mac answered on 5432 (ch01). |
| 2026-11-29 | ch04 | Pricing engine, VAT items, promotions, price check built and tested. Found and fixed during the build: promotion times were compared as text instead of as moments. The migration adds the three built-in VAT items and the two new permissions to shops that already exist. Not yet run on the owner's Mac. |

# HANDOFF

Read this first, whoever you are: the owner coming back after a week, or a Claude session on any account that has never seen this project. This file is updated in every commit, so it always describes the commit you are looking at.

## What this is

POSitive Retail: a retail point of sale for Bangladesh on Sunmi devices. Pilot: one shop, then a second, trading every day. The owner is Afif (tech lead, Alienstacks / SUNMI TH). The scope is fixed by one document: `docs/requirements/POSitive Retail Product Requirements Bangladesh pilot.pdf`. Its last section lists the decisions still open.

This is the production repository. The chapter documents in `docs/chapters/` are written as tutorials, so the owner can rebuild each chapter by hand in a study repository of his own.

## Where it stands

- **Last finished:** Chapter 10 (the POS app, and the shared engine on a Sunmi device), tag `ch10`.
- **Tests:** backend as in chapter 9: 173 end-to-end tests, 18 unit tests, 79 tests in `packages/pricing`. The app has no tests of its own yet; its proof is the golden file passing on the device (12 of 12 on a Sunmi V2s).
- **Built so far:** the whole backend of the pilot's first shop, and `apps/pos`: a React Native Android app that so far only replays the pricing engine's golden cases on the device. No selling screen, no local database, no web app yet.
- **From chapter 10 on, the owner's Mac is where the work happens** (it has the Android SDK and the device on USB). The build machine in the cloud holds no newer copy.
- **On the owner's Mac** a Claude session with a terminal there can pull, install, migrate and test by itself; the owner only pushes.

## Run it

Needs Node 22+, pnpm 12.23.0, and Docker running (on the owner's Mac: `colima start`).

```bash
pnpm install
docker compose up -d                # Postgres on 5434, Mosquitto (MQTT) on 1883
cd apps/backend
cp .env.example .env                # once; fine as it is for development. An .env made before chapter 6 needs the line PAYMENT_PROVIDER=test
pnpm db:migrate
pnpm seed                           # shop DH01, owner@positive.test / owner-password, PINs 1111 2222 3333
pnpm test                           # unit tests
pnpm --filter @positive/pricing test   # the pricing engine's own tests
pnpm test:e2e                       # end-to-end tests; they use their own database, positive_test
pnpm dev                            # http://localhost:3000/v1/health
```

Useful: `pnpm sell:demo` acts as a terminal and sells against the running backend. `pnpm report:timing` builds a year of sales in a shop BIG1 and times every report. `pnpm push:listen` prints what devices would receive. `pnpm seed:catalogue` loads 20,000 products; `pnpm sync:timing` times a terminal's first sync.

The app (`apps/pos`) needs Java 17, the Android SDK and a device on USB; every command is in `docs/chapters/chapter-10-pos-app.md`. In short: `cd apps/pos/android && ./gradlew assembleDebug -PreactNativeArchitectures=arm64-v8a`, `adb install -r app/build/outputs/apk/debug/app-debug.apk`, `pnpm start` in `apps/pos`, `adb reverse tcp:8081 tcp:8081`.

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
| 5 | Sales: submit, check, settle, invoice numbers; shifts and cash | done |
| 6 | Payments: cash, record-only, printed QR, card fallback, fees, reconciliation | done |
| 7 | Refunds, void, exchange, credit notes | done |
| 8 | Stock: documents, batches, moving average, deduction at settlement, stocktake | done |
| 9 | Reports and the VAT report | done |
| 10 | POS app: the app in the workspace; the shared engine proven on a Sunmi device | done |
| 11 | POS app: local database and sync down; gate G1 (scan speed) | next |
| 12 | POS app: documents made on the terminal, number counters, upload queue; gate G3 (offline storage and sync) | planned |
| 13 | POS app: Sunmi hardware (printer, scanner, drawer, display, scale); gate G2 (Bangla printing) | planned |
| 14 | POS selling screen, cash sale end to end, printing | planned |
| 15 | Offline queue and slow connection | planned |
| 16 | Back office web: foundation, products, opening data import | planned |
| 17 | Back office: stock, staff, settings, reports | planned |
| 18 | Release pipeline: hosting, CI, Sunmi partner portal, monitoring | planned |
| 19 | Purchasing: suppliers, purchase orders, receiving, supplier returns, reorder suggestions | planned |
| 20 | Handheld shop floor: receive, count, price check, labels | planned |
| 21 | Customers and store credit; integrated card if the acquirer SDK exists | planned |
| 22 | Second shop: owner view, shared catalogue, combined reports | planned |
| 23 | Between shops: transfers, cross-shop returns and store credit | planned |
| 24 | Hardening: every acceptance scenario on real devices | planned |

On 2026-11-30 the app's foundation was split from one chapter into four (10 to 13), and every later chapter moved up by three. Chapter documents 1 to 9 name later chapters by their old numbers: add three to any number above 10 you read there.

## Next: chapter 11, the app's local database and sync down

Read the Product Requirements: section 12.1 gate G1, POS-022 to POS-027 (whole catalogue on sale, scan to cart always on the local catalogue, several barcodes, search by name in Bangla or English, code or short code), OFF-03, POS-004. Read `docs/chapters/chapter-03-catalogue.md` step 3.11 and `chapter-08-stock.md` step 8.5: the two feeds the app consumes.

Scope:

- **A local database in the app** (SQLite). Choose the library and pin it; it must be fast for one lookup by barcode among 30,000 and for name search among 20,000, on a V2s with 2.8 GB of memory. Tables mirror what the feed delivers: VAT items, units, categories, products, variants, barcodes, promotions and their items, payment methods; plus settings and stock levels.
- **Signing a terminal in**: for now a development screen that takes the backend address, an account and the terminal's serial (`adb shell getprop ro.serialno`, or Sunmi's own), and keeps the token.
- **Sync down**: the first full load of `GET /v1/catalogue/changes` in pages, written in transactions; then changes only, by the cursor kept in the database; rows marked deleted are removed locally; settings; stock levels by `GET /v1/stock/levels?since=`. A row arriving twice must do no harm.
- **Lookup**: barcode to variant (with pack quantity and pack price), short code, and search by name in both languages, all from the local database, never the backend (POS-023).
- **Pricing from local rows**: `buildPriceData` and `priceCart` from `@positive/pricing` fed from SQLite. `scripts/sell-demo.ts` and the `Terminal` class in the backend's tests do exactly this with an in-memory map; the app does it with SQL.
- **Gate G1, a first reading**: load 20,000 products with 30,000 barcodes (`pnpm seed:catalogue` in the backend makes them), no connection, 200 lookups in a row; the line must be found well inside 0.5 seconds. Measured on the V2s now; the requirements want it on a D3 PRO and a V3 before it counts.
- The development machine reaches the backend from the device with `adb reverse tcp:3000 tcp:3000`.

The owner has a Sunmi V2s on USB. Still needed, and for what, is listed under "Only the owner can do these".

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
| The terminal makes a sale and the backend checks it: refuse while online and unpaid, store and flag when made offline | Requirements section 10. See `docs/chapters/chapter-05-sales.md` |
| The POS app is bare React Native in the workspace; the shared packages are proven on the device by replaying the golden file | See `docs/chapters/chapter-10-pos-app.md` |
| Reports are computed from the stored documents when asked; no summary tables | A year at pilot size takes a third of a second (`pnpm report:timing`). See `docs/chapters/chapter-09-reports.md` |
| Stock is a ledger plus a level, changed only through `StockService.move` inside the causing document's transaction; no shop lock, rows taken in sorted order | See `docs/chapters/chapter-08-stock.md` |
| A payment provider is one class behind the `PaymentProvider` interface; a test provider stands in until the owner names the real ones | Requirements section 8. See `docs/chapters/chapter-06-payments.md` |
| Credit note numbers are the terminal's sequence marked CN (`DH01-T1-2627-CN000012`); a void is an issued number reported as not used | Agreed with the owner. See `docs/chapters/chapter-07-refunds.md` |
| Cash rounding is recorded on the cash payment and never changes the sale | The invoice and its VAT stay exact; a mixed payment rounds only its cash part |
| Sales, shifts and cash movements carry ids made on the terminal and arrive by `PUT` | The id is the duplicate-protection key, and offline records need an id before the backend exists for them |

## Only the owner can do these

- Hardware. On the desk now: a Sunmi V2s (handheld, 58 mm printer, Android 11), good for chapters 11 to 13 as a first reading. Still needed: a **Sunmi V3** (the launch handheld: G1, G2 and G3 must be repeated on it to count); a **Sunmi D3 PRO** with its customer display (the launch counter terminal: all three gates, 80 mm printing, the second screen); a **cash drawer** on the D3 PRO's drawer port; a **barcode scanner gun** (USB or Bluetooth) for the counter; **one generic ESC/POS printer** (gate G2 names one); the shop's **scale** and one of its **label-scale barcodes** (POS-025, POS-030), which can wait until chapter 14.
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
| 2026-11-29 | ch04 | Pricing engine, VAT items, promotions, price check built and tested. Found and fixed during the build: promotion times were compared as text instead of as moments. The migration adds the three built-in VAT items and the two new permissions to shops that already exist. Run on the owner's Mac and pushed. |
| 2026-11-29 | ch05 | Sales, shifts and cash built and tested. `packages/pricing` gained `verifyResult` (does a sale add up), with no rule change. Found and fixed during the build: an offline cart the pricing engine refuses would have been answered with an error instead of stored. |
| 2026-11-29 | ch06 | Payments built and tested. The request shape of a payment changed from `method: 'cash'` to `methodId`, so chapter 5's tests and demo were changed where they build a payment. The migration gives existing shops their cash method and points the payments stored so far at it. A local `.env` made earlier needs `PAYMENT_PROVIDER=test`. |
| 2026-11-30 | ch07 | Refunds, voids and exchanges built and tested. The provider adapter's `refund` gained a repeat-safe key. Found and fixed: a sale or refund sent twice at the same moment could be refused because its other copy had just been stored (present since chapter 6, failing about one test run in ten). Not built, on purpose: buyer details added later (TAX-11) and the back-office sequence (TAX-13); the actual fee of a refund in reconciliation. |
| 2026-11-30 | ch07 fix | A test, not the product: the test of two racing refunds repaired the credit note sequence only on paper when the second request won (its check read a counter that `submit()` had already moved), so about one run in twenty of the suite failed in the sequence check. Found while building chapter 8. |
| 2026-11-30 | ch08 | Stock built and tested. Found and fixed during the build: a query through the connection pool inside the sale's transaction made 24 simultaneous sales wait for each other for ever. The earlier test files give their shops stock before selling. |
| 2026-11-30 | ch06 fix | A test, not the product: the payments tests made their offline sales "ten minutes ago" and then counted today's payments, so they failed when run in the first ten minutes after midnight in Dhaka. Found because chapter 9's test runs happened to cross that midnight. |
| 2026-11-30 | ch09 | Reports and the VAT report built and tested; computed on demand after measuring a year at pilot size. The backend for one shop is complete. |
| 2026-11-30 | ch10 | The POS app created (bare React Native 0.88.1) and the pricing engine's golden cases replayed on a Sunmi V2s: 12 of 12, in 77 ms, on Hermes. The app's foundation was split into four chapters; later chapters moved up by three. |

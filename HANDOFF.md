# HANDOFF

Read this first, whoever you are: the owner coming back after a week, or a Claude session on any account that has never seen this project. This file is updated in every commit, so it always describes the commit you are looking at.

## What this is

POSitive Retail: a retail point of sale for Bangladesh on Sunmi devices. Pilot: one shop, then a second, trading every day. The owner is Afif (tech lead, Alienstacks / SUNMI TH). The scope is fixed by one document: `docs/requirements/POSitive Retail Product Requirements Bangladesh pilot.pdf`. Its last section lists the decisions still open.

This is the production repository. The chapter documents in `docs/chapters/` are written as tutorials, so the owner can rebuild each chapter by hand in a study repository of his own.

## Where it stands

- **Last finished:** Chapter 12 (what the terminal makes, and getting it to the backend), tag `ch12`.
- **Tests:** backend as in chapter 9: 173 end-to-end tests, 18 unit tests, 79 tests in `packages/pricing`. The app's proofs are lines the device printed, pasted into its chapter documents: golden cases 12 of 12; first sync of 83,359 rows in 20 s; 200 offline scans at a median of 12 to 15 ms; gate G3, first reading: 1,500 sales made with no backend through 20 kills, uploaded in 249 s through two cuts, every one at the backend once, no number missing or repeated, none flagged (Sunmi V2s).
- **Built so far:** the whole backend of the pilot's first shop, and `apps/pos`: a React Native app with a local SQLite copy of the catalogue, sync down by cursor, lookup by barcode and name, pricing from local data, shifts and cash sales made and numbered on the terminal, and an upload queue. It only has a development screen. No printing, no staff on the terminal, no web app.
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
| 11 | POS app: local database and sync down; gate G1 (scan speed), first reading on a V2s | done |
| 12 | POS app: documents made on the terminal, number counters, upload queue; gate G3 (offline storage and sync), first reading on a V2s | done |
| 13 | POS app: Sunmi hardware (printer, scanner, drawer, display, scale); gate G2 (Bangla printing) | next |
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

## Next: chapter 13, the Sunmi hardware

Read the Product Requirements: section 12.1 gate G2, and the requirements on printing, the scanner, the drawer, the customer display and the scale (search for POS-025, POS-030 and "ESC/POS"). Read `docs/chapters/chapter-12-terminal-documents.md`, step 12.3: `markPrinted` is where the printer joins.

Scope:

- **A native module** (Kotlin, in `apps/pos/android`) with one TypeScript face, so nothing else in the app knows which device it runs on: `print(receipt)`, `openDrawer()`, `onScan(listener)`, `showOnCustomerDisplay(...)`, `readScale()`. Behind it: Sunmi's printer service for the built-in printer, and plain ESC/POS for a generic printer.
- **The receipt as data** (lines of text, columns, a QR code, a cut), made by a function in a shared package from a stored sale, and turned into printer commands by the module. The same data must print on 58 mm and 80 mm.
- **Bangla on paper** (gate G2): conjuncts and vowel signs must come out right. Find out by printing whether the printer's own text mode can do it; if not, the receipt is drawn as an image on the device and printed as a bitmap. Measure the time per receipt.
- **The scanner**: the built-in one on a handheld (Sunmi sends scans as a broadcast), and a USB or Bluetooth gun on the counter (it types like a keyboard). Both end in the lookup of chapter 11.
- **Stored, then printed, then marked** (chapter 12): print sales and kill between the steps; a restart must offer the reprint.
- **Gate G2, a first reading on the V2s** (58 mm): a receipt with Bangla product names, the VAT lines and the invoice number, read by a person who reads Bangla (the owner).
- What the V2s cannot show waits for the hardware: 80 mm, the drawer, the customer display, the gun, the generic printer, the scale. Write the module's face for all of them now; mark what has not met its device.

## Open questions for the owner

- **Staff and PINs on the terminal (OFF-03).** A cashier's PIN must be checked with no connection. The backend stores a PIN as an HMAC with a secret pepper that must never reach a terminal. Proposal, to be confirmed: the backend sends each terminal, for each employee of its shop, a slow salted hash of the PIN (a salt per terminal) next to name, role and permissions. A stolen terminal then gives up four-digit PINs to anyone patient, which no scheme can prevent for a four-digit secret checked offline; what limits the harm is that a PIN is only worth something at a bound terminal inside the shop, and that a manager can change PINs and unbind a terminal. The alternative, PINs checked only online, breaks OFF-03. To be built in chapter 14, with the sign-in screen.
- **Gate G3 on real power cuts.** Five times during a run of sales: hold the power button until the device is off (or pull the battery where it comes out). Needs the owner's hand and a build that starts without the computer.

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
| The terminal's catalogue is a SQLite copy written only by sync; cursor and rows are saved in one transaction | See `docs/chapters/chapter-11-local-catalogue.md` |
| The POS app is bare React Native in the workspace; the shared packages are proven on the device by replaying the golden file | See `docs/chapters/chapter-10-pos-app.md` |
| Reports are computed from the stored documents when asked; no summary tables | A year at pilot size takes a third of a second (`pnpm report:timing`). See `docs/chapters/chapter-09-reports.md` |
| Stock is a ledger plus a level, changed only through `StockService.move` inside the causing document's transaction; no shop lock, rows taken in sorted order | See `docs/chapters/chapter-08-stock.md` |
| A payment provider is one class behind the `PaymentProvider` interface; a test provider stands in until the owner names the real ones | Requirements section 8. See `docs/chapters/chapter-06-payments.md` |
| Credit note numbers are the terminal's sequence marked CN (`DH01-T1-2627-CN000012`); a void is an issued number reported as not used | Agreed with the owner. See `docs/chapters/chapter-07-refunds.md` |
| Cash rounding is recorded on the cash payment and never changes the sale | The invoice and its VAT stay exact; a mixed payment rounds only its cash part |
| What the terminal makes is one row per document, holding the request itself; a number's counter is raised in the transaction that stores its document; the queue sends in the order of making and stops on an answer that means wait | See `docs/chapters/chapter-12-terminal-documents.md` |
| Sales, shifts and cash movements carry ids made on the terminal and arrive by `PUT` | The id is the duplicate-protection key, and offline records need an id before the backend exists for them |

## Only the owner can do these

- **Play Protect on the development device.** Every new build makes the device ask "Send app for a security check?", and `adb install` waits for the answer. So far it was answered "Don't send" each time by a tap sent over `adb`. The owner may switch the question off for installs over USB (`adb shell settings put global verifier_verify_adb_installs 0`); it is his device and his decision.
- Hardware. On the desk now: a Sunmi V2s (handheld, 58 mm printer, Android 11), good for chapters 11 to 13 as a first reading (in chapter 13: its own printer and scanner only). Still needed: a **Sunmi V3** (the launch handheld: G1, G2 and G3 must be repeated on it to count); a **Sunmi D3 PRO** with its customer display (the launch counter terminal: all three gates, 80 mm printing, the second screen); a **cash drawer** on the D3 PRO's drawer port; a **barcode scanner gun** (USB or Bluetooth) for the counter; **one generic ESC/POS printer** (gate G2 names one); the shop's **scale** and one of its **label-scale barcodes** (POS-025, POS-030), which can wait until chapter 14.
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
| 2026-11-30 | ch11 | The app's local catalogue and sync down. On a Sunmi V2s: 83,359 rows in 20 s; a killed first load resumes; 200 offline scans at a median of 12 to 15 ms against a limit of 500 (gate G1, first reading; to be repeated on a V3 and a D3 PRO). |
| 2026-11-30 | ch08 fix | The product, not a test: `GET /v1/stock/levels` paged by time alone, so when more levels than one page had changed in the same instant, every page began with the same rows and a terminal fetching them never finished. A full page is now continued by a cursor (timestamp to the microsecond, and variant id). Found by the app's first sync against 26,668 levels written in one statement. |
| 2026-11-30 | ch12 | Shifts and cash sales made on the terminal, its invoice counter, the upload queue; the number helpers moved to `packages/documents`. Gate G3, first reading on a Sunmi V2s: passed, with the limits written in the chapter (process kills, not power cuts; a stopped backend, not a weak network). Found and fixed by the first run: a refused shift made every sale wait for ever, and a cleared terminal numbered from 1 again (TAX-14). Staff on the terminal moved to chapter 14, with a question for the owner. The development database still holds the first run's 15 sales flagged `invoice_repeat`. |

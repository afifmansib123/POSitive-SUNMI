# HANDOFF

Read this first, whoever you are: the owner coming back after a week, or a Claude session on any account that has never seen this project. This file is updated in every commit, so it always describes the commit you are looking at.

## What this is

POSitive Retail: a retail point of sale for Bangladesh on Sunmi devices. Pilot: one shop, then a second, trading every day. The owner is Afif (tech lead, Alienstacks / SUNMI TH). The scope is fixed by one document: `docs/requirements/POSitive Retail Product Requirements Bangladesh pilot.pdf`. Its last section lists the decisions still open.

This is the production repository. The chapter documents in `docs/chapters/` are written as tutorials, so the owner can rebuild each chapter by hand in a study repository of his own.

## Where it stands

- **Last finished:** Chapter 6 (payments), tag `ch06`.
- **Tests:** 123 end-to-end tests and 13 unit tests in the backend, 73 tests in `packages/pricing`, all passing on the build machine (Linux, Node 22, Postgres 16) and on the owner's Mac (Apple silicon, Node 26, Docker through Colima).
- **Built so far:** the backend core, the catalogue with terminal sync, the shared pricing engine with VAT items and promotions, sales handed over by terminals (online or made offline) inside shifts, and payments: a shop's own methods, mixed payments, cash rounding, fees as gross / fee / net, a payment adapter with a test provider behind it, and daily reconciliation. No refunds, no stock yet. No Android app and no web app.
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

Useful: `pnpm sell:demo` acts as a terminal and sells against the running backend. `pnpm push:listen` prints what devices would receive. `pnpm seed:catalogue` loads 20,000 products; `pnpm sync:timing` times a terminal's first sync.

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
| 7 | Refunds, void, exchange, credit notes | next |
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

## Next: chapter 7, refunds, voids, exchanges and credit notes

Read the Product Requirements: POS-120 to POS-134, the two paragraphs under the table of section 6.4 ("Refund rule" and "Refund or void of a sale not yet synced"), TAX-06, TAX-09, TAX-11, TAX-12, TAX-13, PAY-07 and PAY-12. Backend only.

Scope:

- **The refund rule.** A refund is calculated from the values stored on the sale's lines (chapter 5 stores every field of `PricedLine`), never re-priced. For a returned quantity it gives back that share of the line's amounts; the last unit takes the rounding remainder, so refunds of all units add up to exactly what was paid. Put that arithmetic in `packages/pricing` (a new file, like `payment.ts`), with tests that refund lines unit by unit and in every split, and prove the sums.
- **A refund is a document of its own**, made on the terminal like a sale: its own id, `PUT /v1/refunds/<id>`, online or made offline, checked through the same `wrong()` idea. It names the sale, the lines and quantities, the reason, who did it (`REFUND` permission, or a manager's approval as in chapter 5).
- **Credit note numbers** (TAX-06): a second sequence per terminal and fiscal year under the same rule as invoice numbers, with its own gap and repeat report. Decide the printed form with the owner if the requirements do not fix it (for example `DH01-T1-2627-CN000012`); say what was chosen and why in the chapter.
- **Limits.** The backend rejects a refund that exceeds the remaining refundable quantity of a line or the remaining amount of the sale. Two refunds of the same line arriving together must not both pass: this needs a guard that is not a shop-wide lock (lock the sale's row, or a constraint).
- **Refund payments** (POS-122 to POS-125, PAY-07): a refund method per original payment: cash from the drawer (counts in the shift), a record-only method, or through the provider (`PaymentProvider.refund`, already in the interface) with a status and retry when the provider does not answer. The fee on a refunded payment follows the method's `feeReturnedOnRefund` (PAY-12): expected fee movement stored, replaced in reconciliation.
- **Void** (POS-127): the requirements say "void an unpaid sale, with a required reason", and TAX-05 says a voided number stays in the VAT report marked void. Since chapter 5 stores only finished sales, work out with the requirements what a void is here (most likely: an invoice number the terminal issued and then abandoned, reported so the sequence has no unexplained gap) and state it in the chapter.
- **Exchange** (POS-130, TAX-12): returned and new items in one transaction: a credit note for the returned lines, a new invoice for the new lines, only the difference paid or refunded; the two documents linked.
- **Buyer details added later** (TAX-11): credit note for the original, new invoice with the buyer block; from a terminal's sequence, or from the back-office sequence `DH01-BO-2627-000012` issued by the backend (TAX-13), which does not exist yet.
- **Unsynced sales:** a refund made offline may arrive before or with its sale; it uploads after the sale it belongs to (same ordering rule as shifts and sales in chapter 5).
- Sales keep their rule: never updated. Refunded quantities are computed from refund rows, or kept in a separate table.
- The shift summary gains cash refunds; the place marked `STOCK` gains its counterpart for stock coming back or being written off (chapter 8 fills both).

Not in chapter 7: store credit as a refund route (chapter 18), return at another branch (chapter 20), stock movements (chapter 8).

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
| A payment provider is one class behind the `PaymentProvider` interface; a test provider stands in until the owner names the real ones | Requirements section 8. See `docs/chapters/chapter-06-payments.md` |
| Cash rounding is recorded on the cash payment and never changes the sale | The invoice and its VAT stay exact; a mixed payment rounds only its cash part |
| Sales, shifts and cash movements carry ids made on the terminal and arrive by `PUT` | The id is the duplicate-protection key, and offline records need an id before the backend exists for them |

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
| 2026-11-29 | ch04 | Pricing engine, VAT items, promotions, price check built and tested. Found and fixed during the build: promotion times were compared as text instead of as moments. The migration adds the three built-in VAT items and the two new permissions to shops that already exist. Run on the owner's Mac and pushed. |
| 2026-11-29 | ch05 | Sales, shifts and cash built and tested. `packages/pricing` gained `verifyResult` (does a sale add up), with no rule change. Found and fixed during the build: an offline cart the pricing engine refuses would have been answered with an error instead of stored. |
| 2026-11-29 | ch06 | Payments built and tested. The request shape of a payment changed from `method: 'cash'` to `methodId`, so chapter 5's tests and demo were changed where they build a payment. The migration gives existing shops their cash method and points the payments stored so far at it. A local `.env` made earlier needs `PAYMENT_PROVIDER=test`. |

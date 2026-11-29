# HANDOFF

Read this first, whoever you are: the owner coming back after a week, or a Claude session on any account that has never seen this project. This file is updated in every commit, so it always describes the commit you are looking at.

## What this is

POSitive Retail: a retail point of sale for Bangladesh on Sunmi devices. Pilot: one shop, then a second, trading every day. The owner is Afif (tech lead, Alienstacks / SUNMI TH). The scope is fixed by one document: `docs/requirements/POSitive Retail Product Requirements Bangladesh pilot.pdf`. Its last section lists the decisions still open.

This is the production repository. The chapter documents in `docs/chapters/` are written as tutorials, so the owner can rebuild each chapter by hand in a study repository of his own.

## Where it stands

- **Last finished:** Chapter 5 (sales, shifts and cash), tag `ch05`.
- **Tests:** 103 end-to-end tests and 10 unit tests in the backend, 69 tests in `packages/pricing`, all passing on the build machine (Linux, Node 22, Postgres 16) and on the owner's Mac (Apple silicon, Node 26, Docker through Colima).
- **Built so far:** the backend core, the catalogue with terminal sync, the shared pricing engine with VAT items and promotions, and sales: a terminal hands over priced, numbered, cash-paid sales, online or made offline, inside shifts with a cash count. No other payment methods, no refunds, no stock yet. No Android app and no web app.
- **On the owner's Mac** a Claude session with a terminal there can pull, install, migrate and test by itself; the owner only pushes.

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
| 6 | Payments: cash, record-only, printed QR, card fallback, fees, reconciliation | next |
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

## Next: chapter 6, payments

Read the Product Requirements, section 8 (PAY-01 to PAY-12) and POS-090 to POS-103. Backend only. Chapter 5 accepts exactly one method, cash, as a `z.literal` in `sales/sale/dto/sale.dto.ts`; this chapter makes it a union and builds what stands behind each method.

Scope:

- **Payment methods per shop**: a table of methods with a type (cash, record-only, card fallback, later dynamic QR, integrated card, store credit), a name in both languages, enabled, sort order (POS-090), a fee rate in basis points with no default and zero allowed (PAY-10), and whether the provider returns its fee on a refund (PAY-12). Every shop starts with cash; routes and a permission for the back office; the methods travel to terminals (decide: the catalogue feed or the settings push, and say why in the chapter).
- **Record-only methods** (POS-094, PAY-04): bank transfer, a static wallet payment, the shop's printed Bangla QR. The cashier records the payment with its reference. Works offline.
- **Card fallback** (PAY-05a): a card payment with approval code and last four digits typed by the cashier. No card data beyond those.
- **Mixed payment** (POS-100, PAY-06): several payments on one sale; together they settle the total exactly.
- **Cash rounding** (POS-091, PAY-01): the rounding rule is a shop setting (the smallest unit of cash in use). It is a payment rule, not a pricing rule: the sale's total does not change; the cash payment records the rounding difference, and the shift's cash count uses what was really handed over. Put the arithmetic in `packages/pricing` (or a sibling shared package) so the terminal computes the same amount.
- **Gross, fee, net** (PAY-10): every non-cash payment stores gross, expected fee (from the method's rate at that moment) and net. The shift summary shows gross, fee and net per method (POS-170 to POS-176 say so explicitly).
- **The payment adapter** (section 8, first paragraph): the interface with its five operations (create, status, cancel, refund, fetch settlement records) and one implementation, a test provider that runs in the test environment (PAY-09). No real provider exists yet; dynamic QR and integrated card are built against the test provider only as far as the sale flow needs (PAY-02, PAY-03: a pending payment, its status check before retry or cancel).
- **Reconciliation** (PAY-08): upload of a provider statement (CSV), matching by reference against the day's payments per method, the list of differences, actual fee replacing expected fee.
- Online and offline behave as in chapter 5: through `wrong()`. Methods that need the provider cannot be offline at all (OFF-02).

Not in chapter 6: refunds through the provider (chapter 7), store credit (chapter 18, with customers), the real Bangla QR provider and card acquirer (the owner has to name them).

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

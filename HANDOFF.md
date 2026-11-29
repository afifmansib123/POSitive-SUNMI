# HANDOFF

Read this first, whoever you are: the owner coming back after a week, or a Claude session on any account that has never seen this project. This file is updated in every commit, so it always describes the commit you are looking at.

## What this is

POSitive Retail: a retail point of sale for Bangladesh on Sunmi devices. Pilot: one shop, then a second, trading every day. The owner is Afif (tech lead, Alienstacks / SUNMI TH). The scope is fixed by one document: `docs/requirements/POSitive Retail Product Requirements Bangladesh pilot.pdf`. Its last section lists the decisions still open.

This is the production repository. The chapter documents in `docs/chapters/` are written as tutorials, so the owner can rebuild each chapter by hand in a study repository of his own.

## Where it stands

- **Last finished:** Chapter 2 (backend core), tag `ch02`.
- **Tests:** 26 end-to-end tests and 3 unit tests, all passing.
- **Built so far:** the backend core. No selling yet, no Android app and no web app.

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
pnpm test:e2e                       # end-to-end tests; they use their own database, positive_test
pnpm dev                            # http://localhost:3000/v1/health
```

Useful: `pnpm push:listen` prints what devices would receive.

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
| 3 | Catalogue and terminal sync | next |
| 4 | Pricing engine and VAT | planned |
| 5 | Sales: submit, check, settle, invoice numbers; shifts and cash | planned |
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

## Next: chapter 3, catalogue and terminal sync

Products, variants, barcodes and packs, categories, units, search, batch price changes, and a changes-only feed for terminals. See the Product Requirements, sections 6.2 and 6.7.

## Decisions already made

| Decision | Why |
| --- | --- |
| One TypeScript monorepo (pnpm, Turborepo) | The requirements need the same pricing engine on the terminal and the backend |
| NestJS 12, Postgres 16, Drizzle | See `docs/chapters/`, "Alternatives rejected" in each chapter |
| Android app in React Native with SQLite and a native Sunmi module | So the shared packages run on the terminal. To be proven by prototype gate G3 before the app is built |
| MQTT for push | Topics, delivery levels and reconnect built in |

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

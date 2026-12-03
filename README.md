# POSitive Retail

Retail point of sale for Bangladesh, on Sunmi devices. One cloud backend, an Android POS app (counter and handheld), a web back office and an owner view.

**New here, or a new Claude session? Read `HANDOFF.md` first.** It says what is built, how to run it and what comes next.

| Where | What |
| --- | --- |
| `HANDOFF.md` | Current state, how to run, how the work proceeds, what is next |
| `CLAUDE.md` | Rules every change follows |
| `docs/requirements/` | Product Requirements (the one document that governs scope) and the Feature List |
| `docs/chapters/` | One document per chapter: what was built, every command, versions, alternatives rejected |
| `apps/backend` | The backend (NestJS, Postgres) |
| `apps/pos` | The Android POS app (React Native): a local copy of the catalogue, sync, lookup and pricing on the device; shifts and sales made and numbered on the terminal and uploaded by a queue; receipts on the built-in printer; the customer's screen; a scanner gun; the cash drawer, cash movements and shift close; a selling screen in English and Bangla; staff sign in with a PIN checked on the device; discounts within limits, a check with the backend before payment, and a queue that sends and fetches by itself; goods coming back: refunds and exchanges as credit notes made on the terminal; sales parked and brought back on either terminal, buyer details, items not in the catalogue, items sold by weight; a payment box for cash, transfers, the printed QR and a hand-keyed card, several on one sale |
| `apps/web` | The back office (Next.js): sign-in, shop switcher, English and Bangla; products with variants, barcodes and packs, their stock, categories and units; the import of the shop's own product list from Excel or CSV, with opening stock, and the wipe of a trial import; the stock list, each variant's ledger, and stock documents (in, out, loss, stocktake). Talks to the backend only through its own server |
| `packages/error-codes` | Error codes and their English and Bangla messages, shared by all apps |
| `packages/documents` | Invoice and credit note numbers (the terminal issues them, the backend checks them), and the receipt as data: one layout function for 80 mm and 58 mm, in Bangla and English; what a shop may change about its paper (templates, receipt stations) and its pictures |
| `packages/push` | The terminal's ear at the broker: a subscribe-only MQTT client over a WebSocket, with no dependencies, that runs inside the Android app |
| `infra/production` | Production on one server: one compose file (Postgres, the broker, backend, back office, HTTPS, a nightly backup). `apps/pos/scripts/release.sh` builds the signed app |
| `packages/pricing` | The pricing engine: prices, promotions, discounts and VAT of a cart, plus cash rounding and fee arithmetic. Runs on the terminal and on the backend |

## Run it

Needs Node 22+, pnpm 12.23.0 (`npm i -g pnpm@12.23.0`) and Docker running.

```bash
pnpm install
docker compose up -d  # Postgres on 5434, MQTT on 1883 (9001 for terminals), a second broker with accounts on 1885
cd apps/backend
cp .env.example .env
pnpm db:migrate
pnpm seed
pnpm test:e2e      # 473 tests
pnpm dev           # http://localhost:3000/v1/health
pnpm sell:demo     # in a second terminal: a terminal in one file sells against the running backend
cd ../web && pnpm dev   # the back office on http://localhost:3001 (owner@positive.test / owner-password)
```

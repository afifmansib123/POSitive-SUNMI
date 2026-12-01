# HANDOFF

Read this first, whoever you are: the owner coming back after a week, or a Claude session on any account that has never seen this project. This file is updated in every commit, so it always describes the commit you are looking at.

## What this is

POSitive Retail: a retail point of sale for Bangladesh on Sunmi devices. Pilot: one shop, then a second, trading every day. The owner is Afif (tech lead, Alienstacks / SUNMI TH). The scope is fixed by one document: `docs/requirements/POSitive Retail Product Requirements Bangladesh pilot.pdf`. Its last section lists the decisions still open.

This is the production repository. The chapter documents in `docs/chapters/` are written as tutorials, so the owner can rebuild each chapter by hand in a study repository of his own.

## Where it stands

- **Last finished:** Chapter 22 (payments that need no gateway: transfer, printed QR, card slip, mixed; a payment interrupted or given up), tag `ch22`.
- **Tests:** backend: 208 end-to-end tests, 18 unit tests, 79 tests in `packages/pricing`, 22 in `packages/documents`. The app's proofs are lines the device printed, pasted into its chapter documents: golden cases 12 of 12; first sync of 83,359 rows in 20 s; 200 offline scans at a median of 12 to 15 ms; gate G3, first reading: 1,500 sales made with no backend through 20 kills, uploaded in 249 s through two cuts, every one at the backend once, no number missing or repeated, none flagged (Sunmi V2s); gate G2, first reading: a 20-line receipt in Bangla and English drawn in under 0.1 s, printing at once, paper out in about 3 s on 80 mm, read as correct and legible from a photograph of the paper (Sunmi D3); gate G1 from a real scanner gun: 5 to 27 ms from the last key to the priced line (Sunmi D3, Newland NS021); a shift with cash in, cash out, no-sale openings and a cash sale, closed on the terminal: the terminal's expected cash and the backend's equal to the poisha, the drawer seen to open by the owner.
- **Built so far:** the whole backend of the pilot's first shop, and `apps/pos`: a React Native app with a local SQLite copy of the catalogue, sync down by cursor, lookup by barcode and name, pricing from local data, shifts and cash sales made and numbered on the terminal, an upload queue, receipts printed on the built-in printer, a cart on the customer's screen, a scanner gun whose scans become priced lines of a basket that can be paid in cash, a cash drawer with recorded cash movements and shift close, and a selling screen for the counter that puts all of it in a cashier's hands (float, scan, search, cash and change, receipt, drawer, blind count, shift report; English and Bangla). Staff sign in with a PIN that the terminal checks by itself (pick a name, four digits, half a second on a V2s), and a manager's PIN allows what someone may not do alone. Discounts and typed prices within each person's limits, a manager's PIN beyond them; a sale is shown to the backend before payment when it can be, so a changed price is caught at the till. The terminal sends and fetches by itself, says when it has no connection and how much is waiting, and retries a receipt that does not print. Cash only; no refunds at the till yet. No web app. Since chapter 20 goods come back at the till: a sale is found by its receipt, its number or from the recent ones, and a refund or an exchange is a credit note made, numbered and printed on the terminal. Since chapter 21 a sale can be parked and brought back on either terminal, carries a buyer when asked or when it must, and can hold an item that is not in the catalogue and items sold by weight (typed, or read from a scale's label). Since chapter 22 the till has a payment box: cash, record-only methods and a hand-keyed card, several on one sale; a payment in progress survives a crash, and a refund can go back the way the money came.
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
| 13 | POS app: printing and the customer's screen; gate G2 (Bangla printing), first reading on a D3 | done |
| 14 | POS app: the scanner gun; scan to priced line to paid and printed sale; gate G1 from a real scanner | done |
| 15 | POS app: the cash drawer, cash movements, shift close on the terminal | done |
| 16 | POS app: the counter till (selling screen, cash sale end to end, shift open and close) | done |
| 17 | POS app: the cashier signs in (staff and PINs on the terminal, a manager's go-ahead for drawer and shift) | done |
| 18 | POS app: discounts and price changes within limits, asking the backend before payment, line names on the sale | done |
| 19 | POS app: the queue that runs by itself, what the cashier is told, a slow backend, a failing printer | done |
| 20 | Till: goods come back (refunds and exchanges as credit notes made on the terminal) | done |
| 21 | Till: held sales (park, bring back on either terminal), buyer details for large invoices, items not in the catalogue, weighed items | done |
| 22 | Till: payments that need no gateway (record-only, printed QR, card slip, mixed); a payment interrupted or cancelled part-way | done |
| 23 | Back office (Next.js, `apps/web`): foundation, sign-in, products, prices, barcodes, opening data import | next |
| 24 | Back office: stock, staff and roles, settings, receipt templates, reports | planned |
| 25 | Purchasing: suppliers, purchase orders, receiving, supplier returns, reorder suggestions | planned |
| 26 | Handheld shop floor: receive, count, price check, labels; the handheld's own till layout | planned |
| 27 | Customers and store credit | planned |
| 28 | Second shop: owner view, shared catalogue, combined reports | planned |
| 29 | Between shops: transfers, cross-shop returns and store credit | planned |
| 30 | Live push (MQTT) on the terminal; release pipeline: hosting, CI, Sunmi partner portal, monitoring | planned |
| 31 | Hardening: every acceptance scenario on real devices | planned |
| 32 | Payment gateway integration: the Bangla QR provider and the card acquirer | planned |

On 2026-11-30 the app's foundation was split from one chapter into four (10 to 13), and every later chapter moved up by three. Chapter documents 1 to 9 name later chapters by their old numbers: add three to any number above 10 you read there. With chapter 13 the hardware chapter was split in two (printing and the second screen; then the drawer and the scanner), so every chapter after 13 moved up by one more: in chapter documents 10 to 12, and in `CLAUDE.md` where it names a chapter above 13, add one. With chapter 14 the owner split the scanner from the drawer, one commit each, so everything after 14 moved up once more: chapter 13's document names the selling screen as 15 and the back office as 18; they are 16 and 19. With chapter 16 the selling screen was built ahead of staff sign-in, because the terminal, drawer and scanner were on loan; sign-in became chapter 17 and everything after it moved up by one. Chapter documents 14 and 15 say 16 for staff sign-in and 18 for the back office: they are 17 and 19. Chapter 17 kept to sign-in alone; limits and the check before payment became chapter 18 and everything after moved up once more (chapter 16's document says 18 for the offline queue and 19 for the back office: they are 19 and 20).

On 2026-12-01 the owner set the order of chapters 20 to 32 above: the rest of the till first, then the back office, the payment gateways last because the Bangladeshi providers are not yet known. Chapter documents 1 to 19 name chapters after 19 by older numbers; go by the titles in this table.

## Next: chapter 23, the back office begins

Wait for the owner's go. Needs no device. Read the Product Requirements section 6.5 (the web back office: WS-...), AC-23, and chapters 2 and 3 of `docs/chapters/` for the API it stands on.

Scope:

- **A Next.js app in the workspace** (`apps/web`; the owner's decision): the same TypeScript, the shared packages usable in it (`@positive/error-codes` for messages, `@positive/pricing` where a screen shows a price worked out); how it is run, built and tested beside the backend; pin the versions and say why.
- **Sign-in** with the account of chapter 2, the shop picker, English and Bangla.
- **Products**: list, search, create, edit; variants, barcodes (including the scale's item number of chapter 21), prices, VAT item, unit, category; on sale and off sale. Every screen against the API that exists; where the API lacks something a screen needs, add it with tests.
- **Opening data import** (WS-030, AC-23): one guided import of products, barcodes and prices from a spreadsheet, rehearsed on the 20,000-product seed; a second import gives the same result; failed rows are listed.
- A check in a real browser for every outcome a manager can reach, as the till was checked on a device.

## Still to build in the app

All of it has a chapter: the handheld's own layout (26); customers and store credit (27); push (30); provider payments (32). Small things waiting for their turn: a credit note that did not print should join the list of unprinted receipts (chapter 20); a warning for baskets still parked when a shift is closed, labels that carry a price, a live scale (chapter 21); an exchange's payment kept through a crash, a refund over two methods (chapter 22).

## Hand tests waiting for the owner

The owner does these together when the hardware is on the desk (his decision, 2026-12-01). Since chapter 22 the same table stands at the end of every chapter document, carried forward and added to. None blocks the next chapter.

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
| 11 | ch22 | Close a shift that had card and transfer payments; read the printed shift report | Under "Not in the drawer": each method, its number of payments and amount; expected cash counts cash only |
| 12 | ch22 | Refund a sale that was paid by card, back by card, with a reference; read the credit note | "Paid back", the card method and the reference; no cash line; the drawer stays shut |
| 13 | ch22 | With a real slip from the bank's card terminal: key its approval code and last four digits (AC-22, the POS half) | The sale completes; the slip's figures are on the receipt |

## Open questions for the owner

- **Which labels does the pilot shop's scale print: weight or price?** Chapter 21 reads weight labels. A price label needs a decision: the line takes the label's total as it stands.
- **Held sales at the end of the day.** Nothing discards a parked basket. Should closing a shift refuse, warn, or clear them?
- **The Bangla wording of the till** (`apps/pos/src/ui/words.ts`), now including the returns screens, and of the credit note (`CN_WORDS` in `packages/documents/src/receipt.ts`).
- **The Bangla wording of the receipt** (`WORDS` in `packages/documents/src/receipt.ts`) is not a native speaker's: correct it. (That the printing itself is right and legible was settled by the owner's photograph in chapter 14.)
- **Hardware still to meet** (none of it blocks chapter 18): a handheld's built-in scanner (the V2s has one; nobody has pulled its trigger with the app running); a generic ESC/POS printer; a label-scale barcode. For chapter 31 the terminal, drawer and scanner are needed together again.
- **A printer that is not ready.** Open the D3's printer cover, press "Print last sale": the screen should say `cover open` and the sale must stay unprinted.
- **The 58 mm paper.** The V2s printed two receipts, a reprint and a shift report in chapter 17. Is the compact layout right and readable?
- **A shift and its cashiers.** Anyone who signs in sells into the open shift. May a second cashier, or must each open their own?
- **A keyboard beside the gun.** Every external keyboard is taken for a scanner (chapter 14, step 14.1), so a USB keyboard cannot be used for typing on a terminal. Does any pilot counter need one? If so the terminal needs a setting naming its scanner.
- **Gate G3 on real power cuts.** Five times during a run of sales: hold the power button until the device is off. Needs the owner's hand and a build that starts without the computer.

## Decisions already made

| Decision | Why |
| --- | --- |
| This terminal has no void: an invoice number is taken in the transaction that stores the finished sale, whatever the payments. A sale being paid in parts is kept on the terminal until it is finished or cancelled; a cancellation after money was taken is recorded in the backend's audit log with its reason | TAX-05, POS-127, AC-11. See `docs/chapters/chapter-22-payments.md` |
| What a payment must carry is asked on the terminal by the method's type, in `payment.ts`, the same things the backend checks; only cash is rounded and gives change | A sale must not be refused or flagged for something the cashier could have been asked |
| Every chapter document ends with the owner's hand tests of all chapters so far | The owner's decision, 2026-12-01 |
| A parked sale is a basket in its own table, not a sale; it holds the cart, not prices; "first to retrieve takes it" is one conditional UPDATE. The terminal brings its own basket back without waiting for a yes and tells the backend through the queue | POS-059: kept on the terminal, copied when online. See `docs/chapters/chapter-21-ordinary-sale.md` |
| A scale's label is described by two shop settings, and the item number it prints is one more barcode on the product | POS-025 says configurable; nothing new in the catalogue or the feed |
| The owner's hand tests are collected in one table in this file and done together | The owner's decision, 2026-12-01 |
| The web back office is Next.js in this monorepo (`apps/web`) | The owner's decision, 2026-12-01 |
| Payment gateways are integrated last (chapter 32); until then the till takes cash and, from chapter 22, payments that need no gateway | The Bangladeshi providers are not yet named. The owner's decision, 2026-12-01 |
| A refund or an exchange is a credit note the terminal makes, numbers and stores like a sale, then sends; amounts come from what the sale recorded, through the pricing package's `refundLine`. A sale is looked for on the terminal first and at the backend when it answers, and what came back already is the larger of the two | One way of making a document, with or without a connection. See `docs/chapters/chapter-20-returns.md` |
| No void at a cash-only till | A cash sale gets its number in the step that records it as paid, so there is never a numbered unpaid sale. The void comes with the payments that can be started and not finished (chapter 22) |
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
| The terminal keeps itself in step on a clock: one round at a time, sending what waits, fetching changes every five minutes, backing off to a minute without a connection; its status is read from the database. `offline` is not part of what makes two requests the same sale | OFF-06, OFF-09, OFF-16. See `docs/chapters/chapter-19-connection.md` |
| A sale is shown to the backend before payment when it can be (a connection, and the cashier's PIN token): stored, refused with nothing written and no number used, or no answer in time and sold as offline. A sale carries its lines' names | A stale price is corrected at the till, not flagged the next day; an invoice reprints as it was. See `docs/chapters/chapter-18-prices.md` |
| A terminal checks a PIN against a salted slow hash it was sent (20,000 rounds of PBKDF2, measured to take half a second on a V2s); a cashier picks a name first; five wrong tries lock the terminal for a minute | The backend's secret must not be on a device, and OFF-03 needs sign-in with no connection. What it does not protect is written in `password.ts`. See `docs/chapters/chapter-17-sign-in.md` |
| A manager's PIN can allow opening the drawer and closing a shift, as it could a refund | See `docs/chapters/chapter-17-sign-in.md` |
| The basket is a store outside the screens; what a sale, a movement and a shift do is `till.ts`; a screen holds no rule and is driven in checks by its controls' ids | Two screens show one basket, and a second layout must not write the order of a sale again. See `docs/chapters/chapter-16-counter-till.md` |
| The drawer never opens without a record: on a sale the sale, otherwise a cash movement stored before the drawer is told to open. The device's 'drawer open' reading is not used | It said shut about an open drawer. See `docs/chapters/chapter-15-cash-drawer.md` |
| A scanner gun is recognised as an external keyboard and its keys are taken before the screen sees them; every scanner ends in one `onScan` event | See `docs/chapters/chapter-14-scanner.md` |
| A receipt is data (blocks) made by one shared function for both paper widths; the device draws it as a picture and prints the picture; 'printed' means the printer said the paper is out | Bangla cannot be printed as printer text. See `docs/chapters/chapter-13-printing.md` |
| The hardware is behind one native module inside the app, its face generated from `src/native/NativeHardware.ts` | See `docs/chapters/chapter-13-printing.md` |
| What the terminal makes is one row per document, holding the request itself; a number's counter is raised in the transaction that stores its document; the queue sends in the order of making and stops on an answer that means wait | See `docs/chapters/chapter-12-terminal-documents.md` |
| Sales, shifts and cash movements carry ids made on the terminal and arrive by `PUT` | The id is the duplicate-protection key, and offline records need an id before the backend exists for them |

## Only the owner can do these

- **Play Protect on the development device.** Every new build makes the device ask "Send app for a security check?", and `adb install` waits for the answer. So far it was answered "Don't send" each time by a tap sent over `adb`. The owner may switch the question off for installs over USB (`adb shell settings put global verifier_verify_adb_installs 0`); it is his device and his decision.
- Hardware. Used so far: a Sunmi V2s (handheld, 58 mm printer, Android 11) for chapters 10 to 12, and a Sunmi D3 (counter terminal, 80 mm printer, second screen, Android 14) for chapters 13 and 14, with a Newland NS021 scanner gun on USB and, for chapter 15, a cash drawer on its drawer port. The development app on the D3 is called 'Dev build'; the owner removes it when he returns the device. Still needed: a **Sunmi V3** (the launch handheld: G1, G2 and G3 must be repeated on it to count); a **Sunmi D3 PRO** with its customer display (the launch counter terminal: all three gates, 80 mm printing, the second screen); a **cash drawer** on the D3 PRO's drawer port; a **barcode scanner gun** (USB or Bluetooth) for the counter; **one generic ESC/POS printer** (gate G2 names one); the shop's **scale** and one of its **label-scale barcodes** (POS-025, POS-030), which can wait until chapter 14.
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
| 2026-11-30 | ch13 | Receipts and the customer's screen. A receipt is made as data in `packages/documents` (which got its first tests), drawn as a picture on the device and printed through Sunmi's printer service; the second screen is a standard Android presentation. Gate G2, first reading on a Sunmi D3 (80 mm): drawn in 67 to 94 ms, printing at once, paper out in 2.8 to 3.1 s; legibility to be read by the owner; 58 mm paper and a generic printer not yet tried. The drawer and the scanner were split off as chapter 14 by the owner; later chapters moved up by one. Found during the build: a stale C++ configuration (`android/app/.cxx`) left the new native module out of the app. |
| 2026-11-30 | ch14 | The scanner gun. Its keys are caught in the activity and become one scan event; a scan becomes a priced line of a basket, mirrored to the customer's screen; the basket is paid in cash and its receipt prints. Proven by the owner's hand on a Sunmi D3 with a Newland NS021: five scans, 5 to 27 ms each from the last key to the priced line, invoice DH01-T1-2627-003003 printed and photographed, every figure agreeing with the log. The photograph also settled gate G2's legibility on 80 mm. The drawer became chapter 15 at the owner's wish (one commit per chapter); later chapters moved up by one again. Not shown: an unknown code from the gun, a handheld's built-in scanner. |
| 2026-11-30 | ch15 | The cash drawer. Opened through the printer service on a cash sale (after the sale is stored, before printing) and for cash in, cash out and no sale, each recorded as a cash movement before the drawer is told to open; the terminal adds up a shift's expected cash and closes the shift. No backend change. Proven on a Sunmi D3 with the owner watching: the drawer opened at each command and at the sale; a shift with six movements and one scanned sale closed with the terminal and the backend both at 4,031.00 and a difference of 0. Found: the first four tries opened nothing because the drawer was not connected properly, and the device reports an open drawer as shut, so that reading is not used. A raw printer command added during the fault-finding was removed unproven. The old shift of chapter 12's test sales was closed with a count of 0. |
| 2026-11-30 | ch16 | The counter till: the selling screen, built ahead of staff sign-in because the terminal, drawer and scanner were on loan. The basket became a store outside React (`basket.ts` replaces `scanning.ts`), the order of a sale, a movement and a shift went into `till.ts`, and the screen (`src/ui`) only arranges and asks; a shift report joined `packages/documents`. Driven from the computer through a whole shift on a Sunmi D3 (every answer of the screen checked, expected cash 1,731.50 against a count of 1,700: short 31.50, and the same at the backend), then used by the owner with the gun: invoice 003007, drawer, receipt and customer's screen all as they should be, and an unknown code from the gun handled. Not shown: ten items in one basket, a failed print from the till, the portrait layout on a handheld. |
| 2026-12-01 | ch17 | Staff on the terminal. The backend stores an offline proof of each PIN beside its keyed hash and gives a bound terminal its staff with permissions, limits and proofs (`GET /pin/staff`); the drawer and closing a shift can be allowed by a manager (online the answer for lacking the permission is now `APPROVAL_REQUIRED`). The app checks a PIN natively, signs a person in, locks after five wrong tries, and asks for a manager's PIN where needed. Proven on a Sunmi V2s with and without a connection. Found: the proof's 120,000 rounds took 2.9 s on the device (now 20,000, 0.49 s); the handheld's printer fails a job that asks for a cut (chapter 13's guess that it would ignore it was never run), so only 80 mm printers are asked; the portrait layout of chapter 16 ran off the screen in three places and was fixed. PINs set before this chapter have no proof until they are set again: the seeded ones were re-set in the development database. |
| 2026-12-01 | ch18 | Discounts, typed prices and the check before payment. The basket holds line and order discounts and typed prices and asks the backend's own question about limits early; a manager's PIN allows what is beyond them and travels in the sale. With a connection a sale is first shown to the backend as unpaid: stored, refused (nothing written, no number used) or no answer (sold as before); an answer lost after storing is settled by the upload queue. A sale carries its lines' names and the backend stores them. Proven on a Sunmi V2s: invoices 003011 to 003016, none flagged, none missing, a price changed at the backend caught and corrected before payment. Found: on the handheld the basket was hidden behind the totals; the invoice number broke in two on 58 mm. Not shown: a slow backend making the timeout fire. |
| 2026-12-01 | ch19 | The connection. A clock in the app sends what waits and fetches what changed, by itself; the till shows connected or not, how long, how much waits, how old the prices are, and warns at payment when they are too old; a receipt that fails is tried three times and then waits in a list. At the backend a sale's fingerprint no longer includes `offline`, so a sale stored when asked and uploaded later gets the first result (chapter 18's workaround in the app is gone). Proven on a Sunmi V2s with a proxy that answers late (`apps/backend/scripts/slow-proxy.cjs`): the timeout fired, the receipt started 5.4 s after Confirm against a limit of 7, the sale was at the backend once; a cut connection was noticed and recovered from without a touch in 48 s; print failures were staged in the app. The USB link dropped by itself three times during the runs and the till carried on each time. Not built: push, holding a sale. |
| 2026-12-01 | ch20 | Goods come back. The terminal finds a sale (receipt code, number, recent sales; its own documents first, the backend when it answers), and makes a credit note for a refund or an exchange: numbered from its own counter, stored before the drawer opens, printed, sent by the queue. An exchange is the credit note and a new sale naming each other; only the difference is paid. Expected cash counts cash refunds. No backend change, and no void (a cash-only till has nothing to void). On a Sunmi V2s: a part refund allowed by a manager, the rest written off, both directions of exchange, a sale from another device by number, and a shift closed with no difference on the terminal and 0 at the backend. Found on the handheld's screen and fixed: buttons under the keyboard, a first tap that only closed it, a scanned receipt's number lost at the manager's PIN. The owner set the order of chapters 21 to 32. |
| 2026-12-01 | ch21 | The rest of an ordinary sale. Backend: parked sales (`held_sales`, three repeatable requests, the race decided by one UPDATE) and two settings for a label scale. App: park and bring back on either terminal, with or without a connection for its own; the buyer on request and required above the threshold before payment; an item not in the catalogue; weight typed or read from a scale's label. Found and fixed: a setting whose text value is made of digits came back as a number (Drizzle reads jsonb text twice; present since chapter 2). On a Sunmi V2s with a script as the second terminal: every path through the screen, the sales and held rows read back from the backend. Not built: live scale, price labels. The owner's hand tests are now one list in this file. |
| 2026-12-01 | ch22 | Payments that need no gateway. The till's payment box takes cash, record-only methods (a transfer, the printed QR) and a hand-keyed card, several on one sale; the part already taken is written down at every change and comes back after a crash (AC-11); cancelling after money was taken needs a reason and the right to void, and goes to the audit log by a new route (`PUT /sales/abandoned/:id`); a refund can go back by the method the sale was paid with; receipts, credit notes and the shift report say so. No void was built: this terminal never has a number without a sale, and my earlier note that it would come here was wrong. On a Sunmi V2s every path through the screen, each sale read back from the backend; expected cash and sums per method equal to the backend's. The screen-driving script and the backend helper moved from /tmp into the repository. The owner's hand tests now close every chapter document. |

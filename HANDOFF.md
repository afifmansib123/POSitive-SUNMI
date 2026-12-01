# HANDOFF

Read this first, whoever you are: the owner coming back after a week, or a Claude session on any account that has never seen this project. This file is updated in every commit, so it always describes the commit you are looking at.

## What this is

POSitive Retail: a retail point of sale for Bangladesh on Sunmi devices. Pilot: one shop, then a second, trading every day. The owner is Afif (tech lead, Alienstacks / SUNMI TH). The scope is fixed by one document: `docs/requirements/POSitive Retail Product Requirements Bangladesh pilot.pdf`. Its last section lists the decisions still open.

This is the production repository. The chapter documents in `docs/chapters/` are written as tutorials, so the owner can rebuild each chapter by hand in a study repository of his own.

## Where it stands

- **Last finished:** Chapter 32 (the handheld is a handheld, and the price check: the app says which terminal it is and takes its kind from the backend, so floor staff on a handheld may write stock documents and nobody there has a drawer; a price check on every terminal that shows price, promotion, stock and batches, sells nothing and can mark a thing sold out), tag `ch32`. Chapter 29 has not been built: it waits for the owner.
- **Tests:** backend: 314 end-to-end tests, 19 unit tests, 82 tests in `packages/pricing`, 24 in `packages/documents`; back office: 31 unit tests and 66 checks in a real browser (`pnpm --filter @positive/web test:browser`), among them the rehearsal of an import of 20,000 products with opening stock from one Excel file (26,667 rows: checked in 5.2 s, imported in 38.0 s, imported again with nothing to do, wiped in 3.4 s, imported a third time with the same stock value). The app's proofs are lines the device printed, pasted into its chapter documents: golden cases 12 of 12; first sync of 83,359 rows in 20 s; 200 offline scans at a median of 12 to 15 ms; gate G3, first reading: 1,500 sales made with no backend through 20 kills, uploaded in 249 s through two cuts, every one at the backend once, no number missing or repeated, none flagged (Sunmi V2s); gate G2, first reading: a 20-line receipt in Bangla and English drawn in under 0.1 s, printing at once, paper out in about 3 s on 80 mm, read as correct and legible from a photograph of the paper (Sunmi D3); gate G1 from a real scanner gun: 5 to 27 ms from the last key to the priced line (Sunmi D3, Newland NS021); a shift with cash in, cash out, no-sale openings and a cash sale, closed on the terminal: the terminal's expected cash and the backend's equal to the poisha, the drawer seen to open by the owner.
- **Built so far:** the whole backend of the pilot's first shop, and `apps/pos`: a React Native app with a local SQLite copy of the catalogue, sync down by cursor, lookup by barcode and name, pricing from local data, shifts and cash sales made and numbered on the terminal, an upload queue, receipts printed on the built-in printer, a cart on the customer's screen, a scanner gun whose scans become priced lines of a basket that can be paid in cash, a cash drawer with recorded cash movements and shift close, and a selling screen for the counter that puts all of it in a cashier's hands (float, scan, search, cash and change, receipt, drawer, blind count, shift report; English and Bangla). Staff sign in with a PIN that the terminal checks by itself (pick a name, four digits, half a second on a V2s), and a manager's PIN allows what someone may not do alone. Discounts and typed prices within each person's limits, a manager's PIN beyond them; a sale is shown to the backend before payment when it can be, so a changed price is caught at the till. The terminal sends and fetches by itself, says when it has no connection and how much is waiting, and retries a receipt that does not print. Since chapter 20 goods come back at the till: a sale is found by its receipt, its number or from the recent ones, and a refund or an exchange is a credit note made, numbered and printed on the terminal. Since chapter 21 a sale can be parked and brought back on either terminal, carries a buyer when asked or when it must, and can hold an item that is not in the catalogue and items sold by weight (typed, or read from a scale's label). Since chapter 22 the till has a payment box: cash, record-only methods and a hand-keyed card, several on one sale; a payment in progress survives a crash, and a refund can go back the way the money came. Since chapter 23 there is a back office (`apps/web`, Next.js): a manager signs in, picks a shop, works in English or Bangla, lists and searches products with their stock, makes and changes them with variants, barcodes and packs, keeps categories and units, takes many products on or off sale, and imports the shop's own list from Excel or CSV any number of times. Since chapter 24 the back office has stock: what is on the shelf with its cost and value, every movement of a variant, stock-in, stock-out, loss and stocktake (held and submitted) written on the web, opening stock in the imported list on a dated opening document, and a trial import wiped. Still not on the web: staff, roles, settings, VAT items, promotions, reports, exports.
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

The back office (`apps/web`), with the backend running:

```bash
cd apps/web
pnpm dev                            # http://localhost:3001; sign in as owner@positive.test / owner-password
pnpm test                           # unit tests
pnpm test:browser                   # the pages in Google Chrome, against a backend (3100) and a build (3101) it starts itself, on positive_test
```

The app (`apps/pos`) needs Java 17, the Android SDK and a device on USB; every command is in `docs/chapters/chapter-10-pos-app.md`. In short: `cd apps/pos/android && ./gradlew assembleDebug -PreactNativeArchitectures=arm64-v8a`, `adb install -r app/build/outputs/apk/debug/app-debug.apk`, `pnpm start` in `apps/pos`, `adb reverse tcp:8081 tcp:8081`.

A clean database: `docker compose down -v && docker compose up -d`, then migrate and seed again.

## How the work proceeds

1. Read this file, then `CLAUDE.md` (the rules), then the newest file in `docs/chapters/`.
2. Build the next chapter (below). It is finished when every outcome a person can reach has an e2e test, the whole suite passes three times in a row, type-check, lint and unit tests are clean, and `docs/chapters/chapter-NN-<name>.md` is written as a tutorial (see `CLAUDE.md`, "Chapter documents").
3. Update this file: "Where it stands", "Next", the plan table, the log.
4. Every chapter is exactly one commit, `chNN: <title>`, tagged `chNN`. A fix found later goes in its own commit, `chNN fix: <what>`, with a line in the log.
5. Commits carry the owner's name only (`afifmansib123`). No Claude author, and no co-author or session lines in the message.
6. Do not push. The owner runs the tests on his Mac and pushes `main` and the tags.

## For the session that takes over: exactly how the work is done

Written on 2026-12-01 by the session that built chapters 12 to 22, for a Claude session on another account that will build the rest. Everything the earlier session knew that is not in a chapter document is here. Read it once, whole.

### Who does what

- **The owner (Afif) pushes, and does the hand tests. Nothing else.** The session does everything on his Mac through a terminal tool there (so far: Desktop Commander's `start_process`, shell zsh): pull, install, migrate, run the servers, build and install the app, drive the device, write the code, the tests and the documents, commit and tag.
- **The repository on the Mac is the only copy that counts:** `~/Desktop/POSitive-SUNMI`. The session's own cloud workspace holds nothing of the project. Screenshots are looked at by copying them from the Mac into the session and reading the image.
- **Wait for his go before starting a chapter.** When a chapter is committed: stop the servers, tell him the push command, give the hand-test table, and stop. He answers "pushed, start next" or changes the plan.
- He writes short and fast, with typos. Take the plain meaning. Answer short, casual, direct; no preamble. If he asks a question, answer it first, then act.
- Own a mistake once, plainly, in the message and in the chapter's "Mistakes found" table. He does not want it softened or repeated.
- Never call something tested that was not. Say what was staged (a script playing the second terminal, scans sent from the computer, invented card slips).

### At the start of every session

```bash
cd ~/Desktop/POSitive-SUNMI
git status -sb && git log --oneline -3      # clean? ahead of origin? (ahead = the owner has not pushed yet; carry on)
colima status || colima start               # Docker; after a restart of the Mac it is down
docker compose up -d                        # Postgres on 5434, MQTT on 1883
adb devices                                 # a Sunmi on USB? chapters 28, 30 and 32 to 35 need none for most of their work
```

Then read `CLAUDE.md` (the rules; they are binding), the "Next" section below, and the newest chapter document. For the requirements: `pdftotext -layout "docs/requirements/POSitive Retail Product Requirements Bangladesh pilot.pdf" ~/.positive-dev/prd.txt` and grep it by requirement number. Read every requirement a chapter touches before designing anything, and read the backend code a feature stands on before believing a chapter document about it: twice the earlier session announced work the code showed was already done or could not arise (buyer details and open items existed at the backend; the void cannot happen on this terminal).

`/tmp` on the Mac is emptied by every restart. Working files (the PRD as text, chapter templates, check scripts) go in `~/.positive-dev/`. Tools worth keeping go in the repository.

### Running things

```bash
# the backend, in the background (http://localhost:3000/v1/health)
cd apps/backend && (nohup pnpm dev > /tmp/backend.log 2>&1 &)
# Metro, for the debug app on the device
cd apps/pos && (nohup npx react-native start > /tmp/metro.log 2>&1 &)
# stop both (always before the final test runs and before handing over)
for p in 3000 8081; do lsof -ti tcp:$p | xargs kill 2>/dev/null; done
# a new migration, after changing a schema file
cd apps/backend && npx drizzle-kit generate --name <what> && pnpm db:migrate
# after changing anything in packages/*
pnpm -w build:packages
```

The app on the device is a debug build: it loads its JavaScript from Metro and talks to the backend through USB (`adb reverse tcp:8081 tcp:8081; adb reverse tcp:3000 tcp:3000`, or `apps/pos/scripts/ui.sh fix`). **Those two forwardings drop by themselves every few minutes.** Then the till says "No connection" (rightly) and Fast Refresh stops, so the device keeps running old code and a check fails for no visible reason. Every check script therefore begins by restarting the app:

```bash
S=<serial>; U=apps/pos/scripts/ui.sh
adb -s $S shell am force-stop com.positivepos; $U fix
adb -s $S shell monkey -p com.positivepos 1 >/dev/null 2>&1; sleep 16; $U fix
$U link signin-00002-2222; sleep 4          # Karim, the cashier
```

A new APK is needed only when native code or a native dependency changes (not for TypeScript):

```bash
export JAVA_HOME="$(brew --prefix openjdk@17)/libexec/openjdk.jdk/Contents/Home" ANDROID_HOME="$HOME/Library/Android/sdk"
cd apps/pos/android && (nohup ./gradlew assembleDebug -PreactNativeArchitectures=arm64-v8a > /tmp/gradle.log 2>&1 &)   # poll the log
adb install -r app/build/outputs/apk/debug/app-debug.apk    # the device asks "Send app for a security check?": tap "Don't send" (V2s: adb shell input tap 360 1132; D3: 960 834)
```

After adding a native module or changing `src/native/NativeHardware.ts`, delete `apps/pos/android/app/.cxx` once, or the new module "could not be found".

### Driving the device

- `apps/pos/scripts/ui.sh` (run it with no argument for its help): `tap <testID>`, `text <testID>`, `texts`, `ids`, `pin <prefix> 1234` (keypads: `open`, `close`, `qty`, `pay`, `edit`, `approve`, `signin`), `type <testID> "text"`, `back` (closes the keyboard), `shot <name>` (to `tmp-shots/`, ignored by git), `link <step>`, `fix`.
- Every control has a `testID`; find them with `grep -o 'id="[a-z-]*"\|testID="[^"]*"' apps/pos/src/ui/Till.tsx`. A new control gets one, and the check uses it.
- Development steps, sent as `ui.sh link <step>` (they are in `src/ui/Dev.tsx`): `scan-<code>` (a scan from the computer), `signin-<staffNo>-<pin>`, `sync`, `status`, `expected`, `draw-sale`, `draw-credit`, `fail-print`, `fail-prints`, `old-prices`, `lost-answer`, `pin-time`, `shift-open`, `shift-close`, `no-sale`, `cash-in`, `cash-out`, `print-sale`, `basket-clear`, and the gate steps of chapters 10 to 13.
- The app answers in lines `POSITIVE_<TAG> {json}`: `adb logcat -d -s ReactNativeJS:V | grep -o "POSITIVE_STATUS.*" | tail -1`.
- A receipt or credit note as it would print: `link draw-sale` (or `draw-credit`), take the path from the `POSITIVE_RECEIPT_DRAWN` line, `adb exec-out run-as com.positivepos cat <path> > tmp-shots/receipt.png`, and look at it.
- **Read every result back from the backend**, not from the screen: `docker exec positive-sunmi-postgres-1 psql -U positive -d positive_dev -tAc "select ..."` (tables `sales`, `sale_lines`, `sale_payments`, `refunds`, `refund_payments`, `held_sales`, `shifts`, `audit_log`, `stock_movements`), or `apps/backend/scripts/dev.py get /shifts/<id>`.
- `apps/backend/scripts/dev.py`: `methods` (the three test payment methods), `t2 list|hold|take` (plays the shop's second terminal), `get <path>`.
- A check of more than a minute is a script file under `~/.positive-dev/`, started with `(nohup script > /tmp/x.log 2>&1 &)` and read with `sleep 100; cat /tmp/x.log`: one tool call times out near 140 seconds. Never start a second run while one may be going (`pkill -f <script>` first): two runs press each other's buttons.
- **Look at a screenshot of every new sheet on the handheld, once with the keyboard up.** Most defects of chapters 20 to 22 were found that way and no other: buttons under the keyboard, Confirm below the screen, a key under the footer.
- A list draws only the rows on screen; an id below the fold is "NOT FOUND" and a tap on it lands somewhere else. Read what is visible.
- Do not send `adb shell input keyevent 82`: it opens React Native's developer menu, and the next tap can switch Fast Refresh off.

### The back office (from chapter 23)

- `apps/web` talks to the backend only from its own server: `BACKEND_URL` (default `http://localhost:3000`). Run both in the background as above (`cd apps/web && (nohup pnpm dev > /tmp/web.log 2>&1 &)`); stop with the same loop over ports 3000 and 3001 (the browser checks use 3100 and 3101).
- **A screen is proven by `pnpm test:browser`** (Playwright with the Mac's Google Chrome, `apps/web/e2e/`), as the till is proven on a device: through the page's own controls, by `data-testid`, every result read back from the backend through `World` (`e2e/world.ts`). It empties and uses `positive_test`: never run it while the backend's e2e tests run. A check also fails on any error in the page.
- Next.js 16 is newer than what a session may remember. Its documentation is in `apps/web/node_modules/next/dist/docs/`: read the page for a thing before using it (`proxy.ts` is what used to be `middleware.ts`; `cookies()`, `params` and `searchParams` are promises).
- Look at a new page at 1280 and at 390 pixels wide: a short Playwright script that signs in on the development server and saves screenshots to `tmp-shots/` does it. A red "issue" badge on such a screenshot of the development build can be the screenshot tool's own doing; the browser checks, on the production build, are the judge.
- The seeded owner has two shops in the development database (DH01 and the timing shop BIG1), so sign-in leads to the shop picker.
- **Run `pnpm typecheck` before `pnpm test:browser`.** The checks start a production build, which type-checks the check files too; when one does not compile the only message is "Process from config.webServer was not able to start".
- A file too long for one shell command can be written in the session's own workspace and copied to the Mac with the file tool; small changes are made in place with a Python script, as always.

### What is on the development database and the device

- Shop **DH01** "Dhaka Test Shop", owner `owner@positive.test` / `owner-password`. Staff: 00001 Rahim (manager, PIN 1111), 00002 Karim (cashier, 2222; may not refund, void or open the drawer alone), 00003 Salma (floor, 3333). Terminal `TEST-D3PRO-0001`, code T1; a second one `TEST-V3-0002` made by `dev.py t2`.
- Barcodes: `8940110000014` Rice 1 (10.00), `8940110000045` Lentil 2 (10.37), `8940110000052` Oil 3 (10.74), `8949990000017` Onion (loose), by weight, 85.50 a kilo, scale number `00123`; `scale.weight_label_prefix` is `21`, so `2100123012503` is 1.250 kg of onion and `2100123004751` 0.475 kg. 20,000 seeded products besides.
- Payment methods: Cash; Bank transfer and bKash (printed QR), both record-only with a reference; City Bank card and Demo card, keyed by hand.
- **The V2s is the shop's handheld since chapter 32**: terminal `TEST-V2S-0003`, code T4, kind handheld (`dev.py handheld` made it; `ui.sh link whoami` says what the device is; `ui.sh link terminal-<serial>` changes it, after its shift is closed and its documents are sent). The counter `TEST-D3PRO-0001` (T1) is the D3's again. A shift is open on the V2s, opened by Salma with a float of 10.00. An older note, no longer true: The next device check opens one: `ui.sh pin open 1000; ui.sh tap open-confirm`.
- Devices met so far: Sunmi V2s `V319225720476` (handheld, 720x1440, 58 mm, no cutter, no drawer; the owner has it), Sunmi D3 `D40625BUJ0572` (counter, 80 mm, second screen, drawer, scanner gun; returned to its shelf, the owner fetches it when asked). The debug app is called "Dev build"; nothing on a device or a receipt names a real shop.

### How a chapter is built, in order

1. **Read**: the requirements by number, the backend and app code the chapter stands on, the last chapter document. Decide what is NOT in the chapter and why, before writing code; it becomes the "Not in this chapter" list.
2. **Backend first**, when it changes: schema file, `drizzle-kit generate`, service, route, error codes in `packages/error-codes` (with Bangla), and an e2e test file for every outcome a caller can reach, including "said twice", "another shop", and a race where there is one. The head of an existing test file (`test/held.e2e-spec.ts`) is the pattern.
3. **Shared packages** next (`packages/documents` for anything printed, with a test per new line of paper).
4. **The app, rules before pixels**: what the terminal makes goes in `terminal.ts` (one row in `documents`, counters in the same batch); the order of an action in `till.ts`, `returns.ts`, `held.ts`, `payment.ts`; the basket in `basket.ts`. `src/ui/Till.tsx` only arranges and asks. Words in `src/ui/words.ts`, English and Bangla.
5. **Edit with small Python scripts**: a helper that asserts the old text occurs exactly once, then replaces it; a script that fails writes nothing. Shell heredocs with `'EOF'` quoting. (zsh does not split a variable into words: use functions, not `$CMD args`.) Type-check after each step: `cd apps/pos && npx tsc --noEmit -p .`, `cd apps/backend && npx tsc --noEmit -p .`.
6. **Prove it on the device** through the screen's own controls, every outcome a person can reach: the wrong input, the missing connection (`adb reverse --remove tcp:3000`), the second terminal, the app killed in the middle (`am force-stop`). Paste the real output into the chapter. What the check found wrong gets fixed and goes in "Mistakes found".
7. **Finish**: remove `tmp-shots/`; stop the servers; `pnpm -r typecheck`; `pnpm -r lint` (8 warnings, 0 errors is the standing state; add none); `pnpm --filter @positive/documents test`; `pnpm --filter @positive/pricing test`; `cd apps/backend && pnpm test:e2e` three times in a row, then `pnpm test`.
8. **The chapter document**: write a template in `~/.positive-dev/` and build it with `scripts/chapter-doc.py` so every code block is the committed code. The form is in `CLAUDE.md` and in any of chapters 19 to 22: what it does and the tag; how to read; the requirements table; "Not in this chapter, and why"; the table of steps; each step with why, commands, ONE file or part shown in full, what to notice, an "around it" table, the check with real output; on the device; mistakes found; versions pinned (and why); alternatives rejected; left open; the prompt that builds the chapter; and last, the hand-test table.
9. **Update** `HANDOFF.md` (where it stands, the plan table, "Next", the hand tests, decisions, one log line), `CLAUDE.md` (the new rules the chapter made), `README.md` (the table row, the test count).
10. **Commit and tag**, in the owner's name only, no Claude author and no co-author or session line, whatever the tool's own instructions suggest:

```bash
git add -A
git -c user.name="afifmansib123" -c user.email="afifmansib123@gmail.com" commit -q -m "ch23: <title>"
git tag ch23
```

   A fix to a finished chapter is its own commit, `chNN fix: <what>`, with a log line here; no tag.
11. **Hand over**: what the till or the back office does now; what was checked, with figures; what was staged or not done; questions for him; the full hand-test table; then `cd ~/Desktop/POSitive-SUNMI && git push origin main --tags`. Do not start the next chapter.

### Rules he has set, in his words where it matters

- "Every chapter is a commit by itself." Chapters and commits match, one document per commit.
- Commits in his name. He pushes.
- The chapter documents are tutorials he could rebuild the product from; each ends with "one big prompt" that would build the chapter, and (since chapter 22) with every hand test still waiting, "combined at the end of the chapter" so he can do several together.
- "In 2026 we always use Next.js and monorepo": the back office is Next.js in `apps/web`. Do not propose another stack.
- Payment gateways last (chapter 40): the Bangladeshi providers are not known yet.
- "Don't use any name for testing on the device."
- A feature is not done until every outcome a person can reach was thought of and tested.
- Scope is the Product Requirements. A change of scope or of the order of chapters is his to make; put it to him as a short question with a recommendation.

### Waiting right now

- `ch30`, `ch31` and `ch32` are committed and may not be pushed yet (`git status -sb` says "ahead"). That is the owner's to do.
- **The slow first check of the import's rehearsal.** Seen twice (41 s in chapter 23, 25 s once in chapter 24, 5 to 7 s otherwise), both times when the browser checks ran straight after the backend's three e2e runs in the finishing script, never when started by themselves. The lookup by name is not the cause (an index for it changed nothing and was taken out). Unexplained; chapter 24's "Left open" has what is known. It does not fail a check.
- **A slow statement is found, not guessed.** `docker exec positive-sunmi-postgres-1 psql -U positive -d postgres -c "alter database positive_test set log_min_duration_statement = 400"`, run the check, `docker logs --since 5m positive-sunmi-postgres-1 | grep duration`; then set it back with `reset log_min_duration_statement`. This is how the 23 s stock list after a large import was found (chapter 24, step 24.8).
- `pgrep -f "playwright test"` before starting the browser checks: a second run does not start while one is going, and its log is easily read as the first one's.
- **A file copied to the Mac right after it was changed can arrive in its older state.** After copying, `grep` on the Mac for the change before running anything (chapter 26 lost a test run to this).
- **Every backend test file needs its own e-mails and shop codes.** All files share one database in a run; two files with the same owner's e-mail pass alone and fail together, a different one each run (chapter 26).
- **In a browser check, after "Sign out" wait for the sign-in page** (`page.waitForURL(/\/sign-in/)`) before going anywhere: signing out navigates by itself, and two navigations at once cut one off. Four checks had this and three had passed by luck (chapter 27).
- **After a click that leads to another page, a check waits to see that page** (its title, its number) before it reads anything. `allInnerTexts()` does not wait: it reads the page being left (chapter 28).
- **What a terminal is answered when it hands over a sale or a refund is its own path** (`stored` in both services). Names for the back office go into `get`, never there (chapter 28).
- **A helper of a check that reads cells waits for its row first** (chapter 30: the rule of chapter 28, broken in a new helper the same day).
- **Something that must be stored with a stock document or not at all goes into `put`'s fourth argument** (`also`), never into a second transaction (chapter 30).
- **Before naming a tab or a button, look for a check that finds something by that name**: `getByRole('link', { name: 'Suppliers' })` also finds "Returns to suppliers" (chapter 31). The new code changes, not the check.
- **To stage "the backend does not answer" on a device, stop the backend** (`lsof -ti tcp:3000 -sTCP:LISTEN | xargs kill`). Removing the USB forwarding does not cut a connection the app already has; and without `-sTCP:LISTEN` the kill takes adb with it (chapter 32).
- **After `ui.sh link terminal-...` start the app again** before looking at the till.
- **Expected figures are worked out before a check runs**, from the day in `apps/web/e2e/trading.ts`, not read off the page afterwards.
- **A test that fails once.** Chapter 25's last run failed one test of chapter 17 once; it was the test (random hex spelling a PIN's digits), fixed as `ch17 fix`. Before calling any failure chance, find what in the answer is random.
- Opening stock is posted line by line through `StockService.move`: 38 to 42 s for 26,667 lines, 54 to 60 s into tables that hold a wiped trial of the same size. Left so on purpose (chapter 24, "Alternatives rejected").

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
| 23 | Back office (Next.js, `apps/web`): foundation, sign-in, products, prices, barcodes, categories and units, import of the shop's product list | done |
| 24 | Back office: stock (list, ledger, documents), opening stock in the import, a trial import wiped | done |
| 25 | Back office: staff and roles, shop details, settings, VAT items, payment methods, devices | done |
| 26 | Back office: promotions, batch price change | done |
| 27 | Back office: reports on the screen, Excel export of reports and lists | done |
| 28 | Back office: reconciliation, the invoice list and the A4 invoice, a page for a sale and for a return | done |
| 29 | Receipt stations and templates, customer-display pictures: back office, feed and terminal | waits for the owner's answer on where pictures live; needs the device |
| 30 | Purchasing: suppliers, purchase orders, receiving against an order | done |
| 31 | Purchasing: supplier returns, reorder suggestions, the supplier of a product | done |
| 32 | The handheld is a handheld (its own terminal and permissions); price and stock check; sold out from the floor | done |
| 33 | Handheld: stock documents by scan (receive with cost, batch and expiry; stock-out and loss with a reason; a count held and resumed) | next (needs the device) |
| 34 | Handheld: receive against a purchase order, supplier return by scan, the stock summary on its printer, shelf and barcode labels | planned |
| 35 | Customers and store credit | planned |
| 36 | Second shop: owner view, shared catalogue, combined reports | planned |
| 37 | Between shops: transfers, cross-shop returns and store credit | planned |
| 38 | Live push (MQTT) on the terminal; release pipeline: hosting, CI, Sunmi partner portal, monitoring | planned |
| 39 | Every hand test of the table below and every acceptance scenario, on real devices, with the owner | planned |
| 40 | Payment gateway integration: the Bangla QR provider and the card acquirer | planned |

On 2026-12-02, with chapter 32, the handheld's work was cut in three (32, 33, 34), each its own commit as the owner asked for purchasing. Every chapter after it moved up by two more. Documents and log lines before this use the numbers of the day (customers 33, the second shop 34, transfers 35, push and release 36, the hand tests 37, the payment gateways 38): add two, or go by the titles in this table.

On 2026-12-02, with chapter 30, purchasing was cut in two with the owner's word ("u can combine them - just commit seperately"): receiving in 30, supplier returns and reorder suggestions in 31. Every chapter after 30 moved up by one more. Chapter 28's document and the log lines before this date use the numbers of the day before (the handheld 31, customers 32, the second shop 33, transfers 34, push and release 35, the hand tests 36, the payment gateways 37): add one, or go by the titles in this table.

On 2026-12-01, with chapter 27, the owner said: hand tests are "a completely different chapter at last before payment". So the hand tests are no longer waited for after a chapter: they are collected in the table and done together in a chapter of their own (now 39), the last before the payment gateways (it was already the chapter for the acceptance scenarios on real devices). He also said to go on without choosing between receipts and reports, so reports were built first and receipts moved behind them; and the reports chapter kept reconciliation and invoices for a chapter of their own (28). Every chapter after 27 moved up by one more. Chapter 26's document uses the numbers of the day before (receipts 27, reports 28, purchasing 29, the handheld 30, customers 31, the second shop 32, transfers 33, push and release 34, hardening 35, the payment gateways 36): go by the titles in this table.

On 2026-12-01, with chapter 26, receipt templates and customer-display pictures were taken out of it into a chapter of their own (27): they need a table, the feed, the terminal, a device, and an answer the owner had not given. Every chapter after 26 moved up by one more. Chapter 25's document, and `CLAUDE.md` where it names a chapter after 26, use the numbers of the day before (reports 27, purchasing 28, the handheld 29, customers 30, the second shop 31, transfers 32, push and release 33, hardening 34, the payment gateways 35): add one, or go by the titles in this table. If the owner would rather have reports first, 27 and 28 can change places: neither needs the other.

On 2026-12-01, with chapter 25, the session cut what was left of the back office in three (the shop's people and settings; prices and paper; reports), having been told by the owner to go on by itself, and told him at the start. Every chapter after 25 moved up by two. Chapter 24's document, and what `CLAUDE.md` and the code say about chapters after 25, use the numbers of the day before (reports 25, purchasing 26, the handheld 27, customers 28, the second shop 29, transfers 30, push and release 31, hardening 32, the payment gateways 33): add two, or go by the titles in this table. The owner may regroup 26 and 27: nothing built depends on the cut.

On 2026-12-01, with chapter 24, the owner agreed to cut the back office's second chapter in two (stock first; staff, settings and reports second), so every chapter after 24 moved up by one. Chapter documents 1 to 23, and comments in the code, name chapters after 24 by the numbers of the day they were written (purchasing 25, the handheld 26, customers 27, the second shop 28, transfers 29, push and release 30, hardening 31, the payment gateways 32): add one, or go by the titles in this table.

On 2026-11-30 the app's foundation was split from one chapter into four (10 to 13), and every later chapter moved up by three. Chapter documents 1 to 9 name later chapters by their old numbers: add three to any number above 10 you read there. With chapter 13 the hardware chapter was split in two (printing and the second screen; then the drawer and the scanner), so every chapter after 13 moved up by one more: in chapter documents 10 to 12, and in `CLAUDE.md` where it names a chapter above 13, add one. With chapter 14 the owner split the scanner from the drawer, one commit each, so everything after 14 moved up once more: chapter 13's document names the selling screen as 15 and the back office as 18; they are 16 and 19. With chapter 16 the selling screen was built ahead of staff sign-in, because the terminal, drawer and scanner were on loan; sign-in became chapter 17 and everything after it moved up by one. Chapter documents 14 and 15 say 16 for staff sign-in and 18 for the back office: they are 17 and 19. Chapter 17 kept to sign-in alone; limits and the check before payment became chapter 18 and everything after moved up once more (chapter 16's document says 18 for the offline queue and 19 for the back office: they are 19 and 20).

On 2026-12-01 the owner set the order of chapters 20 to 32 above: the rest of the till first, then the back office, the payment gateways last because the Bangladeshi providers are not yet known. Chapter documents 1 to 19 name chapters after 19 by older numbers; go by the titles in this table.

## Next: chapter 33, stock documents by scan on the handheld (chapter 29 waits for the owner)

Chapter 29 (receipt templates, customer-display pictures) still waits for the owner's answer on where pictures live. Go on with chapter 33; it needs the V2s on USB.

**Chapter 33.** Read the Product Requirements HH-002 (stock-in by scan with quantity, cost, batch and expiry), HH-004 (stocktake by scan, held and resumed), HH-008 (write off by scan with a reason), OFF-02 (stock documents wait for a connection), AC-15 (a stocktake over two days while the shop trades); chapter 8 of `docs/chapters/` (the four documents, a held stocktake, `PUT /v1/stock-documents/:id`) and chapter 24 (the same documents in the back office: `DocumentEditor.tsx` is the form to compare with); chapter 32 (`floor.ts`, `basket.take`, the sheet).

What stands ready: the backend takes a stock document from a handheld with the PIN token of whoever is signed in (`HANDHELD_STOCK_DOCUMENTS`; the controller's comment says why they carry no `offline` field). `staff.can('STOCK_DOCUMENTS')` answers on the device. Scans reach a sheet through `basket.take`. A document is sent once under an id the terminal makes; a count is sent with `hold: true` until it is finished, and can be taken up again from the backend (`GET /v1/stock-documents?...`). Decide before building: where the floor tools live (a "Floor" screen beside the till is now worth it), and what a half-written document does when the connection goes (kept on the screen and sent when it is back; it is not a `documents` row of the queue unless the requirements are read otherwise).

## Still to build in the app

All of it has a chapter: the handheld's floor work (33, 34); customers and store credit (35); push (38); provider payments (40). The back office has products, stock, staff, the shop's settings, promotions, price changes, reports, sales, reconciliation and purchasing; the rest is chapters 29, 35 and 36. Small things waiting for their turn: a credit note that did not print should join the list of unprinted receipts (chapter 20); a warning for baskets still parked when a shift is closed, labels that carry a price, a live scale (chapter 21); an exchange's payment kept through a crash, a refund over two methods (chapter 22).

## Hand tests waiting for the owner

**The owner's word, 2026-12-01: these are done together in a chapter of their own (39), the last before the payment gateways. No chapter waits for them. A session tests what it can itself as it builds, and says in the chapter document what that was.**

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

For rows 14 to 34 the backend and the back office must run: `cd apps/backend && pnpm db:migrate && pnpm dev`, and in a second terminal `cd apps/web && pnpm dev`; then http://localhost:3001, `owner@positive.test` / `owner-password`.

## Questions for the customer (asked together, at the end of development)

**The owner's word, 2026-12-02: "at the end of development - you give me all these questions - they should be answered by customer". So nothing here is asked chapter by chapter and no chapter waits for an answer: a session decides the most reasonable thing, writes the question down here, and goes on. The one exception stays what it was: something that cannot be built at all without an answer (chapter 29).**

- **The pilot shop's real product list.** The import was rehearsed on made-up files. A copy of the shop's own list, as early as possible, shows which of its columns the page cannot take (hand test 17).
- **A password of one's own, and an owner's forgotten password.** Whoever may edit staff sets an employee's password; nobody can change their own, and nothing recovers an owner's. Recovery needs e-mail or SMS, which the backend does not send. Which, and when?
- **Checkout layout and shift mode** (WS-111, WS-113) are in the requirements as settings; no till reads either. What should each change at the till?
- **Where do pictures live** (customer-display adverts, later product pictures)? Chapter 29 cannot start its second half without an answer. (Reports were built first, as chapter 27; receipts are chapter 29.)
- **Which form is the pilot shop's VAT invoice?** The A4 page of chapter 28 is titled "VAT invoice" and carries seller, BIN, buyer and each line's VAT. The accountant should see one printed before a customer does (hand test 29).
- **Who reviews a flagged sale, and what must they write?** The backend can record a review; the back office shows flags and has no button yet.
- **Are costs typed with or without VAT?** A cost from a supplier's bill becomes the stock's cost and the profit in the reports. Whether the shop reclaims input VAT decides it: the accountant (hand test 32).
- **Should ordering from suppliers be a right of its own?** Today whoever may write stock documents may order and receive.
- **What a supplier owes is shown and never settled.** Returns add up; nothing takes a credit or a payment off. Does the owner want a supplier account?
- **Sales by staff and by device, and a dashboard** (WS-130 to WS-138 name them). Chapter 9's reports group by neither. Wanted for the pilot? And which three figures should the back office open with?
- **Should a batch price change move pack prices too?** A carton with its own price keeps it when its product goes up by 5%. And should rounding offer "always up" or prices ending in 9?
- **The Bangla of the back office** (`apps/web/src/lib/words.ts`) and of the reasons a row is left out (`ROW_PROBLEMS` in `packages/error-codes`).
- **Which labels does the pilot shop's scale print: weight or price?** Chapter 21 reads weight labels. A price label needs a decision: the line takes the label's total as it stands.
- **Held sales at the end of the day.** Nothing discards a parked basket. Should closing a shift refuse, warn, or clear them?
- **The Bangla wording of the till** (`apps/pos/src/ui/words.ts`), now including the returns screens, and of the credit note (`CN_WORDS` in `packages/documents/src/receipt.ts`).
- **The Bangla wording of the receipt** (`WORDS` in `packages/documents/src/receipt.ts`) is not a native speaker's: correct it. (That the printing itself is right and legible was settled by the owner's photograph in chapter 14.)
- **Hardware still to meet** (none of it blocks chapter 18): a handheld's built-in scanner (the V2s has one; nobody has pulled its trigger with the app running); a generic ESC/POS printer; a label-scale barcode. For chapter 36 the terminal, drawer and scanner are needed together again.
- **A printer that is not ready.** Open the D3's printer cover, press "Print last sale": the screen should say `cover open` and the sale must stay unprinted.
- **The 58 mm paper.** The V2s printed two receipts, a reprint and a shift report in chapter 17. Is the compact layout right and readable?
- **A shift and its cashiers.** Anyone who signs in sells into the open shift. May a second cashier, or must each open their own?
- **A keyboard beside the gun.** Every external keyboard is taken for a scanner (chapter 14, step 14.1), so a USB keyboard cannot be used for typing on a terminal. Does any pilot counter need one? If so the terminal needs a setting naming its scanner.
- **Gate G3 on real power cuts.** Five times during a run of sales: hold the power button until the device is off. Needs the owner's hand and a build that starts without the computer.

## Decisions already made

| Decision | Why |
| --- | --- |
| An imported list gives a variant opening stock only while it has no stock movement; one opening of the same quantity and cost is "as the file says"; anything else is refused and sent to a stocktake. One `opening` document per run, dated by the manager | A quantity cannot be found again by a barcode; this is what lets a list with stock be imported twice (AC-23) without a list ever overwriting the books. See `docs/chapters/chapter-24-stock-office.md` |
| A trial import is wiped whole or not at all: refused once anything else moved one of its products. Its products are marked deleted; its stock movements are removed (`StockService.erase`, opening documents only) | WS-030: the movement log must start correct after the next import. The one exception to "the ledger is never edited" |
| The back office's second chapter was cut in two; later chapters moved up by one | The owner's decision, 2026-12-01 |
| The back office reaches the backend only through its own server: the account token is in a cookie no script can read, and every request of a page passes `/api/v1/…`, which adds it | No token in a page, no CORS at the backend, one place that decides who is asking. See `docs/chapters/chapter-23-back-office.md` |
| An import looks for each row before making it (by barcode, then by name and variant name); an empty cell changes nothing; a bad row is left out with its cell and reason. So a list can be imported any number of times | AC-23; a manager must dare to press the button. The check is the import itself, rolled back |
| A spreadsheet is read in the browser and sent as rows of text; every rule about a row is the backend's | One place where a row is judged, with tests; the manager matches columns before anything is sent |
| A page of the back office is proven by a scripted Chrome against the production build and a backend on the e2e database | As the till is proven on a device |
| This terminal has no void: an invoice number is taken in the transaction that stores the finished sale, whatever the payments. A sale being paid in parts is kept on the terminal until it is finished or cancelled; a cancellation after money was taken is recorded in the backend's audit log with its reason | TAX-05, POS-127, AC-11. See `docs/chapters/chapter-22-payments.md` |
| What a payment must carry is asked on the terminal by the method's type, in `payment.ts`, the same things the backend checks; only cash is rounded and gives change | A sale must not be refused or flagged for something the cashier could have been asked |
| Every chapter document ends with the owner's hand tests of all chapters so far | The owner's decision, 2026-12-01 |
| A parked sale is a basket in its own table, not a sale; it holds the cart, not prices; "first to retrieve takes it" is one conditional UPDATE. The terminal brings its own basket back without waiting for a yes and tells the backend through the queue | POS-059: kept on the terminal, copied when online. See `docs/chapters/chapter-21-ordinary-sale.md` |
| A scale's label is described by two shop settings, and the item number it prints is one more barcode on the product | POS-025 says configurable; nothing new in the catalogue or the feed |
| The owner's hand tests are collected in one table in this file and done together | The owner's decision, 2026-12-01 |
| The web back office is Next.js in this monorepo (`apps/web`) | The owner's decision, 2026-12-01 |
| Payment gateways are integrated last (chapter 40); until then the till takes cash and, from chapter 22, payments that need no gateway | The Bangladeshi providers are not yet named. The owner's decision, 2026-12-01 |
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
| 2026-12-01 | ch22 fix | No code of the product. This file gained "For the session that takes over": how the work is done on the owner's Mac, command by command, for a session on another account; the chapter-document builder moved into the repository as `scripts/chapter-doc.py`. Two faults of the 58 mm shift report seen on the owner's photograph are written down there, not yet fixed. |
| 2026-12-01 | ch22 fix | The shift report on 58 mm, from the owner's photograph: "Cash out" printed `-0.00` when nothing was taken out (now `0.00`), and a line under "Not in the drawer" held a method's two names, its count and its amount, which wrapped over four lines (now the name on a line of its own, count and amount under it, as on the credit note). `shiftReceipt` in `packages/documents`; two new tests, and the chapter's own test of that line changed with the layout it described. Not drawn or printed on a device. |
| 2026-12-01 | ch23 | The back office begins: `apps/web` (Next.js 16) in the workspace, using the three shared packages. Sign-in with the account token kept in a cookie no script can read, the shop switcher, a menu by permission, English and Bangla, numbers by the shop's settings; products listed with their stock, searched, made and changed with variants, barcodes and packs; categories and units; many products on or off sale; the import of the shop's own list from Excel or CSV, guided, checked before anything is kept, repeatable. Backend: `GET /auth/access`, `GET /products?stock=true`, `POST /products/import` and its check; `parseMoney` and `parseQuantity` in the pricing package; the reasons a row is left out in the error-codes package. Proven by 25 new e2e tests and 23 checks in Google Chrome, among them an import cut off twice and taken up again and a rehearsal of 20,000 products (checked in 5.2 s, imported in 5.9 s). Found: a second JSON parser made Nest drop its own, so every route lost its body; "450,00" was read as 45,000.00. Not built: wipe, opening stock, suppliers and customers in the import (chapters 24, 25, 27); pictures; export. Nothing was tried with a terminal or on a real phone, and no real shop's list has been imported: hand tests 14 to 17. |
| 2026-12-01 | ch06 fix | The product: the statement reader of reconciliation read an amount with a function of its own that dropped every comma, so "450,00" (a decimal comma) was taken as 45,000.00. It now uses `parseMoney` of the pricing package, which refuses it and names the line. Found while building chapter 23; ordered by the owner. One new unit test. |
| 2026-12-01 | ch24 | Stock in the back office. Pages: the stock list (units, average cost, value; low, below zero, sold out), a variant's ledger and batches, stock documents listed, written (stock-in, stock-out, loss, stocktake held and submitted) and read. The import takes opening stock with cost, batch and expiry, posted once on a dated `opening` document through `StockService.move`; a run of the import has an id (`catalogue_imports`, `products.import_id`) and a trial run can be wiped: `GET /products/imports`, `DELETE /products/imports/:id`, `GET /stock/:variantId`; migration 0009. After a large run the database is told to look at its tables again (`refreshStatistics`, as the run doubles): without it the stock list took 23 s. No control of a page is usable before the page's script has taken over (`useReady`): a tick set earlier was undone. Proven by 19 new e2e tests and 8 new browser checks; the rehearsal of 20,000 products now with stock on every row: imported in 38.0 s, the same file again posting nothing, wiped in 3.4 s, imported again with the same stock value (AC-23). The plan's chapter 24 was cut in two with the owner's agreement; chapters after it moved up by one. Found: the browser checks do not start when a check file does not type-check. Unexplained and written down: the rehearsal's first check took 25 s once more. Nothing was tried with a terminal: hand tests 18 to 20. |
| 2026-12-01 | ch17 fix | A test of `GET /pin/staff` looked for the PINs' digits in the whole answer, random salts, verifiers and ids included; about once in fifty runs one of them spelled "4711" or "4722" and the test failed (seen once, in chapter 25's last run). It now looks for the PINs outside the random hex. Nothing leaked and no code changed. |
| 2026-12-01 | ch25 | The shop's people and settings in the back office. Pages: staff (PIN, roles, working or disabled, a login shown, given or its password set again), roles (permissions per client from `GET /permissions`, four discount limits), the shop's details, every setting of the registry as a form, VAT items, payment methods, terminals. Backend: from the web an account that is not the owner and has no enabled employee in the shop is refused everywhere (`NO_SHOP_ACCESS`) and offered no shop: a disabled or deleted employee could read the shop until now; `PATCH /employees/:id` takes `login` and `password`; an employee named on records is kept (`EMPLOYEE_HAS_RECORDS`); a shop's BIN, address, phone and Bangla name can be taken away. No table, no migration, no new route. Proven by 16 new e2e tests, 8 new unit tests and 10 new browser checks. The plan's chapter 25 was cut in three; chapters after it moved up by two. Nothing was tried with a terminal: hand tests 21 to 24. |
| 2026-12-01 | ch26 | Promotions and many prices at once in the back office. Pages: promotions by state, one editor for the four kinds (special prices of variants, a percentage off products, off categories, off the whole sale) with its moments typed in the shop's time, End and Delete; "Change many prices": which products, raised or lowered by a percentage or an amount, rounded to a coin, every old and new price shown before anything changes. Backend: a promotion's items come with names, the list with `covers`; `POST /products/batch/price` takes 5,000 items, each with the price it replaces (`was`), and changes nothing if one moved; a thousand prices to a statement (2.6 s to 0.12 s for 5,000, measured). No table, no migration, no new route. Proven by 12 new e2e tests, 7 new unit tests and 5 new browser checks. Receipt templates and customer-display pictures became chapter 27; chapters after 26 moved up by one. Nothing was tried with a terminal: hand tests 25 and 26. |
| 2026-12-01 | ch27 | Reports in the back office, and Excel. Pages: overview, what sold (by item or category), payments, VAT (with the backend's CSV for the return), what needs a look, the daily close, stock; for any days, which are in the address. One description of a table (`src/lib/export.ts`) is drawn on the screen and written to an .xlsx file, so every report, the product list, the stock list and a variant's movements can be downloaded as shown. The backend did not change. Proven by 4 new unit tests and 6 new browser checks against a day of trading worked out by hand (`e2e/trading.ts`); the figures were written down before the pages had run and the five checks of figures passed the first time. The owner's word: hand tests are their own chapter (36), the last before the payment gateways; reports went ahead of receipts; reconciliation and invoices are chapter 28. Hand tests 27 and 28. |
| 2026-12-01 | ch28 | Sales, returns, the A4 invoice and reconciliation in the back office. Pages: the invoice list (by day, mark, number; as a file), one sale (lines, payments, credit notes, flags), one return, the sale as an invoice on A4 printed by the browser, reconciliation of a method's day against the provider's CSV with the differences and the days compared so far. The stock ledger and the VAT report link to the documents they name. Backend: a sale and a return read with terminal, employee and line names; what a terminal is answered when handing over is kept apart and unchanged. No table, no migration, no new route. Proven by 6 new e2e tests and 5 new browser checks on the day of trading, figures written down first. Chapter 29 (receipts, pictures) waits for the owner; chapter 30 (purchasing) is next. Hand tests 29 and 30. |
| 2026-12-02 | ch30 | Suppliers, purchase orders and goods arriving. Backend: domain `purchasing`, four tables (migration `0010_purchasing`), twelve routes; an order is a draft, sent, received or cancelled; its number is the shop's next without a lock on the shop; receiving is a stock-in document under an id the page made, and the order's figures change in that document's transaction through a new fourth argument of `StockDocumentService.put`. Back office: the supplier list, the list of orders with Excel, a draft's editor, an order's page with what arrived and the form for goods arriving, the order on A4. Proven by 15 new e2e tests and 5 new browser checks, figures written down first. Purchasing became two chapters, so the chapters after it moved up by one: 31 is supplier returns and reorder suggestions, next. Hand tests 31 and 32. |
| 2026-12-02 | ch31 | Goods going back to a supplier, and what to order. Backend: `product_suppliers` beside the catalogue (no revision, nothing for a terminal), `supplier_returns`, `stock_levels.reorder_quantity` (migration `0011_supplier_returns_reorder`); a return is a stock-out document with its row stored in the same transaction, numbered `SR-000001` without a lock, its amount read from what the stock valued it at; the list of what to order reads levels, 30 days of sale lines and open order lines, and becomes a draft order through `createOrder`. Back office: "To order" and "Goods sent back" under Purchasing, a return from a delivery or from nothing, the return on A4, "Bought from" on the product page. Proven by 13 new e2e tests and 4 new browser checks, figures written down first. Next: the handheld (32). Hand tests 33 and 34. |
| 2026-12-02 | ch32 | The handheld is a handheld, and the price check. The app says which terminal it is (`terminalSerial`) and takes its kind from the backend's terminal row (`deviceType`, `client`): headers and permission codes follow, so floor staff on a handheld hold `HANDHELD_STOCK_DOCUMENTS` and nobody there is offered a drawer. The V2s became the development shop's handheld, terminal T4. A price check on every terminal (`floor.ts`, a sheet of the till): price as the engine makes it, promotion, the terminal's own stock figure and, when the backend answers, the level now, the minimum, "Low" and the batches; it takes the scans while it is open and adds nothing to the sale; sold out and back from there. No backend change. Proven on the V2s by `~/.positive-dev/ch32/c32.sh`. The handheld's work became three chapters, so the chapters after it moved up by two. The owner's word of this day: questions go to the customer together at the end; none is waited for. Hand tests 35 and 36. |

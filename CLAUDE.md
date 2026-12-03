# POSitive Retail: rules for every change

Read `HANDOFF.md` before anything else. It holds the current state and the next task.
Scope is decided by `docs/requirements/` (the Product Requirements PDF); where it and the Feature
List differ, the Product Requirements apply.

## How work is delivered

- Work goes chapter by chapter. A chapter is finished when: its code is written, every outcome a
  person can reach is covered by an e2e test, the whole e2e suite passes three times in a row,
  `pnpm typecheck`, `pnpm lint` and `pnpm test` are clean, a chapter that touches `apps/web` passes `pnpm --filter @positive/web test:browser`, `docs/chapters/chapter-NN-<name>.md` is
  written, and `HANDOFF.md` is updated.
- Every chapter is exactly one commit: `chNN: <title>`, tagged `chNN`. Fixes to a finished chapter
  are their own commits: `chNN fix: <what>`, and `HANDOFF.md` gets a line in its log.
- Commits carry the owner's name only. Do not set a Claude author and do not add co-author or
  session lines to commit messages.
- Commit, never push. The owner runs the tests on his Mac and pushes.
- Never edit a passing e2e test to make new code pass. If a test is wrong, say why first.

## Chapter documents

`docs/chapters/chapter-NN-<name>.md` is a tutorial the owner studies and rebuilds by hand from. Write it
after the code, from the code:

- A table of steps at the top. Steps in the order the code has to be written so that it compiles.
- Each step: why it exists (two or three sentences); the commands in the order they were run; ONE
  file or method shown in full, copied from the repository, with what to notice in it; then
  "written the same way" or "written around it": the other files of that step in a table, each with
  what is worth noticing, so the reader opens and compares them; then a check, a command and what
  it prints.
- Say where a mistake was found and fixed during the build; that is part of the lesson.
- At the end: routes added, versions pinned and why, alternatives rejected.
- Paste real output only. Run every check before writing it down.
- The last section is "The prompt that builds this chapter": one prompt that would let a Claude
  session build the whole chapter by itself (from chapter 13 on).

## Code

- ES modules: imports of our own files end in `.js`.
- Backend layout: `apps/backend/src/v1/<domain>/<module>/` with `schemas/`, `dto/`, a service and a
  controller. Domains so far: organization, identity, platform, catalogue, pricing, sales, payments, stock, reports, purchasing, customers.
- Tables are Drizzle schemas exported from `src/db/schema.ts`. Column names are not written in
  quotes; `casing: 'snake_case'` names them. Every schema change gets a generated migration
  (`pnpm db:generate --name <what>`); never edit an applied migration. When rows that already
  exist need data for the new shape, add it by hand to the end of the generated file, marked
  "Written by hand", and test it on a database that has data.
- Every editable table has `version`. An edit sends the version it loaded; the UPDATE matches on it
  and adds 1; no row back means `AppError('VERSION_CONFLICT')`.
- Money is whole minor units (poisha) in integers. Quantities are whole thousandths. Rates are
  basis points. No floats.
- Input is validated with zod through `ZodPipe`. Defaults belong to create DTOs only: on an edit a
  field that is not sent must stay as it is.
- Errors are `throw new AppError('KEY')` with a key from `packages/error-codes`. A new error is a new
  entry there with English and Bangla text.
- Controllers return plain data; the envelope interceptor wraps it. Do not set `@HttpCode`, with one
  exception: a POST that creates nothing (`pricing/check`, `promotions/:id/end`) answers 200.
- Only `src/config/env.ts` reads `process.env`.
- A PIN or its hash never appears in an answer, a log line or the audit trail.
- Every change to the catalogue goes through `CatalogueWriter.write`, which assigns the revision.
  VAT items and promotions are catalogue: same writer, same feed.
- Inside one transaction, run queries one after another, never with `Promise.all`.
- Changes devices must know about call `PushService.publish`. Changes a person made call
  `AuditService.record`, inside the same transaction when there is one.
- Creating routes are marked `@Idempotent()`.
- A route that changes something has `@RequirePermission`. On a POS the acting person is the
  employee who typed the PIN, never the account the terminal is signed in with.

## The POS app (`apps/pos`)

- Bare React Native, Android only, in the pnpm workspace. It imports the shared packages; it never
  copies their code. A rule of pricing, paying or refunding that the app needs is added to the
  shared package and used by both sides.
- What must be true on the device is proven on a device, and the chapter document pastes what
  the device printed (`adb logcat`), with the device's model.
- The app writes one line to the log for each such proof, starting with `POSITIVE_`, so it can
  be read without looking at the screen.
- pnpm gives a package only what it names: a package the Android build looks for next to the app
  is added to the app's `devDependencies` at React Native's version.
- The local database (`src/db.ts`) holds two kinds of table. COPIES of the backend's data are
  written only by `src/sync.ts` and never edited; a cursor is saved in the same transaction as
  the rows it belongs to. What the terminal makes itself: see below.
- Nothing that happens at a scan may wait for the network: lookups and pricing read the local
  database, synchronously.
- Never commit `android/local.properties`, build output or a release keystore. (`debug.keystore` is the public one every React Native project carries.)

### What the terminal makes (chapter 12)

- The local database has two kinds of table. Copies (catalogue, settings, stock levels): written
  only by `sync.ts`. `documents` and `counters`: what this terminal made. A `documents` row is
  never deleted and never edited except `state`, `answer`, `sent_at` and `printed`.
- A document is made in `terminal.ts`, through `store()`: the row holds the request itself
  (`path`, `body`). Whatever must change with it (its number's counter, the shift id in `meta`)
  goes into the same `executeBatch`. Never raise a counter in a statement of its own.
- A stored sale is a paid sale: its body says `offline: true`, whatever the connection.
- Nothing `await`s between reading a counter and `store()`.
- Order: stored, then printed, then `markPrinted`. Never print first.
- Only `outbox.ts` sends documents: in `seq` order, one at a time. An answer either stores
  (`sent`), refuses for good (`refused`, kept) or means wait (the `WAIT` list: stop, try again).
  A document that others depend on must never be set aside: its refusals belong in `WAIT`.
- Counters never go down. At sign-in they are raised to the backend's last number (TAX-14).
- Number formats come from `@positive/documents`, on both sides.
- Do not save source files while a run on the device is in progress: the development build reloads.

### Hardware and printing (chapter 13)

- Only `src/hardware.ts` imports the native module. Nothing else in the app knows what device it
  runs on. A device that lacks something answers "not present"; it does not throw.
- The native module's face is `src/native/NativeHardware.ts`. Change it there first; the build
  generates the class the Kotlin must fill in. Complicated values cross as JSON text.
- A receipt is data: blocks made in `packages/documents/src/receipt.ts`. That function formats
  and arranges; it never adds, prices or rounds. A new document (refund, shift report) is a new
  function there returning the same blocks, with tests.
- The device draws the blocks as a picture and prints the picture. Never send Bangla to a
  printer as text.
- A failed print is an answer (`{ ok: false, why }`), never an exception, and never stops a
  sale. `markPrinted` is called only after the printer said the paper is out.
- What is printed about a stored sale is read from the stored document, never worked out again.
- The invoice number is never converted to Bangla numerals.
- The test shop and the debug build are both called "GPOS Feature and Drivers Test" (the owner's
  word, 2026-12-02; before that the build was "Dev build"). Test paper names no real shop. Steps of the development screen are started with `posdev://run/<step>`, never by
  tapping at coordinates.
- After adding a native module or changing `codegenConfig`: delete `android/app/.cxx` once.
- A scan reaches the app only as the `onScan` event of `src/hardware.ts`, whatever read it. Never
  read a barcode from a text field. Keys of an external keyboard are taken in
  `MainActivity.dispatchKeyEvent` (`ScanInput`); the on-screen keyboard is never touched.
- The basket is priced whole at every change, with `priceLocally`. Never price one line alone.
- The drawer never opens without a record. On a sale the record is the sale; otherwise store a
  cash movement (`cashMovement` in `terminal.ts`) BEFORE calling `openDrawer`. `ok` from
  `openDrawer` means the command was given, not that a drawer opened. Never read or show whether
  the drawer is open: the device does not know.
- What should be in the drawer is `expectedCash` on the terminal and `ShiftService.summary` at
  the backend. A change to one is a change to both, and the two are compared on a device.
- Do not keep a second way of doing something with hardware that nobody saw work.
- Before firing hardware a person must watch (the drawer, the printer), tell him, and wait.
- You cannot pull a trigger or see paper: for a check that needs a hand or an eye, prepare it
  (a page of barcodes, a named button), ask the owner, then read the device's log.

### The till (chapter 16)

- A screen holds no rule. It reads `basket` (the store in `src/basket.ts`) and calls `src/till.ts`;
  it never adds money, stores a document or talks to hardware itself. A second layout uses the
  same two files.
- The order of a cash sale is `payCash` and nowhere else: stored and numbered, basket emptied,
  drawer, customer's screen, receipt (marked printed only on success), upload started and not
  waited for.
- An amount or quantity is text while it is typed and becomes whole poisha or thousandths by
  `parse` in `Keypad.tsx`. Never `parseFloat`.
- A count of the drawer is blind: never show the expected figure before the count is entered.
- Every control has a `testID`. Checks drive the screen by id (`uiautomator dump`, tap the middle
  of the control's bounds) and read its texts back; never by coordinates.
- Every word on a screen is in `src/ui/words.ts`, in English and Bangla.
- One sheet at a time (`modal`); while one is open, scans are dropped (`basket.hold`).

### Staff on the terminal (chapter 17)

- A PIN is written only through `pinColumns` (backend): the keyed hash and the offline proof
  together. Neither, and no PIN, ever leaves in an answer except the proof in `GET /pin/staff`.
- The backend's `PIN_PEPPER` never goes to a device, in any form.
- Who is at the till is `staff.session()`; what they may do is `staff.can(permission)`. A screen
  asks these; it never reads permissions from the database itself.
- Something a person may not do alone goes through `staff.approve` and the manager's id goes into
  the document as `approvedBy`. The backend decides again when the document arrives; the
  terminal's check is for the person at the till, not for security.
- A number about a device (how long, how many) is measured on the device before it is written
  into code or a comment.
- A long run of taps on a device goes to a log in the background and is read from there; never
  start a second run while one may still be going.

### Prices at the till (chapter 18)

- Whether something needs a manager is asked on the terminal with the backend's own function
  (`checkDiscountLimits`, and "was a price typed"), in `basket.needs()`. Never a second rule.
- A sale is made by `makeCashSale` only. With `ask` it is shown to the backend first: stored
  (written here as sent), `Refused` (nothing written, no number used), or no answer (written
  as sold). The sale's id is made before asking. Never raise the counter outside the transaction
  that stores a sale.
- A sale that is stored locally says `offline: true`. Never store a body that says
  `offline: false` unless the backend has already stored it.
- A sale carries `names`: what its lines were called. Receipts read them from the sale.
- A message for the cashier about a refusal comes from `packages/error-codes`, in their language.
- Rebuilding a package (`pnpm -w build:packages`) reloads the app on the device, like saving one
  of its own files.

### The connection (chapter 19)

- Only `sender.ts` decides WHEN to send or fetch. After making a document call `sender.kick()`;
  never call `upload()` from a screen or from `till.ts`.
- Never two rounds at once. Anything that sends goes through `round()`.
- How much is waiting, what was refused, how old the prices are: read from the database
  (`sender.get()`), never counted in memory.
- "Connected" means the backend answered, not that the device has Wi-Fi.
- A print at a sale is tried `PRINT_TRIES` times and then listed; nothing about a printer may
  delay or undo a sale.
- When a check on a device looks wrong, run `adb reverse --list` first: the forwarding drops by
  itself, and then the till is right to say there is no connection.
- Something staged (a failing printer, a slow backend) is called staged in the chapter document.

### Goods coming back (chapter 20)

- A refund is a document the terminal makes (`makeRefund` in `terminal.ts`), exactly like a sale:
  number from its own counter in the storing transaction, `offline: true`, sent by the queue.
- Refund amounts come from `refundAmounts` (the pricing package's `refundLine` on what the sale
  recorded). Never price a returned item, and never work out a refund in a screen.
- The order of a return is in `returns.ts`: recorded, then the drawer, then the paper. A screen
  calls `refund()` or `exchange()` and nothing else.
- An exchange makes the credit note first, made out to the new sale's id; then the sale with
  that id. Do not change the order: the queue sends in the order of making.
- What has come back already is the larger of this terminal's count and the backend's.
- While a sheet is open scans are dropped. The one exception is a receipt's code while the till
  asks "which sale?" (`basket.hold(on, receipts)`); it never changes the basket.
- A button a cashier needs while typing sits above where the keyboard comes up. Look at every
  new sheet on the handheld with the keyboard open.
- Sending key events to the device can open React Native's developer menu; a tap after that can
  switch Fast Refresh off. If a check fails oddly, restart the app before believing it.

### The rest of a sale (chapter 21)

- A parked sale is not a sale: no number, no stock, no report. It holds the cart, never prices
  or a manager's go-ahead; whoever brings it back prices it again.
- Parking and taking are documents like any other (`holdSale`, `heldGone` in `terminal.ts`);
  `held.ts` is the only place that knows a basket can be here or at the backend.
- "Who gets it" is decided by the backend's one conditional UPDATE. Never read, then write.
- Whether a buyer is required is `basket.buyerRequired()`, the backend's question with the
  shop's setting. No screen compares a total with a number.
- A weighed item has no quantity until it has a weight; a weighed line and an open line are
  never merged with another. An open line is never discounted.
- A scan is tried as: a product's barcode, a scale label, a receipt's code. In that order.
- A copied table that needs a new column on devices that already have it: add it in
  `migrate()` and forget the cursor. Never assume a fresh database.
- A list on the device draws only the rows on screen: a check reads what is visible.
- A jsonb column read through Drizzle gives text that looks like JSON back parsed. Where a value
  must stay text, give it back as its schema means it (`asStored` in the settings service).

### Payments at the till (chapter 22)

- What a payment by a method must carry is `entryFor` in `payment.ts`, by the method's TYPE.
  A screen shows its answer and never decides whether a payment is complete.
- Only cash is rounded and only cash gives change. Cash for less than what is left is whole
  coins. A payment that is not cash is never more than what is left.
- A sale's payments add up to its total to the poisha. Rounding lives on the cash payment.
- The invoice number is taken when the finished sale is stored, never when payment starts.
  So there is no void on this terminal; do not add one to "tidy up" an interrupted payment.
- From the first part taken until the sale is stored, the payment in progress is written down
  (`savePending`) at every change, and cleared when the sale is stored, cancelled, or the box is
  closed with nothing in it.
- Cancelling after money was taken is `abandon()`: a reason, the right to void or a manager's
  PIN, and a record through the queue. The POS never claims to have given money back.
- Buttons that finish a sheet stand in the sheet's `footer`, under the part that scrolls.
- Check scripts use `apps/pos/scripts/ui.sh` and `apps/backend/scripts/dev.py`, and start by
  restarting the app: Fast Refresh dies with the USB forwarding and old code looks like a bug.

### The handheld, and looking without selling (chapter 32)

- Which terminal the app is, and whether a counter or a handheld, is `terminalSerial()`,
  `deviceType()` and `client()` in `api.ts`. The kind is the backend's (the terminal's row),
  kept at sign-in. Never guess it from the hardware, and never write `POS_` or `'counter'`.
- A permission is asked with `staff.can('NAME')`: the prefix is `client()`'s.
- Stock documents exist on a handheld and in the back office, not at a counter. A cash drawer
  exists at a counter only.
- Looking is `floor.ts`: a price is `priceLocally` on a basket of exactly that thing; stock is
  shown twice, the terminal's copy and the backend's answer, never merged.
- A sheet that wants the scans takes them with `basket.take` and gives them back when it
  closes. While it has them the basket is not touched.
- Something said to the backend from the floor (sold out) never writes the local copy: a fetch
  brings it.
- Questions for the customer are written into `HANDOFF.md` and asked together at the end of
  development (the owner's word, 2026-12-02). Decide the reasonable thing and go on.

### Stock documents on the handheld (chapter 33)

- A stock document being written is `floordoc.ts`: one at a time, kept in `meta` at every
  change, with an id made when it is started. A screen calls it and decides nothing.
- It is sent by the person, with their PIN token, when there is a connection
  (`PUT /stock-documents/:id`). It is never a row of `documents`: the queue is for what the
  terminal makes offline.
- Not sent is not lost: the draft stays until the backend has stored it or a person discards it.
- A count on hold is at the backend; `resume` reads it back. The device's copy is a convenience.
- A field keeps a label when it is filled: a placeholder is not one.

### Orders, returns and paper on the handheld (chapter 34)

- Goods against an order and goods back to a supplier are two kinds of `floordoc.ts`'s one
  document. Against an order only the order's lines can arrive; a line with nothing did not come.
- What an order still waits for is read from the backend's answer, never subtracted on the device.
- What a stock document or a label looks like on paper is a function in
  `packages/documents/src/receipt.ts` returning blocks, with tests (`stockSummaryReceipt`,
  `shelfLabel`). A barcode is the block `{ t: 'barcode' }`; its bars are whole dots wide.
- A summary is printed from what was stored (`floordoc.Sent`), when a person asks for it.
- A device check puts the forwarding back (`ui.sh fix`) before every part: when it drops, the
  debug app loses Metro and draws the till afresh, and an open sheet is gone.

### What the hand tests of 2026-12-02 taught

- A terminal may not remember its shift (installed again, replaced). At closing it asks the
  backend for the figures (`figuresAtBackend` in `till.ts`), only when nothing of its own waits
  to be sent. `expectedCash` and `ShiftService.summary` must still say the same.
- The till reads the database as it draws: it draws again when a sync has finished (`synced`).
- A button says what it opens. A figure that can be changed can be tapped.
- Money goes back the way it came: a sale paid without cash offers that route first, at the
  sale's own figure. The cash-rounded figure is shown for cash only.
- A credit note has the head of the invoice it corrects.
- Paper is the owner's. Check a layout with `draw-sale` / `draw-credit`, stop prints with
  `fail-prints`, and print only what a person must hold.

### Customers and store credit at the till (chapter 36)

- Only `src/customers.ts` asks the backend about customers. They are never copied to the
  terminal; a sale never needs one and never waits for one.
- The basket holds the customer (`basket.setCustomer`). Their `creditBalance` there is what
  the backend last said: it limits what is offered, it decides nothing.
- Whether store credit may pay is `entryFor(..., credit)` in `payment.ts`, with a reason for
  every no. A screen shows the reason; it never decides.
- A sale that spends store credit is asked first (`ask`) or refused before a number is taken.
  When the ask gets no answer the sale is stored as sold, like every sale. Never undo a sale
  because no answer came: the request may have arrived.
- A balance on paper is the backend's answer, kept with the document (`answerText`) and read
  with `creditAnswer(id)`. Never add or subtract a balance on the terminal. No answer yet:
  the paper says the balance follows.
- A return as store credit is `refund({ asCredit })`: recorded, then `sender.settle` for at
  most a few seconds, then the paper. Only for a sale that has a customer.
- A scan is tried as: a product's barcode, a scale label, a receipt's code, a customer's card.
- Buttons of a sheet with more than one field stand in its `footer`: under two fields the
  handheld's keyboard covers them.
- In a check: a development link wakes the app, and waking makes the sender look. Send no
  link between stopping the backend and the tap that depends on it. The first field typed
  after the app starts is typed key by key (a burst loses keys while the debug build draws).
  A button's test id has no text: find a method's place in the box from the backend's list.

### Hand tests (the owner's rule, 2026-12-01)

- The owner's later word, the same day: the hand tests are done together in a chapter of their
  own, the last before the payment gateways. No chapter waits for them, and a hand-over names
  the rows a chapter added (the whole table is in its document and in `HANDOFF.md`). A session
  tests what it can itself as it builds, and the chapter document says what that was.

- What only a hand can check (a real scanner, a drawer, paper, a second device) is not left in
  prose. It is a row in the table "Hand tests waiting for the owner".
- That table and, after it, the questions for the customer are the END of every chapter
  document (the owner's word, 2026-12-03: both together, to be worked through before the
  payment gateways). Both are carried forward whole from the chapter before and added to, and
  both are in `HANDOFF.md`, where the build script takes them from. A hand test leaves only
  when the owner says he did it; a question only when the customer answered it.
- The message that hands a chapter over ends with the full table.

### A new session

- `HANDOFF.md`, section "For the session that takes over", says how the work is done on the
  owner's Mac: read it before the first command.
- A chapter document is built from a template with `scripts/chapter-doc.py`, never pasted by hand.

## The back office (`apps/web`, chapter 23)

- Next.js, in the workspace. It imports the shared packages and never copies their rules: an
  error's words from `@positive/error-codes`, money and quantities written by
  `@positive/documents`, amounts read and packs priced by `@positive/pricing`.
- The browser never talks to the backend and never holds the account token. A page's requests go
  through `/api/v1/…` (`src/app/api/v1/[...path]/route.ts`) by `api()` of `src/lib/api.ts`; the
  server side of a page uses `backend()` or `load()` of `src/lib/backend.ts`. Signing in, picking
  a shop or a language and signing out are `/api/session`. Only `src/lib/session.ts` reads the
  environment and names the cookies.
- A page holds no rule of the backend. It may check what a person typed before sending it (a
  name is missing, this is not an amount) with the shared functions; whether something is
  allowed, taken or changed is the backend's answer, shown beside the thing it concerns.
- Every change sends the version it loaded. After a change the page shows what the backend
  answered, or fetches again; it never patches its own copy. On `VERSION_CONFLICT`: say so and
  offer to load again; never merge.
- Every word on a page is in `src/lib/words.ts`, English and Bangla. Numbers go through
  `useWords()` (`money`, `quantity`, `rate`), which follows the shop's `format.*` settings.
- `can('PRODUCTS_EDIT')` decides what is offered, the page of a thing nobody may use says so
  (`NotAllowed`), and the backend decides again. All three, for every new page.
- An amount or quantity is text while typed and becomes poisha or thousandths by `parseMoney` and
  `parseQuantity`. Never `Number()` or `parseFloat` on money.
- Every control has a `data-testid` (the `id` of `Field`, `Pick`, `Button`). No `alert`,
  `confirm` or `prompt`: deleting asks on the button itself (`Remove`).
- A page works at 390 pixels wide: a wide table scrolls inside its own frame, the page never.
- What a page does is proven in `apps/web/e2e/` (Playwright, the installed Chrome, its own
  backend on `positive_test` and its own production build): every outcome a person can reach,
  each result read back from the backend through `World`. Use `test` from `e2e/world.ts`, which
  also fails on any error in the page. Never run it together with the backend's e2e tests.
- Before using something of Next.js, read its page in `node_modules/next/dist/docs/`.

### Importing a list (chapter 23)

- An import finds before it makes: by barcode, then by product name and variant name. A new
  kind of row (stock, a supplier, a customer) needs its own answer to "how is this found again",
  or it cannot be imported twice.
- An empty cell changes nothing. A row that cannot be used is left out with its field and a
  reason from `ROW_PROBLEMS`; it never stops another row, and the database is never the one to
  refuse it. A new reason gets its words in both languages and a case in the test that lists
  every reason.
- The check is the import run in the same transaction and rolled back. Never a second
  implementation that "validates".
- The page (`src/lib/sheet.ts`) reads a file and carries cells as text. It judges nothing.

### Stock on the web, opening stock, a wiped trial (chapter 24)

- A stock page only reads what `StockService.move` stored: the level, the average, the balance
  after a movement. It works out nothing. Quantities are written with their unit.
- A document written on the web has an id the page makes once (`crypto.randomUUID()` in state)
  and is sent by `PUT`; anything that changes stock asks once more on its button.
- An import gives opening stock only to a variant with no stock movement. Never let a list set
  a level that sales or counts have made: that is a stocktake's work, and it leaves a record.
- Opening stock goes through `StockService.move` on the run's one `opening` document. A check
  posts nothing; it counts.
- `StockService.erase` is the only code that removes rows of the ledger, only for an `opening`
  document, and only called by the wipe of a run that nothing else has touched. Do not widen it.
- Every part of one imported file carries the run's id (`importId`). What a run made must be
  findable by that id, or it cannot be wiped.
- Run `pnpm typecheck` before `pnpm test:browser`: the build the checks start type-checks the
  check files, and says only that the server did not start.
- A guess about why something is slow is tested by measuring. If the number does not move, the
  change comes out again.
- A control does nothing before the page's script has taken over: `Field`, `Pick`, `Button` and
  anything written by hand are disabled until `useReady()` says so. A plain form that needs no
  script (the search) is not.
- After many rows written at once the database must look at its tables again
  (`refreshStatistics` in the import, as a run doubles; never after every part).
- A slow statement is found by logging (`log_min_duration_statement`), not by adding an index on
  a guess. An index that did not change a measured time comes out again.
- A browser check that changes something by a request (the language) waits to see it changed
  before it opens another address.

### Staff, roles and the shop's settings on the web (chapter 25)

- From the web, whoever is not the shop's owner is there as an ENABLED employee or not at all
  (`context.guard.ts`). Never let a route answer a non-owner without one; never add a second
  place that decides it.
- A PIN or a password is typed and sent. No answer holds one, no field is ever filled with one,
  and the audit trail says only that it changed.
- A page of rows each saved by itself uses `useActs` (`src/ui/rows.tsx`), and keys a row by its
  id and version, so that a saved row is drawn from what the backend stored.
- A list a server page needs (the tabs of an area) lives in a file without `'use client'`.
- The settings page draws what `GET /settings` returns. A new key in `settings.registry.ts`
  gets its form in `SETTING_FORMS` and its words (`set_<key>`, `opt_<key>_<value>`); the browser
  check fails on a setting without a control.
- A rate is typed as a percentage and becomes basis points by `parseRate`. A third decimal is
  refused, never rounded. A fee has no default: an empty fee is an error.
- On an edit, null takes a detail away, a field that is not sent stays, an empty text is refused.
- A browser check waits for the page to say what happened ("Saved") before it reads the
  backend. A check that reads in the instant after a click fails on a slow machine.
- `allInnerTexts()` and `count()` do not wait. After a click that changes the page, expect
  something of the new page first (`toHaveCount`, `toHaveText`), then read. A check that
  passes alone and fails in the full run has usually read too early (chapter 39).
- A test must not look for a short pattern in text that holds random hex (ids, salts, hashes).

### Promotions and many prices on the web (chapter 26)

- Whether a promotion runs is the backend's `status`. No page compares a date with a clock.
- A promotion that has started is shown without a field that can be typed in. To change one:
  end it and make a new one (chapter 4's rule, now also the page's).
- A moment is typed in the shop's time and sent with Dhaka's offset (`fromDhaka` in
  `src/lib/prices.ts`), never in the browser's zone. A "now" a page starts from is passed from
  the server page, not worked out while drawing.
- Many prices at once: the page works out each new price once (`newPrice`), shows it, and sends
  the amounts with the price each replaces (`was`). The backend does no arithmetic on them and
  changes nothing if one moved. Never send "raise by 5%" to the backend.
- `newPrice` is a calculator for an edit, not a rule of a sale: it stays in `apps/web`. What is
  not a price (nothing, or less) is null and is never sent.
- A number in a comment is measured first ("slow", "fast" and "enough" are numbers too).
- Every backend test file has its own e-mails and shop codes: all files share one database.
- A check never asserts "if the request worked". It asserts, or the line is not there.

### Reports and files on the web (chapter 27)

- A table a page shows is made once, as cells (`src/lib/export.ts`): `ReportTable` draws it and
  `ExportButton` writes it. Never a second list of columns for a file.
- Money in a cell is `{ money: poisha }`. It becomes a number with decimals only in `fileCell`,
  on its way into a file; nothing is computed from that number.
- A report page arranges what the backend answered. The only sum a page makes is a foot row
  over a column of counts; totals of money are the backend's.
- The days of a report are in the address and are passed on as they are; what a day is, is the
  backend's `rangeOf`. A refusal of the days is said on the page, not thrown.
- A file of a list holds the whole filtered list (`allPages`), not the page on the screen.
- Checks of reports use the day in `e2e/trading.ts`; expected figures are worked out by hand
  before the check runs.

### Sales, invoices and reconciliation on the web (chapter 28)

- A sale and a return are read, never changed, by the back office. A page for one has no button
  that alters it.
- Names for a page (terminal, employee, lines of a return) are added in `get`/`list`. What a
  terminal is answered when it hands a document over is `stored`: do not add to it.
- The A4 invoice is a page with print styles (`.sheet`, `@media print` in `globals.css`). A new
  printed document is a new page with the same styles, not a PDF library.
- The reconciliation page sends the provider's file as text. Only `statement.ts` reads amounts.
- A browser check that clicked a link waits to see the page it leads to before reading it.

### Purchasing (chapter 30)

- Goods come into the shop one way: a stock-in document. Receiving against an order writes one
  (`PurchasingService.receive` calls `StockDocumentService.put`); never a second way.
- What must be stored with a stock document or not at all goes into `put`'s fourth argument
  (`also`), which runs once inside the document's transaction. Never a second transaction.
- A receipt is sent under an id the page made (`PUT /purchase-orders/:id/receipts/:receiptId`).
  The same id again changes nothing.
- Only a draft order is changed. A state changes by one conditional UPDATE that names the
  states it may leave. An order of which anything arrived is never cancelled.
- The order's cost is what was expected; the stock is valued at what arrived.
- An order's number is the shop's next, found without locking the shop: the unique constraint
  refuses a second and the loop takes the next.

### Supplier returns and what to order (chapter 31)

- Goods leave to a supplier one way: a stock-out document, with the return's row stored in its
  transaction (`SupplierReturnService.put`). The amount owed is read from the document's value;
  no cost comes from a page.
- The supplier of a product is `product_suppliers`, beside the catalogue. Never a column of
  `products`: setting it must not raise a revision or reach a terminal.
- The list of what to order (`ReorderService.suggestions`) only reads. "Low" is the stock
  list's rule; what sold is stored sale lines over `rangeOf` days; refunds are not taken off.
- Nothing is suggested while any of it is on a draft or sent order. A draft from the list is
  made by `PurchasingService.createOrder`, nowhere else.
- Before naming a tab or a button, look for a check that finds something by that name.

### Customers and store credit (chapter 35)

- A customer's store credit changes only in `StoreCreditService.change(tx, ...)`: ONE update
  of `customers.credit_balance` and one row of `store_credit_entries` carrying what the update
  returned, inside the transaction of the sale or credit note that causes it. Never read a
  balance and then write it; never write the balance or the ledger alone.
- That update is the last row a transaction locks (after the sale's row and the stock rows).
  It is the customer's row, so a sale without store credit never waits for it.
- Whether a balance covers a sale is decided by that update and nowhere before it.
- Store credit is spent by a payment whose method has the type `store_credit`, and it is always
  the credit of the customer on the sale: a payment never names whose. It is given by a refund
  route of that type (the SALE must have the customer) or by an adjustment with a reason.
  It is never sold.
- Spending needs the backend. An offline sale that arrives paid with store credit is stored
  as sold, flagged, and takes the credit even below zero. The till offers store credit
  only while the backend answers, and asks before it sells (chapter 36).
- A phone number is stored as `normalisePhone` gives it; a card code as `formatCustomerCode`
  (`packages/documents`). Both sides use these and nothing else.
- A customer belongs to a GROUP (chapter 37); an entry of the ledger records the shop it
  happened in.
- In a subquery written with `sql`, name the outer table in full (`"customers"."id"`): Drizzle
  writes `${table.column}` there without its table.
- The back office makes every file from the tables on the page (`lib/export.ts`). Do not add
  an export to the backend for a page.

### Two shops of one owner (chapter 37)

- The shops of one owner are a group: `shops.group_id`, the id of the owner's first shop. It is
  set when a shop is made (`ShopService.create`) and asked with `ShopRepository.groupOf`.
  Never work a group out from `account_shops` at a request. Anything that inserts a shop
  without `ShopService` (a seed, a script) must name the group.
- Customers, their phone, their card code and their store credit are the group's. Find a
  customer by `group_id`, never by `shop_id`; `shop_id` on a customer or a ledger entry only
  says where. `StoreCreditService.change` takes both.
- Everything else is still one shop's: catalogue, prices, stock, costs, sales, numbers, staff,
  settings. A document of one shop is not opened from the other (the ledger's `here`).
- The owner's view (`OwnerService`) has no SQL of its own: each shop's figures are that shop's
  own reports, and "together" is their sum. Only counts and money are added.
- A route that is about all of an owner's shops is asked without a shop and decided by
  `account_shops.is_owner`, not by a permission.
- A figure in a check is worked out by hand BEFORE the check runs, with the engine's rounding
  (the first of three takes the share rounded down), and when the page disagrees, find out
  which of the two is wrong before changing either.

### The shared product list (chapter 38)

- The owner's list is the catalogue of the owner's first shop (the shop whose id is the
  group's id). There is no other copy and no page that edits "the list" apart from that shop.
- A shop's row is tied to the list by `source_id` (products, variants, categories, units).
  Only a push writes it. Never match two shops' products by name; a product not yet tied is
  matched once, by a barcode, and only when the barcodes lead to one untied product.
- What a push decides is `PushJob` (`owner/push-job.ts`), which has no database in it. A check
  and a push run the same job; anything new a push should do is decided there, and written by
  `CataloguePushService.apply`, never decided in the service.
- A push writes into a shop only through that shop's `CatalogueWriter.write`, in slices, with
  the task's row updated in the same transaction. It writes only fields that differ: a push
  that changes nothing opens no transaction and moves no revision.
- Never pushed: stock, costs, promotions, suppliers, settings, payment methods. A VAT item a
  shop has is never changed by a push; one it lacks is made.
- Nothing a push meets is deleted. What left the list goes off sale.
- A task is started by `PUT` under an id the page made, and worked on after the answer. A
  test waits for it by asking for the task until it is no longer running; it never sleeps a
  fixed time and never reads the shop before the task says done.
- Two rows made in one request have the same `created_at`: anything listed in "the order they
  were made" is then in the order of random ids. Sort what a person or a test will read.
- Stopping a finishing run: stop its children too (see `HANDOFF.md`, "Waiting right now").

### Transfers between the shops (chapter 39)

- A transfer is one row (`stock_transfers`) for the whole journey: `in_transit`, `received` or
  `cancelled`. Its stock moves go through `StockService.move` with the transfer's id as the
  document: `transfer_out` from the sender on send (and back, with a plus, when taken back),
  `transfer_in` into the receiver on receipt. Never write a level, a batch or a movement beside it.
- The state changes by one `UPDATE ... WHERE status = 'in_transit' RETURNING`, the first
  statement of the transaction. The request that gets no row back changes nothing and is
  answered from what is stored.
- Cost and batches are written on the line when the goods leave and used as written when they
  arrive. Nothing is looked up again on receipt.
- The same product in two shops is the row tied to the same row of the owner's list:
  `source_id ?? id` on both sides (`TransferService.send`). Anything else that crosses from
  one shop to another (a return at the other shop) finds its product the same way.
- The receiver answers every line; the page never fills in what arrived by itself.
- What is on the way is in no shop's stock. A figure for the owner that adds up stock adds
  what is on the way, or says that it does not.

### Returns and money between the shops (chapter 40)

- The same product in another shop is asked of `counterparts` (`stock/counterpart.ts`), with
  the database or the transaction it is called in. Never a second query that matches products.
- A return of another shop's sale is this shop's credit note in every way; only
  `refunds.other_shop_id` says the sale is the other's. The sale is never touched and the
  other shop's reports do not change.
- Money for another shop's sale goes back in cash, as store credit or into an exchange. The
  till needs no rule for it: such a sale's payments carry no method id.
- Its goods enter this shop's stock on this shop's variant at the cost the sale line recorded
  (`mulDiv(cost, 1000, quantity)`). A product not here goes through `wrongHere`: refused by
  name, or flagged with no stock moved.
- What the shops owe each other is `SettlementService`, which only reads: credit notes with
  `other_shop_id`, and `creditCrossings` over the ledger (oldest credit first, no database in
  it). Nothing is marked settled. A page adds none of its figures.
- An answer other code reads keeps its shape: a new fact goes on the rows it is true of
  (`takenBackAt`, only on a credit note another shop wrote), and the whole e2e suite is run
  before a new test file is believed.
- On the till, "the backend said there is no such sale" (null) and "nobody answered"
  (`NoAnswer`) are different words on the screen.
- A transfer on the handheld is a kind of `floordoc.ts`'s one document. Arriving: the lines
  are the transfer's, each unanswered until scanned or typed (a dash, never a 0 nobody
  typed); a scan beyond what was sent changes nothing; what was short is the backend's answer.
- A device check holds the screen upright while it runs and gives auto-rotate back.

### Push and release (chapter 41)

- A message from the broker only wakes the terminal. `push.ts` hears and calls `sender.wake(action)`;
  nothing but `action` is ever taken from a message, and nothing from a message is written to the
  database. What changed is fetched from the backend. The five-minute clock stays.
- A new `action` in `PushService` gets its entry in `PARTS` (`apps/pos/src/sender.ts`). A word
  the app does not know fetches everything.
- `packages/push` has no runtime dependency and nothing of Node, like `packages/pricing`. Its
  tests talk to the real brokers of `docker compose` (the open one and the one with accounts).
- Who may hear a shop is the broker's to enforce: `BrokerAccounts` makes one account per shop.
  Anything new that talks to Mosquitto's plugin is tested against the plugin, not a stand-in.
- A terminal signs in as itself (`PUT /terminals/:id/activation`). No password of a person is
  in the app or kept on a device. The borrowed owner's sign-in exists under `__DEV__` only.
- Who a terminal is (`terminalSerial`, its counters, its documents) is never forgotten or
  changed while it holds counters or documents. Setting up changes the sign-in; it makes a device
  another terminal only when the device has made nothing.
- A signed-out terminal's documents wait (`TERMINAL_SIGNED_OUT` is in the outbox's `WAIT`).
- A version is written in a `package.json` and read from there (Android's name and code, the
  app, the backend, the back office). Versions are compared with `packages/documents`'
  `isOlder`, never as text.
- What the app does at its start is `boot.ts`. The development screen exists under `__DEV__`
  only; nothing a terminal needs may live in it.
- A release build is signed by a key named from outside the repository (`POSITIVE_RELEASE_*`)
  and talks only over TLS, except to `localhost`. Never commit a keystore, a `.env`, or a
  secret in a workflow file; never write to the owner's AWS account outside `positive/` in
  his bucket.
- What production runs is `infra/production/`. A new setting of the backend is added to
  `env.ts`, `.env.example`, the compose file and `infra/production/.env.example` together.
- CI (`.github/workflows/ci.yml`) runs what the finishing run runs. A new package's tests are
  added to both.
- Android's log joins identical lines: a `POSITIVE_` line that can repeat carries a number.
- Removing the USB forwarding does not end an open connection: a check that needs "no
  connection" waits until the till says so.
- A full-screen form makes room for the keyboard itself (`Setup.tsx`): the window is not
  made smaller for it.

### Paper and pictures (chapter 29)

- A template is options to the receipt functions (`ReceiptOptions.layout`), never a second way
  of making a paper. Something new a shop may change is a field of `Template` and a named place
  in the function, with a test for the line appearing and for it not appearing.
- A line a shop may switch off is in `TEMPLATE_FIELDS` (`packages/documents/src/template.ts`).
  Never add one the law wants: the shop's name, address and BIN, the number, the date, the
  lines, VAT, the totals.
- No row in `receipt_templates` is the system's template. Never seed rows for it.
- A picture's bytes are reached only through `PictureStore` (`put`, `get`, `remove`), under
  `positive/<shop code>/<id>.<ext>`. The objects are private and read through the backend.
  No call about the bucket itself and no listing. Tests use the folder (`PICTURE_STORE=disk`);
  nothing a test does may reach the bucket.
- What a file is, is read from its bytes (`pictureInfo`). A picture never changes under its
  id: another picture is another id.
- An upload is judged, then kept, then written down. An object is removed after its row.
- On the terminal, paper is `src/paper.ts`, reading the copy `paper` that only `syncPaper`
  writes. A picture is a file the native side keeps. Nothing at a print waits for the network,
  and nothing about a picture may stop a receipt: one that cannot be opened is left out.
- What prints by itself and in how many copies is `paper.rules()`. A sale's receipt goes
  through `printSaleByRule`. "On request" is `printed = 2`, never listed as not printed.
  Further copies follow only a first copy that came out.
- `SETTINGS_EDIT` exists for a counter and the web. A handheld looks and does not change.
- In a device check: Metro's forwarding stays when the backend's is removed; the simulated
  second screen (`overlay_display_devices`) lies over the top of the till, so switch it off
  before tapping there; do not close a terminal's shift from the computer while the device
  is to go on selling.
- Before writing a requirement's number into a comment or a document, find it in the
  requirements.

## Pricing

- Every price, discount and VAT amount is computed by `packages/pricing` and nowhere else. The
  backend prices through `PricingService.price(shopId, cart)`; it has no pricing rules of its own.
- `packages/pricing` has no runtime dependencies and uses no Node-only API: it must run inside the
  Android app. It never reads the clock; the time of a sale is `cart.at`.
- A change to a pricing rule raises `ENGINE_VERSION`, and `golden/cases.json` is regenerated
  (`pnpm --filter @positive/pricing golden`) and its diff read before committing.
- Shared packages are imported from their `dist/`. Backend scripts start with
  `pnpm -w build:packages &&`; a new package under `packages/` is picked up by that script.

## Sales and anything else that happens at a terminal

- The terminal makes the record (a sale, a shift, a cash movement) with an id of its own, and
  hands it over with `PUT /<things>/<id>`. The handler first looks for that id and, if it is
  there, answers with what is stored. No `Idempotency-Key` on these routes.
- The body carries `employeeId` and `offline`. Check the actor with `ActorService.check`, not
  with `@RequirePermission`: the guard only knows who is at the terminal now.
- When a check fails, look once more whether this very document was stored meanwhile by a copy of
  the same request, and answer with it (`submit()` wraps `checkAndStore()` for this).
- A test that fails once in many runs is a bug until proven otherwise. Find the cause; do not rerun.
- `offline: false`: a failed check refuses the request and stores nothing. `offline: true`: the
  record is stored exactly as sent and the failure becomes a flag. In `SaleService.submit` that
  choice is the function `wrong()`; a new check goes through it.
- A stored sale is never updated, except its review fields. What happens to it later is stored
  beside it.
- Storing a sale takes no lock that another sale could wait for: inserts only. Uniqueness comes
  from indexes.
- Totals of a shift are computed when asked, never stored.

## Reports and anything that says "today"

- A report only reads. It adds up what sales, refunds, payments and stock movements stored;
  it never prices, taxes or costs again. A number a report needs and cannot find stored is a
  missing column in the chapter that stores, not a calculation in the report.
- A day is a calendar day in Dhaka. Ranges come from `rangeOf` in `reports/range.ts`, as
  `>= start and < end`. A sale belongs to the day it was sold; refunds are their own figures.
- Reports are computed when asked. Before adding a summary table, run `pnpm report:timing`.
- A test must pass at any time of day. "Ten minutes ago" may be yesterday; take days from the
  data the test made, not from the clock.

## Stock

- Stock changes only through `StockService.move(tx, ...)`, inside the transaction of the document
  that causes it. It writes the ledger row and the level together.
- Never read a level and then write it. Change it in one statement (`quantity = quantity + x`),
  or lock the row first (`.for('update')`) as the stocktake does.
- Rows are taken in sorted order of variant id (`move()` does it), so transactions cannot wait
  for each other in a circle.
- Inside a transaction every query goes through `tx`. Never `this.db`, and never a service that
  uses it (settings, permissions, PIN approvals): read those before the transaction starts.
- Levels may be negative. Cost is the moving average, changed only by stock coming in at a cost.

## Refunds

- A refund is its own document (a credit note, `refunds`), made on the terminal like a sale. The
  sale is never touched; what has come back is the sum of its refunds.
- Refund amounts come from `refundLine` in `packages/pricing`, on both sides, from the sale's
  stored lines. Never price returned goods again.
- Counting what is left of a sale and storing the refund happen in one transaction that first
  locks that sale's row (`select ... for update`). Never a wider lock.
- Calls to the provider that move money carry a key of ours (the row's id), so a retry cannot
  pay twice.
- An exchange is a refund plus a sale, joined by an exchange credit; there is no third document.

## Payments

- A payment names its method by id. What it must carry is decided by the method's type, in
  `SalePaymentService.prepare`; a new type is a new branch there and a new value in `METHOD_TYPES`.
- The amounts of a sale's payments add up to its total exactly. Cash rounding is recorded on the
  cash payment (`rounding`) and never changes the sale. Rounding and fee arithmetic come from
  `packages/pricing/src/payment.ts`, on both sides.
- The fee rate is copied onto the payment when the sale is stored. There is no default fee rate.
- Nothing outside `payments/provider/` knows which provider it talks to: only the
  `PaymentProvider` interface. A status of a provider payment changes only in
  `ProviderPaymentService.refresh`, on the provider's word.
- A payment row may be updated only in its settlement fields (`actualFee`, `net`, `settledAt`,
  `reconciliationId`), by reconciliation.
- Read amounts from text (CSV, forms) as text into poisha; never through a floating-point number.
  The function is `parseMoney` in `packages/pricing` (chapter 23); do not write another.

## Design rules from the requirements that code must not break

- The terminal prices and numbers every sale; the backend checks. Online, a mismatch is rejected
  before payment; a sale already paid offline is stored as sold and flagged, never dropped.
- The terminal is the only issuer of its invoice numbers (shop code, terminal code, fiscal year,
  serial). The backend checks for gaps and repeats; it never assigns them.
- A refund is calculated from the values recorded on the original sale, never re-priced.
- No lock that makes a whole shop's sales wait in line. (Catalogue edits do serialise per shop;
  selling never takes that lock.)
- Every creating request carries a unique key and is safe to repeat.

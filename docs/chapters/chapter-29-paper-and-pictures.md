# Chapter 29: The shop's paper and pictures

Until now every shop's receipt looked the same, every terminal printed one of everything, and the customer's second screen was blank between sales. This chapter lets a shop put its logo, its own lines, a picture and a code on its paper and take off the lines it does not want; say per group of terminals which paper prints by itself and in how many copies; and show pictures to the customer while nothing is being sold. All of it is set in the back office, reaches a terminal within a second, and is the terminal's own from then on: it prints and shows the same with no connection.

Tag `ch29`. One migration (`0018_paper`), thirteen routes, two pages and one changed in the back office, one sheet on the till, three native functions on the device, one setting.

**How to read this chapter.** Docker, Google Chrome, and for step 29.12 a Sunmi on the cable (here the V2s: model V2sNC_GL, the development shop's handheld T4). By the owner's word of 2026-12-03 the chapter was built with the V2s alone: what only the D3 can show (pictures on a real second screen, 80 mm paper, the cutter between copies) is in the hand-test table, rows 64 to 71.

```bash
git diff --stat ch41 ch29
git show ch29:packages/documents/src/template.ts
```

Paths in steps 29.3 to 29.7 are inside `apps/backend/`, in 29.8 inside `apps/web/`, in 29.9 to 29.11 inside `apps/pos/`, unless they start with another top folder.

**What the requirements ask for here**

| Requirement | Step |
| --- | --- |
| Section 7.1: "Each document has a system template for 80 mm and for 58 mm; the shop edits its own copy: logo, header and footer text, fields on or off, a picture or QR code at the foot" | 29.1, 29.2 (what a template is), 29.5 (stored), 29.8 (edited), 29.10 (printed) |
| WS-101: receipt stations | 29.1 (the rules), 29.5, 29.8, 29.11 (the till follows them) |
| WS-102, WS-103: templates and an editor for 80 mm and 58 mm | 29.8 |
| WS-104: the customer's display: idle pictures and a payment background | 29.4, 29.8 (the pictures), 29.9 (the screen), 29.12 (on a simulated display; on the D3: hand test 64) |
| POS-205: receipt template on the terminal: fields on and off, logo, test print | 29.11 (the test print itself: hand tests 65 and 66) |
| POS-213: store information: the logo | 29.4, 29.8 |
| Section 7.2: the sales receipt "at settlement, automatic or on request" | 29.11 |
| PL-002: a change reaches every device | 29.6 (a new word, `paper.changed`), 29.10, 29.12 |

**The decisions**

1. **A template is not a second way of making a receipt.** `saleReceipt`, `creditNoteReceipt` and `shiftReceipt` still make every block. A template is six values handed to them as `layout`: print the logo or not, lines for the head, lines for the foot, which optional lines to leave out, a picture at the foot, a code at the foot. So a receipt with a template is tested by the tests receipts already had, plus one per new line of paper.
2. **What the law wants on the paper cannot be switched off.** The lines that can are a list per document in `packages/documents` (`TEMPLATE_FIELDS`); the backend refuses any other name, and the pages draw their ticks from that list.
3. **No row means the system's template.** A shop that never opens the page has no rows in `receipt_templates`, and its paper is what it was, with one change: the system's template prints the logo, so a shop that uploads a logo sees it on its receipts without touching a template.
4. **A station is rules, not a printer.** Which of the three papers print by themselves and in how many copies. A terminal belongs to one station or to none; with none it follows the shop's old switch "print the receipt by itself" (`selling.auto_print_receipt`, which the app never read until now).
5. **Pictures are private.** They are in the owner's bucket under `positive/<shop code>/<id>.png` (or `.jpg`), written and read by the backend only. A browser and a terminal get a picture from the backend, which knows they belong to the shop. Nothing about the bucket was changed: no policy, no public access. (The note taken on 2026-12-03 said "public read for that folder"; that would have needed a bucket policy written with a key that can do everything, for no gain: every reader already has a way in.)
6. **The store is behind three verbs** (`put`, `get`, `remove`): the bucket in production and on the owner's Mac, a folder in tests and for anyone without a bucket.
7. **What a file is, is read from the file.** Its first bytes say PNG or JPEG and how large; a name or a `Content-Type` is not believed. Anything else is refused.
8. **A picture never changes under its id.** A new logo is a new row and a new object. So a terminal that holds a picture never asks for it again, and a browser may keep it for a year.
9. **One small feed, whole.** `GET /paper/current` answers the asking terminal with its station's rules already resolved, the six templates and the list of pictures. The terminal replaces what it had and fetches only the pictures it does not hold.
10. **On the device a picture is a file**, kept by the native side in the app's own folder; a receipt names it by path and the customer's screen is handed the list. The receipt's picture is turned into black dots on the device (the printer has no grey).
11. **A sale's receipt "on request" is not a failed print.** Nothing is tried, the sale is marked so (`printed = 2`), and it never joins "Receipts not printed".

## Steps

| Step | What | Where |
| --- | --- | --- |
| 29.1 | What a shop may change: templates, station rules, picture kinds | `packages/documents/src/template.ts` |
| 29.2 | The receipt functions take a layout; a picture is a block | `packages/documents/src/receipt.ts`, `sample.ts` |
| 29.3 | Seven refusals, six settings, and the store behind three verbs | `packages/error-codes`, `src/config/env.ts`, `paper/picture-store.ts` |
| 29.4 | Three tables and a column | `paper/schemas/paper.schema.ts`, migration `0018_paper` |
| 29.5 | Pictures, templates and stations at the backend | `paper/picture.service.ts`, `paper/paper.service.ts` |
| 29.6 | The routes, a body that is a file, the feed, the word | `paper/paper.controller.ts`, `app.setup.ts`, `push.service.ts`, `terminal.service.ts` |
| 29.7 | Every outcome, as a test | `test/paper.e2e-spec.ts` |
| 29.8 | The back office: Pictures, Paper, a station per terminal | `apps/web` |
| 29.9 | The device: a picture as a file, as dots, and on the second screen | Kotlin, `src/native/NativeHardware.ts`, `src/hardware.ts` |
| 29.10 | The terminal fetches and holds | `src/db.ts`, `src/sync.ts`, `src/paper.ts`, `src/sender.ts` |
| 29.11 | The till prints by the rules, and shows the paper | `src/receipt.ts`, `src/till.ts`, `src/returns.ts`, `src/template.ts`, `src/ui/Till.tsx` |
| 29.12 | On the device | the V2s |
| 29.13 | Production | `infra/production/` |

## 29.1 What a shop may change

**Why.** Three programs must agree on what a template is: the backend that checks what a shop saved, the back office that draws it beside the form, the terminal that prints it. So it is written once, in the package all three import, before any of them.

```bash
# packages/documents/src/template.ts, then export it from src/index.ts
pnpm -w build:packages
```

```ts
// What a shop may change about its paper, and where its documents print (chapter 29;
// section 7.1 of the requirements: "the shop edits its own copy: logo, header and footer text,
// fields on or off, a picture or QR code at the foot").
//
// A template is not a second way of making a receipt. The functions in receipt.ts still make
// every block; a template only tells them what to add (a logo, lines of text, something at
// the foot) and which of the lines that are NOT required may be left out. Both sides read this
// file: the backend to check what a shop saved, the terminal and the back office to draw it.

export const TEMPLATE_DOCUMENTS = ['sale', 'credit_note', 'shift'] as const;
export type TemplateDocument = (typeof TEMPLATE_DOCUMENTS)[number];
export const TEMPLATE_PAPERS = [58, 80] as const;

// The lines a shop may switch off, per document. Everything else stays: the shop's name,
// address and BIN, the number, the date, the lines, VAT and the total are what makes the
// paper a VAT invoice or a credit note (TAX-01, TAX-03, TAX-06), and a shift report without
// its figures is no report.
export const TEMPLATE_FIELDS = {
  sale: ['phone', 'cashier', 'customer', 'code', 'thanks'],
  credit_note: ['phone', 'cashier', 'customer', 'signature'],
  shift: ['cashier', 'others', 'signature'],
} as const satisfies Record<TemplateDocument, readonly string[]>;

export const TEMPLATE_TEXT_MAX = 300; // characters of a header or a footer
export const TEMPLATE_QR_MAX = 300; // characters a code at the foot may hold

// A template as it is stored and edited: pictures by their id.
export interface Template {
  logo: boolean; // print the shop's logo at the head, when the shop has one
  header: string | null; // under the shop's own lines
  footer: string | null; // the last words on the paper
  hidden: string[]; // of TEMPLATE_FIELDS[document]
  footPictureId: string | null;
  footQr: string | null; // a code at the foot: a link, a page, a payment address
}
// The system's template: what a document looks like until the shop saves its own.
export const SYSTEM_TEMPLATE: Template = { logo: true, header: null, footer: null, hidden: [], footPictureId: null, footQr: null };

// A template as the receipt functions take it: pictures as something the drawing side can
// open (a file on the terminal, an address in the browser). This file never looks inside.
export interface Layout {
  logo?: string | null;
  header?: string | null;
  footer?: string | null;
  hidden?: readonly string[];
  footPicture?: string | null;
  footQr?: string | null;
}
export function layoutOf(t: Template, src: (pictureId: string) => string | null | undefined, logoId: string | null | undefined): Layout {
  return {
    logo: t.logo && logoId ? src(logoId) ?? null : null,
    header: t.header, footer: t.footer, hidden: t.hidden,
    footPicture: t.footPictureId ? src(t.footPictureId) ?? null : null,
    footQr: t.footQr,
  };
}

// ---------- stations (WS-101) ----------
// A station says which of the till's documents print by themselves and in how many copies.
// A terminal belongs to one station, or to none: then these rules apply.
export interface StationRules {
  sale: { auto: boolean; copies: number }; // auto off: the receipt prints when asked for
  credit_note: { copies: number }; // always printed: the customer signs it
  shift: { copies: number }; // 0: no paper at the end of a shift
}
export const STATION_COPIES_MAX = 3;
export const systemStation = (autoPrint = true): StationRules => ({ sale: { auto: autoPrint, copies: 1 }, credit_note: { copies: 1 }, shift: { copies: 1 } });

// ---------- pictures ----------
// What a shop's picture is for. One logo and one payment background; several of the others.
export const PICTURE_USES = ['logo', 'receipt', 'display_idle', 'display_payment'] as const;
export type PictureUse = (typeof PICTURE_USES)[number];
export const PICTURE_LIMITS: Record<PictureUse, { count: number; bytes: number }> = {
  logo: { count: 1, bytes: 512 * 1024 },
  receipt: { count: 10, bytes: 512 * 1024 },
  display_idle: { count: 10, bytes: 2 * 1024 * 1024 },
  display_payment: { count: 1, bytes: 2 * 1024 * 1024 },
};

// What kind of picture these bytes are and how large, read from the file's own first bytes
// (never from its name or from what the sender called it). null: not a PNG or a JPEG.
export function pictureInfo(b: Uint8Array): { type: 'image/png' | 'image/jpeg'; width: number; height: number } | null {
  const u16 = (i: number) => (b[i]! << 8) | b[i + 1]!;
  const u32 = (i: number) => ((b[i]! << 24) | (b[i + 1]! << 16) | (b[i + 2]! << 8) | b[i + 3]!) >>> 0;
  // PNG: eight fixed bytes, then the IHDR chunk with width and height.
  if (b.length >= 24 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v) && b[12] === 0x49 && b[13] === 0x48 && b[14] === 0x44 && b[15] === 0x52) {
    const width = u32(16), height = u32(20);
    return width > 0 && height > 0 ? { type: 'image/png', width, height } : null;
  }
  // JPEG: segments, each with a marker and a length; the size is in the first "start of frame".
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null;
      const marker = b[i + 1]!;
      if (marker === 0xff) { i++; continue; } // padding
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const height = u16(i + 5), width = u16(i + 7);
        return width > 0 && height > 0 ? { type: 'image/jpeg', width, height } : null;
      }
      i += 2 + u16(i + 2);
    }
  }
  return null;
}
```

**Notice.** `Template` holds pictures by id (what is stored and edited); `Layout` holds them as something the drawing side can open. `layoutOf` is the only bridge, and takes the function that turns an id into a place: a file path on the terminal, an address in the browser. `pictureInfo` reads a JPEG's size from its first "start of frame" segment, skipping the others by their lengths; it never decodes anything.

**Check.**

```bash
pnpm --filter @positive/documents test
```

```text
Test Files  5 passed (5)
Tests  67 passed (67)
```

## 29.2 The receipt functions take a layout

**Why.** Decision 1: the template changes what the existing functions put out, in a few named places, so everything else about a receipt stays tested as it was.

One new block, `{ t: 'picture', src, width? }` (`width` in hundredths of the paper), and one new option:

```ts
export interface ReceiptOptions {
  paper: 58 | 80;
  language: 'bn' | 'en' | 'both'; // LOC-01: the shop picks
  numerals: 'western' | 'bangla'; // LOC-04
  grouping: 'thousands' | 'lakh'; // LOC-05: 100,000 or 1,00,000
  layout?: Layout; // the shop's own template for this document and paper (chapter 29); none: the system's
}

// What a template adds at the head and at the foot of a paper, the same for every document.
const shown = (o: ReceiptOptions, field: string) => !o.layout?.hidden?.includes(field);
const logo = (o: ReceiptOptions): Block[] => (o.layout?.logo ? [{ t: 'picture', src: o.layout.logo, width: o.paper === 80 ? 50 : 60 }] : []);
const header = (o: ReceiptOptions): Block[] => (o.layout?.header ? [{ t: 'text', text: o.layout.header, align: 'center', size: 's' }] : []);
function foot(o: ReceiptOptions): Block[] {
  const b: Block[] = [];
  if (o.layout?.footPicture) b.push({ t: 'picture', src: o.layout.footPicture, width: 80 });
  if (o.layout?.footQr) { b.push({ t: 'feed', lines: 1 }); b.push({ t: 'qr', value: o.layout.footQr, px: o.paper === 80 ? 180 : 150 }); }
  if (o.layout?.footer) b.push({ t: 'text', text: o.layout.footer, align: 'center' });
  return b;
}
```

**Notice.** Without a `layout` every one of these answers "nothing" or "shown": a caller that passes none prints exactly what it printed before the chapter. In `saleReceipt` the shop's own footer takes the place of "Thank you" (`if (!o.layout?.footer && ...)`), so a shop does not have to switch one off to write the other.

**Written around it.**

| File | What to notice |
| --- | --- |
| `receipt.ts`, `saleReceipt` | `logo(o)` first, `header(o)` after the BIN, `shown(o, 'phone' \| 'cashier' \| 'customer' \| 'code' \| 'thanks')`, `foot(o)` before the last words |
| `receipt.ts`, `creditNoteReceipt`, `shiftReceipt` | the same four helpers; their own optional lines (`signature`, `others`) |
| `sample.ts` | one made-up sale, credit note and shift (`TEST-T0-2627-000000`), so the back office's preview and the terminal's test print show the same paper |
| `test/template.spec.ts` | 14 tests: each helper's line appears and disappears, a hidden required line is still printed, `pictureInfo` on a PNG, a JPEG, a GIF and a text |

## 29.3 Refusals, settings, and the store

**Why.** Before a service can refuse, the refusal needs its words; before it can keep a file, it needs somewhere to keep it that tests can replace.

```bash
pnpm --filter @positive/backend add --save-exact @aws-sdk/client-s3@3.1184.0
```

```ts
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { env } from '../../../config/env.js';

// Where the bytes of a shop's pictures are kept. Nothing outside this file knows whether that
// is a bucket or a folder: only these three verbs. A key is `positive/<shop code>/<id>.<ext>`,
// made by PictureService; a store never invents one and never lists.
export interface PictureStore {
  put(key: string, bytes: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer | null>; // null: there is no such picture
  remove(key: string): Promise<void>; // removing what is not there is not an error
}
export const PICTURE_STORE = Symbol('PICTURE_STORE');

// The owner's bucket. The objects are private: a picture is read through the backend
// (GET /pictures/:id/content), by someone the backend knows to belong to the shop. So nothing
// about the bucket itself is changed, no policy and no public access, and the key in use only
// ever needs to put, get and delete under positive/.
export class S3PictureStore implements PictureStore {
  private readonly s3 = new S3Client({ region: env.AWS_REGION!, credentials: { accessKeyId: env.AWS_ACCESS_KEY_ID!, secretAccessKey: env.AWS_SECRET_ACCESS_KEY! } });
  private readonly bucket = env.S3_BUCKET!;

  async put(key: string, bytes: Buffer, contentType: string) {
    await this.s3.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: bytes, ContentType: contentType }));
  }
  async get(key: string) {
    try {
      const r = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      return Buffer.from(await r.Body!.transformToByteArray());
    } catch (e) {
      if ((e as { name?: string }).name === 'NoSuchKey') return null;
      throw e;
    }
  }
  async remove(key: string) {
    await this.s3.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
}

// A folder on this machine: development without a bucket, and every test.
export class DiskPictureStore implements PictureStore {
  constructor(private readonly dir = env.PICTURE_DIR) {}
  private path(key: string) {
    // A key is made by us from a shop's code and a uuid; still, it never leaves the folder.
    if (key.includes('..')) throw new Error(`not a picture key: ${key}`);
    return join(this.dir, key);
  }
  async put(key: string, bytes: Buffer) {
    await mkdir(dirname(this.path(key)), { recursive: true });
    await writeFile(this.path(key), bytes);
  }
  async get(key: string) {
    return readFile(this.path(key)).catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return null; throw e; });
  }
  async remove(key: string) {
    await rm(this.path(key), { force: true });
  }
}

export const pictureStore = (): PictureStore => (env.PICTURE_STORE === 's3' ? new S3PictureStore() : new DiskPictureStore());
```

**Notice.** No `ListObjects`, no bucket-level call: a key that may only put, get and delete under `positive/` is enough, which is what the owner should swap his present key for before release ("Only the owner can do these" in `HANDOFF.md`). `get` answers null for "no such picture" and throws for everything else, so the service can tell "gone" from "the bucket cannot be reached".

**Written around it.**

| File | What to notice |
| --- | --- |
| `packages/error-codes/src/index.ts` | `PICTURE_NOT_A_PICTURE`, `PICTURE_TOO_LARGE` (422), `PICTURE_LIMIT`, `PICTURE_IN_USE`, `STATION_NAME_TAKEN`, `STATION_IN_USE` (409), `PICTURES_UNAVAILABLE` (503), English and Bangla |
| `src/config/env.ts` | `PICTURE_STORE` (`s3` or `disk`; left out: `s3` when `S3_BUCKET` is set), `PICTURE_DIR`, `S3_BUCKET`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`; `s3` without all four does not start. The only file that reads them |
| `.env.example`, `vitest.config.e2e.ts`, `apps/web/playwright.config.ts` | tests always say `PICTURE_STORE=disk` and a folder of their own (`.pictures-test`, ignored by git): a test never reaches a bucket, whatever `.env` says |
| `scripts/pictures-check.ts` | puts, reads, removes and reads again one small file through whichever store the settings choose |

**Check.** Against the owner's bucket, with the key in `apps/backend/.env` (values are not printed; the object is `positive/_check/<id>.png`, 67 bytes):

```bash
pnpm --filter @positive/backend pictures:check
```

```text
store: s3
written under positive/_check/     67 bytes  (551 ms)
read back, the same bytes          true  (709 ms)
removed                            yes  (855 ms)
read again                         nothing there  (993 ms)
removed a second time              no error  (1139 ms)
```

## 29.4 Three tables and a column

**Why.** A picture's row says what it is and where its bytes are; a template row is a shop's own copy; a station is a name and its rules; a terminal names its station.

```bash
# schemas/paper.schema.ts, exported from src/db/schema.ts; terminal.schema.ts gains stationId
pnpm db:generate --name paper
pnpm db:migrate
```

```ts
import type { StationRules } from '@positive/documents';
import { boolean, index, integer, jsonb, pgTable, unique, uuid, varchar } from 'drizzle-orm/pg-core';
import { baseColumns } from '../../../../db/columns.js';
import { shops } from '../../shop/schemas/shop.schema.js';

// Chapter 29: what a shop's paper looks like, where it prints, and the shop's pictures.
// None of it is catalogue: nothing here changes what is sold or at what price, so it has no
// revision and its own small feed (GET /paper/current).

// A picture of the shop's. The row says what it is; the bytes are in the picture store
// (picture-store.ts) under `storageKey`. A picture is never changed: a new one is a new row.
export const pictures = pgTable(
  'pictures',
  {
    ...baseColumns,
    shopId: uuid().notNull().references(() => shops.id),
    use: varchar({ length: 20 }).notNull(), // logo | receipt | display_idle | display_payment
    name: varchar({ length: 120 }).notNull(), // what the file was called, for the person looking at the list
    contentType: varchar({ length: 20 }).notNull(), // image/png | image/jpeg, read from the bytes
    bytes: integer().notNull(),
    width: integer().notNull(),
    height: integer().notNull(),
    sortOrder: integer().notNull().default(0), // the order the customer's display shows them in
    storageKey: varchar({ length: 200 }).notNull(),
  },
  (t) => [index('pictures_shop').on(t.shopId, t.use, t.sortOrder)],
);
export type Picture = typeof pictures.$inferSelect;

// The shop's own copy of a document's template for one paper width. No row: the system's.
export const receiptTemplates = pgTable(
  'receipt_templates',
  {
    ...baseColumns,
    shopId: uuid().notNull().references(() => shops.id),
    document: varchar({ length: 20 }).notNull(), // sale | credit_note | shift
    paper: integer().notNull(), // 58 | 80
    logo: boolean().notNull(),
    header: varchar({ length: 300 }),
    footer: varchar({ length: 300 }),
    hidden: jsonb().$type<string[]>().notNull(),
    footPictureId: uuid().references(() => pictures.id),
    footQr: varchar({ length: 300 }),
  },
  (t) => [unique('receipt_templates_one').on(t.shopId, t.document, t.paper)],
);

// A station: which of the till's documents print by themselves, and in how many copies.
// A terminal belongs to one (terminals.station_id) or to none.
export const receiptStations = pgTable(
  'receipt_stations',
  {
    ...baseColumns,
    shopId: uuid().notNull().references(() => shops.id),
    name: varchar({ length: 60 }).notNull(),
    rules: jsonb().$type<StationRules>().notNull(),
  },
  (t) => [unique('receipt_stations_shop_name').on(t.shopId, t.name)],
);
```

**Notice.** `receipt_templates_one` is what makes "the shop saves its first copy" safe when two people do it at once: the second insert finds the row and is answered `VERSION_CONFLICT`. `rules` and `hidden` are `jsonb` holding an object and a list, never a text that looks like JSON (chapter 21's trap does not apply).

**Written around it.** `organization/terminal/schemas/terminal.schema.ts`: `stationId: uuid().references(() => receiptStations.id)`. No row that exists needs data for the new shape (a terminal without a station is the rule, not a gap), so the migration has no part written by hand.

## 29.5 Pictures, templates and stations at the backend

**Why.** The order in which a picture is judged, kept and written down decides what a failure in the middle leaves behind.

```ts
  // A picture is handed over whole, under an id its sender made: the same id again changes
  // nothing and answers with what is stored (a page that did not hear the first answer).
  //
  // The order: judged, kept in the store, then written down. The bytes go first because a row
  // without its bytes would be a picture every terminal tries to fetch and cannot; bytes
  // without a row are only an unused file, which is removed again when the row cannot be written.
  async put(ctx: RequestContext, id: string, use: PictureUse, name: string, bytes: Buffer) {
    const shopId = ctx.shopId!;
    const [existing] = await this.db.select().from(pictures).where(eq(pictures.id, id));
    if (existing) {
      if (existing.shopId !== shopId) throw new AppError('NOT_FOUND');
      return listed(existing);
    }
    // What the file is, is read from the file. An SVG, a GIF or a page of script named
    // "logo.png" is not a picture here.
    const info = Buffer.isBuffer(bytes) ? pictureInfo(bytes) : null;
    if (!info) throw new AppError('PICTURE_NOT_A_PICTURE');
    const limit = PICTURE_LIMITS[use];
    if (bytes.length > limit.bytes) throw new AppError('PICTURE_TOO_LARGE', [{ path: 'bytes', message: `at most ${limit.bytes} bytes for ${use}` }]);

    const [shop] = await this.db.select({ code: shops.code }).from(shops).where(eq(shops.id, shopId));
    const storageKey = `positive/${shop!.code}/${id}.${info.type === 'image/png' ? 'png' : 'jpg'}`;
    await this.store.put(storageKey, bytes, info.type).catch((e: Error) => { this.logger.warn(`store put: ${e.message}`); throw new AppError('PICTURES_UNAVAILABLE'); });

    try {
      const { picture, replaced } = await this.db.transaction(async (tx) => {
        // Two uploads at one moment must not both find room for "one more": they take turns,
        // per shop. (Not the shop's row: sales hold a share of that.)
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'pictures:' + shopId}))`);
        const same = await tx.select().from(pictures).where(and(eq(pictures.shopId, shopId), eq(pictures.use, use))).orderBy(asc(pictures.sortOrder));
        let replaced: Picture[] = [];
        if (same.length >= limit.count) {
          // Where there is only ever one (the logo, the payment background), a new one takes
          // the old one's place. Where there are several, the person decides which goes.
          if (limit.count !== 1) throw new AppError('PICTURE_LIMIT');
          replaced = same;
          await tx.delete(pictures).where(and(eq(pictures.shopId, shopId), eq(pictures.use, use)));
        }
        const sortOrder = replaced.length ? 1 : (same.at(-1)?.sortOrder ?? 0) + 1;
        const [picture] = await tx.insert(pictures).values({ id, shopId, use, name, contentType: info.type, bytes: bytes.length, width: info.width, height: info.height, sortOrder, storageKey }).returning();
        await this.audit.record(ctx, { action: 'picture.add', entity: 'picture', entityId: id, after: listed(picture!), ...(replaced.length ? { before: replaced.map(listed) } : {}) }, tx);
        return { picture: picture!, replaced };
      });
      for (const old of replaced) await this.forget(old.storageKey);
      this.push.publish(shopId, 'paper.changed', { pictureId: id });
      return listed(picture);
    } catch (e) {
      // Said twice at the same moment: the other request wrote the row, with these same bytes
      // under this same key. Answer with it, and leave the file alone.
      const [stored] = await this.db.select().from(pictures).where(and(eq(pictures.id, id), eq(pictures.shopId, shopId)));
      if (stored) return listed(stored);
      await this.forget(storageKey);
      throw e;
    }
  }
```

**Notice.** Bytes first, row second: a row without bytes would be a picture every terminal tries to fetch at every sync and cannot. The count of "how many of this kind" is taken under an advisory lock named for the shop's pictures, not on the shop's row (a sale must never wait for an upload). A replaced logo's object is removed after the transaction, when its row is certainly gone.

**Written the same way.**

| Method | What to notice |
| --- | --- |
| `PictureService.remove` | refuses with `PICTURE_IN_USE` while a template prints it; the row goes in a transaction with its audit line, the object after |
| `PictureService.move` | the place in the customer's display's row; `version` in the `WHERE` |
| `PaperService.saveTemplate` | version 0 means "I was looking at the system's": an insert that does nothing on conflict, answered as a conflict. A name in `hidden` that is not in `TEMPLATE_FIELDS[document]`, and a foot picture that is not this shop's picture for receipts, are refused |
| `PaperService.restoreTemplate` | deletes the copy; said twice it answers the same |
| `PaperService.saveStation`, `removeStation` | made under an id the page made (`PUT`); the unique name is the index's to refuse; a station a terminal belongs to is not removed (`STATION_IN_USE`, with the terminal's code) |
| `PaperService.current` | the feed: see 29.6 |

## 29.6 The routes, a body that is a file, the feed, the word

**Why.** A picture is sent as its own bytes (no form, no base64 in JSON), which the backend's JSON reader would refuse; and a terminal needs one answer that is already decided for it.

```ts
import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Put, Query, Res } from '@nestjs/common';
import { PICTURE_USES, STATION_COPIES_MAX, TEMPLATE_DOCUMENTS, TEMPLATE_QR_MAX, TEMPLATE_TEXT_MAX } from '@positive/documents';
import type { Response } from 'express';
import { z } from 'zod';
import { AppError } from '../../../common/app-error.js';
import { Ctx, type RequestContext, RequirePermission } from '../../../common/request-context.js';
import { ZodPipe } from '../../../common/zod.pipe.js';
import { PaperService } from './paper.service.js';
import { PictureService } from './picture.service.js';

// A text of a template: null takes it off the paper, an empty one is refused (chapter 25's rule).
const text = (max: number) => z.string().trim().min(1).max(max).nullable();
const templateDto = z.strictObject({
  logo: z.boolean(),
  header: text(TEMPLATE_TEXT_MAX),
  footer: text(TEMPLATE_TEXT_MAX),
  hidden: z.array(z.string().max(20)).max(10),
  footPictureId: z.uuid().nullable(),
  footQr: text(TEMPLATE_QR_MAX),
  version: z.number().int().min(0),
});
const which = z.object({ document: z.enum(TEMPLATE_DOCUMENTS), paper: z.enum(['58', '80']).transform((p) => Number(p) as 58 | 80) });

const copies = (min: number) => z.number().int().min(min).max(STATION_COPIES_MAX);
const stationDto = z.strictObject({
  name: z.string().trim().min(1).max(60),
  rules: z.strictObject({
    sale: z.strictObject({ auto: z.boolean(), copies: copies(1) }),
    credit_note: z.strictObject({ copies: copies(1) }),
    shift: z.strictObject({ copies: copies(0) }),
  }),
  version: z.number().int().min(0),
});

const uploadDto = z.object({ use: z.enum(PICTURE_USES), name: z.string().trim().min(1).max(120) });
const moveDto = z.strictObject({ sortOrder: z.number().int().min(0).max(1000), version: z.number().int().min(1) });

// Chapter 29. Reading needs no permission beyond belonging to the shop (the guard has seen to
// that): a terminal reads all of it. Changing any of it is changing how the shop is set up.
@Controller()
export class PaperController {
  constructor(private readonly paper: PaperService, private readonly pictures: PictureService) {}

  // ----- what a terminal fetches -----
  @Get('paper/current')
  current(@Ctx() ctx: RequestContext) {
    if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
    return this.paper.current(ctx);
  }

  // ----- pictures -----
  @Get('pictures')
  list(@Ctx() ctx: RequestContext) {
    if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
    return this.pictures.list(ctx.shopId);
  }

  // The body IS the file (app.setup.ts reads it as bytes); what it is for and what it was
  // called are in the address. PUT under an id of the sender's: safe to say twice.
  @Put('pictures/:id')
  @RequirePermission('SETTINGS_EDIT')
  upload(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Query(new ZodPipe(uploadDto)) q: z.infer<typeof uploadDto>, @Body() body: Buffer) {
    return this.pictures.put(ctx, id, q.use, q.name, body);
  }

  // The picture itself, as a browser's <img> wants it. Not wrapped like every other answer.
  // "private": the shop's own people may keep it, nothing between them and us may.
  @Get('pictures/:id/content')
  async content(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
    const { contentType, bytes } = await this.pictures.content(ctx.shopId, id);
    res.status(200).set({ 'Content-Type': contentType, 'Content-Length': String(bytes.length), 'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' }).end(bytes);
  }

  // The same picture as text, for a terminal: its requests are JSON through one function
  // (api.ts), and what arrives is written to a file on the device.
  @Get('pictures/:id/data')
  async data(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
    const { contentType, bytes } = await this.pictures.content(ctx.shopId, id);
    return { id, contentType, base64: bytes.toString('base64') };
  }

  @Patch('pictures/:id')
  @RequirePermission('SETTINGS_EDIT')
  move(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(moveDto)) dto: z.infer<typeof moveDto>) {
    return this.pictures.move(ctx, id, dto.sortOrder, dto.version);
  }

  @Delete('pictures/:id')
  @RequirePermission('SETTINGS_EDIT')
  remove(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.pictures.remove(ctx, id);
  }

  // ----- templates -----
  @Get('receipt-templates')
  templates(@Ctx() ctx: RequestContext) {
    if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
    return this.paper.templates(ctx.shopId);
  }

  @Put('receipt-templates/:document/:paper')
  @RequirePermission('SETTINGS_EDIT')
  saveTemplate(@Ctx() ctx: RequestContext, @Param(new ZodPipe(which)) p: z.infer<typeof which>, @Body(new ZodPipe(templateDto)) dto: z.infer<typeof templateDto>) {
    return this.paper.saveTemplate(ctx, p.document, p.paper, dto);
  }

  @Delete('receipt-templates/:document/:paper')
  @RequirePermission('SETTINGS_EDIT')
  restoreTemplate(@Ctx() ctx: RequestContext, @Param(new ZodPipe(which)) p: z.infer<typeof which>) {
    return this.paper.restoreTemplate(ctx, p.document, p.paper);
  }

  // ----- stations -----
  @Get('receipt-stations')
  stations(@Ctx() ctx: RequestContext) {
    if (!ctx.shopId) throw new AppError('NO_SHOP_ACCESS');
    return this.paper.stations(ctx.shopId);
  }

  @Put('receipt-stations/:id')
  @RequirePermission('SETTINGS_EDIT')
  saveStation(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(stationDto)) dto: z.infer<typeof stationDto>) {
    return this.paper.saveStation(ctx, id, dto);
  }

  @Delete('receipt-stations/:id')
  @RequirePermission('SETTINGS_EDIT')
  removeStation(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.paper.removeStation(ctx, id);
  }
}
```

**Notice.** Reading needs no permission beyond belonging to the shop, because a terminal reads all of it; every change needs `SETTINGS_EDIT`, which exists for the back office and for a counter, not for a handheld. `GET /pictures/:id/content` is the one route of the backend that is not wrapped in the envelope: it is what an `<img>` asks for. Its `Cache-Control` says `private, immutable` (decision 8).

**Written around it.**

| File | What to notice |
| --- | --- |
| `src/app.setup.ts` | `PUT /v1/pictures/...` is read as raw bytes, up to 3 MB (above the largest any use allows, so "too large for its use" is said by the service in words); beyond that the reader's own error becomes `PICTURE_TOO_LARGE` |
| `paper.service.ts`, `current` | the asking terminal's station, or `systemStation(selling.auto_print_receipt)`; templates without `fields`; `logoId`; pictures without their storage key |
| `platform/push/push.service.ts` | the word `paper.changed` |
| `organization/terminal/terminal.service.ts` | `rename` became `edit`: a name, a station, or both; a station that is not this shop's is refused; `terminals.changed` and `paper.changed` are published; `health` answers `stationId` |
| `platform/settings/settings.registry.ts` | `display.idle_seconds` (3 to 60, 8 by default) |
| `src/v1/v1.module.ts` | the store is provided as `PICTURE_STORE`, chosen once by `pictureStore()` |

## 29.7 Every outcome, as a test

```bash
cd apps/backend && pnpm exec vitest run --config ./vitest.config.e2e.ts test/paper.e2e-spec.ts
```

```text
 Test Files  1 passed (1)
      Tests  30 passed (30)
   Duration  9.72s (transform 570ms, setup 0ms, import 1.42s, tests 7.66s, environment 0ms)
```

30 tests in `test/paper.e2e-spec.ts`, with their own e-mails and two shops (`PAP1`, `PAP9`). Among them: a PNG and a JPEG are taken and read back byte for byte; a GIF, an SVG and a text named `.png` are refused; one byte over the limit of its use is refused and 3 MB and more as well; the eleventh picture for receipts is refused and two uploads at one moment cannot both be the tenth; a new logo takes the old one's place and the old file is gone from the store; the same id sent twice is one picture; another shop's picture, template and station are "not found"; a cashier may read and not change; a template's first save by two people at once gives one copy and one conflict; a hidden line that is not optional is refused; the feed of a terminal with a station, without one, and with the shop's switch off; each change publishes `paper.changed`; and the store not answering (staged: the test's store is made to throw for one request): `PICTURES_UNAVAILABLE` in words, nothing written down, the same id taken afterwards.

## 29.8 The back office

**Why.** Templates are edited where the person sees what they do. The paper beside the form is drawn from the same blocks the terminal prints, made by the same function from a made-up sale.

```bash
pnpm --filter @positive/web add --save-exact qrcode-generator@2.0.4
```

The file to read first is the one that sends a picture:

```ts
import { PICTURE_LIMITS, type PictureUse } from '@positive/documents';
import { ApiError } from './api';
import type { Picture } from './types';

// A picture on its way from a person's computer or phone to the backend (chapter 29).
//
// What it is and whether it is too large is the backend's to say, from the bytes. This file
// only saves the person a refusal they could do nothing about: a photograph straight from a
// phone is several megabytes and four thousand dots wide, and neither a 58 mm paper nor a
// customer's display can show more than a fraction of that. So a picture larger than its use
// can show is made smaller here, in the browser, before it is sent.
const LONGEST_SIDE: Record<PictureUse, number> = { logo: 576, receipt: 576, display_idle: 1920, display_payment: 1920 };

export async function fit(file: File, use: PictureUse): Promise<Blob> {
  const most = LONGEST_SIDE[use];
  let drawn: ImageBitmap;
  try { drawn = await createImageBitmap(file); } catch { return file; } // not something a browser can draw: the backend will say what it is not
  const side = Math.max(drawn.width, drawn.height);
  if (side <= most && file.size <= PICTURE_LIMITS[use].bytes) { drawn.close(); return file; }
  const scale = Math.min(1, most / side);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(drawn.width * scale));
  canvas.height = Math.max(1, Math.round(drawn.height * scale));
  const pen = canvas.getContext('2d')!;
  // Paper is white: what was transparent must not come out black once it is a JPEG.
  pen.fillStyle = '#fff';
  pen.fillRect(0, 0, canvas.width, canvas.height);
  pen.drawImage(drawn, 0, 0, canvas.width, canvas.height);
  drawn.close();
  // A drawing with few colours stays a PNG when that is small enough; a photograph becomes a JPEG.
  const as = (type: string, quality?: number) => new Promise<Blob | null>((ok) => canvas.toBlob(ok, type, quality));
  const png = file.type === 'image/png' ? await as('image/png') : null;
  if (png && png.size <= PICTURE_LIMITS[use].bytes) return png;
  return (await as('image/jpeg', 0.85)) ?? file;
}

// Sent as its own bytes, under an id made here once: sent again after no answer, it is the
// same picture and is kept once.
export async function upload(file: File, use: PictureUse, id: string): Promise<Picture> {
  const body = await fit(file, use);
  let answer: { ok: true; data: Picture } | { ok: false; error: string; message: string; details?: unknown } | null = null;
  try {
    const res = await fetch(`/api/v1/pictures/${id}?use=${use}&name=${encodeURIComponent(file.name.slice(0, 120) || 'picture')}`, { method: 'PUT', headers: { 'Content-Type': body.type || 'application/octet-stream' }, body });
    answer = await res.json();
  } catch { /* no answer, or not JSON */ }
  if (!answer) throw new ApiError('UNREACHABLE', 'The backend did not answer.');
  if (answer.ok) return answer.data;
  if (answer.error === 'UNAUTHENTICATED') window.location.assign('/sign-in?again=1');
  throw new ApiError(answer.error, answer.message, answer.details);
}

export const pictureSrc = (id: string) => `/api/v1/pictures/${id}/content`;
```

**Notice.** `fit` saves a person a refusal they could do nothing about (a phone's photograph is several megabytes): it makes the picture as small as its use can show, on white, as a PNG if that is small enough and a JPEG if not. It judges nothing: a file the browser cannot draw is sent as it is, and what it is and whether it is too large stays the backend's answer. `upload` sends the bytes through the back office's own `/api/v1`, under an id made when the file was chosen.

**Written around it.**

| File | What to notice |
| --- | --- |
| `src/app/(office)/shop/pictures/page.tsx`, `Pictures.tsx` | four groups by use; one file at a time under an id made when the file is chosen; "Replace it with another" where there is only ever one; the place in the row is typed and saved per picture (`useActs`, rows keyed by id and version) |
| `src/ui/Paper.tsx` | the paper on the screen, from the same blocks the terminal prints (the chapter's builder cannot show this file: its `style` attributes look like the builder's own markers; open it). Laid out at the paper's own width in dots (384 or 576) and scaled as a whole (`zoom`), so a line breaks on the screen where it breaks on paper. It is a preview and the page says so: the browser's fonts, a picture in greys. Every block carries `data-block`, which is how the browser checks read the paper |
| `src/app/api/v1/[...path]/route.ts` | passes a picture's `Cache-Control` on (and nothing else's) |
| `src/app/(office)/shop/paper/page.tsx`, `Templates.tsx` | a document and a paper are picked; the form belongs to the version that was loaded; the ticks are the backend's `fields`; the preview follows every keystroke; "Back to the system's template" asks once more on the button; a conflict offers to load again |
| `src/app/(office)/shop/paper/Stations.tsx` | a row per station saved by itself, a new one under an id the page made; "0 (not printed)" only for the shift report; which terminals belong to it |
| `src/app/(office)/shop/devices/Devices.tsx` | a "Receipt station" pick on each terminal, saved with its name |
| `src/lib/setup.ts`, `src/lib/words.ts` | the new setting's form and group; the new words, English and Bangla |
| `src/app/globals.css` | `.template`, `.paper-frame`, `.paper`, `.pictures`, `.picture` |

**Check.** Eight checks in a real browser (`e2e/18-paper.spec.ts`; the lines are from the finishing run of all 96), each result read back from the backend; pictures are made by `e2e/pictures.ts` (a real PNG of any size from `zlib`, so no picture files are kept in the repository).

```bash
pnpm --filter @positive/web typecheck && pnpm --filter @positive/web exec playwright test e2e/18-paper.spec.ts
```

```text
✓  41 e2e/18-paper.spec.ts:17:1 › pictures: a logo is added and shown, a new one takes its place, a photograph is made smaller, and a file that is no picture is refused in words (1.1s)
✓  42 e2e/18-paper.spec.ts:62:1 › pictures: the customer's display shows them in the order of their places; one more than can be kept is refused; one is removed, asked once more (1.1s)
✓  43 e2e/18-paper.spec.ts:105:1 › pictures: one that a template prints cannot be removed until the template lets go of it (1.2s)
✓  44 e2e/18-paper.spec.ts:131:1 › templates: the paper is drawn as the form stands; the shop saves its own copy for one document on one paper, and goes back to the system's (1.5s)
✓  45 e2e/18-paper.spec.ts:223:1 › templates: a text that is too long is said beside its field; a template someone else changed meanwhile is not overwritten; a shop without a logo is told so (910ms)
✓  46 e2e/18-paper.spec.ts:255:1 › stations: one is made, changed and given to a terminal on the Devices page; a name is needed and may be used once; a station in use is not removed (1.8s)
✓  47 e2e/18-paper.spec.ts:330:1 › stations: a shop that prints receipts only when asked for is told what a terminal without a station does (680ms)
✓  48 e2e/18-paper.spec.ts:340:1 › who may: a stock keeper sees the pictures, the templates and the stations, and changes none of them (953ms)
96 passed (5.3m)
```

## 29.9 The device: a picture as a file, as dots, and on the second screen

**Why.** JavaScript can fetch a picture but must not be the one that draws it on paper or on the second screen: both are the native side's (chapter 13). So the native side keeps the file, and the two things that draw are handed its path.

```bash
# src/native/NativeHardware.ts first: savePicture, keepPictures, customerPictures
rm -rf android/app/.cxx
cd android && ./gradlew assembleDebug -PreactNativeArchitectures=arm64-v8a
```

```kotlin
  fun picture(src: String, maxWidth: Int): Bitmap? = try {
    val path = src.removePrefix("file://")
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(path, bounds)
    var sample = 1
    while (bounds.outWidth / (sample * 2) >= maxWidth) sample *= 2
    val full = BitmapFactory.decodeFile(path, BitmapFactory.Options().apply { inSampleSize = sample })!!
    val w = minOf(maxWidth, full.width)
    val h = maxOf(1, full.height * w / full.width)
    val scaled = if (w == full.width) full else Bitmap.createScaledBitmap(full, w, h, true)
    val px = IntArray(w * h)
    scaled.getPixels(px, 0, w, 0, 0, w, h)
    val grey = FloatArray(w * h) { i ->
      val p = px[i]
      val a = Color.alpha(p) / 255f
      (0.299f * Color.red(p) + 0.587f * Color.green(p) + 0.114f * Color.blue(p)) * a + 255f * (1 - a)
    }
    for (y in 0 until h) for (x in 0 until w) {
      val i = y * w + x
      val black = grey[i] < 128f
      val error = grey[i] - if (black) 0f else 255f
      px[i] = if (black) Color.BLACK else Color.WHITE
      if (x + 1 < w) grey[i + 1] += error * 7 / 16
      if (y + 1 < h) {
        if (x > 0) grey[i + w - 1] += error * 3 / 16
        grey[i + w] += error * 5 / 16
        if (x + 1 < w) grey[i + w + 1] += error * 1 / 16
      }
    }
    Bitmap.createBitmap(px, w, h, Bitmap.Config.ARGB_8888)
  } catch (_: Throwable) { null }
```

**Notice.** The file is decoded at a fraction of its size first (`inSampleSize`), so a large photograph never fills the memory of a V2s. Transparent dots are white, as paper is. Then Floyd-Steinberg: each dot becomes black or white and what was lost is handed to its neighbours, so a grey slope prints as a pattern of dots instead of a hard edge. A picture that cannot be opened is `null`, and the receipt prints without it: nothing about a picture may stop a receipt.

**Written around it.**

| File | What to notice |
| --- | --- |
| `ReceiptRenderer.kt`, `"picture" ->` | the block's width in hundredths of the paper, centred |
| `HardwareModule.kt` | `savePicture` writes `files/pictures/<name>` (the name is checked: no path in it) and answers `{ path, bytes }`; `keepPictures` removes every file not named; `customerPictures` hands the lists to the screen; clearing the customer's screen now shows the idle pictures instead of nothing |
| `CustomerScreen.kt` | written again: a layer for the idle pictures that changes every `seconds` by a handler on the main thread, a layer for the payment picture under a white veil so the figures stay readable; any content (a basket, a total) hides the idle layer. On a device with no second screen all of it answers "not present" |
| `src/native/NativeHardware.ts`, `src/hardware.ts` | the three functions; lists cross as JSON text; `showCustomer` content gains `payment: true` |

**A mistake found here.** The first build failed: a field of `CustomerScreen` was called `background`, which inside `FrameLayout(...).apply { }` is the layout's own property. It is `paymentPicture` now.

## 29.10 The terminal fetches and holds

**Why.** Paper and pictures are a copy of the backend's data like prices: written only by `sync.ts`, read synchronously at the moment of printing.

```ts
export interface PaperPicture { id: string; use: string; contentType: string; sortOrder: number; path: string }
export async function syncPaper() {
  const answer = await api<{ station: unknown; templates: unknown[]; logoId: string | null; pictures: { id: string; use: string; contentType: string; sortOrder: number }[] }>('/paper/current');
  const had = new Map((JSON.parse(one<{ value: string }>("select value from paper where key = 'pictures'")?.value ?? '[]') as PaperPicture[]).map((p) => [p.id, p]));
  const held: PaperPicture[] = [];
  let fetched = 0;
  for (const p of answer.pictures) {
    const mine = had.get(p.id);
    // A picture never changes under its id: one that is here needs no second look.
    if (mine) { held.push({ ...mine, use: p.use, sortOrder: p.sortOrder }); continue; }
    try {
      const data = await api<{ base64: string }>(`/pictures/${p.id}/data`, { timeoutMs: 20_000 });
      const kept = await savePicture(`${p.id}.${p.contentType === 'image/png' ? 'png' : 'jpg'}`, data.base64);
      held.push({ id: p.id, use: p.use, contentType: p.contentType, sortOrder: p.sortOrder, path: kept.path });
      fetched++;
    } catch { /* not this time */ }
  }
  await db.executeBatch((['station', 'templates', 'logoId'] as const).map((key): Command => ['insert or replace into paper (key, value) values (?, ?)', [key, JSON.stringify(answer[key])]])
    .concat([['insert or replace into paper (key, value) values (?, ?)', ['pictures', JSON.stringify(held)]]]));
  // Files nothing names any more go; then the customer's screen is told what it has to show.
  const removed = await keepPictures(held.map((p) => p.path.split('/').pop()!)).catch(() => 0);
  await showPictures();
  return { pictures: held.length, fetched, removed, missing: answer.pictures.length - held.length };
}

// Tell the customer's screen which pictures it shows by itself. At a sync, and at the start
// of the app, when the screen knows nothing yet.
export async function showPictures() {
  const held = JSON.parse(one<{ value: string }>("select value from paper where key = 'pictures'")?.value ?? '[]') as PaperPicture[];
  const seconds = Number(JSON.parse(one<{ value: string }>("select value from settings where key = 'display.idle_seconds'")?.value ?? '8'));
  return customerPictures({ idle: held.filter((p) => p.use === 'display_idle').sort((a, b) => a.sortOrder - b.sortOrder).map((p) => p.path), payment: held.find((p) => p.use === 'display_payment')?.path ?? null, seconds });
}
```

**Notice.** A picture already held is not fetched again (decision 8). One that cannot be fetched now is left out of what is written, so the receipt prints without it and the next sync tries again. The table is written in one batch; the files that nothing names any more are removed after it, never before.

**Written around it.**

| File | What to notice |
| --- | --- |
| `src/db.ts` | the copy table `paper (key, value)` in `migrate()`: a device that already has a database gets it too |
| `src/paper.ts` | `template(document, paper)`, `layout(...)`, `station()`, `rules()`: synchronous reads with the system's values as the fallback, so a terminal that never fetched prints as before |
| `src/sender.ts` | `PARTS`: `'paper.changed': ['paper']`, and `'settings.changed'` now fetches `paper` too (the system station follows a setting). A word only everything answers (`terminals.changed`, when a terminal is given a station) now says so in the log: `POSITIVE_PUSH {"fetched":"everything",...}` |
| `src/boot.ts` | `POSITIVE_PAPER` at the start; `showPictures()` before the first sync, so the second screen has its pictures with no connection |

## 29.11 The till prints by the rules, and shows the paper

**Why.** Three places print one of the three documents; each asks the station's rule in the same words.

```ts
// Further copies of a paper whose first is out. Answers how many came.
export async function moreCopies(receipt: Receipt, more: number) {
  let came = 0;
  for (let n = 0; n < more; n++) { if (!(await print(receipt)).ok) break; came++; }
  return came;
}
// The receipt of a sale just made, by the rule of this terminal's station (chapter 29): by
// itself and in so many copies, or not until someone asks. In the second case nothing is
// tried and nothing has failed: the sale is marked so and does not join the receipts that
// wait for paper.
export async function printSaleByRule(id: string): Promise<PrintResult & { tries: number; startedAt?: number; copies?: number; onRequest?: boolean }> {
  const rule = rules().sale;
  if (rule.auto) return printSale(id, PRINT_TRIES, rule.copies);
  markOnRequest(id);
  return { ok: false, tries: 0, onRequest: true };
}
```

**Notice.** Copies follow only a first copy that came out: a printer without paper is asked once per try, not once per copy, and `markPrinted` still means "the paper is out". "On request" is `printed = 2` (`markOnRequest` in `terminal.ts`, one more value of a column a document row may change), so `notPrinted()` (`printed = 0`) does not list it and the paid sheet's button says "Print receipt".

**Written around it.**

| File | What to notice |
| --- | --- |
| `src/receipt.ts` | `receiptOptions(paper, document?)`: with a document, the shop's layout for it on this paper goes with the options. The reprint, the exchange and the store-credit lines are the receipt's and the credit note's, so they follow |
| `src/till.ts`, `endShift` | the shift report in `rules().shift.copies`; with 0 nothing is tried and the closed sheet says "No report is printed at this station" |
| `src/returns.ts` | the credit note in `rules().credit_note.copies`; the sale of an exchange by `printSaleByRule` |
| `src/template.ts` | the sheet's file: `draw` (the made-up paper as a picture, by the device's own renderer), `testPrint`, `mayEdit` (`staff.can('SETTINGS_EDIT')` and a PIN token: the change is made at the backend, by the person), `save` |
| `src/ui/Till.tsx`, `PaperSheet` | POS-205: opened from the status sheet ("Receipt on paper"); the three documents; the logo and each optional line as a switch, for whoever may; the paper redrawn at every switch; "Test print"; buttons in the footer |
| `src/ui/words.ts` | 25 words, English and Bangla |
| `src/ui/Dev.tsx` | steps `paper`, `draw-sample-sale`, `draw-sample-credit`, `draw-sample-shift`, `customer-idle` |

## 29.12 On the device

The V2s (V2sNC_GL), the development shop's handheld T4, the debug build, the backend on the Mac with the pictures in the owner's bucket (`PICTURE_STORE` unset, `S3_BUCKET` set: `s3`). **No paper was used**: a paper is looked at as the picture the device's renderer draws, and wherever a print would be tried it is staged to fail (`fail-prints`). The pictures name no real shop.

### The feed, the files, the paper

```text
== 0. a clean shop: no pictures, the system's templates, no station
{"terminal": "T4", "stationId": null}
device: V2sNC_GL
POSITIVE_PAPER {"pictures":0,"fetched":0,"removed":0,"missing":0}
files: 0
a0-system-sale.png: "width":384,"height":1476
== 1. a logo is added in the back office: the terminal is woken and fetches it
{"id": "a6f8f773-f948-4161-99b3-89839ca9e40f", "use": "logo", "name": "logo.png", "contentType": "image/png", "width": 384, "height": 150, "bytes": 8168}
after 1090 ms:
POSITIVE_PUSH {"heard":"paper.changed","n":1}
POSITIVE_PUSH {"fetched":["paper"],"ms":360,"rev":122,"paper":{"pictures":1,"fetched":1,"removed":0,"missing":0}}
8168 a6f8f773-f948-4161-99b3-89839ca9e40f.png
a1-logo-sale.png: "width":384,"height":1577
== 2. a picture for the foot, and the shop's own template for the sale on 58 mm
after 1054 ms:
POSITIVE_PUSH {"fetched":["paper"],"ms":335,"rev":122,"paper":{"pictures":2,"fetched":1,"removed":0,"missing":0}}
{"document": "sale", "paper": 58, "own": true, "version": 1, "logo": true, "header": "Open every day, 9 to 9\nTest paper: no real shop", "footer": "Goods are taken back within 7 days\nwith this receipt", "hidden": ["customer", "thanks"], "footPictureId": "57e7ac3d-7f02-4cc0-8089-b200ba8549da", "footQr": "https://example.test/gpos-test"}
after 903 ms:
POSITIVE_PUSH {"fetched":["paper"],"ms":89,"rev":122,"paper":{"pictures":2,"fetched":0,"removed":0,"missing":0}}
9968 57e7ac3d-7f02-4cc0-8089-b200ba8549da.png
8168 a6f8f773-f948-4161-99b3-89839ca9e40f.png
a2-own-sale.png: "width":384,"height":1941
a2-credit.png: "width":384,"height":1159
a2-shift.png: "width":384,"height":1236
== 3. pictures for the customer's display are kept too (this device has no second screen)
{"id": "4be09e71-e18a-4415-9c60-85edbd2af637", "use": "display_idle", "name": "idle-one.png", "contentType": "image/png", "width": 1280, "height": 720, "bytes": 364979}
{"id": "3f9bb282-7a4c-4173-9c0c-9254de188141", "use": "display_idle", "name": "idle-two.png", "contentType": "image/png", "width": 1280, "height": 720, "bytes": 380771}
{"id": "f53b527b-d0bc-49e5-96e1-0f304fa69d22", "use": "display_payment", "name": "payment.png", "contentType": "image/png", "width": 1280, "height": 720, "bytes": 401143}
POSITIVE_PUSH {"fetched":["paper"],"ms":474,"rev":122,"paper":{"pictures":5,"fetched":1,"removed":0,"missing":0}}
380771 3f9bb282-7a4c-4173-9c0c-9254de188141.png
364979 4be09e71-e18a-4415-9c60-85edbd2af637.png
9968 57e7ac3d-7f02-4cc0-8089-b200ba8549da.png
8168 a6f8f773-f948-4161-99b3-89839ca9e40f.png
401143 f53b527b-d0bc-49e5-96e1-0f304fa69d22.png
POSITIVE_CUSTOMER_IDLE {"screen":false,"display":{"present":false},"cleared":true}
```

The five pictures drawn in steps 0 to 2 (58 mm, 384 dots wide) were looked at: the system's receipt; the same with the logo at the head once the shop has one; the shop's own template (two header lines under the BIN, the customer and "Thank you" gone, the offer picture with its grey slope as dots, the code for the address, two footer lines); the credit note and the shift report with the logo.

Started again with no backend. **Staged:** the USB forwarding of the backend and of the broker was removed and Metro's kept (a debug build cannot start without Metro; my first try removed all three and proved nothing). The paper drawn is the same 1941 dots high as with a connection, from the template and the files the terminal holds ("till says" is empty because the screen was "Who is at the till?", which has no status line; the one error is the sync finding no backend):

```text
== 4. started again with no backend: the paper and its pictures are the terminal's own
forwarded: UsbFfs tcp:8081 tcp:8081  
errors at start: 1
POSITIVE_ERROR "Network request failed"
till says: 
a4-offline-sale.png: "width":384,"height":1941
380771 3f9bb282-7a4c-4173-9c0c-9254de188141.png
364979 4be09e71-e18a-4415-9c60-85edbd2af637.png
9968 57e7ac3d-7f02-4cc0-8089-b200ba8549da.png
8168 a6f8f773-f948-4161-99b3-89839ca9e40f.png
401143 f53b527b-d0bc-49e5-96e1-0f304fa69d22.png
```

A picture removed in the back office leaves the terminal:

```text
== 5. a picture taken away in the back office: its file goes from the terminal
till says: Connected
files before: 5
removing 3f9bb282-7a4c-4173-9c0c-9254de188141
{"ok":true,"data":{"deleted":true}}
after 720 ms:
POSITIVE_PUSH {"fetched":["paper"],"ms":110,"rev":122,"paper":{"pictures":4,"fetched":0,"removed":1,"missing":0}}
364979 4be09e71-e18a-4415-9c60-85edbd2af637.png
9968 57e7ac3d-7f02-4cc0-8089-b200ba8549da.png
8168 a6f8f773-f948-4161-99b3-89839ca9e40f.png
401143 f53b527b-d0bc-49e5-96e1-0f304fa69d22.png
```

### The station's rules at the till

```text
{"terminal": "T4", "stationId": null}
signed in: Karim (cashier) | 0 shift to open
== 1. no station: the receipt prints by itself (staged: the printer fails), and is listed to print later
POSITIVE_PAPER {"station":{"id":null,"name":null,"rules":{"sale":{"auto":true,"copies":1},"credit_note":{"copies":1},"shift":{"copies":1}}},"own":["sale 58"],"pictures":[{"use":"display_idle","file":"4be09e71-e18a-4415-9c60-85edbd2af637.png"},{"use":"display_payment","file":"f53b527b-d0bc-49e5-96e1-0f304fa69d22.png"},{"use":"logo","file":"a6f8f773-f948-4161-99b3-89839ca9e40f.png"},{"use":"receipt","file":"57e7ac3d-7f02-4cc0-8089-b200ba8549da.png"}]}
paid sheet: Receipt NOT printed: out of paper (staged) | button: 
POSITIVE_PAID {"invoiceNo":"DH01-T4-2627-000012","asked":"stored","receiptStartedMs":null,"printed":false,"tries":3}
status: GPOS Feature and Drivers Test|Karim (cashier)|Connected|বাংলা|Returns|Close shift|Lock|Dev|Connected|Everything has been sent|Prices last fetched: 04-12 00:01|Live updates: on|App: 0.1.0|Send and fetch now|Receipt on paper|Close|Search by name or code|Scan an item, or search for it|To pay in cash|৳ 0.00|Pay|Hold|Held|Buyer|Item not listed|Customer|Price check|Discount|Empty|Reprint|Receipts not printed: 9|
== 2. the station 'Check': receipts on request, two of a credit note, no paper for a shift
{"terminal": "T4", "station": "Check", "rules": {"sale": {"auto": false, "copies": 2}, "shift": {"copies": 0}, "credit_note": {"copies": 2}}, "given": true}
after NOT within 20 s ms:
POSITIVE_PUSH {"heard":"paper.changed","n":3}
POSITIVE_PAPER {"station":{"id":"b0942a17-4741-49dd-a2e9-4a91da329d15","name":"Check","rules":{"sale":{"auto":false,"copies":2},"shift":{"copies":0},"credit_note":{"copies":2}}},"own":["sale 58"],"pictures":[{"use":"display_idle","file":"4be09e71-e18a-4415-9c60-85edbd2af637.png"},{"use":"display_payment","file":"f53b527b-d0bc-49e5-96e1-0f304fa69d22.png"},{"use":"logo","file":"a6f8f773-f948-4161-99b3-89839ca9e40f.png"},{"use":"receipt","file":"57e7ac3d-7f02-4cc0-8089-b200ba8549da.png"}]}
paid sheet: Receipt on request | button: 
POSITIVE_PAID {"invoiceNo":"DH01-T4-2627-000013","asked":"stored","receiptStartedMs":null,"printed":false,"tries":0}
status: GPOS Feature and Drivers Test|Karim (cashier)|Connected|বাংলা|Returns|Close shift|Lock|Dev|Connected|Everything has been sent|Prices last fetched: 04-12 00:06|Live updates: on|App: 0.1.0|Send and fetch now|Receipt on paper|Close|Search by name or code|Scan an item, or search for it|To pay in cash|৳ 0.00|Pay|Hold|Held|Buyer|Item not listed|Customer|Price check|Discount|Empty|Reprint|Receipts not printed: 9|
```

Sale `000012`: no station, the print tried three times (staged to fail) and the sale listed. Sale `000013`: the station says "on request": `tries: 0`, the sheet says "Receipt on request", and "Receipts not printed" stays at 9. (The line "after NOT within 20 s" is the check looking for a proof line that did not exist yet: giving a terminal a station publishes `terminals.changed`, which fetches everything, silently until this chapter. The station had arrived, as the next line shows; the proof line was added and is seen below.)

```text
signed in: Karim (cashier)
station held: "name":"Check","rules":{"sale":{"auto":false,"copies":2},"shift":{"copies":0},"credit_note":{"copies":2}}
== 1. the sheet, for a cashier: looked at, not changed
Receipt on paper · 58 mm | Station: Check · The shop's own template | A manager changes this, with a connection
controls: paper-close paper-doc-credit_note paper-doc-sale paper-doc-shift paper-drawn paper-read-only paper-station paper-test paper-title 
== 2. the shift is closed at a station whose shift report has 0 copies (a print, were one tried, is staged to fail)
closed sheet: No report is printed at this station | Short ৳ 1,077.00
all texts: GPOS Feature and Drivers Test|Karim (cashier)|Connected|বাংলা|Returns|Close shift|Lock|Dev|Search by name or code|Scan an item, or search for it|To pay in cash|৳ 0.00|Pay|Hold|Shift closed|Counted|0.00|Expected|1,077.00|Short ৳ 1,077.00|No report is printed at
== 4. the station is taken away again: the terminal is told by a word only everything answers
{"terminal": "T4", "stationId": null}
after 1841 ms:
POSITIVE_PUSH {"heard":"paper.changed","n":4}
POSITIVE_PUSH {"fetched":"everything","ms":1240,"rev":122}
station held: POSITIVE_PAPER {"station":{"id":null,"name":null,"rules":{"sale":{"auto":true,"copies":1},"credit_note":{"copies":1},"shift":{"copies":1}}},"own":["sa
```

### A manager changes the template on the terminal

**Staged:** settings are changed at a counter, and the V2s is the shop's handheld (there the sheet is read-only for everyone, as the run above shows for the cashier and my first try showed for the manager). For this step the V2s's row was made a counter in the development database, and put back.

```text
staged: T4 is a counter
signed in: Rahim (manager) | Connected
== 3. a manager changes the template on the terminal: the cashier's name comes off the 58 mm receipt
before, at the backend: {'own': True, 'version': 3, 'logo': True, 'hidden': ['customer', 'thanks']}
Receipt on paper · 58 mm | Station: none · The shop's own template
controls: paper-close paper-doc-credit_note paper-doc-sale paper-doc-shift paper-drawn paper-field-cashier paper-field-code paper-field-customer paper-field-phone paper-field-thanks paper-logo paper-save paper-station paper-test paper-title 
switches: 
switches: 
said: Saved
after, at the backend: {'own': True, 'version': 4, 'logo': True, 'hidden': ['customer', 'thanks', 'cashier']}
c29-after-terminal-edit.png: "width":384,"height":1877
== put back
{"terminal": "T4", "closed": true, "error": null, "difference": 0}
T4 is a handheld
receipt_template.save by Rahim (manager) on T4 hidden ["customer", "thanks", "cashier"]
```

The last line is the audit trail's (`audit_log`): the change is the manager's, made at the backend with his PIN token.

### The customer's display, on a simulated second screen

The V2s has one screen. Android can simulate a second (`adb shell settings put global overlay_display_devices 1280x720/213`), which the app finds as it would find the D3's:

```text
POSITIVE_CUSTOMER_IDLE {"screen":true,"display":{"present":true,"width":1280,"height":720,"name":"Overlay #1"},"cleared":true}
```

Screenshots of it were looked at: "TEST PICTURE 1", eight seconds later "TEST PICTURE 2"; the basket in their place as soon as an item was scanned; after a cash sale (`POSITIVE_PAID {"invoiceNo":"DH01-T4-2627-000014",...}`) "Thank you" and the change over the payment picture, faint; then the two pictures again. This is a simulation: what a customer sees on the D3's real second screen is hand test 64.

## 29.13 Production

`infra/production/docker-compose.yml`: the backend is given `S3_BUCKET`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` (the same four the backup already had) and `PICTURE_DIR=/pictures` on a new volume, `pictures`, so a server without a bucket keeps its pictures across a new version of the backend. `infra/production/.env.example` says what the bucket is now used for. `docker compose config` accepts the file; the stack was not started again for this chapter.

## What was not run

- **Nothing was printed.** Copies, the cutter between them, the logo and the foot picture on real paper at 58 and 80 mm, and "Test print": hand tests 65 to 68.
- **No real second screen.** The D3 was not on the desk (the owner's word): hand test 64.
- **The manager's edit was made on a V2s staged as a counter**, not on a counter: hand test 69.
- **The 80 mm layouts were drawn in the back office's preview and by the unit tests**, not by a device with 80 mm paper.
- **`fit` (a photograph made smaller in the browser) was checked with a made-up picture of 2000 by 1500 dots**, not with a phone's camera: hand test 70.
- **Production's compose file was checked by `docker compose config` only.**
- **The bucket was looked into by the store's own verbs only** (put, get, remove of one object, and the pictures the device checks uploaded under `positive/DH01/`). I did not list the bucket or open the console: hand test 71.

## Routes added

| Route | Who | What |
| --- | --- | --- |
| `GET /paper/current` | anyone of the shop; a terminal | the asking terminal's station rules, the six templates, the pictures to hold |
| `GET /pictures` | anyone of the shop | the shop's pictures |
| `PUT /pictures/:id?use=&name=` | `SETTINGS_EDIT` | the body is the file; the same id again changes nothing |
| `GET /pictures/:id/content` | anyone of the shop | the picture itself (not in the envelope) |
| `GET /pictures/:id/data` | anyone of the shop | the picture as base64 in the envelope, for a terminal |
| `PATCH /pictures/:id` | `SETTINGS_EDIT` | its place in the row |
| `DELETE /pictures/:id` | `SETTINGS_EDIT` | removed, unless a template prints it |
| `GET /receipt-templates` | anyone of the shop | every document on every paper, the shop's own or the system's, with the lines that may be left out |
| `PUT /receipt-templates/:document/:paper` | `SETTINGS_EDIT` | the shop's own copy |
| `DELETE /receipt-templates/:document/:paper` | `SETTINGS_EDIT` | back to the system's |
| `GET /receipt-stations` | anyone of the shop | the stations, each with its terminals' codes |
| `PUT /receipt-stations/:id` | `SETTINGS_EDIT` | made (version 0) or changed |
| `DELETE /receipt-stations/:id` | `SETTINGS_EDIT` | removed, unless a terminal belongs to it |

Changed: `PATCH /terminals/:id` takes `stationId` (a station of the shop, or null) beside or instead of `name`; `GET /terminals/health` answers each terminal's `stationId`.

## Mistakes found while building

| Where | What was wrong | What it is now |
| --- | --- | --- |
| `terminal.schema.ts` | `station_id` was first written as a plain uuid: nothing stopped it naming a station that does not exist | a reference to `receipt_stations`; the one migration was generated again before it was applied anywhere but the development database |
| `app.setup.ts` | a body over 3 MB came back as `VALIDATION` (the body reader's own error), which says nothing to a person | `PICTURE_TOO_LARGE`, found by the test that sends 3 MB |
| the tests, at the finishing run | "the bucket does not answer" (`PICTURES_UNAVAILABLE`) is an outcome a person can reach and had no test; I noticed only when listing the tests for this document | two tests added, and the whole suite run three times again |
| `test/paper.e2e-spec.ts` | my first run failed 12 of 28 for reasons in the test: the audit table's column is `at`, a helper counted the broker's messages before they had all arrived, `VALIDATION` is 400 not 422 | corrected in the new file before it ever passed; no test that passed was edited |
| `CustomerScreen.kt` | a field named `background` shadowed by `FrameLayout`'s own inside `apply`: the build failed | `paymentPicture` |
| `Pictures.tsx` | the field for a picture's place reused the payment methods' word, so it said "Place on the payment screen", and its error said "1 to 999" where 0 is allowed | words of its own; found while writing the browser check, which reads the words |
| `words.ts` (web) | `tooLong` existed already with other words: the type-check refused the second | `atMostChars` |
| comments in six files | I cited requirement numbers `PR-003` to `PR-007`, which do not exist in the requirements or the feature list | the real ones (WS-101 to WS-104, POS-205, POS-213, section 7.1) |
| the device check, offline start | I removed Metro's forwarding with the backend's: the debug app could not load and the "proof" was the previous step's log line | only the backend's and the broker's are removed; run again |
| `sender.ts` | a wake-up by a word only everything answers fetched everything and wrote no proof line, so the check could not see it | `POSITIVE_PUSH {"fetched":"everything",...}` |
| the device check, the manager | I expected a manager on the V2s to edit the template; `SETTINGS_EDIT` does not exist for a handheld, so the sheet was rightly read-only | staged as a counter for that step, and said so |
| the device check, the shift | I closed the terminal's shift from the Mac (`dev.py closeshift`); the terminal went on believing in it and every sale was refused "This shift is closed". Then the simulated display's window lay over the "Close shift" button and the taps went into it | the shift closed on the device (the print staged to fail) and opened again; see "Left open" |
| lint | five new warnings (unused `_` in three destructurings, `new Array(14)`, a `sort()` without a comparer) | removed; 8 standing, as before |

## Versions pinned in this chapter

| Package | Version | Why |
| --- | --- | --- |
| `@aws-sdk/client-s3` (backend) | 3.1184.0, exact | the only AWS code in the product; three commands of it are used. Exact, because the SDK publishes several times a week and nothing here wants a new one unasked |
| `qrcode-generator` (web) | 2.0.4, exact | the foot code and the receipt's own code in the back office's preview. No dependency of its own. The device draws its codes with ZXing, as since chapter 13 |

## Alternatives rejected

- **A template language** (a text with placeholders, or blocks a shop arranges freely). It would be a second way of making a receipt, and the first shop to delete the VAT line would be printing invoices that are not invoices. The requirement lists what a shop changes; that list is the template.
- **A public folder in the bucket**, pictures fetched straight from S3. It needs a bucket policy, makes every shop's pictures readable by anyone with the address, and saves nothing: a browser already has the back office's `/api`, a terminal already has the backend.
- **Signed S3 addresses handed to terminals.** The terminal would need a second way of fetching (not JSON, not `api.ts`), and an address that expires in the middle of a slow night's sync. Pictures are small and fetched once.
- **Pictures in the database** (`bytea`). They would be in every backup and every dump for no reason; the owner has a bucket.
- **Sending a picture as a form (`multipart`)** needs a parser (`multer`) for one route. The body is the file.
- **Turning the picture into dots at the backend**, once, for all terminals. Then the back office could not show it in greys, 58 and 80 mm would each need their own, and the device already draws everything else of a receipt.
- **Rules per terminal instead of stations.** The requirement says stations, and a shop with four counters would change four rows to print one more copy.
- **A printer per station** (a station as a network printer that several terminals share). Not asked for by the pilot's hardware list, and a question for the customer below.
- **An image library in the back office to shrink photographs.** A canvas does it in thirty lines.

## Left open

- **A terminal does not learn that its shift was closed somewhere else.** Found in this chapter's device check (not caused by it): a shift closed for a terminal from outside (here `dev.py closeshift`; in a shop, nothing does this yet) leaves the till offering to sell, and each sale is refused "This shift is closed" until the shift is closed on the terminal too. The sync takes up a shift the backend has and the terminal has not (chapter 16's fix); it does not drop one the backend has closed.
- **Nothing removes an object whose row could not be written and whose removal also failed** (two failures in a row). It would be an unused file under `positive/<shop code>/`; nothing reads it.
- **The owner's key can do everything.** The code needs put, get and delete under `positive/`. Swapping it is his ("Only the owner can do these").
- **The preview in the back office is not the paper**: the browser's fonts, greys where the printer has dots. The terminal's "Receipt on paper" draws the real thing.
- **The other papers have no template of their own** (the daily close, the stock summary, labels). A question for the customer.
- **Pictures are per shop.** A push of the shared list (chapter 38) does not carry them or the templates.

## The prompt that builds this chapter

```text
Read CLAUDE.md, HANDOFF.md ("Next: chapter 29" has the owner's decisions: the V2s only; his AWS
bucket, where the key is and what it may be used for), chapters 13 and 14 (printing as blocks, the
customer's display) and 41 (how a change reaches a terminal), and in ~/.positive-dev/prd.txt
section 7.1, WS-100 to WS-104, POS-205 and POS-213. Build chapter 29 as one commit "ch29: ...",
tag ch29, in the owner's name only; do not push.

1. packages/documents: template.ts (the lines a shop may switch off per document; Template as
   stored, with picture ids; Layout as drawn, with picture sources; layoutOf; station rules and the
   system's; picture uses with their limits; pictureInfo reading PNG and JPEG from the bytes). A
   block { t: 'picture' }. saleReceipt, creditNoteReceipt and shiftReceipt take options.layout and
   honour it in named places; without one they print what they printed. sample.ts: one made-up
   sale, credit note and shift. A test per new line of paper.
2. Backend, domain organization, module paper: tables pictures, receipt_templates (unique per shop,
   document and paper; no row is the system's template), receipt_stations (unique name per shop),
   terminals.station_id; one generated migration. A PictureStore with put, get, remove: S3 (private
   objects under positive/<shop code>/, no bucket policy, no listing) and a folder for tests; only
   env.ts reads the AWS settings; tests never use the bucket. PUT /pictures/:id with the file as
   the body (raw, limited), judged from its bytes, kept, then written down, under an advisory lock
   per shop for the count; one logo and one payment background (a new one replaces), ten of the
   others. Templates and stations saved with versions; a picture a template prints and a station a
   terminal belongs to are not removed. GET /paper/current answers the asking terminal with its
   station's rules resolved (none: the system's, following selling.auto_print_receipt), the
   templates and the pictures. Every change publishes paper.changed. PATCH /terminals/:id takes
   stationId. A setting display.idle_seconds. Every outcome as an e2e test with its own shops.
3. Back office: Shop > Pictures (by use; upload under an id made at the choice; a large photograph
   made smaller in the browser, judging nothing) and Shop > Paper (document and paper picked; form
   and, beside it, the paper drawn from the shared functions' blocks with the made-up sale; ticks
   from the backend's list; save, conflict, back to the system's; stations as rows saved by
   themselves), a station pick on Devices. Words in both languages, can('SETTINGS_EDIT') and a
   read-only notice, 390 pixels. Browser checks for every outcome, read back from the backend.
4. Device: NativeHardware gains savePicture, keepPictures, customerPictures. The renderer draws a
   picture block as black dots (Floyd-Steinberg), never failing a receipt. The customer's screen
   shows the idle pictures in turn when it has no content and a payment picture behind "thank you".
5. Terminal: a copy table paper(key, value) written only by sync.ts (pictures fetched once by id
   and kept as files; files nothing names removed after the write); paper.ts reads it
   synchronously with the system's values as fallback; PARTS gains paper.changed; receipts get the
   layout; sales, credit notes and shift reports print by the station's rules (on request is not a
   failed print and is not listed; copies only after a first that came out); a sheet "Receipt on
   paper" from the status sheet (POS-205): the paper drawn by the device, switches for whoever may,
   test print.
6. Prove on the V2s without using paper (draw-sample-*, fail-prints): the feed arriving by push,
   the files, the drawn 58 mm papers looked at, a start with no backend, a removed picture, the
   station's rules at a sale and at a shift's end, the sheet; the customer's display on Android's
   simulated second display. Say what was staged. What needs the D3 or paper: rows of the hand-test
   table. Add the settings to infra/production. Finish as every chapter (CLAUDE.md).
```

## Hand tests waiting for the owner (all chapters so far)

Carried forward from chapter 41 and added to (64 to 71 are new). By the owner's word these are done together, in a chapter of their own, the last before the payment gateways; none is waited for.

| # | From | Do this | Should happen |
| --- | --- | --- | --- |
| 2 | ch20 | Refund one item; read the printed credit note on 58 mm (80 mm: done 2026-12-02) | Its own number and the invoice's number each on one line, minus amounts, "Paid back in cash" |
| 4 | ch21 | Give a weighed product the item number the shop's label scale prints (as a barcode), set `scale.weight_label_prefix`, scan a real label | A line with the label's weight to the gram |
| 5 | ch21 | Two real terminals: park a sale on one, open Held on the other, take it; then tap it on the first | The second gets the basket; the first says "Already taken at the other terminal" |
| 6 | ch21 | Sell a weighed item, an item not listed and a buyer in one sale; read the receipt on 58 mm (80 mm: done 2026-12-02) | Weight with its unit, the typed name, the buyer's name and BIN |
| 11 | ch22 | Close a shift that had card and transfer payments; read the printed shift report on 58 mm (again, after the fix; 80 mm: done 2026-12-02) | Under "Not in the drawer": each method on a line of its own, under it the number of payments and the amount; "Cash out 0.00" when nothing was taken out; expected cash counts cash only |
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
| 37 | ch33 | On the handheld as floor staff: "Floor", "Receive", pull the trigger on three real things (one of them twice), tap a line and type its cost, a batch and an expiry, "Send" | Each scan adds one; the stock list in the back office shows the new quantities and the batch |
| 38 | ch33 | Count a real shelf: "Floor", "Count", scan twenty things, "Hold"; close the app; next morning (or on a second handheld) take the count up from "Counts on hold", go on, "Send"; sell one of the counted things at the counter in between | The count is where it was left; the differences are posted; the sale made in between is not undone (AC-15) |
| 39 | ch34 | On the handheld: price check, scan a real thing, "Label"; then scan the printed bars with the gun or the handheld's scanner at the till | A slip with the name, the price and bars; the scan sells that thing |
| 40 | ch34 | Write and send a real order in the back office; when it arrives, on the handheld "Floor", "Against an order", pick it, scan what came (leave one line short), type a batch and expiry, "Send", "Print" | The sheet and the slip say what is still to come; the back office shows the order with the same figures and the stock with the batch (AC-14) |
| 41 | ch35 | In the back office, "Customers", "Customers from a file": choose the shop's real customer list (Excel or CSV with the columns Name, Phone and Note) | The notice says how many were added and which rows could not be read; they are in the list with card codes; the same file again adds nobody |
| 42 | ch36 | Print the code `C0000001` as a barcode (Code 128; any barcode maker), and scan it with the gun at the counter and with the handheld's own scanner, with nothing in the basket and again with the customer sheet open | The customer sheet opens with that customer on the sale; in the open sheet the scan names her; a product's barcode scanned in the open sheet is said not to be a card and is not added |
| 43 | ch36 | With paper in the printer, on 80 mm (D3) and 58 mm (V2s): sell to a customer, take one thing back "As store credit", then sell to her again and pay part with "Store credit" | The credit note says "Given as store credit" and "Store credit now" with the same figure as the back office's ledger; the receipt names her and says "Store credit left"; no label breaks badly on either width |
| 44 | ch36 | With a customer who holds credit on the sale, switch the Wi-Fi off, wait for "No connection", open the payment box and choose "Store credit"; then pay in cash | The box says store credit needs a connection and Confirm stays grey; the cash sale goes through and is sent when the Wi-Fi is back |
| 45 | ch36 | On the counter (D3): open "Customer", find one, write a new one down, and pay a sale partly with store credit | The sheet and the payment box are laid out for the wide screen, nothing is cut off, and the customer's display shows the total as before |
| 46 | ch37 | On your own phone: sign in to the back office with the owner's account (it must own two shops), tap "Your shops side by side", then "Yesterday", then "Open" one of the shops | Today's net sales, number of sales and stock for each shop and together, readable without zooming; the tables scroll sideways inside the page; the shop opens, and "Your shops" leads back (AC-20) |
| 47 | ch38 | With a terminal in each of the two shops: change a price in the first shop's back office, open "The shared product list" from "Your shops side by side", press Push for the second shop (prices ticked), and when it says done scan the item on the second shop's terminal | The second shop's terminal sells at the new price within seconds, without anyone touching it; the receipt shows the new price; the first shop's terminal has it too |
| 48 | ch39 | With a real delivery between the two shops: in shop one's back office, "Stock", "Transfers", "Send to another shop"; add what is loaded by scanning it with a gun; send; "On paper", print, give the sheet to the driver. In shop two, count what comes off the van, open the transfer, type what arrived on every line (leave one line short on purpose), "Receive" | Shop one's stock fell when it was sent; shop two's rose by what was typed; the transfer says "Received" with the short line and its value as the difference; "Your shops side by side" showed it under "On the way between the shops" in between and "Stock in every shop" added up before and after |
| 49 | ch39 | Look at the printed transfer sheet of test 48 | One A4 page, both shops, the number, every line with batch and expiry where the goods have them, room for two signatures; decide whether the cost of the goods belongs on a paper the driver carries |
| 50 | ch39 | With a terminal signed in at shop two showing an item at 0 in stock: receive a transfer of that item in shop two's back office | The terminal shows the new stock within seconds, without anyone touching it |
| 51 | ch40 | With a real receipt of a sale made in shop two, at a till of shop one with the printer on: "Returns", scan the code on the receipt (or type its number), take one thing back, "Refund in cash" | The sheet says "Sold at" with shop two's name; the drawer opens (at a counter); the credit note on paper has shop one's head and number, the invoice number of shop two and the line "Sold at"; in shop one's back office the return says where it was sold, in shop two's the sale says where a thing came back |
| 52 | ch40 | The same receipt, a thing shop one does not sell (a product only shop two has) | Its line has no buttons and says the shop does not have the product; nothing of it can be taken back |
| 53 | ch40 | A real delivery, with two handhelds (or one, signed in at each shop in turn): at shop two "Floor", "Send to another shop", pick shop one, scan what is loaded with the handheld's scanner, "Send", "Print"; at shop one "Floor", "Coming in", pick it, scan what comes off the van (leave one line short, type 0 on one), "Receive", "Print" | Two slips, each with both shops, the number, every line and room for two signatures; the second says what was sent, what arrived and what was short; a scan beyond what was sent is refused and the line says so |
| 54 | ch40 | After tests 51 and 53, in the back office as the owner: "Your shops side by side", "To settle between the shops", then "The returns and the credit, listed"; download the file | Shop two owes shop one what was paid out for its sale; the list names the credit note and the invoice; the file opens in Excel with the same figures; work one pair out with a calculator |
| 55 | ch41 | After the owner's steps for the server ("Only the owner can do these"): install the release APK on a V2s that has never been a terminal. On the set-up screen type the server's name (for example `pos.example.com`), sign in as a manager, choose "Handheld", "Set up" | The till appears with the shop's people. "Status" says "Connected" and "Live updates: on". In the back office, "Devices" lists it with its own serial number, version 0.1.0 and "signed in" |
| 56 | ch41 | The same on the D3, choosing "Counter". Then in the back office change a product's price while the D3 shows the till, and scan the product | The set-up screen shows the D3's own serial number without typing. The new price is on the D3 within a few seconds, with nobody touching it |
| 57 | ch41 | On a terminal with the release build: switch its Wi-Fi off, make two real sales (paper comes out), then update the app to the next version through the Sunmi partner portal: a push task to this terminal's serial number, in a time window, with "run after install". Switch the Wi-Fi on | The app starts by itself after the install and asks who is at the till. "Status" shows 2 waiting, then "Everything has been sent"; both sales are in the back office with their numbers, none missing; "Devices" shows the new version (AC-19) |
| 58 | ch41 | In the Sunmi partner portal: upload the APK that `release.sh` (or the release workflow) made to the Private App Store, visible only to our channel; compare the checksum the script printed with the file's | The portal accepts the file (signed, not debuggable); another account outside the channel cannot find the app (REL-05) |
| 59 | ch41 | On the test server set `MIN_APP_VERSION` to a version above the one on a terminal and restart the backend (`docker compose up -d backend`). Then set it back | Within five minutes the terminal shows "This app must be updated before it can sell" with both versions and no till; "Devices" shows the alert on it. Set back and "Ask again" tapped: the till returns |
| 60 | ch41 | In the back office, "Devices", "Sign out" on a terminal that is switched on and shows the till, and confirm on the button | Within a few seconds the terminal says it was signed out and that what it holds is kept. A manager sets it up again on the device and it is the same terminal (same code), with its numbers going on where they were |
| 61 | ch41 | On the server, with `S3_BUCKET` and a key that may write to it in `.env`: `docker compose logs backup` the morning after; then bring that backup back into a scratch database (the three lines in `infra/production/backup.sh`, against a copy, not the live database) | The log says `BACKUP_OK` and `BACKUP_COPIED` with the file's name; the file is in the bucket under `positive/backups/`; the scratch database has yesterday's sales |
| 62 | ch41 | On the server: `docker compose stop backend` for five minutes during a quiet hour, with a terminal selling; then `docker compose start backend` | The uptime checker sends its alarm. The terminal goes on selling ("No connection", then a count of what waits) and sends everything by itself when the backend is back |
| 63 | ch41 | In a shop with real Wi-Fi: switch the router off for ten minutes while selling on two terminals, then on | Selling is not interrupted. "Status" says "Live updates: off" at some point and "on" again within a minute of the Wi-Fi returning; a price changed meanwhile is on both terminals without anybody asking for it |
| 64 | ch29 | D3. In the back office, "Shop", "Pictures": add two pictures under "The customer's display, when no sale is on it" and one under "behind a payment". Leave the till alone, then scan an item, then take a cash payment | The customer's screen shows the two pictures in turn (8 seconds each; "Settings", "The customer's display" changes it), the basket as soon as something is scanned, "Thank you" with the change over the payment picture (faint, the figures readable), and the pictures again after "New sale" |
| 65 | ch29 | D3, paper in the printer. Add a logo and a picture for receipts in "Pictures"; in "Paper" give the sales receipt on 80 mm a header, that picture and a code at the foot (a web address) and save. On the till: the status button, "Receipt on paper", "Test print", for each of the three documents | Three papers named TEST: the logo sharp at the head, the header under the BIN, the picture at the foot with its greys as dots, the code readable by a phone as the address typed; each paper cut. Nothing in Sales, nothing in the shift |
| 66 | ch29 | V2s, paper in the printer: the same "Test print" for the three documents on 58 mm | The same on the narrow paper; the logo and the picture not cut off at the right edge, the Bangla lines whole |
| 67 | ch29 | Back office, "Paper": make a station "Front" with 2 copies of a receipt and 2 of a credit note; "Devices": give it to the D3 and save. Sell once in cash, then refund one item | Two receipts, then two credit notes, each cut by itself. The terminal needed no restart: it was told |
| 68 | ch29 | Change "Front": untick "The receipt prints by itself at every sale", shift report "0 (not printed)". Sell once; press "Print receipt" on the paid sheet; close the shift | No paper at the sale and the sheet says "Receipt on request"; "Print receipt" prints one receipt (a receipt asked for is one, whatever the station's copies); "Receipts not printed" does not count that sale; at the end of the shift no paper and the words "No report is printed at this station" |
| 69 | ch29 | D3, signed in as a manager: "Receipt on paper", switch "Cashier" off, "Save"; sell once. Then the same as a cashier | The picture of the receipt on the screen loses the cashier's line at once; "Saved"; the next receipt has no cashier line and the back office's "Paper" says "The shop's own template" with that line unticked. A cashier sees the paper and "Test print", no switches |
| 70 | ch29 | On a phone, in the back office: "Pictures", add a photograph straight from the camera as the logo | It is accepted (made smaller before it is sent) and listed with a size of 576 dots at most; printed on a receipt it is recognisable |
| 71 | ch29 | Once, in the AWS console: open the bucket and the folder `positive/DH01/` after doing row 65 | One object per picture of the development shop, named by an id, none of them public; a picture removed in "Pictures" is gone from the folder. Nothing else in the account was made or changed |

## Questions for the customer (all chapters so far)

Asked together at the end of development (the owner's word, 2026-12-02). The first six are this chapter's.

- **Which lines may a shop take off its paper?** Section 7.1 says "fields on or off". Built: on a receipt the shop's phone, the cashier, the customer, the receipt's own code and "Thank you"; on a credit note the phone, cashier, customer and the signature line; on a shift report the cashier, "what was taken other than cash" and the signature line. The shop's name, address and BIN, the number, date, lines, VAT and totals cannot be taken off (TAX-01, TAX-03, TAX-06). Is there a line the customer wants to be able to remove that is not in this list, or one in it that must always print?
- **A receipt station is the terminal's own printer.** WS-101 says "receipt stations". Built: a station is a set of rules (the receipt by itself or on request, 1 to 3 copies of a receipt and of a credit note, 0 to 3 of a shift report) that terminals are given; each prints on its built-in printer. A second printer somewhere else (a Cloud-80 at a packing desk, a kitchen) is not built. Is one needed in the pilot?
- **One template per document and paper width for the whole shop.** A station does not have a template of its own, and the owner of two shops edits each shop's paper separately (a push of the shared list does not carry templates or pictures). Enough?
- **Templates exist for the sales receipt, the credit note and the shift report.** The other papers (the reprint, an exchange, the store-credit lines, the stock summary, the shelf label, the daily close) follow the receipt's template where they are one of these three, and have none where they are not. Should any of those get its own?
- **The customer's display shows pictures, not video**, each for the same number of seconds, the same on every terminal of the shop. WS-104 says "idle pictures and payment background". Is a different set per terminal, or a schedule (mornings, a campaign's dates), expected?
- **The logo on thermal paper is black dots.** A colour or grey logo is turned into dots (greys become patterns). A shop with a pale or thin-lined logo should upload a black-on-white version. Should the back office say so more loudly, or offer to make it black and white for them?
- **How should a terminal learn which server it belongs to?** REL-07 says "the environment and shop binding come from the device's serial number and remote parameters". Built: a manager types the server's name once on the device and signs in; the device's serial number is read from the device and names the terminal. Nothing comes from the Sunmi portal's remote parameters. Is typing a name once per device acceptable, or must a new device find its server by itself?
- **An app that is too old does not sell at all.** Built: when the backend's minimum is above the app's version the terminal shows "must be updated" and no till, also with no connection, until it is updated; it goes on sending what it holds. Should it be allowed to finish the day, or sell with a warning? And who decides the minimum: us, at each release?
- **Who is told when a terminal needs a look?** Built: the "Devices" page shows it (old app, unsent sales older than a day, a terminal with an open shift not heard for a day, a break in the numbers). Nobody is sent a message. Should the owner get an e-mail or an SMS, and for which of the four?
- **Error reports stay in our own system.** Built: an error in the app is written down on the terminal and sent to the backend with the terminal's next hello; "Devices" shows the last five per terminal. A crash outside the app's own code (the device's system ending the app) is not caught. Is that enough for the pilot, or should a crash-reporting service be used (an account, and the shop's error texts at a third party)?
- **Who may make a device a terminal?** Built: whoever may edit devices in the back office (the owner and a shop manager), signing in on the device with their own e-mail or phone and password. Should it be the owner only?
- **A test environment of its own** (REL-02): a second server with its own data and the providers' sandboxes. Prepared: the same files start it. Does the customer want it running before the pilot, at a second server's cost?
- **A lost or stolen terminal**: built: "Sign out" in the back office ends its sign-in at once; what it held and had not sent stays on the device and never arrives. Is anything more wanted (wiping the device through the Sunmi portal is the portal's tool)?
- **A credit note written in shop two for an invoice of shop one: whose VAT return is it in?** Built: it is shop two's document in every way (its number, its books, its VAT figures), and it names the invoice and the shop that sold. If the two shops have BINs of their own, NBR may want the credit note to come from the shop that issued the invoice. Then a return at the other shop needs another paper, or must be refused.
- **Should money for a sale paid by bKash or card in shop one go back the same way when the goods come back in shop two?** Built: in cash, as store credit or into an exchange only. The other shop's wallet and bank account are not shop two's to pay from.
- **Do the shops record that they settled?** Built: "To settle" is a figure for the days asked, like a report; nothing is ticked off and nothing carries over. If the owner wants "settled up to this day" with a balance carried forward, that is a record still to build.
- **At what figure do the shops settle a return?** Built: the selling shop owes the returning shop what the customer was given (the credit note's total, VAT inside). The goods enter the returning shop's stock at what they cost the selling shop. Should the goods be settled too (they are now on the other shop's shelf), or sent back by a transfer?
- **A product the returning shop does not sell**: built: it cannot be taken back there. Should it be accepted and sent back to the shop that sells it?
- **Who may take back another shop's sale?** Built: whoever may refund, with the same manager's go-ahead as for the shop's own sales. Should it always need a manager?
- **Should the cost of the goods be on the handheld's transfer slip?** It shows the value at cost, like the A4 sheet of chapter 39; the driver carries it.
- **Goods that arrive short: whose loss is it?** Today what did not arrive is written on the transfer as the difference, at cost. It left the sending shop's stock and enters nobody's, and it is in no shop's loss report. Should it be booked as a loss of the shop that sent, or of the shop that received, or decided each time?
- **May a shop send more than its books say it has?** It can today, as with every stock document: the level goes below zero and says so. Or should sending be refused when the books hold less?
- **When dated goods arrive short, which batch is short?** The page assumes the latest expiry is missing (the earliest is taken as arrived, so it is sold first). Should the receiving shop say which batch was short?
- **Who may send and who may receive between the shops?** Whoever may write stock documents does both, in the back office (and on the handheld once it has the screen). Should receiving, or taking a transfer back, be a manager's? Should the owner have to approve a transfer?
- **Should a shop be able to ask for goods?** Today the shop that has the goods sends them. A request from the other shop, approved by the sender, is not built.
- **Should the cost of the goods be on the printed transfer?** The A4 sheet shows the cost of one and the value at cost; the driver carries it.
- **A product the other shop does not have** cannot be sent until the owner pushes the list into that shop. Is that right, or should sending it add it there?
- **Which shop keeps the product list?** The owner's first shop, by rule; the list is changed there and pushed into the other. Should the owner be able to choose, or to keep a list that is no shop's?
- **May the second shop have its own prices?** It can today: the owner pushes "without prices" and each shop keeps what it set. If prices must always be the same, the tick goes and prices are always pushed.
- **Should promotions and suppliers be shared too?** A push carries products, variants, barcodes, categories, units and (when asked) prices. Promotions and suppliers stay each shop's own.
- **Should every shop get every product?** A push carries the whole list. A shop that sells only part of it would need a list of its own or categories left out.
- **Who may see the owner's view?** Only whoever owns the shops. A manager who works in both shops signs in to one at a time. Should a role be able to see both?
- **A slip of its own for store credit?** When credit is given the credit note says what the customer holds now, and when it is spent the receipt says what is left. The requirements say 'a store credit slip': are these two papers that slip, or is a separate one wanted?
- **Store credit on a sale a manager allowed, and in an exchange.** The till does not offer store credit on a sale that carries a manager's go-ahead (a discount above the limit, a typed price) or as the payment of an exchange: such sales are not shown to the backend first. Is either needed?
- **Does store credit expire?** The requirements do not say. It does not expire.
- **Who may take a customer off the list?** Adding, changing and deleting a customer are one right, which a cashier has. Should deleting be a manager's?
- **Customer cards.** Every customer has a code (`C0000123`) that a scan will find. Does the shop hand out cards? If it already has cards with numbers of its own, those numbers have to be stored instead.
- **The pilot shop's real product list.** The import was rehearsed on made-up files. A copy of the shop's own list, as early as possible, shows which of its columns the page cannot take (hand test 17).
- **A password of one's own, and an owner's forgotten password.** Whoever may edit staff sets an employee's password; nobody can change their own, and nothing recovers an owner's. Recovery needs e-mail or SMS, which the backend does not send. Which, and when?
- **Checkout layout and shift mode** (WS-111, WS-113) are in the requirements as settings; no till reads either. What should each change at the till?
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

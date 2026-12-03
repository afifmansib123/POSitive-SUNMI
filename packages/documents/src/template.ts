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

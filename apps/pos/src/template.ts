import { creditNoteReceipt, saleReceipt, sampleCreditNote, sampleSale, sampleShift, shiftReceipt, type Receipt, type SaleReceiptData, type Template, type TemplateDocument } from '@positive/documents';
import { api, hasEmployeeToken } from './api';
import { meta } from './db';
import { preview, print, printerInfo } from './hardware';
import { layout, template } from './paper';
import { receiptOptions } from './receipt';
import * as sender from './sender';
import * as staff from './staff';

// The receipt template on the terminal (POS-205): look at what a document will look like on
// THIS device's paper, switch its optional lines and the logo, print a test. The screen
// (PaperSheet in Till.tsx) calls these and decides nothing.
//
// What is drawn and test-printed is a made-up sale, credit note or shift from the shared
// package (the back office draws the same ones), with the shop's own head, by the same
// functions that make the real papers. Nothing here is stored as a document.
export const paper = async (): Promise<58 | 80> => (await printerInfo()).paper ?? 80;

// `t`: a template that is being edited and not saved yet; none: the one this terminal holds.
export function sample(document: TemplateDocument, width: 58 | 80, t?: Template): Receipt {
  const o = { ...receiptOptions(width), layout: layout(document, width, t ?? template(document, width)) };
  const s = JSON.parse(meta('shop') ?? '{}') as Partial<SaleReceiptData['shop']>;
  const shop = { name: s.name ?? meta('shopCode') ?? '', nameBn: s.nameBn, address: s.address, phone: s.phone, bin: s.bin };
  return document === 'sale' ? saleReceipt(sampleSale(shop), o) : document === 'credit_note' ? creditNoteReceipt(sampleCreditNote(shop), o) : shiftReceipt(sampleShift(shop), o);
}

// Drawn into a picture file, for the screen. Nothing is printed.
export const draw = async (document: TemplateDocument, t?: Template) => preview(sample(document, await paper(), t));

// A test print, by the template the terminal holds (what a real one would print by).
export const testPrint = async (document: TemplateDocument) => print(sample(document, await paper()));

// May the person at the till change it? Their role must allow it, and the backend must know
// them (a PIN token, which is only there when the backend answered at sign-in): the change is
// made at the backend, by them, not on this terminal.
export const mayEdit = () => staff.can('SETTINGS_EDIT') && hasEmployeeToken();

export type Saved = Template & { document: TemplateDocument; paper: number; own: boolean; version: number };
// Saved at the backend, with the version this terminal last fetched; the answer is what is
// stored now. The terminal's own copy follows by the usual way: a fetch, asked for here so
// that it does not wait for the broker.
export async function save(document: TemplateDocument, width: 58 | 80, t: Template, version: number): Promise<Saved> {
  const { logo, header, footer, hidden, footPictureId, footQr } = t;
  const after = await api<Saved>(`/receipt-templates/${document}/${width}`, { method: 'PUT', timeoutMs: 8000, body: { logo, header, footer, hidden, footPictureId, footQr, version } });
  sender.wake('paper.changed');
  return after;
}

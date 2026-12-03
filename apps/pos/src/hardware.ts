import { PAPER_DOTS, type Receipt } from '@positive/documents';
import Native from './native/NativeHardware';

// The device's hardware, as the rest of the app sees it. Nothing outside this file knows there
// is a native module, or which make of device it runs on.

// What the printer service answers for its state (Sunmi's numbers).
const STATES: Record<number, string> = {
  1: 'ready', 2: 'starting', 3: 'not connected', 4: 'out of paper', 5: 'too hot', 6: 'cover open', 7: 'cutter fault', 8: 'cutter fault', 9: 'no black mark', 505: 'no printer',
};

export interface PrinterInfo { present: boolean; state?: string; code?: number; paper?: 58 | 80; model?: string; version?: string; service?: string; density?: number }
export async function printerInfo(): Promise<PrinterInfo> {
  const i = JSON.parse(await Native.printerInfo());
  return i.present ? { ...i, code: i.state, state: STATES[i.state] ?? `state ${i.state}` } : { present: false };
}

export interface PrintResult { ok: boolean; why?: string; width?: number; height?: number; drawnMs?: number; sentMs?: number; doneMs?: number }
// Prints a receipt on the built-in printer. Resolves when the paper is out, or with the reason
// it is not. It never throws for a printer's sake: "a sale never waits for the printer"
// (section 7.3), so a failed print is an answer, not an error.
// For development only: make the next n prints fail, as a printer out of paper does. A printer
// cannot be made to run out from the computer, and the retry has to be seen working.
let failing = 0;
export const devFailPrints = (n: number) => { failing = n; };

export async function print(receipt: Receipt, cut = true): Promise<PrintResult> {
  if (failing > 0) { failing--; return { ok: false, why: 'out of paper (staged)' }; }
  try {
    const r = JSON.parse(await Native.printReceipt(JSON.stringify(receipt), PAPER_DOTS[receipt.paper], cut));
    return r.ok ? r : { ...r, ok: false, why: STATES[r.code] ?? r.message ?? `code ${r.code}` };
  } catch (e) {
    return { ok: false, why: (e as Error).message };
  }
}

// Draws the receipt into a picture file without printing it. For development: the picture can
// be fetched from the device and looked at.
export const preview = async (receipt: Receipt): Promise<{ path: string; width: number; height: number; renderMs: number }> =>
  JSON.parse(await Native.renderReceipt(JSON.stringify(receipt), PAPER_DOTS[receipt.paper]));

// The screen that faces the customer (POS-063, CF-001). On a device without one, showing does nothing.
// `payment`: the sale is being paid or was just paid: the shop's payment background shows behind it (WS-104).
export interface CustomerContent { title: string; rows: { left: string; right: string }[]; totalLabel: string; total: string; payment?: boolean }
export const customerDisplay = async (): Promise<{ present: boolean; width?: number; height?: number; name?: string }> => JSON.parse(await Native.customerDisplay());
export const showCustomer = (content: CustomerContent) => Native.showCustomer(JSON.stringify(content));
export const clearCustomer = () => Native.clearCustomer();

// The shop's pictures on this device (chapter 29): kept as files, under a name. A picture is
// handed over as the text the backend sent; what comes back is where it now is.
export const savePicture = async (name: string, base64: string): Promise<{ path: string; bytes: number }> => JSON.parse(await Native.savePicture(name, base64));
export const keepPictures = (names: string[]) => Native.keepPictures(JSON.stringify(names));
// What the customer's screen shows by itself when no sale is on it, and behind a payment.
export const customerPictures = (p: { idle: string[]; payment: string | null; seconds: number }) => Native.customerPictures(JSON.stringify(p)).catch(() => false);

// The device's own serial number, as its maker wrote it (on a Sunmi it is also on the label
// under the device, and it is what the partner portal knows the device by). A device that
// will not say answers '': the set-up screen then has it typed.
export interface DeviceInfo { serial: string; model: string; brand: string; android: string }
export const deviceInfo = async (): Promise<DeviceInfo> => { try { return JSON.parse(await Native.deviceInfo()); } catch { return { serial: '', model: '', brand: '', android: '' }; } };
export const deviceSerial = async () => (await deviceInfo()).serial;

// One scan, whichever scanner read it: a gun on USB or Bluetooth, or the one built into a handheld.
// `at` is the device's clock at the moment the scan was complete; `typedMs` how long a gun took
// to type it.
export interface Scan { code: string; source: string; at: number; keys?: number; typedMs?: number }
export const onScan = (listener: (scan: Scan) => void) => Native.onScan((json) => listener(JSON.parse(json) as Scan));

// The cash drawer on the terminal's drawer port. Nothing can tell whether a drawer is plugged
// in, or whether it is open: `ok` only means the command was given. `opened` is the service's
// own count of openings. A handheld has no port and answers ok: false.
export const drawerInfo = async (): Promise<{ service: boolean; opened?: number }> => JSON.parse(await Native.drawerInfo());
export const openDrawer = async (): Promise<{ ok: boolean; why?: string }> => { try { return JSON.parse(await Native.openDrawer()); } catch (e) { return { ok: false, why: (e as Error).message }; } };

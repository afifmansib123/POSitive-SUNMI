import { byBarcode, priceLocally, search } from './catalogue';
import { rows } from './db';

// Gate G1 of the requirements (section 12.1): with 20,000 products and 30,000 barcodes loaded
// and no connection, 200 scans in a row; the line must appear within 0.5 seconds of each scan.
//
// This measures the part of that half second that is ours to lose: from the scanned digits to
// a priced line. Each "scan" looks the barcode up and prices a cart that grows by that line,
// as a real basket does. Drawing the line on the screen comes on top (chapter 14).
export interface G1Report { scans: number; found: number; medianMs: number; p95Ms: number; maxMs: number; totalMs: number; searches: { text: string; hits: number; ms: number }[] }

const now = () => (globalThis as any).performance.now() as number;

export function runG1(scans = 200): G1Report {
  // 200 barcodes spread over the whole table, in no particular order.
  const codes = rows<{ code: string }>('select code from barcodes order by random() limit ?', [scans]).map((r) => r.code);
  const times: number[] = [];
  const lines: { id: string; variantId: string; quantity: number; packBarcodeId?: string }[] = [];
  let found = 0;
  for (const [i, code] of codes.entries()) {
    const started = now();
    const hit = byBarcode(code);
    if (hit && hit.status === 'on_sale') {
      found++;
      lines.push({ id: `L${i}`, variantId: hit.variantId, quantity: hit.quantity, ...(hit.packPrice !== null && hit.barcodeId ? { packBarcodeId: hit.barcodeId } : {}) });
      if (lines.length > 40) lines.shift(); // a basket of forty lines is a big basket
      priceLocally({ at: new Date().toISOString(), lines });
    }
    times.push(now() - started);
  }
  times.sort((a, b) => a - b);
  const at = (q: number) => Math.round(times[Math.min(times.length - 1, Math.floor(times.length * q))]! * 10) / 10;
  // Three searches a cashier might type: a common word, a Bangla word, and something that is not there
  // (the slowest case: every name is read to learn that nothing matches).
  const searches = ['rice', 'চাল', 'zz no such thing'].map((text) => { const t = now(); const hits = search(text).length; return { text, hits, ms: Math.round(now() - t) }; });
  return { scans: codes.length, found, medianMs: at(0.5), p95Ms: at(0.95), maxMs: at(1), totalMs: Math.round(times.reduce((a, b) => a + b, 0)), searches };
}

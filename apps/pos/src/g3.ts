import { db, meta, one, rows } from './db';
import { outbox, upload } from './outbox';
import { makeCashSale, markPrinted, openShift, unprinted } from './terminal';

// Gate G3 of the requirements (section 12.1): 1,500 sales with no connection, the app killed
// again and again, some of them between payment and print; then the connection comes back and
// is cut during the upload. It passes when no sale is lost, no number is repeated or skipped,
// and every sale reaches the backend exactly once.
//
// The run is written so that it survives being killed: how far it has come is read from the
// database every time, never kept in memory. Start the app again and it carries on.
const tick = () => new Promise<void>((ok) => setTimeout(ok, 0));
const made = () => one<{ n: number }>("select count(*) as n from documents where kind = 'sale'")!.n;

export async function makeSales(target: number, say: (tag: string, value: unknown) => void) {
  db.executeSync('insert or replace into meta (key, value) values (?, ?)', ['g3Target', String(target)]);
  if (!meta('shiftId')) await openShift(50000);
  const waiting = unprinted();
  if (waiting) say('G3_RESUMED', { sales: made(), storedButNotPrinted: waiting }); // what a kill between "paid" and "printed" leaves behind
  db.executeSync("update documents set printed = 1 where kind = 'sale' and printed = 0"); // the reprint a real terminal would offer

  const codes = rows<{ code: string; variantId: string; quantity: number }>(
    `select b.code, b.variant_id as variantId, b.quantity from barcodes b join variants v on v.id = b.variant_id join products p on p.id = v.product_id
     where v.status = 'on_sale' and p.status = 'on_sale' and b.pack_price is null order by random() limit 400`);
  for (let n = made(); n < target; n = made()) {
    const basket = Array.from({ length: 1 + (n % 5) }, (_, i) => codes[(n * 7 + i * 13) % codes.length]!).map((c) => ({ variantId: c.variantId, quantity: c.quantity }));
    const sale = await makeCashSale(basket); // "paid": stored, numbered
    await tick(); //                            a kill may land here ...
    markPrinted(sale.id); //                    ... before "printed"
    if ((n + 1) % 100 === 0) say('G3_MADE', { sales: n + 1, of: target, last: sale.invoiceNo });
  }
  db.executeSync("delete from meta where key = 'g3Target'");
  say('G3_ALL_MADE', { sales: made(), counter: one<{ value: number }>("select max(value) as value from counters where kind = 'invoice'")!.value, outbox: outbox() });
}

// Keep trying to upload until nothing is pending. A cut connection stops one round; the next begins where it stopped.
export async function uploadAll(say: (tag: string, value: unknown) => void) {
  const started = Date.now();
  for (let round = 1; ; round++) {
    const r = await upload(500);
    say('G3_UPLOAD', { round, ...r });
    if (r.left === 0) break;
    if (r.stoppedBy) await new Promise<void>((ok) => setTimeout(ok, 3000));
  }
  say('G3_UPLOADED', { seconds: Math.round((Date.now() - started) / 1000), outbox: outbox() });
}

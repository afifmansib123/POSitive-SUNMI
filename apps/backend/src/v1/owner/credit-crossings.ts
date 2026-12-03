// Store credit given in one shop and spent in another (HQ-023, AC-36), with no database in it.
//
// A customer's credit is one balance for all the shops of an owner (chapter 37). So "this
// taka was issued in shop one and spent in shop two" is not stored anywhere: it follows from
// the order of the ledger. The rule is the oldest credit is spent first:
//   - an entry above zero is credit ISSUED in its shop (a return paid as credit, or credit a
//     manager gave by hand): a lot, kept in the order it came;
//   - a sale paid with credit SPENDS: it uses up the oldest lots first. Every part of it that
//     comes out of a lot of another shop is a crossing: the shop that issued it holds the
//     money (it kept the customer's refund) and the shop that took it gave goods for nothing;
//   - credit taken away by hand uses up the oldest lots and crosses nothing: nobody gave goods;
//   - a sale that spent more than there was (an offline sale, stored as sold) is remembered,
//     and is matched to the credit that is issued next.
// The entries must be in the order the backend stored them.
export interface CreditEntry { id: string; customerId: string; shopId: string; type: 'refund' | 'sale' | 'adjustment'; amount: number; at: Date; saleId: string | null }
export interface Crossing { entryId: string; customerId: string; issuedShopId: string; spentShopId: string; amount: number; at: Date; saleId: string | null }

export function creditCrossings(entries: CreditEntry[]): Crossing[] {
  const out: Crossing[] = [];
  const lots = new Map<string, { shopId: string; left: number }[]>(); // per customer, oldest first
  const unbacked = new Map<string, { entry: CreditEntry; left: number }[]>(); // spent with nothing to spend
  const list = <T>(map: Map<string, T[]>, key: string) => { let l = map.get(key); if (!l) map.set(key, (l = [])); return l; };
  const cross = (spend: CreditEntry, issuedShopId: string, amount: number) => {
    if (issuedShopId !== spend.shopId) out.push({ entryId: spend.id, customerId: spend.customerId, issuedShopId, spentShopId: spend.shopId, amount, at: spend.at, saleId: spend.saleId });
  };
  for (const e of entries) {
    const mine = list(lots, e.customerId);
    const waiting = list(unbacked, e.customerId);
    if (e.amount > 0) {
      let left = e.amount;
      // First what was spent before there was anything: this credit is what backs it.
      while (left > 0 && waiting.length) {
        const w = waiting[0]!;
        const take = Math.min(left, w.left);
        cross(w.entry, e.shopId, take);
        w.left -= take; left -= take;
        if (!w.left) waiting.shift();
      }
      if (left > 0) mine.push({ shopId: e.shopId, left });
    } else if (e.amount < 0) {
      let left = -e.amount;
      while (left > 0 && mine.length) {
        const lot = mine[0]!;
        const take = Math.min(left, lot.left);
        if (e.type === 'sale') cross(e, lot.shopId, take);
        lot.left -= take; left -= take;
        if (!lot.left) mine.shift();
      }
      if (left > 0 && e.type === 'sale') waiting.push({ entry: e, left });
    }
  }
  return out;
}

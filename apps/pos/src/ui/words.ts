import { useSyncExternalStore } from 'react';
import { db, meta } from '../db';

// Every word the till shows, in English and Bangla (LOC-01: each user picks a language).
// The Bangla is to be corrected by a native reader before a shop sees it.
const WORDS = {
  search: ['Search by name or code', 'নাম বা কোড দিয়ে খুঁজুন'],
  empty: ['Scan an item, or search for it', 'পণ্য স্ক্যান করুন অথবা খুঁজুন'],
  noResults: ['Nothing found', 'কিছু পাওয়া যায়নি'],
  added: ['Added', 'যোগ হয়েছে'],
  notFound: ['Not in the catalogue', 'ক্যাটালগে নেই'],
  offSale: ['Not on sale', 'বিক্রয়ের জন্য নয়'],
  items: ['Items', 'পণ্য'],
  vat: ['VAT (included)', 'ভ্যাট (অন্তর্ভুক্ত)'],
  vatAdded: ['VAT', 'ভ্যাট'],
  total: ['Total', 'সর্বমোট'],
  toPay: ['To pay in cash', 'নগদে দিতে হবে'],
  cash: ['Cash', 'নগদ'],
  emptyBasket: ['Empty the basket', 'ঝুড়ি খালি করুন'],
  reprint: ['Print last receipt again', 'শেষ রসিদ আবার ছাপুন'],
  unprinted: ['Receipts not printed', 'ছাপা হয়নি এমন রসিদ'],
  received: ['Received', 'গৃহীত'],
  change: ['Change', 'ফেরত'],
  exact: ['Exact', 'সঠিক অঙ্ক'],
  confirm: ['Confirm', 'নিশ্চিত করুন'],
  cancel: ['Cancel', 'বাতিল'],
  notEnough: ['Less than the amount to pay', 'প্রদেয় অঙ্কের চেয়ে কম'],
  paid: ['Paid', 'পরিশোধিত'],
  receiptPrinted: ['Receipt printed', 'রসিদ ছাপা হয়েছে'],
  receiptFailed: ['Receipt NOT printed', 'রসিদ ছাপা হয়নি'],
  printAgain: ['Print again', 'আবার ছাপুন'],
  newSale: ['New sale', 'নতুন বিক্রয়'],
  drawer: ['Drawer', 'ড্রয়ার'],
  noSale: ['Open, no sale', 'বিক্রয় ছাড়া খুলুন'],
  cashIn: ['Cash in', 'নগদ জমা'],
  cashOut: ['Cash out', 'নগদ উত্তোলন'],
  amount: ['Amount', 'অঙ্ক'],
  reason: ['Reason', 'কারণ'],
  reasonNeeded: ['Choose or type a reason', 'কারণ বেছে নিন বা লিখুন'],
  rChange: ['Change from the bank', 'ব্যাংক থেকে খুচরা'],
  rSupplier: ['Paid a supplier', 'সরবরাহকারীকে পরিশোধ'],
  rSafe: ['Moved to the safe', 'সিন্দুকে রাখা হয়েছে'],
  rCheck: ['Checking the drawer', 'ড্রয়ার পরীক্ষা'],
  rCustomerChange: ['Change for a customer', 'ক্রেতাকে খুচরা'],
  openShift: ['Open the shift', 'শিফট শুরু করুন'],
  float: ['Cash in the drawer now', 'এখন ড্রয়ারে নগদ'],
  closeShift: ['Close shift', 'শিফট শেষ'],
  countDrawer: ['Count the drawer and enter the amount', 'ড্রয়ার গুনে অঙ্ক লিখুন'],
  shiftClosed: ['Shift closed', 'শিফট শেষ হয়েছে'],
  counted: ['Counted', 'গণনা'],
  expected: ['Expected', 'থাকার কথা'],
  over: ['Over', 'বেশি'],
  short: ['Short', 'কম'],
  noDifference: ['No difference', 'কোনো পার্থক্য নেই'],
  basketNotEmpty: ['Finish or empty the basket first', 'আগে ঝুড়ি শেষ বা খালি করুন'],
  quantity: ['Quantity', 'পরিমাণ'],
  ok: ['OK', 'ঠিক আছে'],
  signIn: ['Who is at the till?', 'কাউন্টারে কে আছেন?'],
  pickName: ['Pick your name', 'আপনার নাম বেছে নিন'],
  typePin: ['Type your PIN', 'আপনার পিন লিখুন'],
  pinWrong: ['Wrong PIN. Tries left', 'ভুল পিন। বাকি চেষ্টা'],
  pinLocked: ['Too many wrong PINs. Wait', 'অনেকবার ভুল পিন। অপেক্ষা করুন'],
  pinNoProof: ['This PIN must be set again in the back office before it works here', 'এখানে ব্যবহারের আগে ব্যাক অফিসে এই পিন আবার সেট করতে হবে'],
  pinNotAllowed: ['This person may not allow that', 'এই ব্যক্তি এটি অনুমোদন করতে পারেন না'],
  noStaff: ['No staff on this terminal yet. It needs a connection once.', 'এই টার্মিনালে এখনো কোনো কর্মী নেই। একবার সংযোগ প্রয়োজন।'],
  lock: ['Lock', 'লক'],
  mayNotSell: ['You may not sell at this terminal', 'আপনি এই টার্মিনালে বিক্রয় করতে পারবেন না'],
  managerDrawer: ['A manager must allow opening the drawer', 'ড্রয়ার খুলতে ম্যানেজারের অনুমতি প্রয়োজন'],
  managerClose: ['A manager must allow closing the shift', 'শিফট শেষ করতে ম্যানেজারের অনুমতি প্রয়োজন'],
  discount: ['Discount', 'ছাড়'],
  orderDiscount: ['Discount on the whole sale', 'সম্পূর্ণ বিক্রয়ে ছাড়'],
  percent: ['Percent', 'শতাংশ'],
  taka: ['Amount', 'অঙ্ক'],
  newPrice: ['New price', 'নতুন দর'],
  takeOff: ['Take it off', 'তুলে দিন'],
  managerDiscount: ['A manager must allow this discount', 'এই ছাড়ের জন্য ম্যানেজারের অনুমতি প্রয়োজন'],
  managerPrice: ['A manager must allow a changed price', 'দর পরিবর্তনের জন্য ম্যানেজারের অনুমতি প্রয়োজন'],
  tooMuch: ['More than the line is worth', 'লাইনের মূল্যের চেয়ে বেশি'],
  pricesSynced: ['The prices on this terminal were out of date and have been fetched again. Check the sale.', 'এই টার্মিনালের দাম পুরনো ছিল, আবার আনা হয়েছে। বিক্রয়টি দেখে নিন।'],
  online: ['Connected', 'সংযুক্ত'],
  offline: ['No connection', 'সংযোগ নেই'],
  waiting: ['waiting to be sent', 'পাঠানোর অপেক্ষায়'],
  since: ['since', 'থেকে'],
  refusedDocs: ['Not accepted by the back office', 'ব্যাক অফিস গ্রহণ করেনি'],
  pricesFrom: ['Prices last fetched', 'দাম সর্বশেষ আনা হয়েছে'],
  never: ['never', 'কখনো না'],
  pricesMayBeOld: ['Prices on this terminal may be out of date', 'এই টার্মিনালের দাম পুরনো হতে পারে'],
  sendNow: ['Send and fetch now', 'এখনই পাঠান ও আনুন'],
  close: ['Close', 'বন্ধ করুন'],
  print: ['Print', 'ছাপুন'],
  allSent: ['Everything has been sent', 'সবকিছু পাঠানো হয়েছে'],
  notSetUp: ['This terminal has not synced yet. It needs a connection once.', 'এই টার্মিনাল এখনো সিঙ্ক হয়নি। একবার সংযোগ প্রয়োজন।'],
} as const;
export type Word = keyof typeof WORDS;
export type Lang = 'en' | 'bn';

let lang: Lang = (meta('lang') as Lang | undefined) ?? 'en';
const listeners = new Set<() => void>();
export function setLang(next: Lang) {
  lang = next;
  db.executeSync('insert or replace into meta (key, value) values (?, ?)', ['lang', next]); // remembered on this terminal
  listeners.forEach((l) => l());
}
export function useWords() {
  const current = useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => lang);
  return { lang: current, t: (key: Word) => WORDS[key][current === 'en' ? 0 : 1], name: (en: string, bn?: string | null) => (current === 'bn' && bn ? bn : en) };
}

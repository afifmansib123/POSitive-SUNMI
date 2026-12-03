// Every error the backend can return, in one place.
// code: what the apps switch on. http: the HTTP status. en / bn: what the user reads.
export interface ErrorDef {
  code: string;
  http: number;
  en: string;
  bn: string;
}

export const ERRORS = {
  // 10xxxx platform
  VALIDATION: { code: '100001', http: 400, en: 'Check the values and try again.', bn: 'তথ্যগুলো দেখে আবার চেষ্টা করুন।' },
  NOT_FOUND: { code: '100002', http: 404, en: 'Not found.', bn: 'পাওয়া যায়নি।' },
  VERSION_CONFLICT: { code: '100003', http: 409, en: 'Someone else changed this. Reload and try again.', bn: 'অন্য কেউ এটি পরিবর্তন করেছে। রিলোড করে আবার চেষ্টা করুন।' },
  DUPLICATE_IN_PROGRESS: { code: '100004', http: 409, en: 'This request is already being processed.', bn: 'এই অনুরোধটি ইতিমধ্যে প্রক্রিয়াধীন।' },
  IDEMPOTENCY_KEY_REUSED: { code: '100005', http: 422, en: 'This request key was already used for a different request.', bn: 'এই কী অন্য অনুরোধে ব্যবহৃত হয়েছে।' },
  PUSH_UNAVAILABLE: { code: '100006', http: 503, en: 'Live updates are not available right now. Changes still arrive, a little later.', bn: 'লাইভ আপডেট এখন পাওয়া যাচ্ছে না। পরিবর্তনগুলো একটু পরে আসবে।' },
  INTERNAL: { code: '100999', http: 500, en: 'Something went wrong. Try again.', bn: 'কিছু একটা সমস্যা হয়েছে। আবার চেষ্টা করুন।' },
  // 11xxxx sign-in and access
  UNAUTHENTICATED: { code: '110001', http: 401, en: 'Sign in again.', bn: 'আবার সাইন ইন করুন।' },
  BAD_CREDENTIALS: { code: '110002', http: 401, en: 'Wrong phone, e-mail or password.', bn: 'ফোন, ই-মেইল বা পাসওয়ার্ড ভুল।' },
  NO_SHOP_ACCESS: { code: '110003', http: 403, en: 'You have no access to this shop.', bn: 'এই দোকানে আপনার প্রবেশাধিকার নেই।' },
  NO_PERMISSION: { code: '110004', http: 403, en: 'You are not allowed to do this.', bn: 'এটি করার অনুমতি আপনার নেই।' },
  ACCOUNT_TAKEN: { code: '110005', http: 409, en: 'This phone or e-mail is already registered.', bn: 'এই ফোন বা ই-মেইল ইতিমধ্যে নিবন্ধিত।' },
  // 12xxxx shops and terminals
  SHOP_CODE_TAKEN: { code: '120001', http: 409, en: 'This shop code is already used.', bn: 'এই দোকান কোড ইতিমধ্যে ব্যবহৃত।' },
  TERMINAL_NOT_BOUND: { code: '120002', http: 404, en: 'This device is not bound to a shop.', bn: 'এই ডিভাইসটি কোনো দোকানের সাথে যুক্ত নয়।' },
  SERIAL_TAKEN: { code: '120003', http: 409, en: 'This device is already bound to a shop.', bn: 'এই ডিভাইসটি ইতিমধ্যে একটি দোকানের সাথে যুক্ত।' },
  TERMINAL_SIGNED_OUT: { code: '120004', http: 401, en: 'This terminal was signed out in the back office. A manager must set it up again.', bn: 'ব্যাক অফিস থেকে এই টার্মিনালটি সাইন আউট করা হয়েছে। একজন ম্যানেজারকে এটি আবার সেট আপ করতে হবে।' },
  // chapter 29: the shop's pictures and where its paper prints
  PICTURE_NOT_A_PICTURE: { code: '120005', http: 422, en: 'This file is not a PNG or a JPEG picture.', bn: 'এই ফাইলটি PNG বা JPEG ছবি নয়।' },
  PICTURE_TOO_LARGE: { code: '120006', http: 422, en: 'This picture is too large for what it is for.', bn: 'যে কাজের জন্য ছবিটি, তার তুলনায় এটি অনেক বড়।' },
  PICTURE_LIMIT: { code: '120007', http: 409, en: 'There are already as many pictures of this kind as can be kept. Remove one first.', bn: 'এই ধরনের যতগুলো ছবি রাখা যায়, ততগুলো ইতিমধ্যে আছে। আগে একটি সরান।' },
  PICTURE_IN_USE: { code: '120008', http: 409, en: 'A receipt template prints this picture. Take it off the template first.', bn: 'একটি রসিদ টেমপ্লেট এই ছবিটি ছাপে। আগে টেমপ্লেট থেকে এটি সরান।' },
  PICTURES_UNAVAILABLE: { code: '120009', http: 503, en: 'The pictures cannot be reached right now. Try again.', bn: 'ছবিগুলো এখন পাওয়া যাচ্ছে না। আবার চেষ্টা করুন।' },
  STATION_NAME_TAKEN: { code: '120010', http: 409, en: 'The shop already has a station with this name.', bn: 'এই নামে দোকানে একটি স্টেশন ইতিমধ্যে আছে।' },
  STATION_IN_USE: { code: '120011', http: 409, en: 'A terminal belongs to this station. Give the terminal another station first.', bn: 'একটি টার্মিনাল এই স্টেশনের অধীনে আছে। আগে টার্মিনালটিকে অন্য স্টেশন দিন।' },
  // 13xxxx staff, roles, PIN
  PIN_WRONG: { code: '130001', http: 401, en: 'Wrong PIN.', bn: 'পিন ভুল।' },
  PIN_LOCKED: { code: '130002', http: 429, en: 'Too many wrong PINs. Wait a minute.', bn: 'অনেকবার ভুল পিন। এক মিনিট অপেক্ষা করুন।' },
  PIN_TAKEN: { code: '130003', http: 409, en: 'Another employee already uses this PIN.', bn: 'অন্য একজন কর্মী এই পিন ব্যবহার করছেন।' },
  PIN_AUTH_INVALID: { code: '130004', http: 403, en: 'The authorisation has expired or was already used.', bn: 'অনুমোদনের মেয়াদ শেষ বা ইতিমধ্যে ব্যবহৃত।' },
  EMPLOYEE_DISABLED: { code: '130005', http: 403, en: 'This employee is disabled.', bn: 'এই কর্মী নিষ্ক্রিয়।' },
  MANAGER_PROTECTED: { code: '130006', http: 409, en: 'The manager (00001) cannot be disabled or deleted.', bn: 'ম্যানেজার (০০০০১) নিষ্ক্রিয় বা মুছে ফেলা যাবে না।' },
  EMPLOYEE_NOT_DISABLED: { code: '130007', http: 409, en: 'Only a disabled employee can be deleted.', bn: 'শুধু নিষ্ক্রিয় কর্মী মুছে ফেলা যায়।' },
  ROLE_IN_USE: { code: '130008', http: 409, en: 'This role is still given to employees.', bn: 'এই ভূমিকা এখনও কর্মীদের দেওয়া আছে।' },
  ROLE_SYSTEM: { code: '130009', http: 409, en: 'A built-in role cannot be deleted.', bn: 'বিল্ট-ইন ভূমিকা মুছে ফেলা যাবে না।' },
  EMPLOYEE_HAS_LOGIN: { code: '130010', http: 409, en: 'This employee already has a login. Its phone or e-mail cannot be changed; the password can.', bn: 'এই কর্মীর ইতিমধ্যে লগইন আছে। এর ফোন বা ই-মেইল বদলানো যায় না; পাসওয়ার্ড যায়।' },
  EMPLOYEE_NO_LOGIN: { code: '130011', http: 409, en: 'This employee has no login to set a password for.', bn: 'এই কর্মীর কোনো লগইন নেই, তাই পাসওয়ার্ড দেওয়া যায় না।' },
  EMPLOYEE_HAS_RECORDS: { code: '130012', http: 409, en: 'This employee is named on sales or other records and cannot be deleted. Disabled, they can no longer sign in.', bn: 'এই কর্মীর নাম বিক্রয় বা অন্য রেকর্ডে আছে, তাই মুছে ফেলা যাবে না। নিষ্ক্রিয় থাকলে তিনি আর সাইন ইন করতে পারবেন না।' },
  // 14xxxx settings
  SETTING_UNKNOWN: { code: '140001', http: 404, en: 'Unknown setting.', bn: 'অজানা সেটিং।' },
  // 15xxxx catalogue
  CATEGORY_NAME_TAKEN: { code: '150001', http: 409, en: 'A category with this name already exists.', bn: 'এই নামে একটি ক্যাটাগরি ইতিমধ্যে আছে।' },
  CATEGORY_HAS_PRODUCTS: { code: '150002', http: 409, en: 'Move or delete the products in this category first.', bn: 'আগে এই ক্যাটাগরির পণ্যগুলো সরান বা মুছুন।' },
  UNIT_NAME_TAKEN: { code: '150003', http: 409, en: 'A unit with this name already exists.', bn: 'এই নামে একটি একক ইতিমধ্যে আছে।' },
  UNIT_IN_USE: { code: '150004', http: 409, en: 'Products still use this unit.', bn: 'পণ্যে এখনও এই একক ব্যবহৃত হচ্ছে।' },
  BARCODE_TAKEN: { code: '150005', http: 409, en: 'This barcode already belongs to another product.', bn: 'এই বারকোড ইতিমধ্যে অন্য পণ্যের।' },
  SHORT_CODE_TAKEN: { code: '150006', http: 409, en: 'This short code is already used.', bn: 'এই শর্ট কোড ইতিমধ্যে ব্যবহৃত।' },
  VARIANT_LAST: { code: '150007', http: 409, en: 'A product must keep at least one variant.', bn: 'একটি পণ্যে অন্তত একটি ভ্যারিয়েন্ট থাকতে হবে।' },
  VARIANT_IS_DEFAULT: { code: '150008', http: 409, en: 'Make another variant the default first.', bn: 'আগে অন্য একটি ভ্যারিয়েন্টকে ডিফল্ট করুন।' },
  IMPORT_IN_USE: { code: '150009', http: 409, en: 'Something was sold, counted or moved since this import. It is no trial any more and cannot be wiped.', bn: 'এই আমদানির পর কিছু বিক্রি, গণনা বা স্থানান্তর হয়েছে। এটি আর পরীক্ষামূলক নয় এবং মুছে ফেলা যাবে না।' },
  IMPORT_WIPED: { code: '150010', http: 409, en: 'This import was wiped. Start a new one.', bn: 'এই আমদানি মুছে ফেলা হয়েছে। নতুন একটি শুরু করুন।' },
  PUSH_RUNNING: { code: '150011', http: 409, en: 'A push into this shop is still running. Wait for it to finish.', bn: 'এই দোকানে একটি পুশ এখনও চলছে। শেষ হওয়া পর্যন্ত অপেক্ষা করুন।' },
  PUSH_NOT_THIS_SHOP: { code: '150012', http: 422, en: 'This shop keeps the list. The list is pushed into the other shops.', bn: 'এই দোকানেই তালিকা রাখা হয়। তালিকা অন্য দোকানগুলোতে পাঠানো হয়।' },
  // 16xxxx pricing: VAT items, promotions, price check
  VAT_ITEM_NAME_TAKEN: { code: '160001', http: 409, en: 'A VAT item with this name already exists.', bn: 'এই নামে একটি ভ্যাট আইটেম ইতিমধ্যে আছে।' },
  VAT_ITEM_IN_USE: { code: '160002', http: 409, en: 'Categories still use this VAT item.', bn: 'ক্যাটাগরিতে এখনও এই ভ্যাট আইটেম ব্যবহৃত হচ্ছে।' },
  VAT_ITEM_SYSTEM: { code: '160003', http: 409, en: 'A built-in VAT item cannot be deleted.', bn: 'বিল্ট-ইন ভ্যাট আইটেম মুছে ফেলা যাবে না।' },
  PROMOTION_NOT_PENDING: { code: '160004', http: 409, en: 'Only a promotion that has not started can be changed or deleted.', bn: 'শুধু শুরু না হওয়া প্রমোশন পরিবর্তন বা মুছে ফেলা যায়।' },
  PROMOTION_NOT_RUNNING: { code: '160005', http: 409, en: 'Only a running promotion can be ended.', bn: 'শুধু চলমান প্রমোশন শেষ করা যায়।' },
  PRICING_CLOCK_SKEW: { code: '160006', http: 409, en: 'The clock of this device is wrong. Correct the time and try again.', bn: 'এই ডিভাইসের ঘড়ি ভুল। সময় ঠিক করে আবার চেষ্টা করুন।' },
  // 17xxxx sales, shifts and cash
  SHIFT_NOT_FOUND: { code: '170001', http: 404, en: 'This shift is not known. Sync the shift first.', bn: 'এই শিফটটি অজানা। আগে শিফট সিঙ্ক করুন।' },
  SHIFT_ALREADY_OPEN: { code: '170002', http: 409, en: 'This terminal already has an open shift.', bn: 'এই টার্মিনালে ইতিমধ্যে একটি শিফট খোলা আছে।' },
  SHIFT_CLOSED: { code: '170003', http: 409, en: 'This shift is closed.', bn: 'এই শিফটটি বন্ধ।' },
  SALE_PRICES_CHANGED: { code: '170004', http: 409, en: 'Prices have changed. Review the sale before taking payment.', bn: 'দাম পরিবর্তিত হয়েছে। পেমেন্ট নেওয়ার আগে বিক্রয়টি দেখে নিন।' },
  SALE_DOES_NOT_ADD_UP: { code: '170005', http: 422, en: 'The amounts of this sale do not add up.', bn: 'এই বিক্রয়ের হিসাব মিলছে না।' },
  SALE_PAYMENT_MISMATCH: { code: '170006', http: 422, en: 'The payments do not equal the total.', bn: 'পেমেন্ট মোট টাকার সমান নয়।' },
  INVOICE_NUMBER_INVALID: { code: '170007', http: 422, en: 'The invoice number does not belong to this terminal and date.', bn: 'ইনভয়েস নম্বরটি এই টার্মিনাল ও তারিখের নয়।' },
  INVOICE_NUMBER_TAKEN: { code: '170008', http: 409, en: 'This invoice number was already used.', bn: 'এই ইনভয়েস নম্বর ইতিমধ্যে ব্যবহৃত।' },
  BUYER_DETAILS_REQUIRED: { code: '170009', http: 422, en: 'An invoice of this amount needs the buyer\'s name and BIN.', bn: 'এই পরিমাণের ইনভয়েসে ক্রেতার নাম ও বিআইএন প্রয়োজন।' },
  APPROVAL_REQUIRED: { code: '170010', http: 403, en: 'A manager must approve this.', bn: 'একজন ম্যানেজারের অনুমোদন প্রয়োজন।' },
  HELD_SALE_NOT_FOUND: { code: '170011', http: 404, en: 'This held sale is not known here.', bn: 'এই স্থগিত বিক্রয়টি এখানে নেই।' },
  HELD_SALE_TAKEN: { code: '170012', http: 409, en: 'This held sale was already taken at another terminal.', bn: 'এই স্থগিত বিক্রয়টি অন্য টার্মিনালে ইতিমধ্যে নেওয়া হয়েছে।' },
  // 18xxxx payments
  PAYMENT_METHOD_NAME_TAKEN: { code: '180001', http: 409, en: 'A payment method with this name already exists.', bn: 'এই নামে একটি পেমেন্ট পদ্ধতি ইতিমধ্যে আছে।' },
  PAYMENT_METHOD_SYSTEM: { code: '180002', http: 409, en: 'Cash cannot be deleted or switched off.', bn: 'নগদ মুছে ফেলা বা বন্ধ করা যাবে না।' },
  PAYMENT_METHOD_INVALID: { code: '180003', http: 422, en: 'This payment method is not available in this shop.', bn: 'এই পেমেন্ট পদ্ধতিটি এই দোকানে চালু নেই।' },
  PAYMENT_DETAILS_MISSING: { code: '180004', http: 422, en: 'This payment needs its reference or approval details.', bn: 'এই পেমেন্টের রেফারেন্স বা অনুমোদনের তথ্য প্রয়োজন।' },
  PAYMENT_NOT_PAID: { code: '180005', http: 409, en: 'This payment has not been paid.', bn: 'এই পেমেন্টটি এখনও পরিশোধ হয়নি।' },
  PAYMENT_ALREADY_USED: { code: '180006', http: 409, en: 'This payment already belongs to a sale.', bn: 'এই পেমেন্টটি ইতিমধ্যে একটি বিক্রয়ের সাথে যুক্ত।' },
  PAYMENT_ALREADY_PAID: { code: '180007', http: 409, en: 'The customer has already paid. Complete the sale.', bn: 'ক্রেতা ইতিমধ্যে পরিশোধ করেছেন। বিক্রয়টি সম্পন্ন করুন।' },
  PAYMENT_NEEDS_CONNECTION: { code: '180008', http: 409, en: 'This payment method needs a connection.', bn: 'এই পেমেন্ট পদ্ধতির জন্য সংযোগ প্রয়োজন।' },
  PAYMENT_PROVIDER_UNAVAILABLE: { code: '180009', http: 503, en: 'The payment provider is not answering. Use another method.', bn: 'পেমেন্ট প্রোভাইডার সাড়া দিচ্ছে না। অন্য পদ্ধতি ব্যবহার করুন।' },
  STATEMENT_INVALID: { code: '180010', http: 422, en: 'The statement file could not be read.', bn: 'স্টেটমেন্ট ফাইলটি পড়া যায়নি।' },
  // 19xxxx refunds, voids, exchanges
  SALE_NOT_FOUND: { code: '190001', http: 404, en: 'This sale is not known here yet. Sync the sale first.', bn: 'এই বিক্রয়টি এখনও এখানে নেই। আগে বিক্রয়টি সিঙ্ক করুন।' },
  REFUND_EXCEEDS_SALE: { code: '190002', http: 409, en: 'More is being returned than is left of this sale.', bn: 'এই বিক্রয়ের অবশিষ্টের চেয়ে বেশি ফেরত দেওয়া হচ্ছে।' },
  REFUND_DOES_NOT_ADD_UP: { code: '190003', http: 422, en: 'The amounts of this refund are not those recorded on the sale.', bn: 'এই রিফান্ডের হিসাব বিক্রয়ে নথিভুক্ত হিসাবের সাথে মিলছে না।' },
  REFUND_PAYMENT_MISMATCH: { code: '190004', http: 422, en: 'What is paid back does not equal the refund.', bn: 'ফেরত দেওয়া টাকা রিফান্ডের সমান নয়।' },
  CREDIT_NOTE_NUMBER_INVALID: { code: '190005', http: 422, en: 'The credit note number does not belong to this terminal and date.', bn: 'ক্রেডিট নোট নম্বরটি এই টার্মিনাল ও তারিখের নয়।' },
  CREDIT_NOTE_NUMBER_TAKEN: { code: '190006', http: 409, en: 'This credit note number was already used.', bn: 'এই ক্রেডিট নোট নম্বর ইতিমধ্যে ব্যবহৃত।' },
  REFUND_PAYMENT_NOT_PENDING: { code: '190007', http: 409, en: 'This refund payment is not waiting to be sent.', bn: 'এই রিফান্ড পেমেন্টটি পাঠানোর অপেক্ষায় নেই।' },
  EXCHANGE_CREDIT_INVALID: { code: '190008', http: 409, en: 'The exchange credit does not belong to this sale or was already used.', bn: 'এক্সচেঞ্জ ক্রেডিটটি এই বিক্রয়ের নয় বা ইতিমধ্যে ব্যবহৃত।' },
  RETURN_PRODUCT_NOT_HERE: { code: '190009', http: 422, en: 'This shop does not have this product from the shared list, so it cannot take it back. Return it at the shop that sold it, or push the list into this shop first.', bn: 'এই দোকানে যৌথ তালিকার এই পণ্যটি নেই, তাই এখানে ফেরত নেওয়া যাবে না। যে দোকান বিক্রি করেছে সেখানে ফেরত দিন, অথবা আগে তালিকাটি এই দোকানে পুশ করুন।' },
  // 20xxxx stock
  SUPPLIER_NAME_TAKEN: { code: '200101', http: 409, en: 'A supplier with this name already exists.', bn: 'এই নামে একজন সরবরাহকারী ইতিমধ্যে আছেন।' },
  SUPPLIER_IN_USE: { code: '200102', http: 409, en: 'This supplier has an order that is still open.', bn: 'এই সরবরাহকারীর একটি অর্ডার এখনও খোলা আছে।' },
  PURCHASE_ORDER_STATE: { code: '200103', http: 409, en: 'The order is not in a state that allows this.', bn: 'অর্ডারটি এখন যে অবস্থায় আছে তাতে এটি করা যায় না।' },
  NOTHING_TO_ORDER: { code: '200104', http: 409, en: 'Nothing on this list can be ordered now: it is on order already, or no quantity is set.', bn: 'এই তালিকার কিছুই এখন অর্ডার করা যাচ্ছে না: আগেই অর্ডার করা আছে, অথবা পরিমাণ ঠিক করা নেই।' },
  STOCK_INSUFFICIENT: { code: '200001', http: 409, en: 'Not enough stock for this sale.', bn: 'এই বিক্রয়ের জন্য যথেষ্ট স্টক নেই।' },
  STOCK_DOCUMENT_SUBMITTED: { code: '200002', http: 409, en: 'This stock document was already submitted and cannot be changed.', bn: 'এই স্টক ডকুমেন্টটি ইতিমধ্যে জমা হয়েছে, পরিবর্তন করা যাবে না।' },
  TRANSFER_NOT_TIED: { code: '200003', http: 422, en: 'The other shop does not have these products from the shared list yet. Push the list into it first.', bn: 'অন্য দোকানে যৌথ তালিকার এই পণ্যগুলো এখনও নেই। আগে তালিকাটি সেখানে পুশ করুন।' },
  TRANSFER_NOT_IN_TRANSIT: { code: '200004', http: 409, en: 'This transfer is no longer on its way: it was received or taken back.', bn: 'এই ট্রান্সফার আর পথে নেই: এটি গ্রহণ করা হয়েছে বা ফিরিয়ে নেওয়া হয়েছে।' },
  // 21xxxx customers and store credit
  CUSTOMER_PHONE_TAKEN: { code: '210001', http: 409, en: 'A customer with this phone number already exists.', bn: 'এই ফোন নম্বরে একজন গ্রাহক ইতিমধ্যে আছেন।' },
  CUSTOMER_NOT_FOUND: { code: '210002', http: 404, en: 'This customer is not known here.', bn: 'এই গ্রাহক এখানে নেই।' },
  CUSTOMER_HAS_CREDIT: { code: '210003', http: 409, en: 'This customer still has store credit. Bring the balance to zero first.', bn: 'এই গ্রাহকের স্টোর ক্রেডিট এখনও আছে। আগে ব্যালেন্স শূন্য করুন।' },
  STORE_CREDIT_INSUFFICIENT: { code: '210004', http: 409, en: 'The customer does not have this much store credit.', bn: 'গ্রাহকের এত স্টোর ক্রেডিট নেই।' },
  STORE_CREDIT_NEEDS_CUSTOMER: { code: '210005', http: 409, en: 'Store credit needs a customer on the sale.', bn: 'স্টোর ক্রেডিটের জন্য বিক্রয়ে একজন গ্রাহক থাকতে হবে।' },
  STORE_CREDIT_METHOD_EXISTS: { code: '210006', http: 409, en: 'This shop already has a store credit method.', bn: 'এই দোকানে স্টোর ক্রেডিট পদ্ধতি ইতিমধ্যে আছে।' },
} as const satisfies Record<string, ErrorDef>;

export type ErrorKey = keyof typeof ERRORS;

// What can be wrong with ONE row of an import (chapter 23). Not errors of a request: an import
// answers 'ok' and lists the rows it left out, each with the cell at fault and one of these.
export const ROW_PROBLEMS = {
  name_missing: { en: 'The product has no name.', bn: 'পণ্যের নাম নেই।' },
  too_long: { en: 'This text is too long.', bn: 'এই লেখাটি খুব বড়।' },
  category_missing: { en: 'A new product needs a category.', bn: 'নতুন পণ্যের ক্যাটাগরি দরকার।' },
  unit_unknown: { en: 'The shop has no unit with this name or symbol.', bn: 'এই নাম বা চিহ্নের কোনো একক দোকানে নেই।' },
  unit_not_weight: { en: 'A product sold by weight needs a weight unit (g or kg).', bn: 'ওজনে বিক্রি হওয়া পণ্যের ওজনের একক (গ্রাম বা কেজি) দরকার।' },
  sold_by_bad: { en: 'Write "piece" or "weight".', bn: '"piece" অথবা "weight" লিখুন।' },
  price_missing: { en: 'A new product needs a price.', bn: 'নতুন পণ্যের দাম দরকার।' },
  amount_bad: { en: 'Not an amount like 450.00.', bn: '৪৫০.০০ এর মতো টাকার অঙ্ক নয়।' },
  barcode_bad: { en: 'A barcode is 5 to 14 digits.', bn: 'বারকোড ৫ থেকে ১৪ অঙ্কের হয়।' },
  barcode_twice: { en: 'The same barcode is written twice in this row.', bn: 'এই সারিতে একই বারকোড দুইবার আছে।' },
  barcodes_many: { en: 'More than 20 barcodes in one row.', bn: 'এক সারিতে ২০টির বেশি বারকোড।' },
  barcodes_differ: { en: 'The barcodes of this row already belong to different products or variants.', bn: 'এই সারির বারকোডগুলো ইতিমধ্যে ভিন্ন ভিন্ন পণ্য বা ভ্যারিয়েন্টের।' },
  pack_incomplete: { en: 'A pack needs both its barcode and its quantity.', bn: 'প্যাকের বারকোড ও পরিমাণ দুটোই দরকার।' },
  quantity_bad: { en: 'Not a quantity like 24 or 0.5.', bn: '২৪ বা ০.৫ এর মতো পরিমাণ নয়।' },
  short_code_bad: { en: 'A short code is 1 to 12 letters or digits.', bn: 'শর্ট কোড ১ থেকে ১২টি অক্ষর বা অঙ্ক।' },
  short_code_taken: { en: 'This short code is already used by another product.', bn: 'এই শর্ট কোড অন্য পণ্যে ব্যবহৃত।' },
  status_bad: { en: 'Write "on sale" or "off sale".', bn: '"on sale" অথবা "off sale" লিখুন।' },
  name_ambiguous: { en: 'Several products have this name. Give the row a barcode.', bn: 'এই নামে একাধিক পণ্য আছে। সারিতে একটি বারকোড দিন।' },
  variant_name_missing: { en: 'This product has variants: say which one.', bn: 'এই পণ্যের ভ্যারিয়েন্ট আছে: কোনটি তা লিখুন।' },
  variant_unnamed: { en: 'This product has one variant without a name. Name it before adding another.', bn: 'এই পণ্যের একটি নামহীন ভ্যারিয়েন্ট আছে। আরেকটি যোগ করার আগে তার নাম দিন।' },
  variant_name_taken: { en: 'This product already has a variant with this name.', bn: 'এই পণ্যে এই নামের একটি ভ্যারিয়েন্ট ইতিমধ্যে আছে।' },
  stock_cost_missing: { en: 'Opening stock needs a cost: what one unit is worth.', bn: 'শুরুর স্টকের জন্য ক্রয়মূল্য দরকার: এক এককের দাম কত।' },
  stock_already_there: { en: 'This product already has stock movements. Correct its stock with a stocktake.', bn: 'এই পণ্যের স্টক ইতিমধ্যে নড়াচড়া করেছে। স্টকটেক দিয়ে স্টক ঠিক করুন।' },
  quantity_whole: { en: 'This unit is counted in whole numbers.', bn: 'এই একক পূর্ণ সংখ্যায় গণনা হয়।' },
  date_bad: { en: 'Not a date like 2027-06-30.', bn: '২০২৭-০৬-৩০ এর মতো তারিখ নয়।' },
  duplicate_row: { en: 'The same product as an earlier row of this file.', bn: 'এই ফাইলের আগের একটি সারির একই পণ্য।' },
} as const satisfies Record<string, { en: string; bn: string }>;
export type RowProblem = keyof typeof ROW_PROBLEMS;
export type Lang = 'en' | 'bn';

export function errorMessage(key: ErrorKey, lang: Lang = 'en'): string {
  return ERRORS[key][lang];
}

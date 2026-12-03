import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { FlatList, Image, Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { ApiError, deviceType } from '../api';
import * as basket from '../basket';
import * as customers from '../customers';
import { search, vatChoices, type Found } from '../catalogue';
import * as floor from '../floor';
import * as floordoc from '../floordoc';
import * as held from '../held';
import { meta } from '../db';
import { isCustomerCode, TEMPLATE_FIELDS, type TemplateDocument } from '@positive/documents';
import * as paper from '../paper';
import * as templates from '../template';
import { ERRORS, errorMessage, type ErrorKey } from '@positive/error-codes';
import { APP_VERSION } from '../version';
import type { Discount } from '@positive/pricing';
import type { MovementType, PaymentEntry } from '../terminal';
import { Refused, refundAmounts, unprinted, type KnownSale } from '../terminal';
import { abandon, canAsk, cashDue, cashier, endShift, lastSale, mirror, money, moveCash, notPrinted, pay, printSale, quantity, shiftOpen, shopName, startShift, type Closed, type Paid } from '../till';
import { creditRoute, exchange, exchangeQuote, findSale, NoAnswer, recentSales, refund, refundRoutes, type Returned, type ReturnInput } from '../returns';
import { clearPending, detail, entryFor, methods, pending, savePending, standing, type CreditContext, type Method, type Problem } from '../payment';
import * as sender from '../sender';
import * as staff from '../staff';
import { Keypad, parse, useNarrow } from './Keypad';
import { PinEntry } from './SignIn';
import { setLang, useWords, type Word } from './words';

// The selling screen of a counter. It holds no rule of its own: what a scan does is basket.ts,
// what paying does is till.ts. This file arranges, shows and asks.
// `approvedBy`: the manager who allowed it, when the person at the till may not do it alone.
type Modal = null | { kind: 'approve'; permission: 'OPEN_DRAWER' | 'SHIFT_CLOSE' | 'REFUND' | 'VOID'; invoiceNo?: string; abandon?: { taken: PaymentEntry[]; reason: string } }
  | { kind: 'abandon'; taken: PaymentEntry[] }
  | { kind: 'find'; approvedBy?: string; invoiceNo?: string } | { kind: 'return'; sale: KnownSale; approvedBy?: string } | { kind: 'returned'; done: Returned } | { kind: 'lend'; permission: basket.Lendable; undo: () => void }
  | { kind: 'edit'; key: string | null } // a discount or a new price, on one line or (key null) on the whole sale
  | { kind: 'status' } | { kind: 'paper' } | { kind: 'unprinted' } | { kind: 'check' } // the price check: it looks and sells nothing
  | { kind: 'floor' } // stock documents by scan, on a handheld
  | { kind: 'customer'; code?: string } // whom the sale is made to; `code`: a card was scanned
  | { kind: 'hold' } | { kind: 'held' } | { kind: 'buyer'; thenPay?: boolean } | { kind: 'open' } | { kind: 'weigh'; found: Found }
  | { kind: 'pay'; exchange?: { input: ReturnInput; total: number }; entries?: PaymentEntry[] } | { kind: 'paid'; paid: Paid } | { kind: 'drawer'; approvedBy?: string } | { kind: 'close'; approvedBy?: string } | { kind: 'closed'; closed: Closed } | { kind: 'quantity'; key: string; decimals: 0 | 3; now: number };

// `dev`: a development build, which has the development screen behind the button "Dev".
export function Till({ onDev, dev, synced, onStale }: { onDev: () => void; dev: boolean; synced: number; onStale: () => Promise<void> }) {
  const { t, name, lang } = useWords();
  const b = useSyncExternalStore(basket.subscribe, basket.get);
  const me = useSyncExternalStore(staff.subscribe, staff.session);
  const link = useSyncExternalStore(sender.subscribe, sender.get);
  const { width, height } = useWindowDimensions();
  const wide = width > height;
  const [query, setQuery] = useState('');
  const [modal, setModal] = useState<Modal>(null);
  const [tick, setTick] = useState(0); // raised when something outside React's sight changed (a shift, a print)
  const refresh = () => setTick((n) => n + 1);
  // A sync has finished: what the till read from the database as it was drawn may be older than
  // what is there now. Seen on a terminal installed again in the middle of a shift: the backend's
  // open shift had been taken up, and the screen still asked to open one.
  useEffect(() => { setTick((n) => n + 1); }, [synced]);
  const [error, setError] = useState<string | null>(null);
  const guard = async (work: () => Promise<void>) => { try { setError(null); await work(); } catch (e) { setError((e as Error).message); } refresh(); };

  // The customer sees every change of the basket.
  useEffect(() => { if (!modal || modal.kind === 'pay' || modal.kind === 'quantity') mirror(b).catch(() => {}); }, [b, modal]);

  // No scan lands in the basket while a sheet is open or no shift is.
  useEffect(() => { basket.hold(modal !== null || !shiftOpen() || !me, modal?.kind === 'find'); return () => basket.hold(false); }, [modal, tick, me]);

  // The code on a receipt was scanned: someone is bringing something back.
  const openReturns = (invoiceNo?: string) => setModal(staff.can('REFUND') ? { kind: 'find', invoiceNo } : { kind: 'approve', permission: 'REFUND', invoiceNo });
  useEffect(() => { if (b.notice?.kind !== 'invoice') return;
    // A receipt scanned while the cashier is already being asked "which sale?" is the answer to that question.
    if (modal?.kind === 'find') setModal({ ...modal, invoiceNo: b.notice.invoiceNo });
    else if (!modal) openReturns(b.notice.invoiceNo);
  }, [b.notice]); // eslint-disable-line react-hooks/exhaustive-deps

  // A customer's card was scanned at the till: the sheet opens and asks the backend who it is.
  useEffect(() => { if (b.notice?.kind === 'customer' && !modal) setModal({ kind: 'customer', code: b.notice.code }); }, [b.notice]); // eslint-disable-line react-hooks/exhaustive-deps

  // A payment was in progress when the app stopped (AC-11): the basket and the parts already
  // taken come back, with the payment box open, to be finished or cancelled.
  useEffect(() => {
    const p = pending();
    if (!p || !me || !shiftOpen() || modal || basket.get().lines.length) return;
    basket.unpark(p.parked);
    for (const a of p.approvals) basket.allow(a.permission as basket.Lendable, a.approvedBy);
    setError(t('pendingFound'));
    setModal({ kind: 'pay', entries: p.entries });
  }, [me, tick]); // eslint-disable-line react-hooks/exhaustive-deps

  // A weighed item was picked or scanned by its own barcode: it is a line once it has a weight.
  useEffect(() => { if (b.notice?.kind === 'weigh' && !modal) setModal({ kind: 'weigh', found: b.notice.found }); }, [b.notice]); // eslint-disable-line react-hooks/exhaustive-deps
  const parkedHere = useMemo(() => held.heldHere(), [tick, b, modal]);

  const results = useMemo(() => (query.trim().length >= 2 ? search(query.trim(), 30) : []), [query]);
  const waiting = useMemo(() => unprinted(), [tick, b, modal]);
  const open = useMemo(() => shiftOpen(), [tick, modal]);

  if (!meta('shopCode')) return <Centered><Text style={s.big}>{t('notSetUp')}</Text>{dev ? <Button id="till-dev" label="Dev" onPress={onDev} /> : null}</Centered>;
  // Nobody is signed in: the till shows nothing of the shop but the names.
  if (!me) return <Centered><PinEntry id="signin" title={t('signIn')} people={staff.staffList()} check={staff.signIn} onDone={() => { setError(null); refresh(); }} />{dev ? <Button id="till-dev" small quiet label="Dev" onPress={onDev} /> : null}</Centered>;
  if (!staff.can('SELL')) return <Centered><Text style={s.big}>{me.name}: {t('mayNotSell')}</Text><Button id="till-lock" label={t('lock')} onPress={staff.signOut} /></Centered>;
  if (!open && modal?.kind !== 'closed') return <OpenShift onOpen={(float) => guard(async () => { await startShift(float); })} onDev={dev ? onDev : undefined} error={error} />;

  // After a discount or a new price: may this person do that alone? If not, a manager's PIN, or it is undone.
  const changed = (undo: () => void) => { const need = basket.needs()[0]; setModal(need ? { kind: 'lend', permission: need, undo } : null); };
  const total = b.result?.totals.total ?? 0;
  const discounts = b.result ? b.result.totals.manualDiscount + b.result.totals.orderManualDiscount + b.result.totals.promotionDiscount + b.result.totals.orderPromotionDiscount : 0;
  const due = cashDue(total);
  const pick = (found: Found) => { basket.add(found); setQuery(''); };

  return (
    <View style={s.screen}>
      <View style={s.bar}>
        <Text style={s.barTitle}>{shopName()}</Text>
        <Text style={s.barText} testID="till-cashier">{me.name}</Text>
        <View style={s.grow} />
        <Pressable testID="till-status" style={[s.chip, link.online === false ? s.chipOff : link.waiting || link.refused.length ? s.chipBusy : s.chipOn]} onPress={() => setModal({ kind: 'status' })}>
          <Text style={s.chipText} testID="till-status-text">{link.online === false ? `${t('offline')}${link.offlineSince ? ` ${ago(link.offlineSince)}` : ''}` : t('online')}{link.waiting ? ` · ${link.waiting}` : ''}{link.refused.length ? ` · ! ${link.refused.length}` : ''}</Text>
        </Pressable>
        <Button id="till-lang" small label={lang === 'en' ? 'বাংলা' : 'English'} onPress={() => setLang(lang === 'en' ? 'bn' : 'en')} />
        <Button id="till-returns" small label={t('returns')} onPress={() => openReturns()} />
        {deviceType() === 'handheld' ? null : <Button id="till-drawer" small label={t('drawer')} onPress={() => setModal(staff.can('OPEN_DRAWER') ? { kind: 'drawer' } : { kind: 'approve', permission: 'OPEN_DRAWER' })} />}
        <Button id="till-close-shift" small label={t('closeShift')} onPress={() => (b.lines.length ? setError(t('basketNotEmpty')) : setModal(staff.can('SHIFT_CLOSE') ? { kind: 'close' } : { kind: 'approve', permission: 'SHIFT_CLOSE' }))} />
        <Button id="till-lock" small quiet label={t('lock')} onPress={() => (b.lines.length ? setError(t('basketNotEmpty')) : staff.signOut())} />
        {dev ? <Button id="till-dev" small quiet label="Dev" onPress={onDev} /> : null}
      </View>

      <View style={[s.body, !wide && s.column]}>
        <View style={s.left}>
          <TextInput testID="till-search" style={s.search} value={query} onChangeText={setQuery} placeholder={t('search')} placeholderTextColor="#8a93a0" autoCorrect={false} autoCapitalize="none" />
          {query.trim().length >= 2 ? (
            <FlatList data={results} keyExtractor={(r) => r.variantId} keyboardShouldPersistTaps="handled" ListEmptyComponent={<Text style={s.hint}>{t('noResults')}</Text>}
              renderItem={({ item }) => (
                <Pressable testID={`result-${item.variantId}`} style={s.result} onPress={() => pick(item)}>
                  <Text style={s.lineName}>{name(item.name, item.nameBn)}{item.variantName && item.variantName !== item.name ? ` · ${item.variantName}` : ''}</Text>
                  <Text style={s.linePrice}>{money(item.price)}</Text>
                </Pressable>
              )} />
          ) : (
            <FlatList data={b.lines} keyExtractor={(l) => l.key} ListEmptyComponent={<Text style={s.hint}>{t('empty')}</Text>}
              renderItem={({ item, index }) => (
                <View style={[s.line, !wide && s.lineNarrow]} testID={`line-${index}`}>
                  <View style={wide ? s.grow : s.lineHead}>
                    <Text style={[s.lineName, !wide && s.flat]}>{name(item.found.name, item.found.nameBn)}</Text>
                    <Text style={s.lineSub}>{item.open ? `${money(item.open.price)} · ${t('openItem')}` : `${money(item.found.packPrice ?? item.found.price)} / ${item.packBarcodeId ? quantity(item.found.quantity) + ' ' : ''}${item.found.unit}`}</Text>
                  </View>
                  <Round id={`line-${index}-minus`} label="−" onPress={() => basket.setQuantity(item.key, item.quantity - 1000)} />
                  <Pressable testID={`line-${index}-qty`} style={s.qty} onPress={() => setModal({ kind: 'quantity', key: item.key, decimals: item.found.allowsDecimal ? 3 : 0, now: item.quantity })}>
                    <Text style={s.qtyText}>{quantity(item.quantity)}</Text>
                  </Pressable>
                  <Round id={`line-${index}-plus`} label="+" onPress={() => basket.setQuantity(item.key, item.quantity + 1000)} />
                  <Pressable testID={`line-${index}-edit`} disabled={Boolean(item.open)} onPress={() => setModal({ kind: 'edit', key: item.key })}>
                    <Text style={s.lineTotal} testID={`line-${index}-total`}>{money(b.result?.lines[index]?.total ?? 0)}</Text>
                    {item.discount || item.manualPrice !== undefined ? <Text style={s.lineChanged} testID={`line-${index}-changed`}>{item.manualPrice !== undefined ? `${t('newPrice')} ${money(item.manualPrice)}` : ''}{item.discount ? ` −${item.discount.type === 'percent' ? `${item.discount.value}%` : money(item.discount.value)}` : ''}</Text> : null}
                  </Pressable>
                  <Round id={`line-${index}-remove`} label="×" quiet onPress={() => basket.remove(item.key)} />
                </View>
              )} />
          )}
        </View>

        <View style={[s.right, !wide && s.rightNarrow]}>
          {error ? <Text style={[s.notice, s.bad]} testID="till-error">{error}</Text> : null}
          {b.notice && b.notice.kind !== 'weigh' ? (
            <Text testID="till-notice" style={[s.notice, b.notice.kind === 'added' ? s.good : s.bad]}>
              {b.notice.kind === 'added' ? `${t('added')}: ${name(b.notice.name, b.notice.nameBn)}` : b.notice.kind === 'not_found' ? `${t('notFound')}: ${b.notice.code}` : b.notice.kind === 'invoice' ? `${t('returns')}: ${b.notice.invoiceNo}` : b.notice.kind === 'customer' ? `${t('customer')}: ${b.notice.code}` : b.notice.kind === 'label' ? `${t('labelBad')} (${b.notice.code}): ${t(LABEL_PROBLEMS[b.notice.problem])}` : `${t('offSale')}: ${name(b.notice.name, b.notice.nameBn)}`}
            </Text>
          ) : null}
          {wide ? <View style={s.grow} /> : null}
          {wide ? <Row label={t('items')} value={String(b.lines.length)} /> : null}
          {wide ? <Row label={b.result?.pricesIncludeVat === false ? t('vatAdded') : t('vat')} value={money(b.result?.totals.vat ?? 0)} /> : null}
          {discounts ? <Row label={t('discount')} value={`−${money(discounts)}`} id="till-discount" /> : null}
          {wide ? <Row label={t('total')} value={money(total)} /> : null}
          <View style={wide ? s.totalBox : s.totalBoxNarrow}>
            <Text style={s.totalLabel}>{t('toPay')}</Text>
            <Text style={wide ? s.total : s.totalNarrow} testID="till-due">৳ {money(due)}</Text>
          </View>
          {b.buyer ? <Row label={t('buyer')} value={b.buyer.name} id="till-buyer-name" /> : null}
          {b.customer ? <Row label={t('customer')} value={`${b.customer.name}${b.customer.creditBalance ? ` · ৳ ${money(b.customer.creditBalance)}` : ''}`} id="till-customer-name" /> : null}
          <Button id="till-pay" big label={t('pay')} disabled={!b.lines.length} onPress={() => setModal(basket.buyerRequired() ? { kind: 'buyer', thenPay: true } : { kind: 'pay' })} />
          <View style={s.rowButtons}>
            <Button id="till-hold" small quiet label={t('hold')} disabled={!b.lines.length} onPress={() => setModal({ kind: 'hold' })} />
            <Button id="till-held" small quiet label={parkedHere ? `${t('held')} · ${parkedHere}` : t('held')} onPress={() => setModal({ kind: 'held' })} />
            <Button id="till-buyer" small quiet label={t('buyer')} disabled={!b.lines.length} onPress={() => setModal({ kind: 'buyer' })} />
            <Button id="till-open-item" small quiet label={t('openItem')} onPress={() => setModal({ kind: 'open' })} />
          </View>
          <View style={s.rowButtons}>
            <Button id="till-customer" small quiet label={t('customer')} onPress={() => setModal({ kind: 'customer' })} />
            <Button id="till-check" small quiet label={t('priceCheck')} onPress={() => setModal({ kind: 'check' })} />
            {staff.can('STOCK_DOCUMENTS') ? <Button id="till-floor" small quiet label={floordoc.get() ? `${t('fFloor')} ·` : t('fFloor')} onPress={() => setModal({ kind: 'floor' })} /> : null}
            <Button id="till-order-discount" small quiet label={t('discount')} disabled={!b.lines.length} onPress={() => setModal({ kind: 'edit', key: null })} />
            <Button id="till-empty" small quiet label={t(wide ? 'emptyBasket' : 'emptyShort')} disabled={!b.lines.length} onPress={() => basket.clear()} />
            <Button id="till-reprint" small quiet label={t(wide ? 'reprint' : 'reprintShort')} disabled={!lastSale()} onPress={() => guard(async () => { const last = lastSale(); if (last) { const r = await printSale(last.id); if (!r.ok) throw new Error(`${t('receiptFailed')}: ${r.why}`); } })} />
          </View>
          {waiting ? <Pressable testID="till-unprinted" onPress={() => setModal({ kind: 'unprinted' })}><Text style={[s.notice, s.bad]}>{t('unprinted')}: {waiting}</Text></Pressable> : null}
        </View>
      </View>

      {modal?.kind === 'abandon' ? <Abandon taken={modal.taken} onBack={() => setModal({ kind: 'pay', entries: modal.taken })}
        onCancelSale={(reason) => (staff.can('VOID') ? guard(async () => { await abandon(reason, total, modal.taken); setModal(null); }) : setModal({ kind: 'approve', permission: 'VOID', abandon: { taken: modal.taken, reason } }))} /> : null}
      {modal?.kind === 'hold' ? <HoldSheet onCancel={() => setModal(null)} onHold={(called) => guard(async () => { await held.hold(called); setModal(null); })} /> : null}
      {modal?.kind === 'held' ? <HeldSheet busy={b.lines.length > 0} onCancel={() => setModal(null)} onTaken={(missing) => { setModal(null); setError(missing ? `${missing} ${t('heldMissing')}` : null); refresh(); }} /> : null}
      {modal?.kind === 'buyer' ? <BuyerSheet now={b.buyer} required={Boolean(modal.thenPay)} onCancel={() => setModal(null)} onSet={(buyer) => { basket.setBuyer(buyer); setModal(buyer && modal.thenPay ? { kind: 'pay' } : null); }} /> : null}
      {modal?.kind === 'open' ? <OpenSheet onCancel={() => setModal(null)} onAdd={(item) => { basket.addOpen(item); setModal(null); }} /> : null}
      {modal?.kind === 'weigh' ? <Quantity title={`${name(modal.found.name, modal.found.nameBn)} · ${money(modal.found.price)} / ${modal.found.unit}`} decimals={3} now={0} onCancel={() => setModal(null)} onSet={(q) => { basket.add(modal.found, undefined, q); setModal(null); }} /> : null}
      {modal?.kind === 'check' ? <Check onClose={() => setModal(null)} /> : null}
      {modal?.kind === 'customer' ? <CustomerSheet key={modal.code ?? 'open'} first={modal.code} now={b.customer} onClose={() => setModal(null)} /> : null}
      {modal?.kind === 'floor' ? <Floor onClose={() => setModal(null)} /> : null}
      {modal?.kind === 'status' ? <StatusSheet link={link} onClose={() => setModal(null)} onPaper={() => setModal({ kind: 'paper' })} /> : null}
      {modal?.kind === 'paper' ? <PaperSheet onClose={() => setModal(null)} /> : null}
      {modal?.kind === 'unprinted' ? <Unprinted onClose={() => { setModal(null); refresh(); }} /> : null}
      {modal?.kind === 'find' ? <Find key={modal.invoiceNo ?? 'typed'} first={modal.invoiceNo} onCancel={() => setModal(null)} onFound={(sale) => setModal({ kind: 'return', sale, approvedBy: modal.approvedBy })} /> : null}
      {modal?.kind === 'return' ? <Return sale={modal.sale} hasBasket={b.lines.length > 0} onCancel={() => setModal(null)}
        onRefund={(input) => guard(async () => { setModal({ kind: 'returned', done: await refund({ ...input, approvedBy: modal.approvedBy }) }); })}
        onExchange={(input) => { const q = exchangeQuote(input.sale, input.picks); const full = { ...input, approvedBy: modal.approvedBy }; if (q.rest > 0) setModal({ kind: 'pay', exchange: { input: full, total: q.rest } }); else guard(async () => { setModal({ kind: 'returned', done: await exchange(full) }); }); }} /> : null}
      {modal?.kind === 'returned' ? <ReturnedView done={modal.done} onDone={() => { setModal(null); mirror().catch(() => {}); }} /> : null}
      {modal?.kind === 'pay' && modal.exchange ? <Pay total={modal.exchange.total} old={false} credit={{ canAsk: false, exchange: true }} onCancel={() => setModal(null)} onPay={(entries) => guard(async () => { setModal({ kind: 'returned', done: await exchange(modal.exchange!.input, entries) }); })} /> : null}
      {modal?.kind === 'pay' && !modal.exchange ? <Pay total={total} initial={modal.entries} old={link.pricesOld}
        credit={{ customer: b.customer ?? null, canAsk: canAsk(b) && link.online !== false, approved: basket.approvals(b).length > 0 }}
        onEntries={(entries) => savePending({ parked: basket.parked(), approvals: basket.approvals(), entries, total })}
        onCancel={(all) => { const taken = all.filter(moneyTaken); if (!taken.length) clearPending(); setModal(taken.length ? { kind: 'abandon', taken } : null); }} onPay={(entries) => guard(async () => {
        try { setModal({ kind: 'paid', paid: await pay(entries) }); } catch (e) {
          // The backend said no while the customer is still here. Nothing was sold; say why.
          // What was already taken another way than cash is still taken: the box opens again with it.
          const taken = entries.filter((x) => x.type !== 'cash' && moneyTaken(x));
          savePending({ parked: basket.parked(), approvals: basket.approvals(), entries: taken, total });
          setModal(taken.length ? { kind: 'pay', entries: taken } : null);
          if (!(e instanceof Refused)) throw e;
          if (e.error === 'SALE_PRICES_CHANGED') { await onStale(); basket.reprice(); throw new Error(t('pricesSynced')); }
          // The customer holds less than the till thought: ask again, so the till shows what they hold now.
          if (e.error === 'STORE_CREDIT_INSUFFICIENT') await customers.refresh().catch(() => null);
          throw new Error(e.error in ERRORS ? errorMessage(e.error as ErrorKey, lang) : e.message);
        }
      })} /> : null}
      {modal?.kind === 'edit' ? <Edit line={modal.key ? b.lines.find((l) => l.key === modal.key) ?? null : null} order={b.discount} onCancel={() => setModal(null)} onSet={(what) => {
        const key = modal.key; const line = key ? b.lines.find((l) => l.key === key) : undefined; const before = { discount: line?.discount ?? null, price: line?.manualPrice ?? null, order: b.discount ?? null };
        if (!key) { basket.setOrderDiscount('discount' in what ? what.discount : null); return changed(() => basket.setOrderDiscount(before.order)); }
        if ('price' in what) { basket.setLinePrice(key, what.price ?? null); return changed(() => basket.setLinePrice(key, before.price)); }
        basket.setLineDiscount(key, what.discount); changed(() => basket.setLineDiscount(key, before.discount));
      }} /> : null}
      {modal?.kind === 'lend' ? (
        <View style={s.veil}>
          <PinEntry id="approve" title={t(modal.permission === 'PRICE_CHANGE' ? 'managerPrice' : 'managerDiscount')} people={staff.whoHolds(modal.permission)}
            check={(id, pin) => staff.approve(id, pin, modal.permission)} onCancel={() => { modal.undo(); setModal(null); }}
            onDone={(manager) => { basket.allow(modal.permission, manager.id); changed(modal.undo); }} />
        </View>
      ) : null}
      {modal?.kind === 'paid' ? <PaidView paid={modal.paid} onAgain={() => guard(async () => { const r = await printSale(modal.paid.id); setModal({ kind: 'paid', paid: { ...modal.paid, printed: r.ok, onRequest: false, why: r.why } }); })} onDone={() => { setModal(null); mirror().catch(() => {}); }} /> : null}
      {modal?.kind === 'approve' ? (
        <View style={s.veil}>
          <PinEntry id="approve" title={t(modal.permission === 'OPEN_DRAWER' ? 'managerDrawer' : modal.permission === 'REFUND' ? 'managerRefund' : modal.permission === 'VOID' ? 'managerVoid' : 'managerClose')} people={staff.whoHolds(modal.permission)}
            check={(id, pin) => staff.approve(id, pin, modal.permission)} onCancel={() => setModal(modal.abandon ? { kind: 'abandon', taken: modal.abandon.taken } : null)}
            onDone={(manager) => modal.permission === 'VOID' ? guard(async () => { await abandon(modal.abandon!.reason, total, modal.abandon!.taken, manager.id); setModal(null); }) : setModal(modal.permission === 'OPEN_DRAWER' ? { kind: 'drawer', approvedBy: manager.id } : modal.permission === 'REFUND' ? { kind: 'find', approvedBy: manager.id, invoiceNo: modal.invoiceNo } : { kind: 'close', approvedBy: manager.id })} />
        </View>
      ) : null}
      {modal?.kind === 'drawer' ? <Drawer onCancel={() => setModal(null)} onDo={(type, amount, reason) => guard(async () => { await moveCash(type, amount, reason, modal.approvedBy); setModal(null); })} /> : null}
      {modal?.kind === 'close' ? <CloseShift onCancel={() => setModal(null)} onClose={(counted) => guard(async () => { setModal({ kind: 'closed', closed: await endShift(counted, modal.approvedBy) }); })} /> : null}
      {modal?.kind === 'closed' ? <ClosedView closed={modal.closed} onDone={() => { setModal(null); refresh(); }} /> : null}
      {modal?.kind === 'quantity' ? <Quantity decimals={modal.decimals} now={modal.now} onCancel={() => setModal(null)} onSet={(q) => { basket.setQuantity(modal.key, q); setModal(null); }} /> : null}
    </View>
  );
}

// Store credit in the payment box is a line, not money in anyone's hand: when a sale is not
// made after all, there is nothing of it to hand back and nothing to write down.
const moneyTaken = (e: PaymentEntry) => e.type !== 'store_credit';

// ---------- the pieces ----------

// The payment box (POS-090, POS-100): what is due, what is paid, what is left; the shop's methods
// in their order; one payment after another until nothing is left. What each payment must carry
// and whether the keys make one is payment.ts; this arranges and asks.
// `onEntries`: the parts taken so far changed (they are written down, in case the app dies).
function Pay({ total, initial, old, credit, onEntries, onPay, onCancel }: { total: number; initial?: PaymentEntry[]; old: boolean; credit: CreditContext & { customer?: basket.Customer | null }; onEntries?: (entries: PaymentEntry[]) => void; onPay: (entries: PaymentEntry[]) => void; onCancel: (taken: PaymentEntry[]) => void }) {
  const { t, name } = useWords();
  const ways = useMemo(() => methods(), []);
  const [entries, setEntries] = useState<PaymentEntry[]>(initial ?? []);
  const [way, setWay] = useState<Method | undefined>(() => ways.find((m) => m.type === 'cash' && !(initial ?? []).some((e) => e.type === 'cash')) ?? ways.find((m) => m.type !== 'cash') ?? ways[0]);
  const [text, setText] = useState('');
  const [reference, setReference] = useState('');
  const [approval, setApproval] = useState('');
  const [last4, setLast4] = useState('');
  const [busy, setBusy] = useState(false);
  const [part, setPart] = useState(false); // not cash, and not all that is left: the keypad comes out for the amount
  const narrow = useNarrow();
  const st = standing(total, entries);
  const cash = way?.type === 'cash';
  const typed = text ? parse(text, 2) : undefined;
  const byCredit = way?.type === 'store_credit';
  // Before the customer's credit is offered, ask what it is now (the figure on the basket may be minutes old).
  useEffect(() => { if (credit.customer && credit.canAsk) customers.refresh().catch(() => {}); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const made = way && st.left > 0 ? entryFor(way, st.left, cash ? { tendered: typed } : { amount: typed, reference, approvalCode: approval, last4 }, entries, credit) : null;
  const entry = made && 'entry' in made ? made.entry : null;
  // Why store credit cannot be used is said at once: there is nothing the cashier could type to change it.
  const problem = made && 'problem' in made && (made.problem !== 'nothing') && (text !== '' || made.problem === 'cash_twice' || byCredit) ? made.problem : null;
  // What a payment that is not cash would settle if nothing is typed: all that is left, or as much of it as the customer's credit covers.
  const offered = byCredit && credit.customer ? Math.min(st.left, Math.max(0, credit.customer.creditBalance)) : st.left;
  const finishes = entry ? entry.amount === st.left : st.left === 0 && entries.length > 0;
  const due = cash ? st.cashDue : st.left; // what this way of paying would have to bring
  const change = entry?.type === 'cash' && finishes ? entry.tendered - st.cashDue : null;
  const fresh = () => { setText(''); setReference(''); setApproval(''); setLast4(''); setPart(false); };
  const update = (next: PaymentEntry[]) => { setEntries(next); onEntries?.(next); fresh(); };
  const called = (e: PaymentEntry) => { const m = ways.find((w) => w.id === e.methodId); return m ? name(m.name, m.nameBn) : '?'; };
  // The notes a customer is likely to hand over: the exact amount, then the next round figures above it.
  const quick = cash ? [...new Set([10000, 50000, 100000].map((note) => Math.ceil(due / note) * note))].filter((v) => v > due).slice(0, 3) : [];
  return (
    <Sheet footer={
      <View style={s.rowButtons}>
        <Button id="pay-cancel" quiet label={t('cancel')} disabled={busy} onPress={() => onCancel(entries)} />
        {ways.length > 1 ? <Button id="pay-add" label={t(narrow ? 'addShort' : 'addPayment')} disabled={!entry || finishes || busy} onPress={() => { Keyboard.dismiss(); if (entry) update([...entries, entry]); }} /> : null}
        <Button id="pay-confirm" big grow label={t('confirm')} disabled={!finishes || busy} onPress={() => { Keyboard.dismiss(); setBusy(true); onPay(entry ? [...entries, entry] : entries); }} />
      </View>
    }>
      {/* OFF-15: past the shop's limit, say so at every sale. It does not stop the sale. */}
      {old ? <Text style={[s.notice, s.bad]} testID="pay-old-prices">{t('pricesMayBeOld')}</Text> : null}
      {ways.length > 1 ? (
        <View style={s.rowButtons}>
          {ways.map((m, i) => <Button key={m.id} id={`pay-method-${i}`} small quiet={way?.id !== m.id} label={name(m.name, m.nameBn)} onPress={() => { setWay(m); fresh(); }} />)}
        </View>
      ) : null}
      {entries.length ? (
        <View>
          {/* A handheld has no room to spare here: every row that is left out keeps a key of the keypad in sight. */}
          {narrow ? null : <Row label={t('total')} value={`৳ ${money(total)}`} id="pay-total" />}
          {entries.map((e, i) => (
            <View key={i} style={s.row}>
              <Text style={[s.rowLabel, s.grow]} numberOfLines={1} testID={`pay-entry-${i}`}>{called(e)}{e.type === 'card_manual' ? ` · ${narrow ? e.last4 : detail(e)}` : e.type === 'record' && e.reference ? ` · ${e.reference}` : ''}</Text>
              <Text style={s.rowValue}>{money(e.amount)}</Text>
              <Round id={`pay-entry-${i}-remove`} label="×" quiet onPress={() => update(entries.filter((_, n) => n !== i))} />
            </View>
          ))}
          {narrow && cash ? null : <Row label={t('leftToPay')} value={`৳ ${money(st.left)}`} id="pay-left" />}
        </View>
      ) : null}
      <Sides>
        <Side>
          {narrow ? (
            <>
              <Row label={cash ? t('toPay') : t('leftToPay')} value={`৳ ${money(due)}`} id="pay-due" />
              {cash ? (
                <View style={s.row}>
                  <Text style={[s.rowLabel, s.grow]} testID="pay-received">{t('received')} ৳ {text || '0'}</Text>
                  <Text style={s.rowValue} testID="pay-change">{t('change')} {change !== null ? `৳ ${money(change)}` : '—'}</Text>
                </View>
              ) : <Pressable testID="pay-amount" disabled={part} onPress={() => { Keyboard.dismiss(); setPart(true); }}><Row label={part ? t('amountWord') : `${t('amountWord')} · ${t('tapToChange')}`} value={`৳ ${text || money(offered)}`} id="pay-received" /></Pressable>}
            </>
          ) : (
            <>
              <Text style={s.label}>{cash ? t('toPay') : t('leftToPay')}</Text>
              <Text style={s.huge} testID="pay-due">৳ {money(due)}</Text>
              <Text style={s.label}>{cash ? t('received') : t('amountWord')}</Text>
              {/* The amount of a card or a transfer is all that is left, and can be tapped to type another (hand test of 2026-12-02: the button for it was not found). */}
              <Pressable testID="pay-amount" disabled={cash || part} onPress={() => { Keyboard.dismiss(); setPart(true); }}>
                <Text style={s.huge} testID="pay-received">৳ {text || (cash ? '0' : money(offered))}</Text>
                {!cash && !part ? <Text style={s.lineSub} testID="pay-amount-hint">{t('tapToChange')}</Text> : null}
              </Pressable>
              {cash ? <Text style={s.label}>{t('change')}</Text> : null}
              {cash ? <Text style={[s.huge, change === null && s.muted]} testID="pay-change">{change !== null ? `৳ ${money(change)}` : '—'}</Text> : null}
            </>
          )}
          {byCredit && credit.customer ? <Text style={s.lineSub} testID="pay-credit">{credit.customer.name} {t('kHolds')} ৳ {money(credit.customer.creditBalance)}</Text> : null}
          {way?.type === 'record' ? <TextInput testID="pay-reference" style={s.search} value={reference} onChangeText={setReference} placeholder={t(way.requiresReference ? 'referenceNeeded' : 'reference')} placeholderTextColor="#8a93a0" maxLength={80} autoCapitalize="characters" autoCorrect={false} /> : null}
          {way?.type === 'card_manual' ? (
            <>
              <TextInput testID="pay-approval" style={s.search} value={approval} onChangeText={(v) => setApproval(v.replace(/[^A-Za-z0-9]/g, '').slice(0, 12).toUpperCase())} placeholder={t('approvalCode')} placeholderTextColor="#8a93a0" autoCapitalize="characters" autoCorrect={false} />
              <TextInput testID="pay-last4" style={s.search} value={last4} onChangeText={(v) => setLast4(v.replace(/\D/g, '').slice(0, 4))} placeholder={t('last4')} placeholderTextColor="#8a93a0" keyboardType="number-pad" maxLength={4} />
            </>
          ) : null}
          {problem ? <Text style={[s.notice, s.bad]} testID="pay-problem">{t(PAY_PROBLEMS[problem])}</Text> : null}
          {st.left < 0 ? <Text style={[s.notice, s.bad]} testID="pay-over">{t('pOver')}</Text> : null}
        </Side>
        {/* Cash is counted, so its keypad is always there. A card or a transfer is nearly always
            for all that is left: its keypad comes out only when the cashier says "only part of it". */}
        {cash || part ? (
          <View>
            {cash ? (
              <View style={s.rowButtons}>
                <Button id="pay-exact" small label={t('exact')} onPress={() => setText(money(due).replace(/,/g, ''))} />
                {quick.map((v) => <Button key={v} id={`pay-quick-${v / 100}`} small label={money(v).replace(/\.00$/, '')} onPress={() => setText(String(v / 100))} />)}
              </View>
            ) : null}
            <Keypad id="pay" value={text} onChange={setText} decimals={2} />
          </View>
        ) : (
          <View style={s.rowButtons}><Button id="pay-part" small quiet label={t('partOfIt')} onPress={() => { Keyboard.dismiss(); setPart(true); }} /></View>
        )}
      </Sides>
    </Sheet>
  );
}
const PAY_PROBLEMS: Record<Exclude<Problem, 'nothing'>, Word> = { too_much: 'pTooMuch', not_whole: 'pNotWhole', reference: 'pReference', approval: 'pApproval', last4: 'pLast4', cash_twice: 'pCashTwice',
  no_customer: 'pNoCustomer', no_connection: 'pNoConnection', not_with_approval: 'pNotWithApproval', not_in_exchange: 'pNotInExchange', no_credit: 'pNoCredit', not_enough_credit: 'pNotEnoughCredit', credit_twice: 'pCreditTwice' };

// A sale being paid in parts is cancelled after money was taken (POS-127, AC-11): what was taken
// is shown, to be handed back or reversed, and a reason is required.
function Abandon({ taken, onBack, onCancelSale }: { taken: PaymentEntry[]; onBack: () => void; onCancelSale: (reason: string) => void }) {
  const { t, name } = useWords();
  const ways = useMemo(() => methods(), []);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Sheet>
      <Text style={s.barTitle}>{t('abandonTitle')}</Text>
      <Text style={[s.notice, s.bad]}>{t('abandonTaken')}</Text>
      {taken.map((e, i) => { const m = ways.find((w) => w.id === e.methodId); return <Row key={i} id={`abandon-${i}`} label={`${m ? name(m.name, m.nameBn) : '?'}${(e.type === 'record' || e.type === 'card_manual') && detail(e) ? ` · ${detail(e)}` : ''}`} value={`৳ ${money(e.type === 'cash' ? e.tendered : e.amount)}`} />; })}
      <TextInput testID="abandon-reason" style={s.search} value={reason} onChangeText={setReason} placeholder={t('abandonReason')} placeholderTextColor="#8a93a0" maxLength={200} />
      <View style={s.rowButtons}>
        <Button id="abandon-back" quiet label={t('backToPayment')} disabled={busy} onPress={onBack} />
        <Button id="abandon-confirm" big grow label={t('cancelSale')} disabled={!reason.trim() || busy} onPress={() => { Keyboard.dismiss(); setBusy(true); onCancelSale(reason.trim()); }} />
      </View>
    </Sheet>
  );
}

function PaidView({ paid, onAgain, onDone }: { paid: Paid; onAgain: () => void; onDone: () => void }) {
  const { t } = useWords();
  return (
    <Sheet>
      <Text style={s.label}>{t('paid')} · {paid.invoiceNo}</Text>
      <Text style={s.label}>{t(paid.cash ? 'change' : 'total')}</Text>
      <Text style={s.giant} testID="paid-change">৳ {money(paid.cash ? paid.change : paid.total)}</Text>
      {paid.credit ? <Text style={[s.notice, paid.credit.balanceAfter === null ? s.bad : s.good]} testID="paid-credit">{paid.credit.balanceAfter === null ? t('kCreditLater') : `${t('kCreditLeft')}: ৳ ${money(paid.credit.balanceAfter)}`}</Text> : null}
      {/* By the station's rule the receipt waits to be asked for: that is not a failure, and is not shown as one. */}
      <Text style={[s.notice, paid.printed ? s.good : paid.onRequest ? null : s.bad]} testID="paid-print">{paid.printed ? t('receiptPrinted') : paid.onRequest ? t('receiptOnRequest') : `${t('receiptFailed')}${paid.why ? `: ${paid.why}` : ''}`}</Text>
      <View style={s.rowButtons}>
        <Button id="paid-again" quiet label={t(paid.onRequest && !paid.printed ? 'printReceipt' : 'printAgain')} onPress={onAgain} />
        <Button id="paid-done" big grow label={t('newSale')} onPress={onDone} />
      </View>
    </Sheet>
  );
}

const REASONS: Record<MovementType, Word[]> = { drawer: ['rCheck', 'rCustomerChange'], in: ['rChange'], out: ['rSupplier', 'rSafe'] };
function Drawer({ onDo, onCancel }: { onDo: (type: MovementType, amount: number, reason: string) => void; onCancel: () => void }) {
  const { t } = useWords();
  const [type, setType] = useState<MovementType>('drawer');
  const [text, setText] = useState('');
  const [reason, setReason] = useState('');
  const amount = type === 'drawer' ? 0 : text ? parse(text, 2) : 0;
  const ready = reason.trim().length > 0 && (type === 'drawer' || amount > 0);
  return (
    <Sheet>
      <View style={s.rowButtons}>
        {(['drawer', 'in', 'out'] as const).map((k) => <Button key={k} id={`drawer-type-${k}`} small quiet={type !== k} label={t(k === 'drawer' ? 'noSale' : k === 'in' ? 'cashIn' : 'cashOut')} onPress={() => { setType(k); setReason(''); }} />)}
      </View>
      <Sides>
        <Side>
          {type !== 'drawer' ? (<><Text style={s.label}>{t('amount')}</Text><Text style={s.huge} testID="drawer-amount">৳ {text || '0'}</Text></>) : null}
          <Text style={s.label}>{t('reason')}</Text>
          <View style={s.rowButtons}>
            {REASONS[type].map((r) => <Button key={r} id={`drawer-reason-${r}`} small quiet={reason !== t(r)} label={t(r)} onPress={() => setReason(t(r))} />)}
          </View>
          <TextInput testID="drawer-reason" style={s.search} value={reason} onChangeText={setReason} placeholder={t('reasonNeeded')} placeholderTextColor="#8a93a0" maxLength={200} />
        </Side>
        {type !== 'drawer' ? <Keypad id="drawer" value={text} onChange={setText} decimals={2} /> : null}
      </Sides>
      <View style={s.rowButtons}>
        <Button id="drawer-cancel" quiet label={t('cancel')} onPress={onCancel} />
        <Button id="drawer-confirm" big grow label={t('confirm')} disabled={!ready} onPress={() => onDo(type, amount, reason.trim())} />
      </View>
    </Sheet>
  );
}

function OpenShift({ onOpen, onDev, error }: { onOpen: (float: number) => void; onDev?: () => void; error: string | null }) {
  const { t, lang } = useWords();
  const [text, setText] = useState('');
  return (
    <Centered>
      <Text style={s.barTitle}>{shopName()} · {cashier()}</Text>
      <Text style={s.label}>{t('float')}</Text>
      <Text style={s.huge} testID="open-float">৳ {text || '0'}</Text>
      <Keypad id="open" value={text} onChange={setText} decimals={2} />
      {error ? <Text style={[s.notice, s.bad]}>{error}</Text> : null}
      <View style={s.rowButtons}>
        <Button id="till-lang" small quiet label={lang === 'en' ? 'বাংলা' : 'English'} onPress={() => setLang(lang === 'en' ? 'bn' : 'en')} />
        {onDev ? <Button id="till-dev" small quiet label="Dev" onPress={onDev} /> : null}
        <Button id="till-lock" small quiet label={t('lock')} onPress={staff.signOut} />
        <Button id="open-confirm" big grow label={t('openShift')} onPress={() => onOpen(text ? parse(text, 2) : 0)} />
      </View>
    </Centered>
  );
}

function CloseShift({ onClose, onCancel }: { onClose: (counted: number) => void; onCancel: () => void }) {
  const { t } = useWords();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Sheet>
      {/* Nothing here says what the drawer SHOULD hold: the count comes first (a blind count). */}
      <Text style={s.label}>{t('countDrawer')}</Text>
      <Text style={s.huge} testID="close-counted">৳ {text || '0'}</Text>
      <Keypad id="close" value={text} onChange={setText} decimals={2} />
      <View style={s.rowButtons}>
        <Button id="close-cancel" quiet label={t('cancel')} disabled={busy} onPress={onCancel} />
        <Button id="close-confirm" big grow label={t('closeShift')} disabled={!text || busy} onPress={() => { setBusy(true); onClose(parse(text, 2)); }} />
      </View>
    </Sheet>
  );
}

function ClosedView({ closed, onDone }: { closed: Closed; onDone: () => void }) {
  const { t } = useWords();
  const d = closed.difference;
  return (
    <Sheet>
      <Text style={s.barTitle}>{t('shiftClosed')}</Text>
      <Row label={t('counted')} value={money(closed.counted)} />
      {closed.expected !== null ? <Row label={t('expected')} value={money(closed.expected)} /> : null}
      {d !== null ? <Text testID="closed-difference" style={[s.huge, d === 0 ? s.goodText : s.badText]}>{d === 0 ? t('noDifference') : `${t(d > 0 ? 'over' : 'short')} ৳ ${money(Math.abs(d))}`}</Text> : null}
      {closed.noPaper ? <Text style={s.notice} testID="closed-no-paper">{t('shiftNoPaper')}</Text> : !closed.printed ? <Text style={[s.notice, s.bad]}>{t('receiptFailed')}{closed.why ? `: ${closed.why}` : ''}</Text> : null}
      <Button id="closed-done" big label={t('ok')} onPress={onDone} />
    </Sheet>
  );
}

// ---------- parking a sale, and bringing one back ----------
const LABEL_PROBLEMS: Record<'check_digit' | 'unknown_item' | 'not_weighed' | 'no_weight', Word> = { check_digit: 'lblCheck', unknown_item: 'lblUnknown', not_weighed: 'lblNotWeighed', no_weight: 'lblNoWeight' };

function HoldSheet({ onHold, onCancel }: { onHold: (name: string) => void; onCancel: () => void }) {
  const { t } = useWords();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const go = () => { Keyboard.dismiss(); setBusy(true); onHold(text); };
  return (
    <Sheet>
      <Text style={s.barTitle}>{t('holdTitle')}</Text>
      <TextInput testID="hold-name" style={s.search} value={text} onChangeText={setText} placeholder={t('holdName')} placeholderTextColor="#8a93a0" maxLength={60} returnKeyType="done" onSubmitEditing={go} />
      <View style={s.rowButtons}>
        <Button id="hold-cancel" quiet label={t('cancel')} disabled={busy} onPress={onCancel} />
        <Button id="hold-confirm" big grow label={t('hold')} disabled={busy} onPress={go} />
      </View>
    </Sheet>
  );
}

// `busy`: there is a sale in the basket; nothing can be brought back on top of it.
function HeldSheet({ busy, onTaken, onCancel }: { busy: boolean; onTaken: (missing: number) => void; onCancel: () => void }) {
  const { t } = useWords();
  const [list, setList] = useState<{ held: held.Held[]; asked: boolean } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [taking, setTaking] = useState(false);
  const load = () => held.list().then(setList).catch((e) => setMessage((e as Error).message));
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const take = (h: held.Held) => {
    setTaking(true); setMessage(null);
    held.take(h).then((r) => onTaken(r.missing)).catch((e) => {
      setTaking(false);
      setMessage(e instanceof held.Taken ? t('heldTaken') : e instanceof held.NeedsConnection ? t('heldNeedsConnection') : (e as Error).message);
      load();
    });
  };
  return (
    <Sheet>
      <Text style={s.barTitle}>{t('heldTitle')}</Text>
      {busy ? <Text style={[s.notice, s.bad]} testID="held-busy">{t('heldBasketFirst')}</Text> : null}
      {message ? <Text style={[s.notice, s.bad]} testID="held-message">{message}</Text> : null}
      {list && !list.asked ? <Text style={s.notice} testID="held-offline">{t('heldOffline')}</Text> : null}
      {list && !list.held.length ? <Text style={s.hint} testID="held-none">{t('noneHeld')}</Text> : null}
      {(list?.held ?? []).map((h, i) => (
        <Pressable key={h.id} testID={`held-${i}`} style={s.result} disabled={busy || taking} onPress={() => take(h)}>
          <View style={s.grow}><Text style={s.resultNo} numberOfLines={1} testID={`held-${i}-name`}>{h.name}</Text><Text style={s.lineSub} testID={`held-${i}-info`}>{clock(h.at)} · {h.where === 'here' ? t('here') : h.where} · {h.lines}</Text></View>
          <Text style={s.linePrice}>{money(h.total)}</Text>
        </Pressable>
      ))}
      <View style={s.rowButtons}><Button id="held-cancel" quiet label={t('cancel')} disabled={taking} onPress={onCancel} /></View>
    </Sheet>
  );
}

function BuyerSheet({ now, required, onSet, onCancel }: { now?: basket.Buyer; required: boolean; onSet: (buyer: basket.Buyer | null) => void; onCancel: () => void }) {
  const { t } = useWords();
  const [who, setWho] = useState(now?.name ?? '');
  const [bin, setBin] = useState(now?.bin ?? '');
  const ready = who.trim().length > 0 && basket.validBin(bin);
  return (
    <Sheet>
      <Text style={s.barTitle}>{t('buyer')}</Text>
      {required ? <Text style={[s.notice, s.bad]} testID="buyer-needed">{t('buyerNeeded')}</Text> : null}
      <TextInput testID="buyer-name" style={s.search} value={who} onChangeText={setWho} placeholder={t('buyerName')} placeholderTextColor="#8a93a0" maxLength={120} autoCorrect={false} />
      <TextInput testID="buyer-bin" style={s.search} value={bin} onChangeText={(v) => setBin(v.replace(/\D/g, '').slice(0, 13))} placeholder={t('buyerBin')} placeholderTextColor="#8a93a0" keyboardType="number-pad" maxLength={13} />
      <View style={s.rowButtons}>
        <Button id="buyer-cancel" quiet label={t('cancel')} onPress={onCancel} />
        {now && !required ? <Button id="buyer-remove" quiet label={t('remove')} onPress={() => onSet(null)} /> : null}
        <Button id="buyer-save" big grow label={t(required ? 'cash' : 'save')} disabled={!ready} onPress={() => { Keyboard.dismiss(); onSet({ name: who.trim(), bin }); }} />
      </View>
    </Sheet>
  );
}

// An item that is not in the catalogue (POS-033): its name, its price for one, the VAT it carries.
function OpenSheet({ onAdd, onCancel }: { onAdd: (item: basket.OpenItem) => void; onCancel: () => void }) {
  const { t } = useWords();
  const choices = useMemo(() => vatChoices(), []);
  const [what, setWhat] = useState('');
  const [text, setText] = useState('');
  const [vat, setVat] = useState<string | undefined>(choices.find((c) => c.usual)?.id);
  const price = text ? parse(text, 2) : 0;
  return (
    <Sheet>
      <Text style={s.barTitle}>{t('openItem')}</Text>
      <TextInput testID="open-name" style={s.search} value={what} onChangeText={setWhat} placeholder={t('openName')} placeholderTextColor="#8a93a0" maxLength={120} returnKeyType="done" />
      <View style={s.rowButtons}>
        {choices.map((c) => <Button key={c.id} id={`open-vat-${c.key}`} small quiet={vat !== c.id} label={c.exempt ? t('vatExempt') : `${t('vatWord')} ${c.rate / 100}%`} onPress={() => setVat(c.id)} />)}
      </View>
      <Text style={s.label}>{t('price')}</Text>
      <Text style={s.huge} testID="open-price">৳ {text || '0'}</Text>
      <Keypad id="open" value={text} onChange={setText} decimals={2} />
      <View style={s.rowButtons}>
        <Button id="open-cancel" quiet label={t('cancel')} onPress={onCancel} />
        <Button id="open-confirm" big grow label={t('ok')} disabled={!what.trim() || price <= 0} onPress={() => { Keyboard.dismiss(); onAdd({ name: what.trim(), price, ...(vat ? { vatItemId: vat } : {}) }); }} />
      </View>
    </Sheet>
  );
}

// ---------- goods coming back ----------
function Find({ first, onFound, onCancel }: { first?: string; onFound: (sale: KnownSale) => void; onCancel: () => void }) {
  const { t } = useWords();
  const [text, setText] = useState(first ?? '');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const look = (no: string) => { Keyboard.dismiss(); setBusy(true); setMessage(null); findSale(no).then((sale) => { setBusy(false); if (sale) onFound(sale); else setMessage(t('saleNotFound')); }).catch((e) => { setBusy(false); setMessage(e instanceof NoAnswer ? t('saleNoAnswer') : (e as Error).message); }); };
  useEffect(() => { if (first) look(first); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const recent = useMemo(() => recentSales(6), []);
  return (
    <Sheet>
      <Text style={s.barTitle}>{t('findSale')}</Text>
      <TextInput testID="find-number" style={s.search} value={text} onChangeText={setText} placeholder={t('invoiceNo')} placeholderTextColor="#8a93a0" autoCapitalize="characters" autoCorrect={false} returnKeyType="search" onSubmitEditing={() => { if (text.trim().length >= 8) look(text); }} />
      <View style={s.rowButtons}>
        <Button id="find-cancel" quiet label={t('cancel')} onPress={onCancel} />
        <Button id="find-go" big grow label={t('find')} disabled={busy || text.trim().length < 8} onPress={() => look(text)} />
      </View>
      {message ? <Text style={[s.notice, s.bad]} testID="find-message">{message}</Text> : null}
      {recent.map((r, i) => (
        <Pressable key={r.id} testID={`find-recent-${i}`} style={s.result} onPress={() => look(r.invoiceNo)}>
          <View style={s.grow}><Text style={s.resultNo} numberOfLines={1}>{r.invoiceNo}</Text><Text style={s.lineSub}>{clock(r.at)}</Text></View><Text style={s.linePrice}>{money(r.total)}</Text>
        </Pressable>
      ))}
    </Sheet>
  );
}

const RETURN_REASONS: Word[] = ['rMind', 'rFaulty', 'rWrong'];
function Return({ sale, hasBasket, onRefund, onExchange, onCancel }: { sale: KnownSale; hasBasket: boolean; onRefund: (input: ReturnInput) => void; onExchange: (input: ReturnInput) => void; onCancel: () => void }) {
  const { t, name } = useWords();
  const [picked, setPicked] = useState<Record<string, number>>({});
  const [stock, setStock] = useState<'restock' | 'write_off'>('restock');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  // What can still come back of a line. Of a line this shop does not have the product of: nothing (POS-134).
  const left = (l: KnownSale['lines'][number]) => (l.notHere ? 0 : l.quantity - l.returned);
  const picks = sale.lines.map((l) => ({ lineId: l.lineId, quantity: picked[l.lineId] ?? 0 })).filter((p) => p.quantity > 0);
  const total = picks.length ? refundAmounts(sale, picks).totals.total : 0;
  const quote = picks.length && hasBasket ? exchangeQuote(sale, picks) : null;
  const ready = picks.length > 0 && reason.trim().length > 0 && !busy;
  const input: ReturnInput = { sale, picks, stock, reason };
  // The money can go back the way it came, when that way needs no provider (PAY-07): with the reference of the transfer or reversal.
  const routes = useMemo(() => refundRoutes(sale), [sale]);
  // POS-132: or no money at all, as store credit to the customer the sale was made to.
  const asCredit = useMemo(() => creditRoute(sale), [sale]);
  const [reference, setReference] = useState('');
  // A whole unit at a time, or whatever is left of a line sold by weight.
  const step = (l: KnownSale['lines'][number], by: number) => setPicked((p) => ({ ...p, [l.lineId]: Math.max(0, Math.min(left(l), (p[l.lineId] ?? 0) + by)) }));
  const nothing = sale.lines.every((l) => left(l) === 0);
  // Paid with no cash at all, by one method: the money goes back the way it came, and that is
  // the main button, at the sale's own figure (only cash is rounded). Cash stays possible.
  const main = routes.length === 1 && sale.payments.every((p) => p.type !== 'cash') ? routes[0]! : null;
  const backBy = (r: (typeof routes)[number]) => { Keyboard.dismiss(); setBusy(true); onRefund({ ...input, payBy: { methodId: r.methodId, reference: reference.trim() } }); };
  return (
    <Sheet footer={
      <View style={s.rowButtons}>
        <Button id="return-cancel" quiet label={t('cancel')} disabled={busy} onPress={onCancel} />
        {hasBasket ? <Button id="return-exchange" label={t('exchangeFor')} disabled={!ready} onPress={() => { setBusy(true); onExchange(input); }} /> : null}
        {main
          ? <Button id="return-by-0" big grow label={`${t('backBy')} ${name(main.name, main.nameBn)}`} disabled={!ready || !reference.trim()} onPress={() => backBy(main)} />
          : <Button id="return-refund" big grow label={t('refundCash')} disabled={!ready} onPress={() => { setBusy(true); onRefund(input); }} />}
      </View>
    }>
      <Text style={s.barTitle} testID="return-title">{sale.invoiceNo} · {clock(sale.at)}</Text>
      {/* a sale of another shop of the owner: the goods and the money are this shop's from here on */}
      {sale.otherShop ? <Text style={s.notice} testID="return-other-shop">{t('soldAt')}: {sale.otherShop.name} ({sale.otherShop.code}). {t('soldAtHow')}</Text> : null}
      {nothing ? <Text style={[s.notice, s.bad]} testID="return-nothing">{t(sale.lines.some((l) => l.notHere && l.returned < l.quantity) ? 'nothingHere' : 'nothingLeft')}</Text> : null}
      {sale.lines.map((l, i) => (
        <View key={l.lineId} style={s.line}>
          <View style={s.grow}>
            <Text style={[s.lineName, s.flat]}>{name(l.name, l.nameBn)}</Text>
            <Text style={s.lineSub} testID={`return-${i}-info`}>{quantity(l.quantity)} {t('sold')}{l.returned ? ` · ${quantity(l.returned)} ${t('cameBack')}` : ''}</Text>
            {l.notHere ? <Text style={[s.lineSub, s.badText]} testID={`return-${i}-not-here`}>{t('notHere')}</Text> : null}
          </View>
          {/* nothing to press on a line that cannot be taken back here */}
          {l.notHere ? null : (
            <>
              <Round id={`return-${i}-minus`} label="−" onPress={() => step(l, -1000)} />
              <View style={s.qty}><Text style={s.qtyText} testID={`return-${i}-qty`}>{quantity(picked[l.lineId] ?? 0)}</Text></View>
              <Round id={`return-${i}-plus`} label="+" onPress={() => step(l, 1000)} />
            </>
          )}
        </View>
      ))}
      <View style={s.rowButtons}>
        <Button id="return-all" small quiet label={t('all')} onPress={() => setPicked(Object.fromEntries(sale.lines.map((l) => [l.lineId, left(l)])))} />
        <Button id="return-restock" small quiet={stock !== 'restock'} label={t('restock')} onPress={() => setStock('restock')} />
        <Button id="return-writeoff" small quiet={stock !== 'write_off'} label={t('writeOff')} onPress={() => setStock('write_off')} />
      </View>
      <View style={s.rowButtons}>
        {RETURN_REASONS.map((r) => <Button key={r} id={`return-reason-${r}`} small quiet={reason !== t(r)} label={t(r)} onPress={() => setReason(t(r))} />)}
      </View>
      {asCredit ? <View style={s.rowButtons}><Button id="return-credit" small label={`${t('kAsCredit')} ${asCredit.customer.name}`} disabled={!ready} onPress={() => { Keyboard.dismiss(); setBusy(true); onRefund({ ...input, asCredit: { methodId: asCredit.methodId } }); }} /></View> : null}
      <TextInput testID="return-reason" style={s.search} value={reason} onChangeText={setReason} placeholder={t('reasonNeeded')} placeholderTextColor="#8a93a0" maxLength={200} />
      <Row label={t('refundTotal')} value={`৳ ${money(main ? total : cashDue(total))}`} id="return-total" />
      {quote ? <Row label={quote.rest > 0 ? t('customerPays') : t('giveBack')} value={`৳ ${money(quote.rest > 0 ? quote.rest : quote.cashBack)}`} id="return-exchange-difference" /> : null}
      {routes.length ? (
        <>
          <TextInput testID="return-reference" style={s.search} value={reference} onChangeText={setReference} placeholder={t('refundReference')} placeholderTextColor="#8a93a0" maxLength={80} autoCapitalize="characters" autoCorrect={false} />
          <View style={s.rowButtons}>
            {main ? <Button id="return-refund" small quiet label={t('refundCash')} disabled={!ready} onPress={() => { setBusy(true); onRefund(input); }} />
              : routes.map((r, i) => <Button key={r.methodId} id={`return-by-${i}`} small label={`${t('backBy')} ${name(r.name, r.nameBn)}`} disabled={!ready || !reference.trim()} onPress={() => backBy(r)} />)}
          </View>
        </>
      ) : null}
    </Sheet>
  );
}

function ReturnedView({ done, onDone }: { done: Returned; onDone: () => void }) {
  const { t } = useWords();
  return (
    <Sheet>
      <Text style={s.label} testID="returned-number">{t('creditNote')} · {done.creditNoteNo}</Text>
      {done.newSale ? <Text style={s.label} testID="returned-invoice">{t('newInvoice')} · {done.newSale.invoiceNo}</Text> : null}
      {done.newSale && done.newSale.toPay > 0 ? (<><Text style={s.label}>{t('change')}</Text><Text style={s.giant} testID="returned-amount">৳ {money(done.newSale.change)}</Text></>)
        : done.credit ? (<><Text style={s.label} testID="returned-credit-to">{t('kGivenCredit')} {done.credit.name}</Text><Text style={s.giant} testID="returned-amount">৳ {money(done.credit.issued)}</Text>
          <Text style={[s.notice, done.credit.balanceAfter === null ? s.bad : s.good]} testID="returned-credit">{done.credit.balanceAfter === null ? t('kCreditFollows') : `${t('kCreditNow')}: ৳ ${money(done.credit.balanceAfter)}`}</Text></>)
        : done.other ? (<><Text style={s.label}>{t('paidBackOther')}</Text><Text style={s.giant} testID="returned-amount">৳ {money(done.total)}</Text></>)
        : (<><Text style={s.label}>{t('giveBack')}</Text><Text style={s.giant} testID="returned-amount">৳ {money(done.cashBack)}</Text></>)}
      <Text style={[s.notice, done.printed ? s.good : s.bad]} testID="returned-print">{done.printed ? t('receiptPrinted') : `${t('receiptFailed')}${done.why ? `: ${done.why}` : ''}`}</Text>
      <Button id="returned-done" big label={t('done')} onPress={onDone} />
    </Sheet>
  );
}

// "3 min", "2 h": how long ago, short enough for the bar.
const ago = (iso: string) => { const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000)); return m < 60 ? `${m} min` : `${Math.round(m / 60)} h`; };
const clock = (iso: string) => { const d = new Date(new Date(iso).getTime() + 6 * 3600000); const two = (n: number) => String(n).padStart(2, '0'); return `${two(d.getUTCDate())}-${two(d.getUTCMonth() + 1)} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`; };

// What is waiting, what was not accepted, how old the prices are (OFF-09, OFF-15).
function StatusSheet({ link, onClose, onPaper }: { link: sender.Status; onClose: () => void; onPaper: () => void }) {
  const { t } = useWords();
  return (
    <Sheet>
      <Text style={s.barTitle} testID="status-title">{link.online === false ? `${t('offline')}${link.offlineSince ? ` · ${t('since')} ${clock(link.offlineSince)}` : ''}` : t('online')}</Text>
      <Text style={s.label} testID="status-waiting">{link.waiting ? `${link.waiting} ${t('waiting')}${link.waitingSince ? ` · ${t('since')} ${clock(link.waitingSince)}` : ''}` : t('allSent')}</Text>
      <Text style={[s.label, link.pricesOld && s.badText]} testID="status-prices">{t('pricesFrom')}: {link.syncedAt ? clock(link.syncedAt) : t('never')}</Text>
      <Text style={s.label} testID="status-live">{t(link.live ? 'liveOn' : 'liveOff')}</Text>
      <Text style={s.label} testID="status-version">{t('appVersion')}: {APP_VERSION}</Text>
      {link.refused.length ? <Text style={[s.label, s.badText]}>{t('refusedDocs')}: {link.refused.length}</Text> : null}
      {link.refused.slice(0, 6).map((r, i) => <Text key={i} style={s.lineSub} testID={`status-refused-${i}`}>{r.number ?? r.kind} · {r.why}</Text>)}
      <View style={s.rowButtons}>
        <Button id="status-send" quiet label={t('sendNow')} disabled={link.busy} onPress={() => { sender.round(true, true).catch(() => {}); }} />
        <Button id="status-paper" quiet label={t('paperTitle')} onPress={onPaper} />
        <Button id="status-close" big grow label={t('close')} onPress={onClose} />
      </View>
    </Sheet>
  );
}

// The receipt template on the terminal (POS-205): each of the three papers as it will come out
// of THIS device's printer, its optional lines and the logo switched by someone who may, and a
// test print. It decides nothing: template.ts draws, saves and prints.
const PAPER_FIELDS: Record<string, Word> = { phone: 'paperPhone', cashier: 'paperCashier', customer: 'paperCustomer', code: 'paperCode', thanks: 'paperThanks', signature: 'paperSignature', others: 'paperOthers' };
const PAPER_NAMES: Record<TemplateDocument, Word> = { sale: 'paperSale', credit_note: 'paperCredit', shift: 'paperShift' };
function PaperSheet({ onClose }: { onClose: () => void }) {
  const { t, lang } = useWords();
  const { width } = useWindowDimensions();
  const [document, setDocument] = useState<TemplateDocument>('sale');
  const [on, setOn] = useState<58 | 80 | null>(null); // this device's paper, once the printer said
  const [edit, setEdit] = useState<templates.Saved | null>(null); // the template as it is being changed
  const [drawn, setDrawn] = useState<{ uri: string; width: number; height: number } | null>(null);
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const stored = on ? paper.template(document, on) : null;
  const may = templates.mayEdit();
  useEffect(() => { templates.paper().then(setOn).catch(() => setOn(80)); }, []);
  // Another document, or the terminal fetched a newer template: start from what is held.
  useEffect(() => { if (stored) setEdit({ ...stored }); }, [document, on, stored?.version]); // eslint-disable-line react-hooks/exhaustive-deps
  // Drawn again at every change, from the template as it stands on the screen.
  useEffect(() => {
    if (!edit || edit.document !== document) return;
    let live = true;
    templates.draw(document, edit).then((p) => { if (live) setDrawn({ uri: `file://${p.path}?v=${Date.now()}`, width: p.width, height: p.height }); }).catch(() => {});
    return () => { live = false; };
  }, [edit, document]);
  const changed = Boolean(edit && stored && (edit.logo !== stored.logo || [...edit.hidden].sort().join() !== [...stored.hidden].sort().join()));
  const flip = (field: string) => setEdit((e) => (e ? { ...e, hidden: e.hidden.includes(field) ? e.hidden.filter((f) => f !== field) : [...e.hidden, field] } : e));
  const said = (e: unknown) => (e instanceof ApiError ? (e.error in ERRORS ? errorMessage(e.error as ErrorKey, lang) : e.message) : t('paperNotSaved'));
  const save = () => {
    if (!edit || !on) return;
    setBusy(true); setMessage(null);
    templates.save(document, on, edit, edit.version)
      .then((after) => { setEdit(after); setMessage({ text: t('paperSaved'), bad: false }); })
      .catch((e) => setMessage({ text: said(e), bad: true }))
      .finally(() => setBusy(false));
  };
  const test = () => { setBusy(true); setMessage(null); templates.testPrint(document).then((r) => setMessage(r.ok ? { text: t('receiptPrinted'), bad: false } : { text: `${t('receiptFailed')}${r.why ? `: ${r.why}` : ''}`, bad: true })).finally(() => setBusy(false)); };
  const station = paper.station();
  const shownWidth = Math.min(width - 64, 420);
  return (
    <Sheet footer={(
      <View style={s.rowButtons}>
        <Button id="paper-close" quiet label={t('close')} onPress={onClose} />
        <Button id="paper-test" quiet label={t('paperTest')} disabled={busy || changed} onPress={test} />
        {may ? <Button id="paper-save" big grow label={t('save')} disabled={busy || !changed} onPress={save} /> : null}
      </View>
    )}>
      <Text style={s.barTitle} testID="paper-title">{t('paperTitle')}{on ? ` · ${on} mm` : ''}</Text>
      <Text style={s.label} testID="paper-station">{t('paperStation')}: {station.name ?? t('paperNoStation')} · {t(edit?.own ? 'paperOwn' : 'paperSystem')}</Text>
      <View style={s.rowButtons}>
        {(['sale', 'credit_note', 'shift'] as const).map((d) => <Button key={d} id={`paper-doc-${d}`} small quiet={document !== d} label={t(PAPER_NAMES[d])} onPress={() => { setDocument(d); setMessage(null); }} />)}
      </View>
      {message ? <Text style={[s.notice, message.bad ? s.bad : s.good]} testID="paper-message">{message.text}</Text> : null}
      {may && edit ? (
        <View style={s.rowButtons}>
          <Button id="paper-logo" small quiet={!edit.logo} label={`${t('paperLogo')}: ${t(edit.logo ? 'paperOn' : 'paperOff')}`} onPress={() => setEdit({ ...edit, logo: !edit.logo })} />
          {TEMPLATE_FIELDS[document].map((f) => <Button key={f} id={`paper-field-${f}`} small quiet={edit.hidden.includes(f)} label={`${t(PAPER_FIELDS[f]!)}: ${t(edit.hidden.includes(f) ? 'paperOff' : 'paperOn')}`} onPress={() => flip(f)} />)}
        </View>
      ) : <Text style={s.lineSub} testID="paper-read-only">{t('paperReadOnly')}</Text>}
      {drawn ? <Image testID="paper-drawn" source={{ uri: drawn.uri }} resizeMode="contain" style={{ width: shownWidth, height: (shownWidth * drawn.height) / drawn.width, alignSelf: 'center', marginTop: 8, borderWidth: 1, borderColor: '#ccc' }} /> : null}
    </Sheet>
  );
}

// The receipts that did not print, each with its own button (AC-12).
function Unprinted({ onClose }: { onClose: () => void }) {
  const { t } = useWords();
  const [, again] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const list = notPrinted();
  return (
    <Sheet>
      <Text style={s.barTitle}>{t('unprinted')}: {list.length}</Text>
      {message ? <Text style={[s.notice, s.bad]} testID="unprinted-message">{message}</Text> : null}
      {list.slice(0, 8).map((d, i) => (
        <View key={d.id} style={s.row}>
          <Text style={s.rowLabel}>{d.number} · {clock(d.made_at)}</Text>
          <Button id={`unprinted-print-${i}`} small label={t('print')} onPress={() => { printSale(d.id).then((r) => { setMessage(r.ok ? null : `${t('receiptFailed')}: ${r.why}`); again((n) => n + 1); }); }} />
        </View>
      ))}
      <Button id="unprinted-close" big label={t('close')} onPress={onClose} />
    </Sheet>
  );
}

// A discount (percent or amount) on a line or on the whole sale, or a new price for a line.
type Change = { discount: Discount | null } | { price: number | null };
function Edit({ line, order, onSet, onCancel }: { line: basket.Line | null; order?: Discount; onSet: (what: Change) => void; onCancel: () => void }) {
  const { t, name } = useWords();
  const [mode, setMode] = useState<'percent' | 'amount' | 'price'>('percent');
  const [text, setText] = useState('');
  const has = line ? Boolean(line.discount || line.manualPrice !== undefined) : Boolean(order);
  const value = mode === 'percent' ? Number(text.split('.')[0] || 0) : text ? parse(text, 2) : 0;
  const ready = text !== '' && (mode === 'price' || value > 0) && (mode !== 'percent' || value <= 100);
  return (
    <Sheet>
      <Text style={s.barTitle}>{line ? name(line.found.name, line.found.nameBn) : t('orderDiscount')}</Text>
      <View style={s.rowButtons}>
        <Button id="edit-mode-percent" small quiet={mode !== 'percent'} label={`${t('discount')} %`} onPress={() => { setMode('percent'); setText(''); }} />
        <Button id="edit-mode-amount" small quiet={mode !== 'amount'} label={`${t('discount')} ৳`} onPress={() => { setMode('amount'); setText(''); }} />
        {line ? <Button id="edit-mode-price" small quiet={mode !== 'price'} label={t('newPrice')} onPress={() => { setMode('price'); setText(''); }} /> : null}
      </View>
      <Text style={s.huge} testID="edit-value">{mode === 'percent' ? `${text || '0'} %` : `৳ ${text || '0'}`}</Text>
      <Keypad id="edit" value={text} onChange={setText} decimals={mode === 'percent' ? 0 : 2} />
      <View style={s.rowButtons}>
        <Button id="edit-cancel" quiet label={t('cancel')} onPress={onCancel} />
        {has ? <Button id="edit-off" quiet label={t('takeOff')} onPress={() => onSet(line && line.manualPrice !== undefined && !line.discount ? { price: null } : { discount: null })} /> : null}
        <Button id="edit-confirm" big grow label={t('ok')} disabled={!ready} onPress={() => onSet(mode === 'price' ? { price: value } : { discount: { type: mode, value } })} />
      </View>
    </Sheet>
  );
}

// The price check (POS-035, HH-006): scan a thing or find it by name, and see what it costs now
// and how much of it there is. It sells nothing: while it is open every scan comes here
// (basket.take) and the basket is not touched. What is shown at once is this terminal's own
// copy; what the backend adds (the level now, the minimum, the batches) comes when it answers,
// and when it does not, the sheet says how old its figure is instead of pretending.
// Whom the sale is made to (POS-056, POS-150 to POS-154): found by name, phone or the code on
// a card (typed or scanned), or written down as new. With a customer on the sale it shows who
// they are, what they hold and what they last bought. Everything here asks the backend
// (customers.ts); when it does not answer, the sheet says so and the sale goes on without.
function CustomerSheet({ first, now, onClose }: { first?: string; now?: basket.Customer; onClose: () => void }) {
  const { t, lang } = useWords();
  const mayEdit = staff.can('CUSTOMERS_EDIT');
  const [mode, setMode] = useState<'find' | 'new' | 'edit'>('find');
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<customers.Customer[] | null>(null);
  const [who, setWho] = useState('');
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [known, setKnown] = useState<customers.Detail | null>(null);
  const [bought, setBought] = useState<customers.Bought[]>([]);
  const key = useRef<string | null>(null); // one key for one new customer, however often "Add" is tapped
  const said = (e: unknown) => (e instanceof ApiError ? (e.error in ERRORS ? errorMessage(e.error as ErrorKey, lang) : e.message) : t('kNoAnswer'));
  const ask = async (work: () => Promise<void>) => { Keyboard.dismiss(); setBusy(true); setMessage(null); try { await work(); } catch (e) { setMessage(said(e)); } setBusy(false); };
  const look = (q: string) => ask(async () => { setFound(await customers.find(q)); });
  const card = (code: string) => ask(async () => { const c = await customers.byCode(code); if (c) { customers.attach(c); setMode('find'); } else setMessage(`${t('kNoCard')}: ${code}`); });
  // A card scanned while the sheet is open names the customer; anything else scanned here is said to be no card.
  useEffect(() => {
    basket.take((scan) => { const code = scan.code.toUpperCase(); if (isCustomerCode(code)) void card(code); else setMessage(`${t('kNotACard')}: ${scan.code}`); });
    if (first) void card(first);
    return () => basket.take(null);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Who is on the sale: what they hold and what they bought, as of now.
  useEffect(() => {
    setKnown(null); setBought([]);
    if (!now) return;
    let mine = true;
    customers.refresh().then((d) => { if (mine && d) setKnown(d); }).catch(() => {});
    customers.bought(now.id).then((rows) => { if (mine) setBought(rows); }).catch(() => {});
    return () => { mine = false; };
  }, [now?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const problem = customers.typed(who, phone);
  const add = () => ask(async () => {
    key.current ??= `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    try { customers.attach(await customers.add(who, phone, key.current)); key.current = null; setMode('find'); }
    catch (e) {
      // The phone is somebody's already: show who, to be picked.
      if (e instanceof ApiError && e.error === 'CUSTOMER_PHONE_TAKEN') { key.current = null; setFound(await customers.find(phone)); setMode('find'); }
      throw e;
    }
  });
  const save = () => ask(async () => { customers.attach(await customers.change(known!, { name: who, phone })); setKnown(null); setMode('find'); });
  // The buttons stand in the sheet's foot, which stays above the keyboard: on a handheld the
  // keyboard covers everything under the second field.
  const foot = mode === 'new' || mode === 'edit' ? (
    <View style={s.rowButtons}>
      <Button id="customer-back" quiet label={t('cancel')} disabled={busy} onPress={() => { setMode('find'); setMessage(null); }} />
      {mode === 'new'
        ? <Button id="customer-add" big grow label={t('kAdd')} disabled={busy || problem !== null} onPress={() => void add()} />
        : <Button id="customer-save" big grow label={t('save')} disabled={busy || problem !== null} onPress={() => void save()} />}
    </View>
  ) : now ? (
    <View style={s.rowButtons}>
      <Button id="customer-remove" quiet label={t('kTakeOff')} disabled={busy} onPress={() => { customers.detach(); setFound(null); setQuery(''); }} />
      {mayEdit ? <Button id="customer-edit" quiet label={t('kEdit')} disabled={busy || !known} onPress={() => { setWho(now.name); setPhone(now.phone); setMessage(null); setMode('edit'); }} /> : null}
      <Button id="customer-close" big grow label={t('done')} onPress={onClose} />
    </View>
  ) : (
    <View style={s.rowButtons}>
      <Button id="customer-close" quiet label={t('cancel')} onPress={onClose} />
      {mayEdit ? <Button id="customer-new" quiet label={t('kNew')} disabled={busy} onPress={() => { setWho(''); setPhone(/^[\d+\s-]{6,}$/.test(query.trim()) ? query.trim() : ''); setMessage(null); setMode('new'); }} /> : null}
      <Button id="customer-find" big grow label={t('find')} disabled={busy || query.trim().length < 2} onPress={() => void look(query)} />
    </View>
  );
  return (
    <Sheet footer={foot}>
      <Text style={s.barTitle}>{t('customer')}</Text>
      {message ? <Text style={[s.notice, s.bad]} testID="customer-message">{message}</Text> : null}
      {mode === 'new' || mode === 'edit' ? (
        <>
          <TextInput testID="customer-name" style={s.search} value={who} onChangeText={setWho} placeholder={t('kName')} placeholderTextColor="#8a93a0" maxLength={120} autoCorrect={false} />
          <TextInput testID="customer-phone" style={s.search} value={phone} onChangeText={setPhone} placeholder={t('kPhone')} placeholderTextColor="#8a93a0" keyboardType="phone-pad" maxLength={24} />
          {/* The line is always there, empty or not, so the sheet does not move while a name is typed. */}
          <Text style={s.lineSub} testID="customer-problem">{problem && (who || phone) ? t(problem === 'name' ? 'kBadName' : 'kBadPhone') : ' '}</Text>
        </>
      ) : now ? (
        <>
          <Text style={s.resultNo} testID="customer-who">{now.name}</Text>
          <Text style={s.lineSub} testID="customer-contact">{now.phone} · {now.code}</Text>
          <Row label={t('kCredit')} value={`৳ ${money((known ?? now).creditBalance)}`} id="customer-credit" />
          {known ? <Row label={t('kPurchases')} value={`${known.purchases} · ৳ ${money(known.spent)}`} id="customer-purchases" /> : null}
          {bought.map((x, i) => (
            <View key={x.id} style={s.row}><Text style={[s.rowLabel, s.grow]} numberOfLines={1} testID={`customer-bought-${i}`}>{x.invoiceNo} · {clock(x.soldAt)}</Text><Text style={s.rowValue}>{money(x.total)}</Text></View>
          ))}
        </>
      ) : (
        <>
          <TextInput testID="customer-q" style={s.search} value={query} onChangeText={setQuery} placeholder={t('kFind')} placeholderTextColor="#8a93a0" autoCorrect={false} returnKeyType="search" onSubmitEditing={() => { if (query.trim().length >= 2) void look(query); }} />
          {found === null ? <Text style={s.lineSub} testID="customer-hint">{t('kScan')}</Text> : null}
          {found && found.length === 0 ? <Text style={s.lineSub} testID="customer-none">{t('kNone')}</Text> : null}
          {(found ?? []).map((c, i) => (
            <Pressable key={c.id} testID={`customer-pick-${i}`} style={s.result} onPress={() => { customers.attach(c); setFound(null); setQuery(''); }}>
              <View style={s.grow}><Text style={s.resultNo} numberOfLines={1}>{c.name}</Text><Text style={s.lineSub}>{c.phone} · {c.code}</Text></View>
              {c.creditBalance ? <Text style={s.linePrice}>৳ {money(c.creditBalance)}</Text> : null}
            </Pressable>
          ))}
        </>
      )}
    </Sheet>
  );
}

function Check({ onClose }: { onClose: () => void }) {
  const { t, name, lang } = useWords();
  const [query, setQuery] = useState('');
  const [seen, setSeen] = useState<floor.Looked | null>(null);
  const [unknown, setUnknown] = useState<string | null>(null);
  const [there, setThere] = useState<floor.AtBackend | 'asking' | 'no answer' | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const asked = useRef(0);
  const show = (found: Found) => {
    Keyboard.dismiss(); setQuery(''); setUnknown(null); setMessage(null);
    setSeen(floor.look(found)); setThere('asking');
    const mine = ++asked.current; // an answer about what was scanned before is not shown under what is on the screen now
    floor.ask(found.variantId).then((a) => { if (asked.current === mine) setThere(a); }).catch(() => { if (asked.current === mine) setThere('no answer'); });
  };
  useEffect(() => {
    basket.take((scan) => { const found = floor.named(scan); if (found) show(found); else { asked.current++; setSeen(null); setThere(null); setQuery(''); setUnknown(scan.code); } });
    return () => basket.take(null);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const results = useMemo(() => (query.trim().length >= 2 ? search(query.trim(), 6) : []), [query]);
  const f = seen?.found;
  const live = there && typeof there === 'object' ? there : null;
  const soldOut = live ? live.soldOut : seen?.local?.soldOut ?? false;
  const mark = () => {
    setBusy(true); setMessage(null);
    floor.markSoldOut(f!.variantId, !soldOut)
      .then((now) => { setBusy(false); setThere((x) => (x && typeof x === 'object' ? { ...x, soldOut: now } : x)); })
      .catch((e) => { setBusy(false); setMessage(e instanceof ApiError && e.error in ERRORS ? errorMessage(e.error as ErrorKey, lang) : t('cNoAnswer')); });
  };
  return (
    <Sheet footer={(
      <View style={s.rowButtons}>
        {f && staff.can('SELL') ? <Button id="check-sold-out" quiet label={t(soldOut ? 'cBackOnSale' : 'cMarkSoldOut')} disabled={busy || !live || !floor.canMark()} onPress={mark} /> : null}
        {f && seen ? <Button id="check-label" quiet label={t('cLabel')} disabled={busy} onPress={() => { setBusy(true); setMessage(null); floor.printLabel(seen).then((r) => { setBusy(false); if (!r.ok) setMessage(`${t('receiptFailed')}${r.why ? `: ${r.why}` : ''}`); }); }} /> : null}
        <Button id="check-close" big grow label={t('done')} onPress={onClose} />
      </View>
    )}>
      <Text style={s.barTitle}>{t('priceCheck')}</Text>
      <TextInput testID="check-search" style={s.search} value={query} onChangeText={setQuery} placeholder={t('cHint')} placeholderTextColor="#8a93a0" autoCorrect={false} autoCapitalize="none" />
      {results.map((r, i) => (
        <Pressable key={r.variantId} testID={`check-result-${i}`} style={s.result} onPress={() => show(r)}>
          <Text style={[s.resultNo, s.grow]} numberOfLines={1}>{name(r.name, r.nameBn)}{r.variantName ? ` · ${r.variantName}` : ''}</Text><Text style={s.linePrice}>{money(r.price)}</Text>
        </Pressable>
      ))}
      {unknown ? <Text style={[s.notice, s.bad]} testID="check-unknown">{t('notFound')}: {unknown}</Text> : null}
      {f && seen ? (
        <>
          <Text style={s.barTitle} testID="check-name">{name(f.name, f.nameBn)}{f.variantName ? ` · ${f.variantName}` : ''}</Text>
          <Text style={s.huge} testID="check-price">৳ {money(seen.total)}</Text>
          <Text style={s.lineSub} testID="check-per">{f.quantity === 1000 ? `/ ${f.unit}` : `/ ${quantity(f.quantity)} ${f.unit}`}</Text>
          {seen.promotion ? <Text style={[s.notice, s.good]} testID="check-promotion">{t('cPromotion')}: {money(seen.normal)} → {money(seen.now)}</Text> : null}
          {f.status !== 'on_sale' ? <Text style={[s.notice, s.bad]} testID="check-off">{t('offSale')}</Text> : null}
          {soldOut ? <Text style={[s.notice, s.bad]} testID="check-sold">{t('cSoldOut')}</Text> : null}
          <Row label={t('cStockHere')} value={seen.local ? `${quantity(seen.local.quantity)} ${f.unit}` : '–'} id="check-local" />
          {there === 'asking' ? <Text style={s.lineSub} testID="check-asking">{t('cAsking')}</Text> : null}
          {there === 'no answer' ? <Text style={s.lineSub} testID="check-offline">{t('cAsOfSync')}</Text> : null}
          {live ? (
            <>
              <Row label={t('cStockNow')} value={`${quantity(live.quantity)} ${f.unit}`} id="check-now" />
              {live.minStock !== null ? <Row label={t('cMinimum')} value={`${quantity(live.minStock)} ${f.unit}`} id="check-min" /> : null}
              {live.low ? <Text style={[s.notice, s.bad]} testID="check-low">{t('cLow')}</Text> : null}
              {live.batches.map((b, i) => <Row key={i} label={`${b.batchNo ?? t('cBatch')}${b.expiry ? ` · ${b.expiry}` : ''}`} value={`${quantity(b.remaining)} ${f.unit}`} id={`check-batch-${i}`} />)}
            </>
          ) : null}
          {message ? <Text style={[s.notice, s.bad]} testID="check-message">{message}</Text> : null}
        </>
      ) : !unknown && !results.length ? <Text style={s.hint} testID="check-empty">{t('cEmpty')}</Text> : null}
    </Sheet>
  );
}

// The shop floor (HH-002, HH-004, HH-008): a stock document written by scanning. What is being
// written, what is wrong with it and how it is sent are floordoc.ts; this arranges and asks.
// While it is open every scan comes here, and the sale in the basket is not touched.
const FLOOR_KINDS: Record<floordoc.Kind, Word> = { in: 'fIn', out: 'fOut', loss: 'fLoss', stocktake: 'fCount', receipt: 'fReceipt', supplier_return: 'fReturn', transfer_out: 'fTransferOut', transfer_in: 'fTransferIn' };
const FLOOR_PROBLEMS: Record<floordoc.Problem, Word> = { no_lines: 'fNoLines', reason: 'fNeedReason', quantity: 'fNeedQuantity', cost: 'fNeedCost', expiry: 'fBadExpiry', unanswered: 'fUnanswered', too_many: 'fTooMany' };
function Floor({ onClose }: { onClose: () => void }) {
  const { t, name, lang } = useWords();
  const d = useSyncExternalStore(floordoc.subscribe, floordoc.get);
  const [query, setQuery] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null); // the line whose figures are being typed
  const [asked, setAsked] = useState<null | 'send' | 'discard'>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<floordoc.Sent | null>(null);
  const [printed, setPrinted] = useState<string | null>(null);
  const [held, setHeld] = useState<{ id: string; lines: number; createdAt: string }[] | null>(null);
  // Chapter 34: which order the goods arrive against, or which supplier they go back to.
  // Chapter 40: which shop the goods go to, or which transfer has arrived.
  const [picking, setPicking] = useState<null | { what: 'order'; orders: floordoc.OpenOrder[] } | { what: 'supplier'; suppliers: { id: string; name: string }[] } | { what: 'shop'; shops: floordoc.OtherShop[] } | { what: 'arrival'; transfers: floordoc.Incoming[] }>(null);
  const said = (e: unknown) => (e instanceof ApiError ? (e.error in ERRORS ? errorMessage(e.error as ErrorKey, lang) : e.message) : t('fNotSent'));
  const asking = (work: () => Promise<void>) => { setBusy(true); setMessage(null); work().then(() => setBusy(false)).catch((e) => { setBusy(false); setMessage(e instanceof ApiError ? said(e) : t('fNeedsConnection')); }); };
  const take = (found: Found) => {
    Keyboard.dismiss(); setQuery(''); setMessage(null); setAsked(null);
    const line = floordoc.add(found);
    if (line === 'not_on_order') return setMessage(`${name(found.name, found.nameBn)}: ${t('fNotOnOrder')}`);
    if (line === 'not_on_transfer') return setMessage(`${name(found.name, found.nameBn)}: ${t('fNotOnTransfer')}`);
    if (line === 'more_than_sent') return setMessage(`${name(found.name, found.nameBn)}: ${t('fTooMany')}`);
    if (!line) return;
    if (floordoc.get()?.kind === 'in' && line.unitCost === null) floordoc.offerCost(found.variantId).catch(() => {});
    if (line.decimals === 3 && line.quantity === 0) setEditing(line.variantId); // weighed: its quantity is typed
  };
  useEffect(() => {
    basket.take((scan) => { if (!floordoc.get()) return; const found = floor.named(scan); if (found) take(found); else setMessage(`${t('notFound')}: ${scan.code}`); });
    return () => basket.take(null);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Counts on hold, asked for when nothing is being written.
  useEffect(() => { if (!d && !sent) floordoc.heldCounts().then(setHeld).catch(() => setHeld(null)); }, [d, sent]);
  const results = useMemo(() => (query.trim().length >= 2 ? search(query.trim(), 5) : []), [query]);
  const go = (hold: boolean) => {
    setBusy(true); setMessage(null); setAsked(null);
    floordoc.send(hold).then((stored) => { setBusy(false); if (hold) setMessage(t('fHeldNow')); else { floor.remember(stored); setPrinted(null); setSent(stored); } }).catch((e) => { setBusy(false); setMessage(said(e)); });
  };

  if (sent) {
    const differ = sent.lines.filter((l) => l.difference !== null && l.difference !== 0);
    const short = sent.lines.filter((l) => l.short);
    return (
      <Sheet footer={(
        <View style={s.rowButtons}>
          <Button id="floor-print" label={t('fPrint')} disabled={busy} onPress={() => { setBusy(true); floor.printSummary(sent).then((r) => { setBusy(false); setPrinted(r.ok ? t('receiptPrinted') : `${t('receiptFailed')}${r.why ? `: ${r.why}` : ''}`); }); }} />
          <Button id="floor-done" big grow label={t('done')} onPress={() => setSent(null)} />
        </View>
      )}>
        <Text style={s.barTitle} testID="floor-sent">{t(FLOOR_KINDS[sent.kind])} · {t('fStored')}</Text>
        {sent.number ? <Row label={t(sent.kind === 'receipt' ? 'fOrder' : 'fNumber')} value={sent.number} id="floor-sent-number" /> : null}
        {sent.party ? <Row label={t(sent.kind === 'transfer_out' ? 'fToShop' : sent.kind === 'transfer_in' ? 'fFromShop' : 'fSupplier')} value={sent.party} id="floor-sent-party" /> : null}
        <Row label={t('fLines')} value={String(sent.lines.filter((l) => l.quantity > 0 || sent.kind === 'stocktake' || sent.kind === 'transfer_in').length)} id="floor-sent-lines" />
        <Row label={t(sent.kind === 'supplier_return' ? 'fOwed' : sent.kind === 'transfer_in' ? 'fArrivedValue' : 'fValue')} value={`৳ ${money(sent.value)}`} id="floor-sent-value" />
        {/* a transfer that arrived: what did not, as the backend wrote it on the transfer */}
        {sent.kind === 'transfer_in' ? <Row label={t('fShortValue')} value={`৳ ${money(sent.transfer?.differenceValue ?? 0)}`} id="floor-sent-difference" /> : null}
        {sent.kind === 'transfer_in' ? <Row label={t('fShortArrived')} value={String(short.length)} id="floor-sent-short" /> : null}
        {sent.kind === 'transfer_in' ? short.slice(0, 6).map((l, i) => <Row key={i} label={name(l.name, l.nameBn)} value={`${t('fShortBy')} ${quantity(l.short!)} ${l.unit}`} id={`floor-short-${i}`} />) : null}
        {sent.kind === 'stocktake' ? <Row label={t('fDiffer')} value={String(differ.length)} id="floor-sent-differ" /> : null}
        {differ.slice(0, 6).map((l, i) => <Row key={i} label={name(l.name, l.nameBn)} value={`${l.difference! > 0 ? '+' : '−'}${quantity(Math.abs(l.difference!))} ${l.unit}`} id={`floor-differ-${i}`} />)}
        {/* AC-14: the shortage shown against the order */}
        {sent.kind === 'receipt' ? <Row label={t('fShortLines')} value={String(short.length)} id="floor-sent-short" /> : null}
        {sent.kind === 'receipt' ? short.slice(0, 6).map((l, i) => <Row key={i} label={name(l.name, l.nameBn)} value={`${t('fStillToCome')} ${quantity(l.short!)} ${l.unit}`} id={`floor-short-${i}`} />) : null}
        {printed ? <Text style={s.notice} testID="floor-printed">{printed}</Text> : null}
      </Sheet>
    );
  }
  if (!d && picking) {
    return (
      <Sheet footer={<View style={s.rowButtons}><Button id="floor-pick-cancel" big grow label={t('cancel')} onPress={() => { setPicking(null); setMessage(null); }} /></View>}>
        <Text style={s.barTitle} testID="floor-pick-title">{t(picking.what === 'order' ? 'fWhichOrder' : picking.what === 'supplier' ? 'fWhichSupplier' : picking.what === 'shop' ? 'fWhichShop' : 'fWhichTransfer')}</Text>
        {picking.what === 'order' && !picking.orders.length ? <Text style={s.hint} testID="floor-pick-none">{t('fNoOrders')}</Text> : null}
        {picking.what === 'supplier' && !picking.suppliers.length ? <Text style={s.hint} testID="floor-pick-none">{t('fNoSuppliers')}</Text> : null}
        {picking.what === 'shop' && !picking.shops.length ? <Text style={s.hint} testID="floor-pick-none">{t('fNoShops')}</Text> : null}
        {picking.what === 'arrival' && !picking.transfers.length ? <Text style={s.hint} testID="floor-pick-none">{t('fNothingComing')}</Text> : null}
        {picking.what === 'shop' ? picking.shops.map((p, i) => (
          <Pressable key={p.id} testID={`floor-pick-${i}`} style={s.result} onPress={() => { floordoc.startTransfer(p); setPicking(null); }}>
            <Text style={[s.resultNo, s.grow]}>{p.name}</Text><Text style={s.linePrice}>{p.code}</Text>
          </Pressable>
        )) : picking.what === 'arrival' ? picking.transfers.map((x, i) => (
          <Pressable key={x.id} testID={`floor-pick-${i}`} style={s.result} disabled={busy} onPress={() => asking(async () => { await floordoc.startArrival(x.id); setPicking(null); })}>
            <View style={s.grow}><Text style={s.resultNo}>{x.number}</Text><Text style={s.lineSub}>{x.fromName} ({x.fromCode}) · {clock(x.sentAt)}</Text></View><Text style={s.linePrice}>{x.lines}</Text>
          </Pressable>
        )) : picking.what === 'order' ? picking.orders.map((o, i) => (
          <Pressable key={o.id} testID={`floor-pick-${i}`} style={s.result} disabled={busy} onPress={() => asking(async () => { await floordoc.startReceipt(o.id); setPicking(null); })}>
            <View style={s.grow}><Text style={s.resultNo}>{o.number}</Text><Text style={s.lineSub}>{o.supplierName}</Text></View><Text style={s.linePrice}>{o.arrived} / {o.lines}</Text>
          </Pressable>
        )) : picking.suppliers.map((p, i) => (
          <Pressable key={p.id} testID={`floor-pick-${i}`} style={s.result} onPress={() => { floordoc.startReturn(p); setPicking(null); }}>
            <Text style={[s.resultNo, s.grow]}>{p.name}</Text>
          </Pressable>
        ))}
        {message ? <Text style={[s.notice, s.bad]} testID="floor-message">{message}</Text> : null}
      </Sheet>
    );
  }
  if (!d) {
    return (
      <Sheet footer={<View style={s.rowButtons}><Button id="floor-close" big grow label={t('close')} onPress={onClose} /></View>}>
        <Text style={s.barTitle}>{t('fFloor')}</Text>
        <View style={s.rowButtons}>
          {(['in', 'out', 'loss', 'stocktake'] as const).map((k) => <Button key={k} id={`floor-${k}`} label={t(FLOOR_KINDS[k])} onPress={() => { setMessage(null); floordoc.start(k); }} />)}
        </View>
        <View style={s.rowButtons}>
          <Button id="floor-order" label={t('fReceipt')} disabled={busy} onPress={() => asking(async () => setPicking({ what: 'order', orders: await floordoc.openOrders() }))} />
          <Button id="floor-return" label={t('fReturn')} disabled={busy} onPress={() => asking(async () => setPicking({ what: 'supplier', suppliers: await floordoc.suppliers() }))} />
        </View>
        {/* HH-009: goods for another shop of the owner, and goods arriving from one */}
        <View style={s.rowButtons}>
          <Button id="floor-transfer-out" label={t('fTransferOut')} disabled={busy} onPress={() => asking(async () => setPicking({ what: 'shop', shops: await floordoc.otherShops() }))} />
          <Button id="floor-transfer-in" label={t('fTransferIn')} disabled={busy} onPress={() => asking(async () => setPicking({ what: 'arrival', transfers: await floordoc.incoming() }))} />
        </View>
        {held === null ? <Text style={s.lineSub} testID="floor-held-unknown">{t('fHeldUnknown')}</Text> : held.length ? <Text style={s.label}>{t('fOnHold')}</Text> : null}
        {(held ?? []).map((h, i) => (
          <Pressable key={h.id} testID={`floor-held-${i}`} style={s.result} onPress={() => asking(() => floordoc.resume(h.id))}>
            <Text style={[s.resultNo, s.grow]}>{t('fCount')} · {clock(h.createdAt)}</Text><Text style={s.linePrice}>{h.lines}</Text>
          </Pressable>
        ))}
        {message ? <Text style={[s.notice, s.bad]} testID="floor-message">{message}</Text> : null}
      </Sheet>
    );
  }
  const line = editing ? d.lines.find((l) => l.variantId === editing) : undefined;
  if (line) return <FloorLine key={line.variantId} kind={d.kind} line={line} onDone={() => setEditing(null)} />;
  const wrong = floordoc.problems(d);
  const against = d.kind === 'receipt';
  const arriving = d.kind === 'transfer_in';
  return (
    <Sheet footer={(
      <View style={s.rowButtons}>
        {asked === 'discard' ? (
          <><Button id="floor-discard-yes" label={t('fReallyDiscard')} disabled={busy} onPress={() => { floordoc.discard(); setAsked(null); setMessage(null); }} /><Button id="floor-ask-no" quiet label={t('cancel')} onPress={() => setAsked(null)} /></>
        ) : asked === 'send' ? (
          <><Button id="floor-send-yes" big grow label={t(arriving ? 'fReallyReceive' : 'fReallySend')} disabled={busy} onPress={() => go(false)} /><Button id="floor-ask-no" quiet label={t('cancel')} onPress={() => setAsked(null)} /></>
        ) : (
          <>
            <Button id="floor-back" quiet label={t('close')} disabled={busy} onPress={onClose} />
            <Button id="floor-discard" quiet label={t('fDiscard')} disabled={busy} onPress={() => setAsked('discard')} />
            {d.kind === 'stocktake' ? <Button id="floor-hold" label={t('hold')} disabled={busy || !d.lines.length} onPress={() => go(true)} /> : null}
            <Button id="floor-send" big grow label={t(arriving ? 'fReceive' : 'fSend')} disabled={busy} onPress={() => { Keyboard.dismiss(); if (wrong.length) setMessage(t(FLOOR_PROBLEMS[wrong[0]!])); else { setMessage(null); setAsked('send'); } }} />
          </>
        )}
      </View>
    )}>
      <Text style={s.barTitle} testID="floor-title">{t(FLOOR_KINDS[d.kind])} · {against ? d.order!.number : arriving ? d.number : d.lines.length}{d.held ? ` · ${t('fOnHoldShort')}` : ''}</Text>
      {d.order ? <Text style={s.lineSub} testID="floor-party">{d.order.supplierName}</Text> : d.supplier ? <Text style={s.lineSub} testID="floor-party">{d.supplier.name}</Text> : d.shop ? <Text style={s.lineSub} testID="floor-party">{t(arriving ? 'fFromShop' : 'fToShop')}: {d.shop.name} ({d.shop.code})</Text> : null}
      {arriving ? <Text style={s.hint} testID="floor-arriving-hint">{t('fArrivingHint')}</Text> : null}
      {against || arriving ? null : <TextInput testID="floor-search" style={s.search} value={query} onChangeText={setQuery} placeholder={t('cHint')} placeholderTextColor="#8a93a0" autoCorrect={false} autoCapitalize="none" />}
      {results.map((r, i) => (
        <Pressable key={r.variantId} testID={`floor-result-${i}`} style={s.result} onPress={() => take(r)}>
          <Text style={[s.resultNo, s.grow]} numberOfLines={1}>{name(r.name, r.nameBn)}{r.variantName && r.variantName !== r.name ? ` · ${r.variantName}` : ''}</Text>
        </Pressable>
      ))}
      {d.kind === 'out' || d.kind === 'loss' || d.kind === 'supplier_return' ? <TextInput testID="floor-reason" style={s.search} value={d.reason} onChangeText={floordoc.setReason} placeholder={t(d.kind === 'supplier_return' ? 'fWhyBack' : 'fWhy')} placeholderTextColor="#8a93a0" maxLength={150} /> : null}
      {message ? <Text style={[s.notice, s.bad]} testID="floor-message">{message}</Text> : null}
      {d.lines.length === 0 ? <Text style={s.hint} testID="floor-empty">{t('fScan')}</Text> : null}
      {/* the newest on top (against an order: the order's own lines, in its order); a long one shows eight, and says how many more */}
      {d.lines.slice(0, 8).map((l, i) => (
        <Pressable key={l.variantId} testID={`floor-line-${i}`} style={s.line} onPress={() => { Keyboard.dismiss(); setEditing(l.variantId); }}>
          <View style={s.grow}>
            <Text style={[s.lineName, s.flat]} numberOfLines={1} testID={`floor-line-${i}-name`}>{name(l.name, l.nameBn)}</Text>
            {floordoc.comesIn(d.kind) ? <Text style={s.lineSub} testID={`floor-line-${i}-cost`}>{l.unitCost === null ? t('fNoCost') : `৳ ${money(l.unitCost)}`}{l.batchNo ? ` · ${l.batchNo}` : ''}{l.expiry ? ` · ${l.expiry}` : ''}</Text> : null}
          </View>
          {/* arriving: what was said of what was sent; a line nobody has answered shows a dash, not a zero */}
          <View style={s.qty}><Text style={s.qtyText} testID={`floor-line-${i}-qty`}>{arriving ? `${l.answered ? quantity(l.quantity) : '–'} / ${quantity(l.sent ?? 0)}` : `${quantity(l.quantity)}${against ? ` / ${quantity(l.toCome ?? 0)}` : ''}`}</Text></View>
        </Pressable>
      ))}
      {d.lines.length > 8 ? <Text style={s.lineSub} testID="floor-more">+ {d.lines.length - 8}</Text> : null}
    </Sheet>
  );
}

// One line's figures: how much, and for goods coming in what one cost, the batch and the expiry.
function FloorLine({ kind, line, onDone }: { kind: floordoc.Kind; line: floordoc.Line; onDone: () => void }) {
  const { t, name } = useWords();
  const [qty, setQty] = useState('');
  const [cost, setCost] = useState(line.unitCost === null ? '' : money(line.unitCost).replace(/,/g, ''));
  const [batch, setBatch] = useState(line.batchNo);
  const [expiry, setExpiry] = useState(line.expiry);
  const done = () => {
    Keyboard.dismiss();
    floordoc.change(line.variantId, {
      ...(qty ? { quantity: parse(qty, 3) } : {}),
      ...(floordoc.comesIn(kind) ? { unitCost: cost.trim() ? parse(cost.trim(), 2) : null, batchNo: batch, expiry: expiry.trim() } : {}),
    });
    onDone();
  };
  return (
    <Sheet footer={(
      <View style={s.rowButtons}>
        <Button id="floor-line-remove" quiet label={t(kind === 'transfer_in' ? 'fNoAnswer' : 'remove')} onPress={() => { floordoc.remove(line.variantId); onDone(); }} />
        <Button id="floor-line-ok" big grow label={t('ok')} onPress={done} />
      </View>
    )}>
      <Text style={s.barTitle} testID="floor-line-title">{name(line.name, line.nameBn)}</Text>
      {floordoc.comesIn(kind) ? (
        <>
          <Text style={s.label}>{t('fCostOfOne')}</Text>
          <TextInput testID="floor-cost" style={s.search} value={cost} onChangeText={(v) => setCost(v.replace(/[^0-9.]/g, ''))} placeholder={t('fCostOfOne')} placeholderTextColor="#8a93a0" keyboardType="decimal-pad" />
          <TextInput testID="floor-batch" style={s.search} value={batch} onChangeText={setBatch} placeholder={t('fBatch')} placeholderTextColor="#8a93a0" maxLength={40} autoCapitalize="characters" autoCorrect={false} />
          <TextInput testID="floor-expiry" style={s.search} value={expiry} onChangeText={(v) => setExpiry(v.replace(/[^0-9-]/g, '').slice(0, 10))} placeholder={t('fExpiry')} placeholderTextColor="#8a93a0" keyboardType="numbers-and-punctuation" maxLength={10} />
        </>
      ) : null}
      <Text style={s.label}>{t(kind === 'stocktake' ? 'fCounted' : kind === 'transfer_in' ? 'fArrivedOf' : 'quantity')} ({line.unit}){kind === 'transfer_in' ? ` · ${t('fSentWas')} ${quantity(line.sent ?? 0)}` : ''}</Text>
      <Text style={s.huge} testID="floor-qty">{qty || (kind === 'transfer_in' && !line.answered ? '–' : quantity(line.quantity))}</Text>
      <Keypad id="floorqty" value={qty} onChange={setQty} decimals={line.decimals} />
    </Sheet>
  );
}

function Quantity({ decimals, now, onSet, onCancel, title }: { decimals: 0 | 3; now: number; onSet: (thousandths: number) => void; onCancel: () => void; title?: string }) {
  const { t } = useWords();
  const [text, setText] = useState('');
  return (
    <Sheet>
      {title ? <Text style={s.barTitle} testID="qty-title">{title}</Text> : null}
      <Text style={s.label}>{t(title ? 'weight' : 'quantity')}</Text>
      <Text style={s.huge} testID="qty-value">{text || quantity(now)}</Text>
      <Keypad id="qty" value={text} onChange={setText} decimals={decimals} />
      <View style={s.rowButtons}>
        <Button id="qty-cancel" quiet label={t('cancel')} onPress={onCancel} />
        <Button id="qty-confirm" big grow label={t('ok')} disabled={!text || parse(text, 3) <= 0} onPress={() => onSet(parse(text, 3))} />
      </View>
    </Sheet>
  );
}

// `footer`: buttons that must stay in sight however long the sheet is (the payment box on a
// handheld is longer than the screen): they stand under the part that scrolls.
function Sheet({ children, footer }: { children: React.ReactNode; footer?: React.ReactNode }) {
  const narrow = useNarrow();
  if (footer) return (
    <View style={s.veil}>
      <View style={s.sheetBox}>
        <ScrollView keyboardShouldPersistTaps="handled" style={s.sheetBody} contentContainerStyle={[s.sheet, s.sheetOverFoot, narrow && s.sheetNarrow]}>{children}</ScrollView>
        <View style={[s.sheetFoot, narrow && s.sheetFootNarrow]}>{footer}</View>
      </View>
    </View>
  );
  return <View style={s.veil}><ScrollView keyboardShouldPersistTaps="handled" style={s.sheetScroll} contentContainerStyle={[s.sheet, narrow && s.sheetNarrow]}>{children}</ScrollView></View>;
}
// Two parts of a sheet: side by side on a counter, one under the other on a handheld.
function Sides({ children }: { children: React.ReactNode }) { const narrow = useNarrow(); return <View style={narrow ? s.sheetColumn : s.sheetRow}>{children}</View>; }
function Side({ children }: { children: React.ReactNode }) { const narrow = useNarrow(); return <View style={narrow ? s.sheetSideNarrow : s.sheetSide}>{children}</View>; }
const Centered = ({ children }: { children: React.ReactNode }) => <View style={[s.screen, s.center]}>{children}</View>;
const Row = ({ label, value, id }: { label: string; value: string; id?: string }) => <View style={s.row}><Text style={s.rowLabel}>{label}</Text><Text style={s.rowValue} testID={id}>{value}</Text></View>;
const Round = ({ id, label, onPress, quiet }: { id: string; label: string; onPress: () => void; quiet?: boolean }) => (
  <Pressable testID={id} style={({ pressed }) => [s.round, quiet && s.roundQuiet, pressed && s.pressed]} onPress={onPress} hitSlop={6}><Text style={s.roundText}>{label}</Text></Pressable>
);
function Button({ id, label, onPress, disabled, big, small, quiet, grow }: { id: string; label: string; onPress: () => void; disabled?: boolean; big?: boolean; small?: boolean; quiet?: boolean; grow?: boolean }) {
  return (
    <Pressable testID={id} accessibilityLabel={label} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [s.button, big && s.buttonBig, grow && s.buttonGrow, small && s.buttonSmall, quiet && s.buttonQuiet, disabled && s.buttonOff, pressed && s.pressed]}>
      <Text style={[s.buttonText, big && s.buttonTextBig, small && s.buttonTextSmall, quiet && s.buttonTextQuiet]}>{label}</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#f6f7f9' },
  center: { alignItems: 'center', justifyContent: 'center', padding: 24 },
  grow: { flex: 1 },
  bar: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', backgroundColor: '#ffffff', paddingHorizontal: 16, paddingVertical: 8, borderBottomWidth: 1, borderColor: '#e1e5ea' },
  barTitle: { fontSize: 20, fontWeight: '700', color: '#111', marginRight: 16 },
  barText: { fontSize: 16, color: '#4a5562' },
  body: { flex: 1, flexDirection: 'row' },
  column: { flexDirection: 'column' },
  left: { flex: 3, padding: 12 },
  right: { flex: 2, padding: 16, backgroundColor: '#ffffff', borderLeftWidth: 1, borderColor: '#e1e5ea' },
  rightNarrow: { flex: 0, borderLeftWidth: 0, borderTopWidth: 1, paddingVertical: 8 },
  search: { backgroundColor: '#ffffff', borderWidth: 1, borderColor: '#cfd6e0', borderRadius: 10, paddingHorizontal: 14, paddingVertical: 10, fontSize: 18, color: '#111', marginBottom: 8 },
  hint: { textAlign: 'center', color: '#8a93a0', fontSize: 18, marginTop: 48 },
  resultNo: { fontSize: 16, fontWeight: '600', color: '#111' },
  result: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#ffffff', borderRadius: 10, padding: 14, marginBottom: 6 },
  line: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#ffffff', borderRadius: 10, paddingVertical: 8, paddingHorizontal: 12, marginBottom: 6 },
  lineNarrow: { flexWrap: 'wrap', justifyContent: 'flex-end' },
  lineHead: { width: '100%', marginBottom: 4 },
  flat: { flex: 0 },
  lineChanged: { textAlign: 'right', fontSize: 13, color: '#9a1f14', marginHorizontal: 12 },
  lineName: { flex: 1, fontSize: 18, color: '#111' },
  lineSub: { fontSize: 14, color: '#6b7684', marginTop: 2 },
  linePrice: { fontSize: 18, color: '#111', fontWeight: '600' },
  lineTotal: { width: 120, textAlign: 'right', fontSize: 20, fontWeight: '700', color: '#111', marginHorizontal: 12 },
  qty: { minWidth: 76, height: 44, borderRadius: 8, borderWidth: 1, borderColor: '#cfd6e0', alignItems: 'center', justifyContent: 'center', marginHorizontal: 6, paddingHorizontal: 8 },
  qtyText: { fontSize: 20, fontWeight: '600', color: '#111' },
  round: { width: 44, height: 44, borderRadius: 22, backgroundColor: '#e6ebf2', alignItems: 'center', justifyContent: 'center' },
  roundQuiet: { backgroundColor: 'transparent' },
  roundText: { fontSize: 24, color: '#111', lineHeight: 28 },
  pressed: { opacity: 0.6 },
  chip: { borderRadius: 14, paddingVertical: 6, paddingHorizontal: 12, margin: 4 },
  chipOn: { backgroundColor: '#e3f4e6' },
  chipBusy: { backgroundColor: '#fdf1d6' },
  chipOff: { backgroundColor: '#fde8e6' },
  chipText: { fontSize: 14, fontWeight: '600', color: '#1b2430' },
  notice: { fontSize: 16, padding: 10, borderRadius: 8, marginBottom: 8, overflow: 'hidden' },
  good: { backgroundColor: '#e3f4e6', color: '#14652a' },
  bad: { backgroundColor: '#fde8e6', color: '#9a1f14' },
  goodText: { color: '#14652a' },
  badText: { color: '#9a1f14' },
  row: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 4, alignSelf: 'stretch' },
  rowLabel: { fontSize: 17, color: '#4a5562' },
  rowValue: { fontSize: 17, color: '#111', fontWeight: '600' },
  totalBox: { marginVertical: 12, paddingVertical: 12, borderTopWidth: 1, borderColor: '#e1e5ea' },
  totalBoxNarrow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 },
  totalNarrow: { fontSize: 30, fontWeight: '800', color: '#111' },
  totalLabel: { fontSize: 16, color: '#4a5562' },
  total: { fontSize: 44, fontWeight: '800', color: '#111' },
  rowButtons: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', marginTop: 8 },
  button: { backgroundColor: '#1a56db', borderRadius: 10, paddingVertical: 12, paddingHorizontal: 18, margin: 4, alignItems: 'center', justifyContent: 'center' },
  buttonBig: { paddingVertical: 18, paddingHorizontal: 28 },
  buttonGrow: { flexGrow: 1 },
  buttonSmall: { paddingVertical: 8, paddingHorizontal: 12 },
  buttonQuiet: { backgroundColor: '#e6ebf2' },
  buttonOff: { opacity: 0.35 },
  buttonText: { color: '#ffffff', fontSize: 18, fontWeight: '700' },
  buttonTextBig: { fontSize: 24 },
  buttonTextSmall: { fontSize: 15 },
  buttonTextQuiet: { color: '#1b2430' },
  veil: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: 'rgba(15, 20, 28, 0.45)', alignItems: 'center', justifyContent: 'center' },
  sheetScroll: { flexGrow: 0, maxHeight: '96%' },
  sheetBox: { maxHeight: '96%', backgroundColor: '#ffffff', borderRadius: 16, overflow: 'hidden' },
  sheetBody: { flexGrow: 0, flexShrink: 1 },
  sheetOverFoot: { borderRadius: 0, paddingBottom: 8 },
  sheetFoot: { paddingHorizontal: 24, paddingBottom: 16, borderTopWidth: 1, borderColor: '#e1e5ea' },
  sheetFootNarrow: { paddingHorizontal: 16, paddingBottom: 10 },
  sheet: { backgroundColor: '#ffffff', borderRadius: 16, padding: 24, minWidth: 420 },
  sheetNarrow: { minWidth: 0, padding: 16 },
  sheetColumn: { flexDirection: 'column', alignItems: 'center' },
  sheetSideNarrow: { alignSelf: 'stretch', marginBottom: 8 },
  sheetRow: { flexDirection: 'row', alignItems: 'flex-start' },
  sheetSide: { minWidth: 300, marginRight: 24, flexShrink: 1 },
  label: { fontSize: 16, color: '#4a5562', marginTop: 8 },
  big: { fontSize: 22, color: '#111', textAlign: 'center', marginBottom: 16 },
  huge: { fontSize: 36, fontWeight: '700', color: '#111' },
  giant: { fontSize: 64, fontWeight: '800', color: '#111' },
  muted: { color: '#a3abb6' },
});

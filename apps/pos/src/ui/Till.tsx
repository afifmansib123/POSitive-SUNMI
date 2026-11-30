import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { FlatList, Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import * as basket from '../basket';
import { search, vatChoices, type Found } from '../catalogue';
import * as held from '../held';
import { meta } from '../db';
import { ERRORS, errorMessage, type ErrorKey } from '@positive/error-codes';
import type { Discount } from '@positive/pricing';
import type { MovementType } from '../terminal';
import { Refused, refundAmounts, unprinted, type KnownSale } from '../terminal';
import { cashDue, cashier, endShift, lastSale, mirror, money, moveCash, notPrinted, payCash, printSale, quantity, shiftOpen, shopName, startShift, type Closed, type Paid } from '../till';
import { exchange, exchangeQuote, findSale, recentSales, refund, type Returned, type ReturnInput } from '../returns';
import * as sender from '../sender';
import * as staff from '../staff';
import { Keypad, parse, useNarrow } from './Keypad';
import { PinEntry } from './SignIn';
import { setLang, useWords, type Word } from './words';

// The selling screen of a counter. It holds no rule of its own: what a scan does is basket.ts,
// what paying does is till.ts. This file arranges, shows and asks.
// `approvedBy`: the manager who allowed it, when the person at the till may not do it alone.
type Modal = null | { kind: 'approve'; permission: 'OPEN_DRAWER' | 'SHIFT_CLOSE' | 'REFUND'; invoiceNo?: string }
  | { kind: 'find'; approvedBy?: string; invoiceNo?: string } | { kind: 'return'; sale: KnownSale; approvedBy?: string } | { kind: 'returned'; done: Returned } | { kind: 'lend'; permission: basket.Lendable; undo: () => void }
  | { kind: 'edit'; key: string | null } // a discount or a new price, on one line or (key null) on the whole sale
  | { kind: 'status' } | { kind: 'unprinted' }
  | { kind: 'hold' } | { kind: 'held' } | { kind: 'buyer'; thenPay?: boolean } | { kind: 'open' } | { kind: 'weigh'; found: Found }
  | { kind: 'pay'; exchange?: { input: ReturnInput; due: number } } | { kind: 'paid'; paid: Paid } | { kind: 'drawer'; approvedBy?: string } | { kind: 'close'; approvedBy?: string } | { kind: 'closed'; closed: Closed } | { kind: 'quantity'; key: string; decimals: 0 | 3; now: number };

export function Till({ onDev, onStale }: { onDev: () => void; synced: number; onStale: () => Promise<void> }) {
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

  // A weighed item was picked or scanned by its own barcode: it is a line once it has a weight.
  useEffect(() => { if (b.notice?.kind === 'weigh' && !modal) setModal({ kind: 'weigh', found: b.notice.found }); }, [b.notice]); // eslint-disable-line react-hooks/exhaustive-deps
  const parkedHere = useMemo(() => held.heldHere(), [tick, b, modal]);

  const results = useMemo(() => (query.trim().length >= 2 ? search(query.trim(), 30) : []), [query]);
  const waiting = useMemo(() => unprinted(), [tick, b, modal]);
  const open = useMemo(() => shiftOpen(), [tick, modal]);

  if (!meta('shopCode')) return <Centered><Text style={s.big}>{t('notSetUp')}</Text><Button id="till-dev" label="Dev" onPress={onDev} /></Centered>;
  // Nobody is signed in: the till shows nothing of the shop but the names.
  if (!me) return <Centered><PinEntry id="signin" title={t('signIn')} people={staff.staffList()} check={staff.signIn} onDone={() => { setError(null); refresh(); }} /><Button id="till-dev" small quiet label="Dev" onPress={onDev} /></Centered>;
  if (!staff.can('SELL')) return <Centered><Text style={s.big}>{me.name}: {t('mayNotSell')}</Text><Button id="till-lock" label={t('lock')} onPress={staff.signOut} /></Centered>;
  if (!open && modal?.kind !== 'closed') return <OpenShift onOpen={(float) => guard(async () => { await startShift(float); })} onDev={onDev} error={error} />;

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
        <Button id="till-drawer" small label={t('drawer')} onPress={() => setModal(staff.can('OPEN_DRAWER') ? { kind: 'drawer' } : { kind: 'approve', permission: 'OPEN_DRAWER' })} />
        <Button id="till-close-shift" small label={t('closeShift')} onPress={() => (b.lines.length ? setError(t('basketNotEmpty')) : setModal(staff.can('SHIFT_CLOSE') ? { kind: 'close' } : { kind: 'approve', permission: 'SHIFT_CLOSE' }))} />
        <Button id="till-lock" small quiet label={t('lock')} onPress={() => (b.lines.length ? setError(t('basketNotEmpty')) : staff.signOut())} />
        <Button id="till-dev" small quiet label="Dev" onPress={onDev} />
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
              {b.notice.kind === 'added' ? `${t('added')}: ${name(b.notice.name, b.notice.nameBn)}` : b.notice.kind === 'not_found' ? `${t('notFound')}: ${b.notice.code}` : b.notice.kind === 'invoice' ? `${t('returns')}: ${b.notice.invoiceNo}` : b.notice.kind === 'label' ? `${t('labelBad')} (${b.notice.code}): ${t(LABEL_PROBLEMS[b.notice.problem])}` : `${t('offSale')}: ${name(b.notice.name, b.notice.nameBn)}`}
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
          <Button id="till-pay" big label={t('cash')} disabled={!b.lines.length} onPress={() => setModal(basket.buyerRequired() ? { kind: 'buyer', thenPay: true } : { kind: 'pay' })} />
          <View style={s.rowButtons}>
            <Button id="till-hold" small quiet label={t('hold')} disabled={!b.lines.length} onPress={() => setModal({ kind: 'hold' })} />
            <Button id="till-held" small quiet label={parkedHere ? `${t('held')} · ${parkedHere}` : t('held')} onPress={() => setModal({ kind: 'held' })} />
            <Button id="till-buyer" small quiet label={t('buyer')} disabled={!b.lines.length} onPress={() => setModal({ kind: 'buyer' })} />
            <Button id="till-open-item" small quiet label={t('openItem')} onPress={() => setModal({ kind: 'open' })} />
          </View>
          <View style={s.rowButtons}>
            <Button id="till-order-discount" small quiet label={t('discount')} disabled={!b.lines.length} onPress={() => setModal({ kind: 'edit', key: null })} />
            <Button id="till-empty" small quiet label={t(wide ? 'emptyBasket' : 'emptyShort')} disabled={!b.lines.length} onPress={() => basket.clear()} />
            <Button id="till-reprint" small quiet label={t(wide ? 'reprint' : 'reprintShort')} disabled={!lastSale()} onPress={() => guard(async () => { const last = lastSale(); if (last) { const r = await printSale(last.id); if (!r.ok) throw new Error(`${t('receiptFailed')}: ${r.why}`); } })} />
          </View>
          {waiting ? <Pressable testID="till-unprinted" onPress={() => setModal({ kind: 'unprinted' })}><Text style={[s.notice, s.bad]}>{t('unprinted')}: {waiting}</Text></Pressable> : null}
        </View>
      </View>

      {modal?.kind === 'hold' ? <HoldSheet onCancel={() => setModal(null)} onHold={(called) => guard(async () => { await held.hold(called); setModal(null); })} /> : null}
      {modal?.kind === 'held' ? <HeldSheet busy={b.lines.length > 0} onCancel={() => setModal(null)} onTaken={(missing) => { setModal(null); setError(missing ? `${missing} ${t('heldMissing')}` : null); refresh(); }} /> : null}
      {modal?.kind === 'buyer' ? <BuyerSheet now={b.buyer} required={Boolean(modal.thenPay)} onCancel={() => setModal(null)} onSet={(buyer) => { basket.setBuyer(buyer); setModal(buyer && modal.thenPay ? { kind: 'pay' } : null); }} /> : null}
      {modal?.kind === 'open' ? <OpenSheet onCancel={() => setModal(null)} onAdd={(item) => { basket.addOpen(item); setModal(null); }} /> : null}
      {modal?.kind === 'weigh' ? <Quantity title={`${name(modal.found.name, modal.found.nameBn)} · ${money(modal.found.price)} / ${modal.found.unit}`} decimals={3} now={0} onCancel={() => setModal(null)} onSet={(q) => { basket.add(modal.found, undefined, q); setModal(null); }} /> : null}
      {modal?.kind === 'status' ? <StatusSheet link={link} onClose={() => setModal(null)} /> : null}
      {modal?.kind === 'unprinted' ? <Unprinted onClose={() => { setModal(null); refresh(); }} /> : null}
      {modal?.kind === 'find' ? <Find key={modal.invoiceNo ?? 'typed'} first={modal.invoiceNo} onCancel={() => setModal(null)} onFound={(sale) => setModal({ kind: 'return', sale, approvedBy: modal.approvedBy })} /> : null}
      {modal?.kind === 'return' ? <Return sale={modal.sale} hasBasket={b.lines.length > 0} onCancel={() => setModal(null)}
        onRefund={(input) => guard(async () => { setModal({ kind: 'returned', done: await refund({ ...input, approvedBy: modal.approvedBy }) }); })}
        onExchange={(input) => { const q = exchangeQuote(input.sale, input.picks); const full = { ...input, approvedBy: modal.approvedBy }; if (q.toPay > 0) setModal({ kind: 'pay', exchange: { input: full, due: q.toPay } }); else guard(async () => { setModal({ kind: 'returned', done: await exchange(full) }); }); }} /> : null}
      {modal?.kind === 'returned' ? <ReturnedView done={modal.done} onDone={() => { setModal(null); mirror().catch(() => {}); }} /> : null}
      {modal?.kind === 'pay' && modal.exchange ? <Pay due={modal.exchange.due} old={false} onCancel={() => setModal(null)} onPay={(tendered) => guard(async () => { setModal({ kind: 'returned', done: await exchange(modal.exchange!.input, tendered) }); })} /> : null}
      {modal?.kind === 'pay' && !modal.exchange ? <Pay due={due} old={link.pricesOld} onCancel={() => setModal(null)} onPay={(tendered) => guard(async () => {
        try { setModal({ kind: 'paid', paid: await payCash(tendered) }); } catch (e) {
          // The backend said no while the customer is still here. Nothing was sold; say why.
          setModal(null);
          if (!(e instanceof Refused)) throw e;
          if (e.error === 'SALE_PRICES_CHANGED') { await onStale(); basket.reprice(); throw new Error(t('pricesSynced')); }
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
      {modal?.kind === 'paid' ? <PaidView paid={modal.paid} onAgain={() => guard(async () => { const r = await printSale(modal.paid.id); setModal({ kind: 'paid', paid: { ...modal.paid, printed: r.ok, why: r.why } }); })} onDone={() => { setModal(null); mirror().catch(() => {}); }} /> : null}
      {modal?.kind === 'approve' ? (
        <View style={s.veil}>
          <PinEntry id="approve" title={t(modal.permission === 'OPEN_DRAWER' ? 'managerDrawer' : modal.permission === 'REFUND' ? 'managerRefund' : 'managerClose')} people={staff.whoHolds(modal.permission)}
            check={(id, pin) => staff.approve(id, pin, modal.permission)} onCancel={() => setModal(null)}
            onDone={(manager) => setModal(modal.permission === 'OPEN_DRAWER' ? { kind: 'drawer', approvedBy: manager.id } : modal.permission === 'REFUND' ? { kind: 'find', approvedBy: manager.id, invoiceNo: modal.invoiceNo } : { kind: 'close', approvedBy: manager.id })} />
        </View>
      ) : null}
      {modal?.kind === 'drawer' ? <Drawer onCancel={() => setModal(null)} onDo={(type, amount, reason) => guard(async () => { await moveCash(type, amount, reason, modal.approvedBy); setModal(null); })} /> : null}
      {modal?.kind === 'close' ? <CloseShift onCancel={() => setModal(null)} onClose={(counted) => guard(async () => { setModal({ kind: 'closed', closed: await endShift(counted, modal.approvedBy) }); })} /> : null}
      {modal?.kind === 'closed' ? <ClosedView closed={modal.closed} onDone={() => { setModal(null); refresh(); }} /> : null}
      {modal?.kind === 'quantity' ? <Quantity decimals={modal.decimals} now={modal.now} onCancel={() => setModal(null)} onSet={(q) => { basket.setQuantity(modal.key, q); setModal(null); }} /> : null}
    </View>
  );
}

// ---------- the pieces ----------

function Pay({ due, old, onPay, onCancel }: { due: number; old: boolean; onPay: (tendered: number) => void; onCancel: () => void }) {
  const { t } = useWords();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const tendered = text ? parse(text, 2) : 0;
  const enough = tendered >= due;
  const narrow = useNarrow();
  // The notes a customer is likely to hand over: the exact amount, then the next round figures above it.
  const quick = [...new Set([10000, 50000, 100000].map((note) => Math.ceil(due / note) * note))].filter((v) => v > due).slice(0, 3);
  return (
    <Sheet>
      {/* OFF-15: past the shop's limit, say so at every sale. It does not stop the sale. */}
      {old ? <Text style={[s.notice, s.bad]} testID="pay-old-prices">{t('pricesMayBeOld')}</Text> : null}
      <Sides>
        <Side>
          {narrow ? (
            <>
              <Row label={t('toPay')} value={`৳ ${money(due)}`} id="pay-due" />
              <Row label={t('received')} value={`৳ ${text || '0'}`} id="pay-received" />
              <Row label={t('change')} value={enough ? `৳ ${money(tendered - due)}` : '—'} id="pay-change" />
            </>
          ) : (
            <>
              <Text style={s.label}>{t('toPay')}</Text>
              <Text style={s.huge} testID="pay-due">৳ {money(due)}</Text>
              <Text style={s.label}>{t('received')}</Text>
              <Text style={s.huge} testID="pay-received">৳ {text || '0'}</Text>
              <Text style={s.label}>{t('change')}</Text>
              <Text style={[s.huge, !enough && s.muted]} testID="pay-change">{enough ? `৳ ${money(tendered - due)}` : '—'}</Text>
            </>
          )}
          {text && !enough ? <Text style={[s.notice, s.bad]}>{t('notEnough')}</Text> : null}
        </Side>
        <View>
          <View style={s.rowButtons}>
            <Button id="pay-exact" small label={t('exact')} onPress={() => setText(money(due).replace(/,/g, ''))} />
            {quick.map((v) => <Button key={v} id={`pay-quick-${v / 100}`} small label={money(v).replace(/\.00$/, '')} onPress={() => setText(String(v / 100))} />)}
          </View>
          <Keypad id="pay" value={text} onChange={setText} decimals={2} />
        </View>
      </Sides>
      <View style={s.rowButtons}>
        <Button id="pay-cancel" quiet label={t('cancel')} disabled={busy} onPress={onCancel} />
        <Button id="pay-confirm" big grow label={t('confirm')} disabled={!enough || busy} onPress={() => { setBusy(true); onPay(tendered); }} />
      </View>
    </Sheet>
  );
}

function PaidView({ paid, onAgain, onDone }: { paid: Paid; onAgain: () => void; onDone: () => void }) {
  const { t } = useWords();
  return (
    <Sheet>
      <Text style={s.label}>{t('paid')} · {paid.invoiceNo}</Text>
      <Text style={s.label}>{t('change')}</Text>
      <Text style={s.giant} testID="paid-change">৳ {money(paid.change)}</Text>
      <Text style={[s.notice, paid.printed ? s.good : s.bad]} testID="paid-print">{paid.printed ? t('receiptPrinted') : `${t('receiptFailed')}${paid.why ? `: ${paid.why}` : ''}`}</Text>
      <View style={s.rowButtons}>
        <Button id="paid-again" quiet label={t('printAgain')} onPress={onAgain} />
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

function OpenShift({ onOpen, onDev, error }: { onOpen: (float: number) => void; onDev: () => void; error: string | null }) {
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
        <Button id="till-dev" small quiet label="Dev" onPress={onDev} />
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
      {!closed.printed ? <Text style={[s.notice, s.bad]}>{t('receiptFailed')}{closed.why ? `: ${closed.why}` : ''}</Text> : null}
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
  const look = (no: string) => { Keyboard.dismiss(); setBusy(true); setMessage(null); findSale(no).then((sale) => { setBusy(false); if (sale) onFound(sale); else setMessage(t('saleNotFound')); }).catch((e) => { setBusy(false); setMessage((e as Error).message); }); };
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
  const left = (l: KnownSale['lines'][number]) => l.quantity - l.returned;
  const picks = sale.lines.map((l) => ({ lineId: l.lineId, quantity: picked[l.lineId] ?? 0 })).filter((p) => p.quantity > 0);
  const total = picks.length ? refundAmounts(sale, picks).totals.total : 0;
  const quote = picks.length && hasBasket ? exchangeQuote(sale, picks) : null;
  const ready = picks.length > 0 && reason.trim().length > 0 && !busy;
  const input: ReturnInput = { sale, picks, stock, reason };
  // A whole unit at a time, or whatever is left of a line sold by weight.
  const step = (l: KnownSale['lines'][number], by: number) => setPicked((p) => ({ ...p, [l.lineId]: Math.max(0, Math.min(left(l), (p[l.lineId] ?? 0) + by)) }));
  const nothing = sale.lines.every((l) => left(l) === 0);
  return (
    <Sheet>
      <Text style={s.barTitle} testID="return-title">{sale.invoiceNo} · {clock(sale.at)}</Text>
      {nothing ? <Text style={[s.notice, s.bad]} testID="return-nothing">{t('nothingLeft')}</Text> : null}
      {sale.lines.map((l, i) => (
        <View key={l.lineId} style={s.line}>
          <View style={s.grow}>
            <Text style={[s.lineName, s.flat]}>{name(l.name, l.nameBn)}</Text>
            <Text style={s.lineSub} testID={`return-${i}-info`}>{quantity(l.quantity)} {t('sold')}{l.returned ? ` · ${quantity(l.returned)} ${t('cameBack')}` : ''}</Text>
          </View>
          <Round id={`return-${i}-minus`} label="−" onPress={() => step(l, -1000)} />
          <View style={s.qty}><Text style={s.qtyText} testID={`return-${i}-qty`}>{quantity(picked[l.lineId] ?? 0)}</Text></View>
          <Round id={`return-${i}-plus`} label="+" onPress={() => step(l, 1000)} />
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
      <TextInput testID="return-reason" style={s.search} value={reason} onChangeText={setReason} placeholder={t('reasonNeeded')} placeholderTextColor="#8a93a0" maxLength={200} />
      <Row label={t('refundTotal')} value={`৳ ${money(cashDue(total))}`} id="return-total" />
      {quote ? <Row label={quote.toPay ? t('customerPays') : t('giveBack')} value={`৳ ${money(quote.toPay || quote.cashBack)}`} id="return-exchange-difference" /> : null}
      <View style={s.rowButtons}>
        <Button id="return-cancel" quiet label={t('cancel')} disabled={busy} onPress={onCancel} />
        {hasBasket ? <Button id="return-exchange" label={t('exchangeFor')} disabled={!ready} onPress={() => { setBusy(true); onExchange(input); }} /> : null}
        <Button id="return-refund" big grow label={t('refundCash')} disabled={!ready} onPress={() => { setBusy(true); onRefund(input); }} />
      </View>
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
function StatusSheet({ link, onClose }: { link: sender.Status; onClose: () => void }) {
  const { t } = useWords();
  return (
    <Sheet>
      <Text style={s.barTitle} testID="status-title">{link.online === false ? `${t('offline')}${link.offlineSince ? ` · ${t('since')} ${clock(link.offlineSince)}` : ''}` : t('online')}</Text>
      <Text style={s.label} testID="status-waiting">{link.waiting ? `${link.waiting} ${t('waiting')}${link.waitingSince ? ` · ${t('since')} ${clock(link.waitingSince)}` : ''}` : t('allSent')}</Text>
      <Text style={[s.label, link.pricesOld && s.badText]} testID="status-prices">{t('pricesFrom')}: {link.syncedAt ? clock(link.syncedAt) : t('never')}</Text>
      {link.refused.length ? <Text style={[s.label, s.badText]}>{t('refusedDocs')}: {link.refused.length}</Text> : null}
      {link.refused.slice(0, 6).map((r, i) => <Text key={i} style={s.lineSub} testID={`status-refused-${i}`}>{r.number ?? r.kind} · {r.why}</Text>)}
      <View style={s.rowButtons}>
        <Button id="status-send" quiet label={t('sendNow')} disabled={link.busy} onPress={() => { sender.round(true, true).catch(() => {}); }} />
        <Button id="status-close" big grow label={t('close')} onPress={onClose} />
      </View>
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

function Sheet({ children }: { children: React.ReactNode }) {
  const narrow = useNarrow();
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

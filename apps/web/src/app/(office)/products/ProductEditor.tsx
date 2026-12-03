'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type ReactNode, useState } from 'react';
import { api, ApiError, explain } from '@/lib/api';
import { BARCODE, moneyText, packCosts, parseMoney, parseQuantity, SHORT_CODE } from '@/lib/money';
import type { Category, Product, Status, Unit, Variant, VatItem } from '@/lib/types';
import type { Word } from '@/lib/words';
import { Button, Field, Notice, Pick, Remove } from '@/ui/bits';
import { useWords } from '@/ui/Words';

// One product: made here, or changed (WS-011 to WS-015). The page follows the backend's own
// shape (chapter 3): the product itself, what can be sold of it (variants, each with a price),
// and what a scanner reads (barcodes, each selling some quantity of its variant). Each of the
// three is saved by its own request, so two people working on one product only collide where
// they really touch the same thing, and the backend's version check says so.

interface Lists { categories: Category[]; units: Unit[]; vatItems: VatItem[] }
type Problems = Partial<Record<string, Word>>;

// ---------- the product's own fields ----------

interface Details { name: string; nameBn: string; categoryId: string; unitId: string; priceMethod: 'piece' | 'weight'; brand: string; supplierItemCode: string; shortCode: string; status: Status }
const detailsOf = (p: Product | null, lists: Lists): Details => ({
  name: p?.name ?? '', nameBn: p?.nameBn ?? '', categoryId: p?.categoryId ?? lists.categories[0]?.id ?? '', unitId: p?.unitId ?? lists.units.find((u) => u.symbol === 'pc')?.id ?? lists.units[0]?.id ?? '',
  priceMethod: p?.priceMethod ?? 'piece', brand: p?.brand ?? '', supplierItemCode: p?.supplierItemCode ?? '', shortCode: p?.shortCode ?? '', status: p?.status ?? 'on_sale',
});
function checkDetails(d: Details, lists: Lists): Problems {
  const problems: Problems = {};
  if (!d.name.trim()) problems.name = 'needName';
  if (!d.categoryId) problems.category = 'needCategory';
  if (!d.unitId) problems.unit = 'needUnit';
  else if (d.priceMethod === 'weight' && !lists.units.find((u) => u.id === d.unitId)?.gramsPerUnit) problems.unit = 'needWeightUnit';
  if (d.shortCode.trim() && !SHORT_CODE.test(d.shortCode.trim())) problems['short-code'] = 'badShortCode';
  return problems;
}
// As the backend takes them: an emptied field is sent as null, so it is emptied there too.
const sendDetails = (d: Details) => ({
  name: d.name.trim(), nameBn: d.nameBn.trim() || null, categoryId: d.categoryId, unitId: d.unitId, priceMethod: d.priceMethod,
  brand: d.brand.trim() || null, supplierItemCode: d.supplierItemCode.trim() || null, shortCode: d.shortCode.trim() || null, status: d.status,
});

function DetailFields({ d, set, problems, lists, disabled }: { d: Details; set: (d: Details) => void; problems: Problems; lists: Lists; disabled: boolean }) {
  const { t, name, rate } = useWords();
  const say = (key: string) => (problems[key] ? t(problems[key]) : null);
  const vat = lists.vatItems.find((v) => v.id === lists.categories.find((c) => c.id === d.categoryId)?.vatItemId);
  return (
    <div className="grid">
      <Field id="name" label={t('nameEn')} value={d.name} onChange={(v) => set({ ...d, name: v })} error={say('name')} disabled={disabled} width="long" />
      <Field id="name-bn" label={t('nameBn')} value={d.nameBn} onChange={(v) => set({ ...d, nameBn: v })} disabled={disabled} width="long" />
      <Pick id="category" label={t('category')} value={d.categoryId} onChange={(v) => set({ ...d, categoryId: v })} error={say('category')} disabled={disabled}
        options={lists.categories.map((c) => ({ value: c.id, label: name(c.name, c.nameBn) }))} />
      <div className="field">
        <span>{t('vat')}</span>
        <output data-testid="vat">{vat ? `${name(vat.name, vat.nameBn)}${vat.exempt ? '' : ` (${rate(vat.rate)})`}` : t('vatByRegime')}</output>
        <em>{t('vatFromCategory')}</em>
      </div>
      <Pick id="sold-by" label={t('soldBy')} value={d.priceMethod} onChange={(v) => set({ ...d, priceMethod: v as Details['priceMethod'] })} disabled={disabled}
        options={[{ value: 'piece', label: t('byPiece') }, { value: 'weight', label: t('byWeight') }]} />
      <Pick id="unit" label={t('unit')} value={d.unitId} onChange={(v) => set({ ...d, unitId: v })} error={say('unit')} disabled={disabled}
        options={lists.units.map((u) => ({ value: u.id, label: `${name(u.name, u.nameBn)} (${u.symbol})` }))} />
      <Field id="brand" label={t('brand')} value={d.brand} onChange={(v) => set({ ...d, brand: v })} disabled={disabled} />
      <Field id="supplier-code" label={t('supplierCode')} value={d.supplierItemCode} onChange={(v) => set({ ...d, supplierItemCode: v })} disabled={disabled} />
      <Field id="short-code" label={t('shortCode')} value={d.shortCode} onChange={(v) => set({ ...d, shortCode: v.toUpperCase() })} error={say('short-code')} disabled={disabled} width="short" />
      <Pick id="status" label={t('status')} value={d.status} onChange={(v) => set({ ...d, status: v as Status })} disabled={disabled}
        options={[{ value: 'on_sale', label: t('onSale') }, { value: 'off_sale', label: t('offSale') }]} />
    </div>
  );
}

// ---------- a new product ----------

interface Draft { name: string; price: string; cost: string; barcode: string }
const emptyDraft = (): Draft => ({ name: '', price: '', cost: '', barcode: '' });
// What is wrong with the amounts and the barcode of one variant being typed; keys carry `at`.
function checkDraft(v: Draft, at: string, problems: Problems, named: boolean) {
  if (named && !v.name.trim()) problems[`${at}-name`] = 'needVariantNames';
  if (parseMoney(v.price) === null) problems[`${at}-price`] = 'badAmount';
  if (v.cost.trim() && parseMoney(v.cost) === null) problems[`${at}-cost`] = 'badAmount';
  if (v.barcode.trim() && !BARCODE.test(v.barcode.trim())) problems[`${at}-barcode`] = 'badBarcode';
}

export function NewProduct({ lists }: { lists: Lists }) {
  const { t, lang } = useWords();
  const router = useRouter();
  const [d, setD] = useState(() => detailsOf(null, lists));
  const [drafts, setDrafts] = useState<Draft[]>([emptyDraft()]);
  const [first, setFirst] = useState(0); // which one a tap on the product adds at the till
  const [problems, setProblems] = useState<Problems>({});
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const change = (i: number, patch: Partial<Draft>) => setDrafts(drafts.map((v, n) => (n === i ? { ...v, ...patch } : v)));

  const create = async () => {
    const found = checkDetails(d, lists);
    drafts.forEach((v, i) => checkDraft(v, `variant-${i}`, found, drafts.length > 1));
    const names = drafts.map((v) => v.name.trim().toLowerCase());
    if (drafts.length > 1 && new Set(names).size !== names.length) found[`variant-${names.findIndex((n, i) => names.indexOf(n) !== i)}-name`] = 'needVariantNames';
    setProblems(found);
    setFailed(null);
    if (Object.keys(found).length) return;
    setBusy(true);
    try {
      const made = await api<Product>('POST', '/products', {
        ...sendDetails(d),
        variants: drafts.map((v, i) => ({ name: v.name.trim(), price: parseMoney(v.price)!, cost: v.cost.trim() ? parseMoney(v.cost) : null, isDefault: i === first, barcodes: v.barcode.trim() ? [{ code: v.barcode.trim() }] : [] })),
      });
      router.push(`/products/${made.id}`);
    } catch (e) {
      setFailed(explain(e, lang));
      setBusy(false);
    }
  };

  if (!lists.categories.length) return <Notice id="no-categories" bad>{t('noCategoriesYet')} <Link href="/categories">{t('categoriesAndUnits')}</Link></Notice>;
  return (
    <>
      <p><Link href="/products" data-testid="back">{t('back')}</Link></p>
      <section className="card">
        <h2>{t('newProduct')}</h2>
        <DetailFields d={d} set={setD} problems={problems} lists={lists} disabled={busy} />
      </section>
      <section className="card">
        <h2>{t('variants')}</h2>
        {drafts.map((v, i) => (
          <div className="grid variant" key={i} data-testid={`variant-${i}`}>
            {drafts.length > 1 ? <Field id={`variant-${i}-name`} label={t('variantName')} value={v.name} onChange={(x) => change(i, { name: x })} error={problems[`variant-${i}-name`] ? t(problems[`variant-${i}-name`]!) : null} /> : null}
            <Field id={`variant-${i}-price`} label={t('price')} value={v.price} onChange={(x) => change(i, { price: x })} error={problems[`variant-${i}-price`] ? t('badAmount') : null} numeric width="short" />
            <Field id={`variant-${i}-cost`} label={t('cost')} value={v.cost} onChange={(x) => change(i, { cost: x })} error={problems[`variant-${i}-cost`] ? t('badAmount') : null} numeric width="short" />
            <Field id={`variant-${i}-barcode`} label={t('barcodeOptional')} value={v.barcode} onChange={(x) => change(i, { barcode: x })} error={problems[`variant-${i}-barcode`] ? t('badBarcode') : null} numeric />
            {drafts.length > 1 ? (
              <div className="field actions">
                <label className="check"><input type="radio" name="default" data-testid={`variant-${i}-default`} checked={first === i} onChange={() => setFirst(i)} /> {t('isDefault')}</label>
                <Button id={`variant-${i}-remove`} kind="quiet" onClick={() => { setDrafts(drafts.filter((_, n) => n !== i)); setFirst(first === i ? 0 : first > i ? first - 1 : first); setProblems({}); }}>{t('remove')}</Button>
              </div>
            ) : null}
          </div>
        ))}
        <Button id="variant-more" kind="quiet" onClick={() => setDrafts([...drafts, emptyDraft()])}>{t('anotherVariant')}</Button>
      </section>
      {failed ? <Notice id="create-problem" bad>{failed}</Notice> : null}
      <div className="bar"><Button id="create" kind="main" disabled={busy} onClick={create}>{t('create')}</Button></div>
    </>
  );
}

// ---------- a product that exists ----------

export function EditProduct({ product, lists }: { product: Product; lists: Lists }) {
  const { t, lang, can } = useWords();
  const router = useRouter();
  const [p, setP] = useState(product);
  const [busy, setBusy] = useState(false);
  // What the last action said, and beside which part of the page it belongs.
  const [said, setSaid] = useState<{ at: string; bad: boolean; text: string; conflict?: boolean } | null>(null);
  const edit = can('PRODUCTS_EDIT');
  const unit = lists.units.find((u) => u.id === p.unitId);

  const reload = async () => { setSaid(null); setP(await api<Product>('GET', `/products/${p.id}`)); };
  // Every change goes this way: the backend answers with the whole product as it now is.
  const act = async (at: string, change: () => Promise<Product | { deleted: true }>) => {
    setBusy(true);
    setSaid(null);
    try {
      const answer = await change();
      setP('deleted' in answer ? await api<Product>('GET', `/products/${p.id}`) : answer);
      setSaid({ at, bad: false, text: t('saved') });
    } catch (e) {
      setSaid({ at, bad: true, text: explain(e, lang), conflict: e instanceof ApiError && e.key === 'VERSION_CONFLICT' });
    }
    setBusy(false);
  };
  const remove = async () => {
    setBusy(true);
    try { await api('DELETE', `/products/${p.id}`); router.push('/products'); router.refresh(); }
    catch (e) { setSaid({ at: 'product', bad: true, text: explain(e, lang) }); setBusy(false); }
  };
  const saidAt = (at: string) => (said?.at === at ? (
    <Notice id={`${at}-said`} bad={said.bad}>{said.text} {said.conflict ? <Button id={`${at}-reload`} kind="quiet" onClick={reload}>{t('reload')}</Button> : null}</Notice>
  ) : null);

  return (
    <>
      <p><Link href="/products" data-testid="back">{t('back')}</Link></p>
      {edit ? null : <Notice id="read-only" bad={false}>{t('notAllowedHere')}</Notice>}
      {p.sourceId ? <Notice id="from-list">{t('scFromList')}</Notice> : null}
      {/* The key makes the form start again from what was saved: the fields are the product's, not the page's. */}
      <DetailsCard key={`${p.id}:${p.version}`} p={p} lists={lists} edit={edit} busy={busy} said={saidAt('product')}
        onSave={(d) => act('product', () => api<Product>('PATCH', `/products/${p.id}`, { ...sendDetails(d), version: p.version }))} onRemove={remove} />
      <section className="card">
        <h2>{t('variants')}</h2>
        {p.variants.map((v) => (
          <VariantCard key={`${v.id}:${v.version}:${v.barcodes.length}`} v={v} unit={unit} only={p.variants.length === 1} edit={edit} busy={busy} said={saidAt(v.id)}
            onSave={(patch) => act(v.id, () => api<Product>('PATCH', `/variants/${v.id}`, { ...patch, version: v.version }))}
            onRemove={() => act('variants', () => api<Product>('DELETE', `/variants/${v.id}`))}
            onAddBarcode={(b) => act(v.id, () => api<Product>('POST', `/variants/${v.id}/barcodes`, b))}
            onRemoveBarcode={(id) => act(v.id, () => api<{ deleted: true }>('DELETE', `/barcodes/${id}`))} />
        ))}
        {saidAt('variants')}
        {edit ? <AddVariant key={p.variants.length} busy={busy} said={saidAt('add-variant')} onAdd={(v) => act('add-variant', () => api<Product>('POST', `/products/${p.id}/variants`, v))} /> : null}
      </section>
    </>
  );
}

function DetailsCard({ p, lists, edit, busy, said, onSave, onRemove }: { p: Product; lists: Lists; edit: boolean; busy: boolean; said: ReactNode; onSave: (d: Details) => void; onRemove: () => void }) {
  const { t, name } = useWords();
  const [d, setD] = useState(() => detailsOf(p, lists));
  const [problems, setProblems] = useState<Problems>({});
  const save = () => { const found = checkDetails(d, lists); setProblems(found); if (!Object.keys(found).length) onSave(d); };
  return (
    <section className="card">
      <h2 data-testid="product-title">{name(p.name, p.nameBn)}</h2>
      <DetailFields d={d} set={setD} problems={problems} lists={lists} disabled={!edit || busy} />
      {said}
      {edit ? (
        <div className="bar">
          <Button id="save-product" kind="main" disabled={busy} onClick={save}>{t('save')}</Button>
          <span className="grow" />
          <Remove id="delete-product" label={t('deleteProduct')} disabled={busy} onConfirm={onRemove} />
        </div>
      ) : null}
    </section>
  );
}

function VariantCard({ v, unit, only, edit, busy, said, onSave, onRemove, onAddBarcode, onRemoveBarcode }: {
  v: Variant; unit: Unit | undefined; only: boolean; edit: boolean; busy: boolean; said: ReactNode;
  onSave: (patch: object) => void; onRemove: () => void; onAddBarcode: (b: object) => void; onRemoveBarcode: (id: string) => void;
}) {
  const { t, money, quantity } = useWords();
  const [f, setF] = useState({ name: v.name, price: moneyText(v.price), cost: moneyText(v.cost), status: v.status });
  const [b, setB] = useState({ code: '', quantity: '1', packPrice: '' });
  const [problems, setProblems] = useState<Problems>({});
  const id = `variant-${v.id}`;
  const save = () => {
    const found: Problems = {};
    checkDraft({ ...f, barcode: '' }, id, found, !only);
    setProblems(found);
    if (!Object.keys(found).length) onSave({ name: f.name.trim(), price: parseMoney(f.price)!, cost: f.cost.trim() ? parseMoney(f.cost) : null, status: f.status });
  };
  const addBarcode = () => {
    const found: Problems = {};
    const q = parseQuantity(b.quantity);
    if (b.code.trim() && !BARCODE.test(b.code.trim())) found[`${id}-new-barcode`] = 'badBarcode';
    if (!q) found[`${id}-new-quantity`] = 'badQuantity';
    if (b.packPrice.trim() && parseMoney(b.packPrice) === null) found[`${id}-new-pack-price`] = 'badAmount';
    setProblems(found);
    if (!Object.keys(found).length) onAddBarcode({ ...(b.code.trim() ? { code: b.code.trim() } : {}), quantity: q!, ...(b.packPrice.trim() ? { packPrice: parseMoney(b.packPrice)! } : {}) });
  };
  const say = (key: string) => (problems[key] ? t(problems[key]) : null);
  return (
    <div className="variant" data-testid="variant" data-name={v.name}>
      <div className="grid">
        <Field id={`${id}-name`} label={t('variantName')} value={f.name} onChange={(x) => setF({ ...f, name: x })} error={say(`${id}-name`)} disabled={!edit || busy} />
        <Field id={`${id}-price`} label={t('price')} value={f.price} onChange={(x) => setF({ ...f, price: x })} error={say(`${id}-price`)} disabled={!edit || busy} numeric width="short" />
        <Field id={`${id}-cost`} label={t('cost')} value={f.cost} onChange={(x) => setF({ ...f, cost: x })} error={say(`${id}-cost`)} disabled={!edit || busy} numeric width="short" />
        <Pick id={`${id}-status`} label={t('status')} value={f.status} onChange={(x) => setF({ ...f, status: x as Status })} disabled={!edit || busy} options={[{ value: 'on_sale', label: t('onSale') }, { value: 'off_sale', label: t('offSale') }]} />
        <div className="field actions">
          {v.isDefault ? <span className="tag good" data-testid={`${id}-is-default`}>{t('isDefault')}</span> : edit ? <Button id={`${id}-make-default`} kind="quiet" disabled={busy} onClick={() => onSave({ isDefault: true })}>{t('makeDefault')}</Button> : null}
          {edit ? <Button id={`${id}-save`} disabled={busy} onClick={save}>{t('save')}</Button> : null}
          {edit ? <Remove id={`${id}-remove`} disabled={busy} onConfirm={onRemove} /> : null}
        </div>
      </div>
      <h3>{t('barcodes')}</h3>
      {v.barcodes.length === 0 ? <p className="muted" data-testid={`${id}-no-barcodes`}>{t('noBarcodes')}</p> : null}
      <ul className="barcodes">
        {v.barcodes.map((code) => (
          <li key={code.id} data-testid="barcode" data-code={code.code}>
            <code>{code.code}</code>
            {code.quantity !== 1000 || code.packPrice !== null ? <span className="muted" data-testid="pack">{t('packWorksOut', { quantity: quantity(code.quantity), unit: unit?.symbol ?? '', price: money(packCosts(code.quantity, v.price, code.packPrice)) })}</span> : null}
            {edit ? <Remove id={`barcode-${code.code}-remove`} disabled={busy} onConfirm={() => onRemoveBarcode(code.id)} /> : null}
          </li>
        ))}
      </ul>
      {edit ? (
        <div className="grid">
          <Field id={`${id}-new-barcode`} label={t('barcode')} value={b.code} onChange={(x) => setB({ ...b, code: x })} hint={t('barcodeHint')} error={say(`${id}-new-barcode`)} disabled={busy} numeric />
          <Field id={`${id}-new-quantity`} label={`${t('packOf')}${unit ? ` (${unit.symbol})` : ''}`} value={b.quantity} onChange={(x) => setB({ ...b, quantity: x })} error={say(`${id}-new-quantity`)} disabled={busy} numeric width="short" />
          <Field id={`${id}-new-pack-price`} label={t('packPrice')} value={b.packPrice} onChange={(x) => setB({ ...b, packPrice: x })} hint={t('packPriceHint')} error={say(`${id}-new-pack-price`)} disabled={busy} numeric width="short" />
          <div className="field actions"><Button id={`${id}-add-barcode`} disabled={busy} onClick={addBarcode}>{t('addBarcode')}</Button></div>
        </div>
      ) : null}
      {said}
    </div>
  );
}

function AddVariant({ busy, said, onAdd }: { busy: boolean; said: ReactNode; onAdd: (v: object) => void }) {
  const { t } = useWords();
  const [v, setV] = useState(emptyDraft());
  const [problems, setProblems] = useState<Problems>({});
  const add = () => {
    const found: Problems = {};
    checkDraft(v, 'add', found, true);
    setProblems(found);
    if (!Object.keys(found).length) onAdd({ name: v.name.trim(), price: parseMoney(v.price)!, cost: v.cost.trim() ? parseMoney(v.cost) : null, isDefault: false, barcodes: v.barcode.trim() ? [{ code: v.barcode.trim() }] : [] });
  };
  const say = (key: string) => (problems[key] ? t(problems[key]) : null);
  return (
    <div className="variant add">
      <h3>{t('addVariant')}</h3>
      <div className="grid">
        <Field id="add-name" label={t('variantName')} value={v.name} onChange={(x) => setV({ ...v, name: x })} error={say('add-name')} disabled={busy} />
        <Field id="add-price" label={t('price')} value={v.price} onChange={(x) => setV({ ...v, price: x })} error={say('add-price')} disabled={busy} numeric width="short" />
        <Field id="add-cost" label={t('cost')} value={v.cost} onChange={(x) => setV({ ...v, cost: x })} error={say('add-cost')} disabled={busy} numeric width="short" />
        <Field id="add-barcode" label={t('barcodeOptional')} value={v.barcode} onChange={(x) => setV({ ...v, barcode: x })} error={say('add-barcode')} disabled={busy} numeric />
        <div className="field actions"><Button id="add-variant" disabled={busy} onClick={add}>{t('addVariant')}</Button></div>
      </div>
      {said}
    </div>
  );
}

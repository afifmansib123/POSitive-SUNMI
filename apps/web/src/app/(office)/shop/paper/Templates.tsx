'use client';

import { creditNoteReceipt, layoutOf, saleReceipt, sampleCreditNote, sampleSale, sampleShift, shiftReceipt, TEMPLATE_QR_MAX, TEMPLATE_TEXT_MAX, type ReceiptOptions } from '@positive/documents';
import { useState } from 'react';
import { api, ApiError, explain } from '@/lib/api';
import { pictureSrc } from '@/lib/picture';
import type { Picture, ReceiptTemplate, Shop, TemplateDocument } from '@/lib/types';
import type { Word } from '@/lib/words';
import { Button, Field, Notice, Pick, Remove, useReady } from '@/ui/bits';
import { Paper } from '@/ui/Paper';
import { Tabs, Tick } from '@/ui/rows';
import { useWords } from '@/ui/Words';
import { SHOP_TABS } from '../tabs';

const DOCUMENTS: TemplateDocument[] = ['sale', 'credit_note', 'shift'];
type Form = { logo: boolean; header: string; footer: string; hidden: string[]; footPictureId: string; footQr: string };
const formOf = (t: ReceiptTemplate): Form => ({ logo: t.logo, header: t.header ?? '', footer: t.footer ?? '', hidden: t.hidden, footPictureId: t.footPictureId ?? '', footQr: t.footQr ?? '' });
// What is typed, as the backend takes it: an empty text takes the line off the paper.
const bodyOf = (f: Form) => ({ logo: f.logo, header: f.header.trim() || null, footer: f.footer.trim() || null, hidden: f.hidden, footPictureId: f.footPictureId || null, footQr: f.footQr.trim() || null });

// The template editor (WS-102, WS-103). One document on one paper at a time. Beside the form
// the paper is drawn as the form stands: by the same function that makes the real receipt on
// a terminal, from a made-up sale with this shop's own head. The page holds no rule of what
// may be left off a receipt: the list of lines that can be is the backend's (`fields`).
export function Templates(props: { templates: ReceiptTemplate[]; pictures: Picture[]; shop: Shop; options: Pick<ReceiptOptions, 'language' | 'numerals' | 'grouping'> }) {
  const { t, lang, can } = useWords();
  const edit = can('SETTINGS_EDIT');
  const [templates, setTemplates] = useState(props.templates);
  const [document, setDocument] = useState<TemplateDocument>('sale');
  const [paper, setPaper] = useState<58 | 80>(80);
  const stored = templates.find((x) => x.document === document && x.paper === paper)!;
  // The form belongs to what was loaded: another document, or a newer version of this one, starts it afresh.
  const key = `${document}:${paper}:${stored.version}`;
  const [forms, setForms] = useState<Record<string, Form>>({});
  const f = forms[key] ?? formOf(stored);
  const set = (patch: Partial<Form>) => setForms({ ...forms, [key]: { ...f, ...patch } });
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ bad: boolean; text: string; conflict?: boolean } | null>(null);
  const [problems, setProblems] = useState<Partial<Record<'header' | 'footer' | 'footQr', string>>>({});

  const fetchAgain = async () => { setTemplates(await api<ReceiptTemplate[]>('GET', '/receipt-templates')); setForms({}); };
  const run = async (change: () => Promise<ReceiptTemplate>, done: Word) => {
    setBusy(true); setSaid(null);
    try {
      const after = await change();
      // what the backend answered is what is shown from here on
      setTemplates((list) => list.map((x) => (x.document === after.document && x.paper === after.paper ? after : x)));
      setForms({});
      setSaid({ bad: false, text: t(done) });
    } catch (e) {
      setSaid({ bad: true, text: explain(e, lang), conflict: e instanceof ApiError && e.key === 'VERSION_CONFLICT' });
    }
    setBusy(false);
  };
  const save = () => {
    const found: typeof problems = {};
    if (f.header.trim().length > TEMPLATE_TEXT_MAX) found.header = t('atMostChars', { n: TEMPLATE_TEXT_MAX });
    if (f.footer.trim().length > TEMPLATE_TEXT_MAX) found.footer = t('atMostChars', { n: TEMPLATE_TEXT_MAX });
    if (f.footQr.trim().length > TEMPLATE_QR_MAX) found.footQr = t('atMostChars', { n: TEMPLATE_QR_MAX });
    setProblems(found);
    if (Object.keys(found).length) return;
    void run(() => api<ReceiptTemplate>('PUT', `/receipt-templates/${document}/${paper}`, { ...bodyOf(f), version: stored.version }), 'saved');
  };

  // The paper, as the form stands now.
  const head = { name: props.shop.name, nameBn: props.shop.nameBn, address: props.shop.address, phone: props.shop.phone, bin: props.shop.bin };
  const logoId = props.pictures.find((p) => p.use === 'logo')?.id;
  const options: ReceiptOptions = { paper, ...props.options, layout: layoutOf({ ...bodyOf(f) }, pictureSrc, logoId) };
  const receipt = document === 'sale' ? saleReceipt(sampleSale(head), options) : document === 'credit_note' ? creditNoteReceipt(sampleCreditNote(head), options) : shiftReceipt(sampleShift(head), options);
  const forReceipts = props.pictures.filter((p) => p.use === 'receipt');

  return (
    <>
      <Tabs tabs={SHOP_TABS} here="paper" />
      {edit ? null : <Notice id="read-only" bad={false}>{t('notAllowedHere')}</Notice>}
      <section className="card" data-testid="templates">
        <h2>{t('templatesTitle')}</h2>
        <p className="muted">{t('templatesIntro')}</p>
        <div className="grid">
          <Pick id="template-document" label={t('templateDocument')} value={document} onChange={(v) => { setDocument(v as TemplateDocument); setSaid(null); setProblems({}); }} options={DOCUMENTS.map((d) => ({ value: d, label: t(`document_${d}`) }))} disabled={busy} />
          <Pick id="template-paper" label={t('templatePaper')} value={String(paper)} onChange={(v) => { setPaper(Number(v) as 58 | 80); setSaid(null); setProblems({}); }} options={[{ value: '80', label: t('paper80') }, { value: '58', label: t('paper58') }]} disabled={busy} />
          <div className="field"><span>{t('templateWhose')}</span><output data-testid="template-whose">{t(stored.own ? 'templateOwn' : 'templateSystem')}</output></div>
        </div>
        <div className="template">
          <div className="template-form">
            <Tick id="template-logo" label={t('templateLogo')} checked={f.logo} onChange={(on) => set({ logo: on })} disabled={!edit || busy} />
            {f.logo && !logoId ? <em className="muted" data-testid="template-no-logo">{t('templateNoLogo')}</em> : null}
            <Area id="template-header" label={t('templateHeader')} hint={t('templateHeaderHint')} value={f.header} onChange={(v) => set({ header: v })} error={problems.header} disabled={!edit || busy} />
            <fieldset className="ticks" data-testid="template-fields">
              <legend>{t('templateFields')}</legend>
              {stored.fields.map((field) => (
                <Tick key={field} id={`template-field-${field}`} label={t(`field_${field}` as Word)} checked={!f.hidden.includes(field)} disabled={!edit || busy}
                  onChange={(on) => set({ hidden: on ? f.hidden.filter((h) => h !== field) : [...f.hidden, field] })} />
              ))}
            </fieldset>
            <Pick id="template-foot-picture" label={t('templateFootPicture')} value={f.footPictureId} onChange={(v) => set({ footPictureId: v })} disabled={!edit || busy}
              options={[{ value: '', label: t('none') }, ...forReceipts.map((p) => ({ value: p.id, label: p.name }))]} />
            <Field id="template-foot-qr" label={t('templateFootQr')} hint={t('templateFootQrHint')} value={f.footQr} onChange={(v) => set({ footQr: v })} error={problems.footQr} disabled={!edit || busy} />
            <Area id="template-footer" label={t('templateFooter')} hint={t('templateFooterHint')} value={f.footer} onChange={(v) => set({ footer: v })} error={problems.footer} disabled={!edit || busy} />
            {said ? <Notice id="template-said" bad={said.bad}>{said.text} {said.conflict ? <Button id="template-reload" kind="quiet" onClick={() => { setSaid(null); void fetchAgain(); }}>{t('reload')}</Button> : null}</Notice> : null}
            {edit ? (
              <div className="bar">
                <Button id="template-save" kind="main" disabled={busy} onClick={save}>{t('save')}</Button>
                {stored.own ? <Remove id="template-restore" label={t('templateRestore')} sure={t('templateRestoreSure')} disabled={busy} onConfirm={() => void run(() => api<ReceiptTemplate>('DELETE', `/receipt-templates/${document}/${paper}`), 'templateRestored')} /> : null}
              </div>
            ) : null}
          </div>
          <div className="template-paper">
            <p className="muted">{t('templatePreview')}</p>
            <Paper id="template-preview" receipt={receipt} fit={paper === 80 ? 330 : 240} />
          </div>
        </div>
      </section>
    </>
  );
}

// Text of several lines, with a label that stays. Like every control, not offered before the page is awake.
function Area({ id, label, hint, value, onChange, error, disabled }: { id: string; label: string; hint?: string; value: string; onChange: (v: string) => void; error?: string | null; disabled?: boolean }) {
  const ready = useReady();
  return (
    <label className="field">
      <span>{label}</span>
      <textarea id={id} data-testid={id} rows={2} value={value} disabled={disabled || !ready} data-waking={(!ready && !disabled) || undefined} onChange={(e) => onChange(e.target.value)} aria-invalid={error ? true : undefined} />
      {error ? <em className="bad" data-testid={`${id}-error`}>{error}</em> : hint ? <em>{hint}</em> : null}
    </label>
  );
}

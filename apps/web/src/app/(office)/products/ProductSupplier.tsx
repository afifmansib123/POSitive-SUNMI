'use client';

import { useState } from 'react';
import { api, explain } from '@/lib/api';
import { Button, Notice, Pick } from '@/ui/bits';
import { useWords } from '@/ui/Words';

// Whom the product is bought from (WS-015). Kept beside the product, not in it: saving it does
// not change the product or its version, and no terminal hears of it. The list of what to
// order groups by it (chapter 31).
export function ProductSupplier({ productId, current, suppliers }: { productId: string; current: string | null; suppliers: { id: string; name: string }[] }) {
  const { t, lang, can } = useWords();
  const edit = can('PRODUCTS_EDIT');
  const [supplierId, setSupplierId] = useState(current ?? '');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ bad: boolean; text: string } | null>(null);
  const save = async () => {
    setBusy(true);
    setSaid(null);
    try {
      await api('PUT', `/products/${productId}/supplier`, { supplierId: supplierId || null });
      setSaid({ bad: false, text: t('saved') });
    } catch (e) {
      setSaid({ bad: true, text: explain(e, lang) });
    }
    setBusy(false);
  };
  return (
    <section className="card" data-testid="product-supplier-card">
      <h2>{t('pSupplier')}</h2>
      <div className="grid">
        <Pick id="product-supplier" label={t('oBoughtFrom')} value={supplierId} onChange={setSupplierId} options={[{ value: '', label: t('oNoSupplier') }, ...suppliers.map((s) => ({ value: s.id, label: s.name }))]} disabled={!edit || busy} />
        {edit ? <div className="field actions"><Button id="product-supplier-save" disabled={busy} onClick={() => void save()}>{t('save')}</Button></div> : null}
      </div>
      {said ? <Notice id="product-supplier-said" bad={said.bad}>{said.text}</Notice> : null}
    </section>
  );
}

import { layoutOf, SYSTEM_TEMPLATE, systemStation, type Layout, type StationRules, type Template, type TemplateDocument } from '@positive/documents';
import { one } from './db';
import type { PaperPicture } from './sync';

// What this terminal knows about the shop's paper (chapter 29), read from its copy: the
// template of a document, the station's rules, the pictures it holds. Read at the moment of
// printing, synchronously, like a price: nothing here waits for the network, and a terminal
// that never fetched any of it prints as it always did (the system's template and rules).
const part = <T>(key: string, fallback: T): T => { const r = one<{ value: string }>('select value from paper where key = ?', [key]); return r ? (JSON.parse(r.value) as T) : fallback; };

// `version`: what a change made from this terminal must name (0: the shop has no copy of its own).
type Stored = Template & { document: TemplateDocument; paper: number; own: boolean; version: number };
export const template = (document: TemplateDocument, paper: 58 | 80): Stored =>
  part<Stored[]>('templates', []).find((t) => t.document === document && t.paper === paper) ?? { ...SYSTEM_TEMPLATE, document, paper, own: false, version: 0 };

export const pictures = () => part<PaperPicture[]>('pictures', []);

// The template as the receipt functions take it: each picture as the file this device holds.
// A picture the template names and the device does not hold is simply not printed.
export function layout(document: TemplateDocument, paper: 58 | 80, t: Template = template(document, paper)): Layout {
  const held = new Map(pictures().map((p) => [p.id, `file://${p.path}`]));
  return layoutOf(t, (id) => held.get(id), part<string | null>('logoId', null));
}

// Which documents print by themselves here, and in how many copies.
export const station = (): { id: string | null; name: string | null; rules: StationRules } => part('station', { id: null, name: null, rules: systemStation() });
export const rules = () => station().rules;

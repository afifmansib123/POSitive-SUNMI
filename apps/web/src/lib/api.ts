import { ERRORS, type ErrorKey } from '@positive/error-codes';
import type { Lang } from './session';
import { say } from './words';

// What a page in the browser uses to talk to the backend: always through this app's own
// /api/v1/..., which adds the session (app/api/v1/[...path]/route.ts).
export class ApiError extends Error {
  constructor(readonly key: string, message: string, readonly details?: unknown) { super(message); }
}

// `key`: the caller's own key for a creating request it may have to send again (the import).
export async function api<T>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown, key?: string): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  // Creating routes are safe to repeat by a key the caller makes up (chapter 2).
  if (method === 'POST') headers['Idempotency-Key'] = key ?? crypto.randomUUID();
  let answer: { ok: true; data: T } | { ok: false; error: string; message: string; details?: unknown } | null = null;
  try {
    const res = await fetch(`/api/v1${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    answer = await res.json();
  } catch { /* no answer at all, or not JSON: the same to the person */ }
  if (!answer) throw new ApiError('UNREACHABLE', 'The backend did not answer.');
  if (answer.ok) return answer.data;
  // The token ran out while the page was open: there is nothing to do here but sign in again.
  if (answer.error === 'UNAUTHENTICATED') window.location.assign('/sign-in?again=1');
  throw new ApiError(answer.error, answer.message, answer.details);
}

// What to tell the person, in their language. The words are the shared package's, by the
// error's key; what the backend adds (which field, which product has the barcode) follows.
export function explain(e: unknown, lang: Lang): string {
  const t = say(lang);
  if (!(e instanceof ApiError)) return t('somethingWrong');
  if (e.key === 'UNREACHABLE') return t('unreachable');
  const words = e.key in ERRORS ? ERRORS[e.key as ErrorKey][lang] : e.message;
  if (e.key === 'BARCODE_TAKEN' && e.details && typeof e.details === 'object' && 'product' in e.details) return `${words} ${t('takenBy', { product: String(e.details.product) })}`;
  // Which products the other shop does not have (chapter 39): the backend names them.
  if (e.key === 'TRANSFER_NOT_TIED' && Array.isArray(e.details)) return `${words} (${e.details.map((d: { message: string }) => d.message).join(', ')})`;
  if (e.key === 'VALIDATION' && Array.isArray(e.details) && e.details[0]?.message) return `${words} (${e.details.map((d: { path?: string; message: string }) => [d.path, d.message].filter(Boolean).join(': ')).join('; ')})`;
  return words;
}

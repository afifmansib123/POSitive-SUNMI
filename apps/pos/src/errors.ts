import { db, meta } from './db';
import { uuid } from './id';
import { APP_VERSION } from './version';

// REL-09: errors the app did not expect, kept until the backend has them.
//
// React Native hands every error nobody caught to one function. Ours writes it down first (to
// the local database, at once: a fatal error ends the app right after) and then lets the
// handler that was there do what it did. The next hello to the backend carries what is
// written here (sender.ts), and what the backend says it has is removed.
//
// At most five are kept, the newest: an app in a loop of errors must not fill the device, and
// the backend takes five a hello. What is kept is the error's message and where it was thrown;
// nothing a person typed is in either.
export interface Kept { id: string; at: string; fatal: boolean; message: string; stack?: string; appVersion: string }
const KEEP = 5;

export const waiting = (): Kept[] => { try { return JSON.parse(meta('errors') ?? '[]') as Kept[]; } catch { return []; } };
const write = (list: Kept[]) => db.executeSync('insert or replace into meta (key, value) values (?, ?)', ['errors', JSON.stringify(list.slice(-KEEP))]);

export function record(e: unknown, fatal: boolean) {
  const error = e instanceof Error ? e : new Error(String(e));
  write([...waiting(), { id: uuid(), at: new Date().toISOString(), fatal, message: (error.message || error.name || 'error').slice(0, 2000), stack: error.stack?.slice(0, 4000), appVersion: APP_VERSION }]);
  console.log(`POSITIVE_ERROR_KEPT ${JSON.stringify({ fatal, message: error.message })}`);
}
export const sent = (ids: string[]) => { if (ids.length) write(waiting().filter((k) => !ids.includes(k.id))); };

type Handler = (error: unknown, isFatal?: boolean) => void;
declare const ErrorUtils: { getGlobalHandler: () => Handler; setGlobalHandler: (h: Handler) => void };
let watching = false;
export function watch() {
  if (watching) return;
  watching = true;
  const before = ErrorUtils.getGlobalHandler();
  ErrorUtils.setGlobalHandler((error, isFatal) => {
    try { record(error, !!isFatal); } catch { /* writing it down must not be a second error */ }
    before(error, isFatal);
  });
}

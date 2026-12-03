import { api, ApiError } from './api';
import { db, one, rows } from './db';
import { answerText } from './terminal';

// Carries what the terminal made to the backend: oldest first, one at a time (OFF-06).
//
// Each document is sent by PUT under its own id, so sending one twice is harmless: the backend
// answers the second time with what it stored the first time (chapter 5, step 5.8). That is the
// whole reason this file can be simple. It never has to know whether an earlier try arrived.
export interface UploadReport { sent: number; refused: number; left: number; stoppedBy: string | null }

// Answers that mean "not now", not "never": the queue stops and tries again from the same place.
//   SHIFT_NOT_FOUND, SALE_NOT_FOUND   the document it depends on has not arrived. With one queue
//                                     in order this should not happen.
//   SHIFT_ALREADY_OPEN                the backend still has an older shift open on this terminal.
//                                     Everything after a shift depends on it, so it must not be
//                                     set aside: someone closes the old shift and the queue moves.
// A document that gets no answer in this time is tried again later. Long, because nobody is
// waiting for it; not for ever, because a hung request must not hold the whole queue.
const SEND_TIMEOUT_MS = 20_000;
//   TERMINAL_SIGNED_OUT, UNAUTHENTICATED   it is the terminal that was refused, not the
//                                     document (chapter 41): signed out from the back office,
//                                     or a token that ran out. Everything waits until a manager
//                                     has set the terminal up again; nothing is set aside.
const WAIT = ['SHIFT_NOT_FOUND', 'SALE_NOT_FOUND', 'SHIFT_ALREADY_OPEN', 'TERMINAL_SIGNED_OUT', 'UNAUTHENTICATED'];

export async function upload(max = 5000): Promise<UploadReport> {
  const report: UploadReport = { sent: 0, refused: 0, left: 0, stoppedBy: null };
  // A shift that was set aside by an earlier version of this file, before SHIFT_ALREADY_OPEN meant "wait".
  db.executeSync("update documents set state = 'pending', answer = null where state = 'refused' and kind = 'shift' and answer like '%SHIFT_ALREADY_OPEN%'");
  const pending = rows<{ seq: number; path: string; body: string }>("select seq, path, body from documents where state = 'pending' order by seq limit ?", [max]);
  for (const doc of pending) {
    try {
      const answer = await api<{ flags?: { code: string }[]; storeCredit?: { used?: number; issued?: number; balanceAfter: number } | null }>(doc.path, { method: 'PUT', body: JSON.parse(doc.body), timeoutMs: SEND_TIMEOUT_MS });
      // Stored. If the backend flagged it, the flags are kept with it; the document is as it was.
      db.executeSync("update documents set state = 'sent', sent_at = ?, answer = ? where seq = ?", [new Date().toISOString(), answerText(answer), doc.seq]);
      report.sent++;
    } catch (e) {
      if (e instanceof ApiError && !WAIT.includes(e.error)) {
        // The backend understood and said no. Sending it again would get the same no, so it is
        // set aside - kept, with the reason, for a person to look at - and the queue moves on.
        db.executeSync("update documents set state = 'refused', sent_at = ?, answer = ? where seq = ?", [new Date().toISOString(), JSON.stringify({ error: e.error, message: e.message }), doc.seq]);
        report.refused++;
        continue;
      }
      // No connection, a timeout, or "wait for the earlier one": stop here. Nothing is lost;
      // the next run starts at this same document.
      report.stoppedBy = e instanceof ApiError ? e.error : 'no connection';
      break;
    }
  }
  report.left = one<{ n: number }>("select count(*) as n from documents where state = 'pending'")!.n;
  return report;
}

export const outbox = () => Object.fromEntries(rows<{ state: string; n: number }>('select state, count(*) as n from documents group by state').map((r) => [r.state, r.n]));

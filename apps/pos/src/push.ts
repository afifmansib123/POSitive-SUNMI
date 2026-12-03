import { listen, type Listener } from '@positive/push';
import { api, terminalSerial } from './api';
import { uuid } from './id';
import * as sender from './sender';

// The terminal's ear at the broker (PL-002, chapter 41). The backend says "something changed
// in this shop"; this file hears it and tells the sender, which decides what to fetch and
// when. Nothing is ever taken from a message but its `action`: what changed is fetched from
// the backend, as it always was. So a broker that is away, slow or wrong costs nothing but
// time: the sender's clock still looks every few minutes.
let listener: Listener | null = null;
// Counted, because Android's log joins lines that are the same ("identical 2 lines"): five
// changes heard were three lines, and a check that counted them said two were lost.
let heard = 0;
const say = (value: unknown) => console.log(`POSITIVE_PUSH ${JSON.stringify(value)}`);

export function start() {
  listener?.close();
  listener = listen({
    // Asked of the backend before every connection: the broker's address for a device, this
    // shop's topic, and the shop's name and password where the broker has accounts.
    access: () => api('/push/access', { timeoutMs: 8000 }),
    // Two connections under one name end each other: the serial says whose it is, the rest makes it one.
    clientId: `pos-${terminalSerial()}-${uuid().slice(0, 8)}`,
    onMessage: (_topic, text) => {
      let action = '';
      try { action = String((JSON.parse(text) as { action?: unknown }).action ?? ''); } catch { /* not ours */ }
      say({ heard: action, n: ++heard });
      sender.wake(action);
    },
    onState: (listening, why) => {
      say(listening ? { listening: true } : { listening: false, why });
      sender.live(listening);
    },
  });
}
export const stop = () => { listener?.close(); listener = null; sender.live(false); };

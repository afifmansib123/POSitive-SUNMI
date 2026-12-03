// A terminal's ear at the broker (PL-002, chapter 41).
//
// The backend publishes "something changed in shop X" to an MQTT broker. A terminal wants to
// hear that for its own shop, and nothing more: it never publishes, and a message only tells it
// to go and fetch. So this is the listening tenth of an MQTT client, written out: six kinds of
// packet of MQTT 3.1.1, carried inside a WebSocket, which is the one kind of socket a React
// Native app and Node both have without a library.
//
// No runtime dependencies and nothing of Node: it runs inside the Android app. The tests run
// the same code on the Mac against the real broker.

export interface Access { url: string; topic: string; username?: string | null; password?: string | null }
export interface Options {
  // Asked before every connection: where the broker is and what to sign in with. It may fail
  // (no connection, not signed in); then the next try asks again.
  access: () => Promise<Access>;
  clientId: string;
  onMessage: (topic: string, text: string) => void;
  // true: connected and subscribed, messages will arrive. false: not any more, and why.
  onState: (listening: boolean, why?: string) => void;
  keepAliveSec?: number; // the broker ends a connection it has not heard from for 1.5 times this
  retryMs?: number; // the first wait before trying again; doubled each time
  retryMaxMs?: number; // up to this
}
export interface Listener { close: () => void }

// ---------- bytes ----------
export function utf8(text: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    let c = text.charCodeAt(i);
    // two halves of one character beyond U+FFFF
    if (c >= 0xd800 && c < 0xdc00 && i + 1 < text.length) c = 0x10000 + ((c - 0xd800) << 10) + (text.charCodeAt(++i) - 0xdc00);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return out;
}
export function fromUtf8(b: Uint8Array, from = 0, to = b.length): string {
  let out = '';
  for (let i = from; i < to;) {
    const a = b[i++]!;
    let c: number;
    if (a < 0x80) c = a;
    else if (a < 0xe0) c = ((a & 31) << 6) | (b[i++]! & 63);
    else if (a < 0xf0) c = ((a & 15) << 12) | ((b[i++]! & 63) << 6) | (b[i++]! & 63);
    else c = ((a & 7) << 18) | ((b[i++]! & 63) << 12) | ((b[i++]! & 63) << 6) | (b[i++]! & 63);
    out += c < 0x10000 ? String.fromCharCode(c) : String.fromCharCode(0xd800 + ((c - 0x10000) >> 10), 0xdc00 + ((c - 0x10000) & 1023));
  }
  return out;
}
// A text in a packet: its length in two bytes, then the text.
const text = (s: string) => { const b = utf8(s); return [b.length >> 8, b.length & 255, ...b]; };
// A packet: its kind, the length of the rest (seven bits a byte, the eighth says "more"), the rest.
export function packet(kind: number, rest: number[]): Uint8Array<ArrayBuffer> {
  const length: number[] = [];
  let n = rest.length;
  do { const seven = n % 128; n = Math.floor(n / 128); length.push(n > 0 ? seven | 128 : seven); } while (n > 0);
  return new Uint8Array([kind, ...length, ...rest]);
}
export const CONNECT = (clientId: string, keepAliveSec: number, username?: string | null, password?: string | null) =>
  // "MQTT", level 4 (3.1.1); flags: a clean session, and whether a name and a password follow
  packet(0x10, [...text('MQTT'), 4, 2 | (username ? 0x80 : 0) | (username && password ? 0x40 : 0), keepAliveSec >> 8, keepAliveSec & 255,
    ...text(clientId), ...(username ? text(username) : []), ...(username && password ? text(password) : [])]);
// Quality 1: the broker sends a message again until we say we have it.
export const SUBSCRIBE = (id: number, topic: string) => packet(0x82, [id >> 8, id & 255, ...text(topic), 1]);
export const PUBACK = (id: number) => packet(0x40, [id >> 8, id & 255]);
export const PINGREQ = () => packet(0xc0, []);

export interface Packet { kind: number; flags: number; body: Uint8Array }
// Take whole packets off the front of what has arrived. A WebSocket frame may hold several
// packets, or part of one: what is not yet whole is given back to wait for the rest.
export function take(buffer: Uint8Array): { packets: Packet[]; rest: Uint8Array } {
  const packets: Packet[] = [];
  let at = 0;
  for (;;) {
    if (buffer.length - at < 2) break;
    let length = 0, used = 0, more = true;
    while (more && at + 1 + used < buffer.length && used < 4) {
      const byte = buffer[at + 1 + used]!;
      length += (byte & 127) * 128 ** used++;
      more = (byte & 128) !== 0;
    }
    if (more && used === 4) throw new Error('not MQTT');
    if (more || buffer.length - at < 1 + used + length) break;
    const start = at + 1 + used;
    packets.push({ kind: buffer[at]! >> 4, flags: buffer[at]! & 15, body: buffer.subarray(start, start + length) });
    at = start + length;
  }
  return { packets, rest: buffer.subarray(at) };
}
// A message for us: its topic, its text, and (quality 1) the number to answer with.
export function publish(p: Packet): { topic: string; text: string; id: number | null } {
  const n = (p.body[0]! << 8) | p.body[1]!;
  const acked = ((p.flags >> 1) & 3) > 0;
  const id = acked ? (p.body[2 + n]! << 8) | p.body[3 + n]! : null;
  return { topic: fromUtf8(p.body, 2, 2 + n), text: fromUtf8(p.body, 2 + n + (acked ? 2 : 0)), id };
}

const MAX_WAITING = 1_000_000; // bytes of an unfinished packet we are willing to hold

// ---------- the listener ----------
// Connects, subscribes to the one topic, and stays: when the connection ends, for any reason,
// it says so and tries again, waiting longer each time. It never gives up and never throws:
// a terminal without it still has its clock (sender.ts).
export function listen(o: Options): Listener {
  const keepAlive = o.keepAliveSec ?? 60;
  const retry = o.retryMs ?? 2000, retryMax = o.retryMaxMs ?? 60_000;
  let socket: WebSocket | null = null;
  let closed = false, listening = false, tries = 0;
  let again: ReturnType<typeof setTimeout> | null = null;
  let ping: ReturnType<typeof setInterval> | null = null;
  let heard = 0;

  const lost = (why: string) => {
    if (ping) clearInterval(ping);
    ping = null;
    const was = socket;
    socket = null; // before close(): its `onclose` must find that this socket is no longer ours
    try { was?.close(); } catch { /* it was not open */ }
    if (listening || tries === 0) o.onState(false, why);
    listening = false;
    if (closed) return;
    again = setTimeout(open, Math.min(retryMax, retry * 2 ** tries++));
  };

  const open = async () => {
    again = null;
    let access: Access;
    try { access = await o.access(); } catch { return lost('no access'); }
    if (closed) return;
    let ws: WebSocket;
    try { ws = new WebSocket(access.url, ['mqtt']); } catch { return lost('bad address'); }
    socket = ws;
    ws.binaryType = 'arraybuffer';
    let waiting: Uint8Array = new Uint8Array(0);
    const send = (bytes: Uint8Array<ArrayBuffer>) => { try { ws.send(bytes); } catch { /* closing: onclose follows */ } };
    ws.onopen = () => { heard = Date.now(); send(CONNECT(o.clientId, keepAlive, access.username, access.password)); };
    ws.onerror = () => {}; // `onclose` follows, and is where we act
    ws.onclose = () => { if (socket === ws) lost('closed'); };
    ws.onmessage = (e: MessageEvent) => {
      if (socket !== ws || !(e.data instanceof ArrayBuffer)) return;
      heard = Date.now();
      const joined = new Uint8Array(waiting.length + e.data.byteLength);
      joined.set(waiting);
      joined.set(new Uint8Array(e.data), waiting.length);
      let packets: Packet[];
      try { ({ packets, rest: waiting } = take(joined)); } catch { return lost('not MQTT'); }
      if (waiting.length > MAX_WAITING) return lost('too large');
      for (const p of packets) {
        if (socket !== ws) return;
        if (p.kind === 2) { // CONNACK: the second byte says whether we are in
          if (p.body[1] !== 0) return lost('refused');
          send(SUBSCRIBE(1, access.topic));
        } else if (p.kind === 9) { // SUBACK: 128 means "you may not hear that"
          if (p.body[2] === 128) return lost('not allowed');
          listening = true;
          tries = 0;
          // Half the time the broker allows: one lost ping does not cost the connection.
          ping = setInterval(() => { if (Date.now() - heard > keepAlive * 1000) lost('silent'); else send(PINGREQ()); }, keepAlive * 500);
          o.onState(true);
        } else if (p.kind === 3) {
          const m = publish(p);
          if (m.id !== null) send(PUBACK(m.id));
          try { o.onMessage(m.topic, m.text); } catch { /* the listener's own trouble */ }
        }
        // 13, PINGRESP: being heard is all it is for
      }
    };
  };

  open();
  return {
    close: () => {
      closed = true;
      if (again) clearTimeout(again);
      if (socket) lost('closed by us'); else if (ping) clearInterval(ping);
    },
  };
}

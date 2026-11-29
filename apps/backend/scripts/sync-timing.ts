// Pulls the whole catalogue of shop DH01 the way a terminal does on first start, and times it.
//   pnpm sync:timing          (the backend must be running)
import { env } from '../src/config/env.js';

const api = `http://localhost:${env.PORT}/v1`;
const json = { 'content-type': 'application/json' };
const signIn = await (await fetch(`${api}/auth/sign-in`, { method: 'POST', headers: json, body: JSON.stringify({ login: 'owner@positive.test', password: 'owner-password' }) })).json();
const headers = { authorization: `Bearer ${signIn.data.token}`, 'x-shop-id': signIn.data.shops.find((s: any) => s.code === 'DH01').id, 'x-device-type': 'counter', 'x-terminal-serial': 'TEST-D3PRO-0001' };

const totals: Record<string, number> = { units: 0, categories: 0, products: 0, variants: 0, barcodes: 0 };
let cursor = '', calls = 0, bytes = 0;
const started = Date.now();
for (;;) {
  const res = await fetch(`${api}/catalogue/changes?limit=2000${cursor ? `&cursor=${cursor}` : ''}`, { headers });
  const text = await res.text();
  const { data } = JSON.parse(text);
  bytes += text.length; calls++;
  for (const k of Object.keys(totals)) totals[k]! += data[k].length;
  cursor = data.cursor;
  if (data.done) { console.log(`Catalogue at rev ${data.rev}:`, totals); break; }
}
console.log(`${calls} calls, ${(bytes / 1024 / 1024).toFixed(1)} MB, ${((Date.now() - started) / 1000).toFixed(1)} s`);

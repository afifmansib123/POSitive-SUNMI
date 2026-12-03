// Is the picture store this backend is configured with really there? (chapter 29)
//   pnpm pictures:check
// Writes one small file under positive/_check/, reads it back, removes it, and reads again.
// With PICTURE_STORE=s3 that is the bucket of .env: the one check of S3PictureStore against
// the real thing, since every test runs on a folder. It prints no name and no key.
import { randomUUID } from 'node:crypto';
import { env } from '../src/config/env.js';
import { pictureStore } from '../src/v1/organization/paper/picture-store.js';

const store = pictureStore();
const key = `positive/_check/${randomUUID()}.png`;
const bytes = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108000000003a7e9b550000000a49444154789c6360000000020001e221bc330000000049454e44ae426082', 'hex');
const t = Date.now();
const say = (what: string, value: unknown) => console.log(`${what.padEnd(34)} ${value}  (${Date.now() - t} ms)`);

console.log(`store: ${env.PICTURE_STORE}`);
await store.put(key, bytes, 'image/png');
say('written under positive/_check/', `${bytes.length} bytes`);
say('read back, the same bytes', (await store.get(key))?.equals(bytes) ?? false);
await store.remove(key);
say('removed', 'yes');
say('read again', (await store.get(key)) === null ? 'nothing there' : 'STILL THERE');
await store.remove(key);
say('removed a second time', 'no error');

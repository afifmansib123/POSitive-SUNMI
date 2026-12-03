import { readFileSync } from 'node:fs';

// REL-03: the backend carries a version, the one in its package.json. A release is a tag, and
// the tag's version is written there before it is made.
export const BACKEND_VERSION: string = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version;

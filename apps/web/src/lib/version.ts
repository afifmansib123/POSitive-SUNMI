import pkg from '../../package.json' with { type: 'json' };

// REL-03: the back office carries a version, the one in its package.json. Read on the server
// only (a server page passes it on); this file has no 'use client'.
export const WEB_VERSION: string = pkg.version;

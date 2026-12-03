// Versions of the three apps (REL-03): "1.4.2", three whole numbers. Shared because the
// terminal decides with it whether it is too old to sell (REL-04) and the backend says with it
// which terminals are behind.
export const VERSION_PATTERN = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

const parts = (v: string) => (VERSION_PATTERN.test(v) ? v.split('.').map(Number) : null);

// Below zero: a is older. Zero: the same. Above: a is newer. A text that is not a version is
// older than every version: a terminal that cannot say what it runs is treated as behind.
export function compareVersions(a: string, b: string): number {
  const x = parts(a), y = parts(b);
  if (!x || !y) return x ? 1 : y ? -1 : 0;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return 0;
}
export const isOlder = (version: string | null | undefined, than: string) => compareVersions(version ?? '', than) < 0;

// What Android calls versionCode: one whole number that grows with the version.
export function versionCode(v: string): number {
  const p = parts(v);
  if (!p) throw new Error(`not a version: ${v}`);
  return p[0]! * 1_000_000 + p[1]! * 1000 + p[2]!;
}

import { describe, expect, it } from 'vitest';
import { compareVersions, isOlder, versionCode } from '../src/version.js';

describe('versions', () => {
  it('compares number by number, not as text', () => {
    expect(compareVersions('1.2.3', '1.2.3')).toBe(0);
    expect(compareVersions('1.9.0', '1.10.0')).toBeLessThan(0);
    expect(compareVersions('2.0.0', '1.99.99')).toBeGreaterThan(0);
    expect(compareVersions('1.2.4', '1.2.3')).toBeGreaterThan(0);
  });
  it('a terminal that cannot say its version is behind every version', () => {
    expect(isOlder(null, '0.0.1')).toBe(true);
    expect(isOlder('dev', '0.0.1')).toBe(true);
    expect(isOlder('1.0', '0.0.1')).toBe(true);
    expect(isOlder('0.1.0', '0.1.0')).toBe(false);
    expect(isOlder('0.1.0', '0.1.1')).toBe(true);
    expect(isOlder('0.2.0', '0.1.1')).toBe(false);
  });
  it('nothing is older than "no minimum"', () => {
    expect(isOlder('0.0.1', '0.0.0')).toBe(false);
  });
  it('the number Android wants grows with the version', () => {
    expect(versionCode('0.1.0')).toBe(1000);
    expect(versionCode('0.1.1')).toBe(1001);
    expect(versionCode('1.0.0')).toBe(1_000_000);
    expect(() => versionCode('one')).toThrow();
  });
});

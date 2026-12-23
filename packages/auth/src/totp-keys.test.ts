import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { totpKeys } from './totp-keys';

// The versioned keys that encrypt two-factor secrets, from the environment (ADR-0017 §7).

/** Invented keys, as long as the shortest that is taken. */
const one = 'first-key'.padEnd(43, '-');
const two = 'second:key'.padEnd(43, '-');

describe('totpKeys (ADR-0017 §7)', () => {
  it('reads every version and the current one', () => {
    const keys = totpKeys(` 1:${one} , 2:${two} `, '2');
    expect(keys.current).toBe(2);
    expect([...keys.keys]).toEqual([
      [1, one],
      [2, two],
    ]);
  });

  it('refuses a list it can’t read, without repeating any key in the error', () => {
    for (const list of ['', one, `:${one}`, `one:${one}`, '1:', `1:${one},`]) {
      expect(() => totpKeys(list, '1')).toThrow(
        'Write TOTP_ENCRYPTION_KEYS as version:key, separated by commas',
      );
    }
    expect(() => totpKeys(`1:${one},1:${two}`, '1')).toThrow('version 1 twice');
    try {
      totpKeys(`1:${one},1:${two}`, '1');
    } catch (error) {
      expect(String(error)).not.toMatch(/first-key|second:key/);
    }
  });

  it('needs the current version to be one of the list', () => {
    for (const current of ['', '3', 'two', '-1']) {
      expect(() => totpKeys(`1:${one},2:${two}`, current)).toThrow(
        'Set TOTP_ENCRYPTION_KEY_CURRENT to a version in TOTP_ENCRYPTION_KEYS',
      );
    }
  });

  it('refuses a key shorter than 32 random bytes in base64, without repeating it (SEC-1)', () => {
    // The example of .env.example, and a key one character too short, though not the current one.
    for (const list of ['1:<key>', `1:${one},2:${two.slice(1)}`]) {
      expect(() => totpKeys(list, '1')).toThrow(
        /^Give each key in TOTP_ENCRYPTION_KEYS at least 43 characters\. Generate one with: openssl rand -base64 32 \(\.env\.example\)\.$/,
      );
    }
    const generated = randomBytes(32).toString('base64');
    expect(totpKeys(`1:${generated}`, '1').keys.get(1)).toBe(generated);
  });
});

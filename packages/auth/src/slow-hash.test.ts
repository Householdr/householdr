import { scrypt } from 'node:crypto';
import { credentials, recoveryCodes } from '@householdr/db';
import { idleQueue } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { recoverWithCode } from './code-recovery';
import { codeHash } from './recovery-codes';
import { signInWithPassword } from './sign-in';
import { hashPassword, verifyPassword } from './slow-hash';
import { createTestAccount, giveTestRecoveryCodes, testSignInContext } from './testing';

// The app's own settings, not the tests' (`vitest.setup.ts`).
vi.unmock('./hash-settings');
vi.mock('node:crypto', async (original) => {
  const crypto = await original<typeof import('node:crypto')>();
  return { ...crypto, scrypt: vi.fn(crypto.scrypt) };
});

const password = 'correct horse battery staple';

describe('the hash of a password (ADR-0010 §2)', () => {
  it('has a salt of its own, and is of that password only', async () => {
    const [hash, again] = await Promise.all([hashPassword(password), hashPassword(password)]);
    expect(hash).not.toBe(again);
    expect(await verifyPassword({ hash, password })).toBe(true);
    expect(await verifyPassword({ hash: again, password })).toBe(true);
    expect(await verifyPassword({ hash, password: `${password}.` })).toBe(false);
  });

  it('is the same however a device writes the same characters', async () => {
    const hash = await hashPassword('caf\u00e9 au lait, twice');
    expect(await verifyPassword({ hash, password: 'cafe\u0301 au lait, twice' })).toBe(true);
  });

  it('is of no password when it isn’t one', async () => {
    for (const hash of ['', 'salt', 'salt:', `salt:${'a'.repeat(128)}`]) {
      expect(await verifyPassword({ hash, password })).toBe(false);
    }
  });
});

describe('hashing (ADR-0010 §2, ADR-0030 §1)', () => {
  let test: Awaited<ReturnType<typeof testSignInContext>>;
  beforeAll(async () => {
    test = await testSignInContext();
  });
  afterAll(() => test.close());
  beforeEach(() => {
    vi.mocked(scrypt).mockClear();
  });

  const client = { address: '192.0.2.1', userAgent: null };
  const incorrect = { ok: false, error: 'incorrect' };
  /** The settings of each hash made since the test began. */
  const made = () => vi.mocked(scrypt).mock.calls.map((call) => call[3]);
  const once = [expect.objectContaining({ N: 32768, r: 8, p: 3 })];

  it('takes one hash to sign in, with or without an account at the address', async () => {
    const email = 'robin@example.org';
    await createTestAccount(test.context.auth, { email, password });
    // As after signing up with a passkey.
    const passkeysOnly = 'sam@example.org';
    const id = await createTestAccount(test.context.auth, { email: passkeysOnly, password });
    await test.context.db.delete(credentials).where(eq(credentials.userId, id));
    const context = { ...test.context, queue: idleQueue };
    for (const [address, typed, ok] of [
      [email, password, true],
      [email, 'not the right password', false],
      [passkeysOnly, password, false],
      ['nobody@example.org', password, false],
    ] as const) {
      vi.mocked(scrypt).mockClear();
      const result = await signInWithPassword(context, { email: address, password: typed }, client);
      expect(result.ok, address).toBe(ok);
      expect(made(), address).toEqual(once);
    }
  });

  it('takes one hash to check a recovery code, with or without an account at the address', async () => {
    const email = 'alex@example.org';
    const id = await createTestAccount(test.context.auth, { email, password });
    const [code = ''] = await giveTestRecoveryCodes(test.context, id);
    const wrong = 'K3X9-APM7-QRT2-WZ4H';
    for (const [address, typed] of [
      [email, wrong],
      ['no-one@example.org', code],
    ] as const) {
      vi.mocked(scrypt).mockClear();
      expect(await recoverWithCode(test.context, { email: address, code: typed }, client)).toEqual(
        incorrect,
      );
      expect(made(), address).toEqual(once);
    }
    vi.mocked(scrypt).mockClear();
    expect(await recoverWithCode(test.context, { email, code }, client)).toMatchObject({
      ok: true,
    });
    expect(made()).toEqual(once);
  });

  it('gives the same recovery code another hash for another account', async () => {
    const [one, other] = [crypto.randomUUID(), crypto.randomUUID()];
    const code = 'K3X9-APM7-QRT2-WZ4H';
    expect(await codeHash(one, code)).toBe(await codeHash(one, code));
    expect(await codeHash(one, code)).not.toBe(await codeHash(other, code));
    const id = await createTestAccount(test.context.auth, { email: 'kim@example.org', password });
    const [first = ''] = await giveTestRecoveryCodes(test.context, id);
    const rows = await test.context.db
      .select({ hash: recoveryCodes.hash })
      .from(recoveryCodes)
      .where(eq(recoveryCodes.accountId, id));
    expect(rows).toContainEqual({ hash: await codeHash(id, first) });
  });
});

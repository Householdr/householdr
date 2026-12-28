import { accountEmails, rateLimits, recoveryCodes, type JobQueue } from '@householdr/db';
import { recordingLogger } from '@householdr/application/testing';
import { and, eq } from 'drizzle-orm';
import * as v from 'valibot';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Cookie } from './cookies';
import { codeHash, recoveryCode, recoveryCodesLeft, useRecoveryCode } from './recovery-codes';
import { currentSession } from './sessions';
import { signInWithPassword } from './sign-in';
import {
  createTestAccount,
  giveTestRecoveryCodes,
  lastTestRecoveryCode,
  startTestQueue,
  testPasswordFactor,
  testSignInContext,
  turnOnTestTwoFactor,
} from './testing';
import { replaceRecoveryCodes, turnOffTwoFactor, type TwoFactorContext } from './two-factor';
import { signInWithCode } from './two-factor-sign-in';

// An account's recovery codes (ADR-0030 §1), on a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let queue: JobQueue;
let context: TwoFactorContext;

beforeAll(async () => {
  test = await testSignInContext();
  queue = await startTestQueue(test.context.db);
  context = { ...test.context, queue, logger: recordingLogger() };
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await test.close();
});

const password = 'correct horse battery staple';
const client = { address: '192.0.2.1', userAgent: null };
let next = 0;

const headersWith = (...cookies: Cookie[]) =>
  new Headers({
    cookie: cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`).join('; '),
  });

/** A new account with ten codes: its id and address, and the codes. */
const withCodes = async () => {
  const email = `person-${String(++next)}@example.org`;
  const id = await createTestAccount(test.context.auth, { email, password });
  return { id, email, codes: await giveTestRecoveryCodes(context, id) };
};

const stored = (accountId: string) =>
  test.context.db.select().from(recoveryCodes).where(eq(recoveryCodes.accountId, accountId));

describe('recovery codes (ADR-0030 §1)', () => {
  it('are ten, each its own, and kept only as hashes that say whose they are', async () => {
    const { id, codes } = await withCodes();
    expect(new Set(codes).size).toBe(10);
    for (const code of codes) expect(code).toMatch(/^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);
    const rows = await stored(id);
    const hashes = await Promise.all(codes.map((code) => codeHash(id, code)));
    expect(rows.map(({ hash }) => hash).sort()).toEqual(hashes.sort());
    for (const code of codes) expect(JSON.stringify(rows)).not.toContain(code);
  });

  it('work once each, for their own account only', async () => {
    const { id, codes } = await withCodes();
    const other = await withCodes();
    const [code = ''] = codes;
    const wrong = { ok: false, error: 'incorrect' };
    expect(await useRecoveryCode(context, other.id, code)).toEqual(wrong);
    expect(await useRecoveryCode(context, id, code)).toEqual({ ok: true });
    expect(await useRecoveryCode(context, id, code)).toEqual(wrong);
    expect(await useRecoveryCode(context, crypto.randomUUID(), code)).toEqual(wrong);
    expect(await stored(id)).toHaveLength(9);
  });

  it('are read in lower case, with spaces and without dashes too', () => {
    const typed = ['k3x9-apm7-qrt2-wz4h', 'K3X9 APM7 QRT2 WZ4H', 'k3x9apm7qrt2wz4h'];
    for (const code of typed) expect(v.parse(recoveryCode, code)).toBe('K3X9-APM7-QRT2-WZ4H');
    for (const code of ['', '123456', 'K3X9-APM7-QRT2', 'K3X9-APM7-QRT2-WZ4O']) {
      expect(v.is(recoveryCode, code)).toBe(false);
    }
  });

  it('are used once by requests that bring the same one at once', async () => {
    const { id, codes } = await withCodes();
    const [code = ''] = codes;
    const answers = await Promise.all([1, 2, 3].map(() => useRecoveryCode(context, id, code)));
    expect(answers.filter(({ ok }) => ok)).toHaveLength(1);
  });

  it('become ten new ones with the last, so nobody runs out', async () => {
    const { id, codes } = await withCodes();
    const last = await lastTestRecoveryCode(context, id, codes);
    expect(await useRecoveryCode(context, id, last, { keepLast: true })).toEqual({
      ok: false,
      error: 'last-code',
    });
    const used = await useRecoveryCode(context, id, last);
    if (!used.ok) throw new Error(used.error);
    expect(used.recoveryCodes).toHaveLength(10);
    expect(used.recoveryCodes).not.toContain(last);
    expect(await useRecoveryCode(context, id, used.recoveryCodes?.[3] ?? '')).toEqual({ ok: true });
  });

  /** How many e-mails told the account that new codes replaced the old ones. */
  const changedEmails = (account: string) =>
    context.db.$count(
      accountEmails,
      and(eq(accountEmails.accountId, account), eq(accountEmails.kind, 'recovery-codes-changed')),
    );

  /** A new account with two-factor on, and the last of its codes. */
  const withLastCode = async () => {
    const { id, email } = await withCodes();
    const signedIn = await signInWithPassword(context, { email, password }, client);
    const [cookie] = signedIn.ok ? signedIn.cookies : [];
    if (!cookie) throw new Error('Not signed in');
    const { session } = await currentSession(context.auth, headersWith(cookie));
    if (!session) throw new Error('No session');
    const on = await turnOnTestTwoFactor(context, session, cookie, testPasswordFactor(password));

    const last = await lastTestRecoveryCode(context, id, on.recoveryCodes);
    return { email, last, session: on.session };
  };

  it('make new ones with the last, but no other change, which couldn’t show them', async () => {
    const { last, session } = await withLastCode();
    const factor = testPasswordFactor(password, last);
    expect(await turnOffTwoFactor(context, session, factor)).toEqual({
      ok: false,
      error: 'last-code',
    });
    // A right code, so it doesn't count towards the wait after wrong ones (ADR-0010 §2).
    const key = context.counterKey('sign-in:account', session.accountId);
    const counts = await context.db.select().from(rateLimits).where(eq(rateLimits.key, key));
    expect(counts.filter(({ count }) => count > 0)).toEqual([]);
    const made = await replaceRecoveryCodes(context, session, factor);
    if (!made.ok) throw new Error(made.error);
    expect(await recoveryCodesLeft(context, session)).toBe(10);
    // Once, though the last code made ten new ones just before.
    expect(await changedEmails(session.accountId)).toBe(1);
  });

  it('come back new from the sign-in that used the last', async () => {
    const { email, last, session } = await withLastCode();
    const step = await signInWithPassword(context, { email, password }, client);
    if (step.ok || step.error !== 'needs-code') throw new Error('No code asked');
    const headers = headersWith(...step.cookies);
    const again = await signInWithCode(context, headers, { recoveryCode: last }, client);
    if (!again.ok) throw new Error(again.error);
    expect(again.recoveryCodes).toHaveLength(10);
    expect(await recoveryCodesLeft(context, session)).toBe(10);
    // As whenever new ones replace the old (ADR-0010 §2, ADR-0014 §2).
    expect(await changedEmails(session.accountId)).toBe(1);
  });
});

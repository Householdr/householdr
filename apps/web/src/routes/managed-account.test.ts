import type { JobQueue } from '@householdr/application';
import { managedTestAccount, recordingLogger } from '@householdr/application/testing';
import type { PasskeysContext } from '@householdr/auth';
import { startTestQueue, testSessionOf, testSignInContext } from '@householdr/auth/testing';
import { isHttpError } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { actions as accountActions, load as account } from './account/+page.server';
import { load as approving } from './approve-device/+page.server';
import {
  actions as notificationActions,
  load as notificationSettings,
} from './notification-settings/+page.server';
import { actions as securityActions, load as security } from './security/+page.server';
import { load as signedIn } from './signed-in/+page.server';

// What the account's own pages give a child's managed account (ADR-0010 §7), against a real database
// (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let queue: JobQueue;
let context: PasskeysContext;
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(context) }));
beforeAll(async () => {
  test = await testSignInContext();
  queue = await startTestQueue(test.context.db);
  context = { ...test.context, queue, logger: recordingLogger() };
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await test.close();
});

/** What a route gives the child's session, sending `fields` as a form, or the status it ends in. */
const given = async (route: (event: never) => unknown, fields: Record<string, string> = {}) => {
  const id = await managedTestAccount(context.db);
  const { session } = await testSessionOf(context.auth, id);
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) body.set(name, value);
  const url = new URL('https://householdr.example.org/');
  const event = {
    locals: { flags: { 'sign-in': true, passkeys: true, 'two-factor': true }, session },
    url,
    request: new Request(url, { method: 'POST', body }),
    cookies: { get: vi.fn(), set: vi.fn(), delete: vi.fn() },
    getClientAddress: () => '192.0.2.1',
  };
  try {
    return await route(event as never);
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    throw thrown;
  }
};

describe('the pages of a managed account (ADR-0010 §7)', () => {
  it('show its name, never the generated address, and nothing its guardians do for it', async () => {
    const pages = [await given(account), await given(security), await given(signedIn)];
    expect(pages).toMatchObject([
      { details: { name: 'Mia', email: null }, dataExport: null },
      { password: { set: false, address: null }, mayApprove: false, twoFactor: null },
      { account: 'Mia' },
    ]);
    expect(JSON.stringify(pages)).not.toContain('.invalid');
  });

  it('leave what it gets notifications of to its guardians (ADR-0014 §3)', async () => {
    expect(await given(notificationSettings)).toMatchObject({ preferences: null, push: null });
    expect(await given(notificationActions.save)).toBe(403);
  });

  it('refuse what it can’t do, sent all the same', async () => {
    expect(await given(approving)).toBe(403);
    expect(await given(accountActions.export)).toBe(403);
    expect(await given(securityActions.email, { email: 'mia@example.org' })).toBe(403);
    const password = 'correct horse battery staple';
    expect(await given(securityActions.password, { password })).toBe(403);
    expect(await given(securityActions.newRecoveryCodes)).toBe(403);
  });
});

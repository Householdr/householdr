import type { JobQueue } from '@householdr/application';
import { managedTestAccount, recordingLogger } from '@householdr/application/testing';
import type { PasskeysContext, Session } from '@householdr/auth';
import {
  createTestAccount,
  passkeyInsteadOfPassword,
  startTestQueue,
  testSessionOf,
  testSignInContext,
} from '@householdr/auth/testing';
import { isHttpError } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { actions, load } from './+page.server';

// The page where a guardian chooses a child's notifications (ADR-0014 §3), against a real database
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

const released = { 'sign-in': true, 'children-accounts': true };
let next = 0;

/** An adult signed in, with two factors unless said otherwise. */
const adult = async ({ twoFactor = true } = {}) => {
  const email = `guardian-${String(++next)}@example.org`;
  const id = await createTestAccount(context.auth, { email, password: 'correct horse battery' });
  if (twoFactor) {
    await passkeyInsteadOfPassword(context, id);
  }
  return (await testSessionOf(context.auth, id)).session;
};

/** What a route gives `session`, sending `fields` as a form, or the status it ends in. */
const given = async (
  route: (event: never) => unknown,
  session: Session,
  child: string,
  fields: Record<string, string> = {},
  flags: Record<string, boolean> = released,
) => {
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) body.set(name, value);
  const url = new URL('https://householdr.example.org/children/a-child/notifications');
  const request = new Request(url, { method: 'POST', body });
  try {
    return await route({ locals: { flags, session }, params: { child }, url, request } as never);
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    throw thrown;
  }
};

const form = {
  ...{ 'plan.published': 'push', reminders: 'app', 'plan.changed': 'app', swaps: 'app' },
  ...{
    'plan.drafted': 'app',
    approvals: 'app',
    head: 'app',
    'came-of-age': 'app',
    quietStart: '20:00',
    quietEnd: '08:00',
    'daily-overview': 'push',
    overviewAt: '07:15',
    version: '0',
  },
};

describe('a child’s notifications, for their guardian', () => {
  it('start in the app only, are saved, and take no e-mail', async () => {
    const robin = await adult();
    const child = await managedTestAccount(context.db, { guardians: [robin.accountId] });
    expect(await given(load, robin, child)).toMatchObject({
      ...{ name: 'Mia', preferences: { 'plan.published': 'app', emailFallback: false } },
      // Never what only heads get.
      offered: ['plan.published', 'daily-overview', 'plan.changed', 'swaps'],
    });
    expect(await given(actions.save, robin, child, form)).toEqual({ saved: true });
    expect(await given(load, robin, child)).toMatchObject({
      preferences: {
        ...{ 'plan.published': 'push', quietStart: '20:00', version: 1 },
        ...{ 'daily-overview': 'push', overviewAt: '07:15' },
      },
    });
    const byEmail = { ...form, swaps: 'email', weekSummary: 'on', version: '1' };
    expect(await given(actions.save, robin, child, byEmail)).toMatchObject({
      ...{ status: 400, data: { invalid: ['swaps', 'weekSummary'], values: { swaps: 'email' } } },
    });
  });

  it('are there for their guardians only, with two factors, once released (TEST-4, CODE-20)', async () => {
    const [robin, pending] = [await adult(), await adult({ twoFactor: false })];
    const guardians = [robin.accountId, pending.accountId];
    const child = await managedTestAccount(context.db, { guardians });
    const { session } = await testSessionOf(context.auth, child);
    const other = await adult();
    const off = { ...released, 'children-accounts': false };
    for (const route of [load, actions.save]) {
      expect(await given(route, other, child, form)).toBe(404);
      expect(await given(route, robin, other.accountId, form)).toBe(404);
      expect(await given(route, session, child, form)).toBe(403);
      expect(await given(route, pending, child, form)).toBe(403);
      expect(await given(route, robin, child, form, off)).toBe(404);
    }
  });
});

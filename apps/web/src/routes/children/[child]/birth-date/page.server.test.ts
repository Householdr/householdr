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
import { isActionFailure, isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { actions, load } from './+page.server';

// The page where a guardian corrects the birth date of a child's managed account (ADR-0012 §6,
// ADR-0033), against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let queue: JobQueue;
let context: PasskeysContext;
/** How many minutes later it is for the page, as after a sign-in that is no longer recent. */
let later = 0;
const clock = { now: () => Temporal.Now.instant().add({ minutes: later }) };
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(context) }));
beforeAll(async () => {
  test = await testSignInContext();
  queue = await startTestQueue(test.context.db);
  context = { ...test.context, clock, queue, logger: recordingLogger() };
});
beforeEach(() => {
  later = 0;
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
  const { session } = await testSessionOf(context.auth, id);
  // Signed in here, not from another device, which would have to be confirmed first.
  await context.db.$client.query('update auth.sessions set approved = false where id = $1', [
    session.id,
  ]);
  return session;
};

/** What `route` gives `session` for `child`, or the status or address it ends in. */
const given = async (
  route: (event: never) => unknown,
  session: Session | null,
  child: string,
  fields: Record<string, string> = {},
  flags: Record<string, boolean> = released,
) => {
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) body.set(name, value);
  const url = new URL(`https://householdr.example.org/children/${child}/birth-date`);
  const request = new Request(url, { method: 'POST', body });
  const event = { locals: { flags, session }, params: { child }, url, request };
  try {
    const result = await route(event as never);
    return isActionFailure(result) ? { status: result.status, data: result.data } : result;
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    if (isRedirect(thrown)) return thrown.location;
    throw thrown;
  }
};

const mia = (...guardians: Session[]) =>
  managedTestAccount(context.db, { guardians: guardians.map(({ accountId }) => accountId) });

const correct = actions.default;
const page = {
  ...{ name: 'Mia', birthDate: '2014-03-02' },
  ...{ others: false, asked: false, confirm: false, takingOver: false },
};
const input = { birthDate: '2013-03-02' };

describe('the birth date of a child’s account', () => {
  it('is corrected by a sole guardian, under 18 only', async () => {
    const robin = await adult();
    const child = await mia(robin);
    expect(await given(load, robin, child)).toEqual(page);
    const grown = { birthDate: '2001-03-02' };
    expect(await given(correct, robin, child, grown)).toEqual({
      ...{ status: 400, data: { ...grown, problem: 'invalid' } },
    });
    expect(await given(correct, robin, child)).toEqual({
      ...{ status: 400, data: { birthDate: '', problem: 'invalid' } },
    });
    const done = '/children?changed=birth-date-changed';
    expect(await given(correct, robin, child, input)).toBe(done);
    expect(await given(load, robin, child)).toEqual({ ...page, ...input });
  });

  it('is asked of the other guardians first, one thing at a time (ADR-0033)', async () => {
    const [robin, sam] = [await adult(), await adult()];
    const child = await mia(robin, sam);
    expect(await given(load, robin, child)).toEqual({ ...page, others: true });
    const asked = '/children?changed=request-asked';
    expect(await given(correct, robin, child, input)).toBe(asked);
    expect(await given(load, sam, child)).toEqual({ ...page, others: true, asked: true });
    expect(await given(correct, sam, child, input)).toBe(`/children/${child}/birth-date`);
  });

  it('is only for a guardian of theirs, with two factors and a recent sign-in (TEST-4)', async () => {
    const [robin, other] = [await adult(), await adult()];
    const child = await mia(robin);
    expect(await given(load, other, child)).toBe(404);
    expect(await given(correct, other, child, input)).toBe('/children');
    const { session } = await testSessionOf(context.auth, child);
    expect(await given(load, session, child)).toBe(403);
    expect(await given(correct, session, child, input)).toBe(403);
    expect(await given(load, null, child)).toBe('/sign-in');
    expect(await given(load, robin, child, {}, { 'sign-in': true })).toBe(404);
    const alone = await adult({ twoFactor: false });
    const theirs = await mia(alone);
    expect(await given(load, alone, theirs)).toBe('/children');
    expect(await given(correct, alone, theirs, input)).toBe('/children');
    later = 11;
    expect(await given(load, robin, child)).toEqual({ ...page, confirm: true });
    expect(await given(correct, robin, child, input)).toBe(`/children/${child}/birth-date`);
    expect(await given(load, robin, child)).toMatchObject({ birthDate: '2014-03-02' });
  });

  it('stays as it is while the child takes the account over (ADR-0043 §5)', async () => {
    const robin = await adult();
    const child = await mia(robin);
    await context.db.$client.query(
      `insert into auth.take_overs (account_id, email, started_at)
       values ($1, 'mia@example.org', now())`,
      [child],
    );
    expect(await given(load, robin, child)).toEqual({ ...page, takingOver: true });
    // The page has no form then; one that was still open goes there.
    expect(await given(correct, robin, child, input)).toBe(`/children/${child}/birth-date`);
    expect(await given(load, robin, child)).toMatchObject({ birthDate: '2014-03-02' });
  });

  it('is the operator’s to correct while the child’s account is suspended', async () => {
    const robin = await adult();
    const child = await mia(robin);
    await context.db.$client.query(
      `insert into auth.suspensions (account_id, reason, case_number, suspended_at)
       values ($1, 'taken-over', '1', now())`,
      [child],
    );
    expect(await given(correct, robin, child, input)).toEqual({
      ...{ status: 403, data: { ...input, problem: 'by-operator' } },
    });
  });
});

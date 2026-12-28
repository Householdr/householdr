import type { JobQueue } from '@householdr/application';
import { managedTestAccount, recordingLogger } from '@householdr/application/testing';
import { guardedChildren, type PasskeysContext, type Session } from '@householdr/auth';
import {
  createTestAccount,
  passkeyInsteadOfPassword,
  startTestQueue,
  testAccounts,
  testSessionOf,
  testSignInContext,
} from '@householdr/auth/testing';
import { isActionFailure, isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { actions, load } from './+page.server';

// The page where a guardian deletes a child's managed account (ADR-0033), against a real database
// (TEST-11).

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
  const url = new URL(`https://householdr.example.org/children/${child}/delete`);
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

const isThere = async (guardian: Session, child: string) =>
  (await guardedChildren(context, guardian.accountId)).some(({ id }) => id === child);

const erase = actions.default;

describe('deleting a child’s account', () => {
  it('says what it does, then does it and goes back to the children, also when sent twice', async () => {
    const robin = await adult();
    const child = await mia(robin);
    const page = await given(load, robin, child);
    expect(page).toEqual({
      ...{ name: 'Mia', refused: null, households: [], unguardedElsewhere: false },
      ...{ confirm: false, expected: expect.any(String) as string },
    });
    const { expected } = page as { expected: string };
    expect(await given(erase, robin, child, { expected: 'something else' })).toEqual({
      ...{ status: 409, data: { shownAgain: 1, last: false } },
    });
    expect(await given(erase, robin, child)).toBe(400);
    expect(await isThere(robin, child)).toBe(true);
    expect(await given(erase, robin, child, { expected })).toBe(
      '/children?changed=account-deleted',
    );
    expect(await isThere(robin, child)).toBe(false);
    expect(await given(erase, robin, child, { expected })).toBe('/children');
    expect(await given(load, robin, child)).toBe(404);
  });

  it('is only for a guardian of theirs, with two factors (TEST-4)', async () => {
    const [robin, other] = [await adult(), await adult()];
    const child = await mia(robin);
    const input = { expected: '', shownAgain: '2' };
    expect(await given(load, other, child)).toBe(404);
    expect(await given(erase, other, child, input)).toBe('/children');
    // Nor an adult's own account, or the child themself.
    expect(await given(erase, robin, other.accountId, input)).toBe('/children');
    // Nor something that is no account at all.
    expect(await given(load, robin, 'nobody')).toBe(404);
    expect(await given(erase, robin, 'nobody', input)).toBe('/children');
    const { session } = await testSessionOf(context.auth, child);
    expect(await given(load, session, child)).toBe(403);
    expect(await given(erase, session, child, input)).toBe(403);
    expect(await given(load, null, child)).toBe('/sign-in');
    expect(await given(load, robin, child, {}, { 'sign-in': true })).toBe(404);
    expect(await isThere(robin, child)).toBe(true);

    const alone = await adult({ twoFactor: false });
    const theirs = await mia(alone);
    expect(await given(load, alone, theirs)).toBe('/children');
    expect(await given(erase, alone, theirs, input)).toBe('/children');
  });

  it('isn’t possible while the child takes the account over (ADR-0043 §5)', async () => {
    const robin = await adult();
    const child = await mia(robin);
    const { expected } = (await given(load, robin, child)) as { expected: string };
    await context.db.$client.query(
      `insert into auth.take_overs (account_id, email, started_at)
       values ($1, 'mia@example.org', now())`,
      [child],
    );
    expect(await given(load, robin, child)).toMatchObject({ refused: 'taking-over' });
    // Sent from a page that was still open.
    expect(await given(erase, robin, child, { expected })).toBe(`/children/${child}/delete`);
    expect(await isThere(robin, child)).toBe(true);
  });

  it('gives nothing away of the households the guardian isn’t in (ADR-0018 §6)', async () => {
    const [robin, sam] = [await adult(), await adult()];
    const child = await mia(robin);
    const emailOf = async (id: string) => {
      const { rows } = await context.db.$client.query<{ email: string }>(
        'select email from auth.accounts where id = $1',
        [id],
      );
      return rows[0]?.email ?? '';
    };
    const setup = await testAccounts(test.url);
    for (const name of ['Birch Road', 'Cedar Square']) {
      const household = await setup.addHousehold(await emailOf(sam.accountId), name);
      await setup.addMember(await emailOf(child), household, 'Mia', 'child');
    }
    await setup.close();
    expect(await given(load, robin, child)).toEqual({
      ...{ name: 'Mia', refused: null, households: [], unguardedElsewhere: true },
      ...{ confirm: false, expected: expect.any(String) as string },
    });
    // Whoever asks the other guardians reads the same warning.
    await context.db.$client.query(
      'insert into auth.account_guardians (child_id, guardian_id) values ($1, $2)',
      [child, (await adult()).accountId],
    );
    expect(await given(load, robin, child)).toMatchObject({
      ...{ refused: 'all-agree', unguardedElsewhere: true },
    });
  });

  it('is refused while the child’s account is suspended, as its page says (ADR-0018 §2)', async () => {
    const robin = await adult();
    const child = await mia(robin);
    await context.db.$client.query(
      `insert into auth.suspensions (account_id, reason, case_number, suspended_at)
       values ($1, 'taken-over', '1', now())`,
      [child],
    );
    expect(await given(load, robin, child)).toEqual({ name: 'Mia', refused: 'by-operator' });
    const input = { expected: '', shownAgain: '2' };
    expect(await given(erase, robin, child, input)).toBe(`/children/${child}/delete`);
    expect(await isThere(robin, child)).toBe(true);
  });

  it('asks the other guardians, one thing at a time, and deletes nothing yet (ADR-0033)', async () => {
    const [robin, sam] = [await adult(), await adult()];
    const child = await mia(robin, sam);
    const own = `/children/${child}/delete`;
    const page = {
      ...{ name: 'Mia', refused: 'all-agree', unguardedElsewhere: false },
      ...{ asked: false, confirm: false },
    };
    expect(await given(load, robin, child)).toEqual(page);
    expect(await given(erase, robin, child, { expected: '', shownAgain: '2' })).toBe(own);
    later = 11;
    expect(await given(load, robin, child)).toEqual({ ...page, confirm: true });
    expect(await given(erase, robin, child, { ask: 'yes' })).toBe(own);
    later = 0;
    const asked = '/children?changed=request-asked';
    expect(await given(erase, robin, child, { ask: 'yes' })).toBe(asked);
    expect(await given(load, sam, child)).toEqual({ ...page, asked: true });
    expect(await given(erase, sam, child, { ask: 'yes' })).toBe(own);
    // Nobody to ask: a sole guardian does it themself.
    const alone = await mia(robin);
    expect(await given(erase, robin, alone, { ask: 'yes' })).toBe(`/children/${alone}/delete`);
    expect(await isThere(robin, child)).toBe(true);
    expect(await isThere(robin, alone)).toBe(true);
  });

  it('is refused after an old sign-in, as its page says', async () => {
    const robin = await adult();
    const input = { expected: '', shownAgain: '2' };
    const alone = await mia(robin);
    later = 11;
    expect(await given(load, robin, alone)).toMatchObject({ confirm: true });
    expect(await given(erase, robin, alone, input)).toBe(`/children/${alone}/delete`);
    expect(await isThere(robin, alone)).toBe(true);
  });
});

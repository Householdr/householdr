import {
  acceptInvitation,
  addAdult,
  addChild,
  createHousehold,
  invite,
  membership,
} from '@householdr/application';
import { currentSession, signInWithPassword } from '@householdr/auth';
import { createTestAccount, startTestQueue, testSignInContext } from '@householdr/auth/testing';
import { isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { actions, load } from './+page.server';

// A head unlinking a member's account, or inviting them again, mapped to the page, a redirect or a
// refusal (TEST-4), against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let queue: Awaited<ReturnType<typeof startTestQueue>>;
vi.mock('#lib/server/auth.js', () => ({
  authContext: () => Promise.resolve({ ...test.context, queue }),
}));
beforeAll(async () => {
  test = await testSignInContext();
  queue = await startTestQueue(test.context.db);
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await test.close();
});

const password = 'correct horse battery staple';

/** An account with a confirmed address. */
const account = async (name: string) => {
  const email = `${name}-${crypto.randomUUID()}@example.org`;
  const id = await createTestAccount(test.context.auth, { email, password });
  await test.context.db.$client.query(
    'update auth.accounts set email_verified = true where id = $1',
    [id],
  );
  return { id, email };
};

/**
 * Ash Lane, founded by Robin, signed in `minutesAgo` minutes ago by the test clock, as a head with
 * two factors, with Sam, who has an account: an adult, or a `child` of the consent age.
 */
const founded = async (minutesAgo = 1, { child = false } = {}) => {
  const { db, clock, auth } = test.context;
  const robin = await account('robin');
  const signedIn = await signInWithPassword(
    test.context,
    { email: robin.email, password },
    { address: '192.0.2.1', userAgent: 'Firefox' },
  );
  if (!signedIn.ok) throw new Error('Not signed in');
  const cookie = signedIn.cookies.map((c) => `${c.name}=${encodeURIComponent(c.value)}`).join('; ');
  const { session } = await currentSession(auth, new Headers({ cookie }));
  if (!session) throw new Error('No session');
  const at = new Date(clock.now().subtract({ minutes: minutesAgo }).epochMilliseconds);
  await db.$client.query('update auth.sessions set created_at = $1 where id = $2', [
    at,
    session.id,
  ]);
  const created = await createHousehold(
    {
      db,
      actor: { account: robin.id, twoFactor: true },
      account: { id: robin.id, managed: false, guardians: [] },
    },
    {
      name: 'Ash Lane',
      headName: 'Robin',
      country: 'BE',
      timeZone: 'Europe/Brussels',
      language: 'en',
      weekStartDay: 1,
      adult: true,
    },
  );
  if (!created.ok) throw new Error('No household');
  const { householdId } = created;
  const member = await membership(test.context, robin.id, householdId);
  if (!member) throw new Error('Not a member');
  const head = { ...member, twoFactor: true };
  const { counterKey } = test.context;
  const context = { db, clock, counterKey, householdId, member: head, children: child };
  const consentText = { text: 'I agree.', language: 'en' };
  const added = child
    ? await addChild(
        { ...context, consentText },
        { name: 'Sam', birthDate: '2012-03-01', consent: true },
      )
    : await addAdult(context, { name: 'Sam' });
  if (!added.ok) throw new Error('No Sam');
  const invited = await invite(context, { member: added.memberId });
  if (!invited.ok) throw new Error('Not invited');
  const sam = await account('sam');
  const accepting = { ...test.context, queue, children: child };
  const joined = await acceptInvitation(accepting, sam.id, invited.token, { created: child });
  if (!joined.ok) throw new Error(`Not joined: ${joined.error}`);
  const flags = { 'children-accounts': false };
  const locals = { flags, session, membership: { householdId, member: head } };
  return { locals, params: { household: householdId, member: added.memberId }, sam };
};

/** What `answer` gives; a redirect as where it goes, and an error as its status. */
const result = async (answer: () => unknown) => {
  try {
    return await answer();
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    if (isRedirect(thrown)) return { status: thrown.status, location: thrown.location };
    throw thrown;
  }
};

type Event = Pick<Awaited<ReturnType<typeof founded>>, 'params'> & { locals: object };
const page = ({ locals, params }: Event) =>
  result(() => load({ locals, params } as unknown as Parameters<typeof load>[0]));
const send = (name: keyof typeof actions, { locals, params }: Event) => {
  const url = new URL('https://householdr.example.org/');
  type Sent = Parameters<(typeof actions)[typeof name]>[0];
  return result(() => actions[name]({ locals, params, url } as unknown as Sent));
};

describe('the page about a member’s account (ADR-0010 §5, §8)', () => {
  it('shows whose account it is, and unlinks it', async () => {
    const h = await founded();
    expect(await page(h)).toMatchObject({
      household: 'Ash Lane',
      name: 'Sam',
      account: { email: h.sam.email },
      invitable: true,
      invited: false,
      confirm: false,
      logged: false,
    });
    expect(await send('unlink', h)).toEqual({
      status: 303,
      location: `/households/${h.params.household}/members/${h.params.member}?unlinked`,
    });
    expect(await membership(test.context, h.sam.id, h.params.household)).toBeNull();
    expect(await page(h)).toBe(404);
    expect(await send('unlink', h)).toBe(404);
  });

  it('makes a link to invite them again, and revokes it, with the account still linked', async () => {
    const h = await founded();
    expect(await send('invite', h)).toMatchObject({
      link: expect.stringMatching(
        /^https:\/\/householdr\.example\.org\/invitations\/[\w-]{43}$/,
      ) as string,
    });
    expect(await page(h)).toMatchObject({ invited: true });
    expect(await send('revoke', h)).toEqual({ revoked: true });
    expect(await page(h)).toMatchObject({ invited: false });
    expect(await membership(test.context, h.sam.id, h.params.household)).not.toBeNull();
  });

  it('does so for a child with their own account, while children’s accounts are released (CODE-20)', async () => {
    const off = await founded(1, { child: true });
    const on = { ...off, locals: { ...off.locals, flags: { 'children-accounts': true } } };
    expect(await page(off)).toMatchObject({ name: 'Sam', invitable: false });
    expect(await send('invite', off)).toBe(403);
    expect(await page(on)).toMatchObject({ name: 'Sam', invitable: true, managedChild: null });
    expect(await send('invite', on)).toHaveProperty('link');
    expect(await page(on)).toMatchObject({ invited: true });
  });

  it('says when the household made too many links within 24 hours (ADR-0017 §5)', async () => {
    const h = await founded();
    // One made Sam a member.
    for (let link = 1; link < 20; link += 1) {
      expect(await send('invite', h)).toHaveProperty('link');
    }
    expect(await send('invite', h)).toMatchObject({ status: 429, data: { later: true } });
  });

  it('sends an old sign-in back to the page, which asks to confirm it (ADR-0010 §6)', async () => {
    const h = await founded(11);
    const { household, member } = h.params;
    const back = { status: 303, location: `/households/${household}/members/${member}/account` };
    expect(await page(h)).toMatchObject({ confirm: true });
    expect(await send('unlink', h)).toEqual(back);
    expect(await send('invite', h)).toEqual(back);
  });

  it('refuses a head’s own account', async () => {
    const h = await founded();
    const own = {
      ...h,
      params: { ...h.params, member: h.locals.membership.member.id },
    };
    expect(await page(own)).toBe(403);
    expect(await send('unlink', own)).toBe(403);
  });
});

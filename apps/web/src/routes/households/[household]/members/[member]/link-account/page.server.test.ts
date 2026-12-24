import { addChild, createHousehold, membership, type JobQueue } from '@householdr/application';
import { alsoGuardian, managedTestAccount, recordingLogger } from '@householdr/application/testing';
import type { PasskeysContext, Session } from '@householdr/auth';
import {
  createTestAccount,
  startTestQueue,
  testSessionOf,
  testSignInContext,
} from '@householdr/auth/testing';
import { isActionFailure, isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { load as profilePage } from '../+page.server';
import { actions, load } from './+page.server';

// The page where a head links a child's account to their profile (ADR-0010 §9), against a real
// database (TEST-11). The rules themselves are tested with the use case.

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

const born = '2019-03-02';
let next = 0;

/** An adult signed in, with two factors. */
const adult = async () => {
  const email = `linking-${String(++next)}@example.org`;
  const id = await createTestAccount(context.auth, { email, password: 'correct horse battery' });
  await context.db.$client.query(
    `insert into auth.passkeys (id, user_id, public_key, credential_id, counter, device_type, backed_up)
     values (gen_random_uuid(), $1, 'a-key', $2, 0, 'singleDevice', false)`,
    [id, email],
  );
  const { session } = await testSessionOf(context.auth, id);
  // Signed in here, not from another device, which would have to be confirmed first.
  await context.db.$client.query('update auth.sessions set approved = false where id = $1', [
    session.id,
  ]);
  return session;
};

/** Elm Street, whose head is signed in as `session`, with the profile of a child, Mia. */
const elmStreet = async (session: Session, birthDate = born) => {
  const { db, counterKey } = context;
  const created = await createHousehold(
    {
      db,
      actor: { account: session.accountId, twoFactor: true },
      account: { id: session.accountId, managed: false, guardians: [] },
    },
    {
      ...{ name: 'Elm Street', headName: 'Alex', country: 'BE', timeZone: 'Europe/Brussels' },
      ...{ language: 'en', weekStartDay: 1, adult: true },
    },
  );
  if (!created.ok) throw new Error('No household');
  const { householdId } = created;
  const member = await membership(context, session.accountId, householdId);
  if (!member) throw new Error('Not a member');
  const added = await addChild(
    {
      ...{ db, clock, counterKey, householdId, member },
      consentText: { text: 'I agree.', language: 'en' },
    },
    { name: 'Mia', birthDate, consent: true },
  );
  if (!added.ok) throw new Error('No Mia');
  return {
    locals: {
      flags: { 'children-accounts': true },
      session,
      membership: { householdId, member },
    },
    params: { household: householdId, member: added.memberId },
  };
};
type Home = Awaited<ReturnType<typeof elmStreet>>;

const mia = (...guardians: Session[]) =>
  managedTestAccount(context.db, {
    ...{ birthDate: born, guardians: guardians.map(({ accountId }) => accountId) },
  });

/** What `route` gives, or the status or address it ends in. */
const given = async (
  route: (event: never) => unknown,
  { locals, params }: Pick<Home, 'params'> & { locals: object },
  fields: Record<string, string> = {},
) => {
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) body.set(name, value);
  const request = new Request('https://householdr.example.org/', { method: 'POST', body });
  try {
    const result = await route({ locals, params, request } as never);
    return isActionFailure(result) ? { status: result.status, data: result.data } : result;
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    if (isRedirect(thrown)) return thrown.location;
    throw thrown;
  }
};
const link = actions.default;

describe('linking a child’s account to their profile (ADR-0010 §9)', () => {
  it('is offered on the profile while there is an account to link, and says it is done', async () => {
    const alex = await adult();
    const home = await elmStreet(alex);
    expect(await given(profilePage, home)).toMatchObject({ accountToLink: false });
    const household = `/households/${home.params.household}`;
    expect(await given(load, home)).toBe(household);
    const child = await mia(alex);
    expect(await given(profilePage, home)).toMatchObject({ accountToLink: true });
    expect(await given(load, home)).toEqual({
      ...{ household: 'Elm Street', name: 'Mia', confirm: false },
      children: [
        { id: child, name: 'Mia', households: [], guardians: [{ name: 'Robin', me: true }] },
      ],
    });
    expect(await given(link, home, { child })).toBe(`${household}?linked`);
    // Going back leads on to the household, and so does sending it again, by way of this page.
    expect(await given(load, home)).toBe(household);
    const again = `${household}/members/${home.params.member}/link-account`;
    expect(await given(link, home, { child })).toBe(again);
  });

  it('tells two children of one name apart by who looks after them', async () => {
    const [alex, robin] = [await adult(), await adult()];
    await context.db.$client.query(`update auth.accounts set name = 'Kim' where id = $1`, [
      robin.accountId,
    ]);
    const [both, alone] = [await mia(alex, robin), await mia(alex)];
    const page = await given(load, await elmStreet(alex));
    const me = { name: 'Robin', me: true };
    const listed = (page as { children: { id: string; guardians: unknown }[] }).children;
    const guardians = Object.fromEntries(listed.map((child) => [child.id, child.guardians]));
    expect(guardians).toEqual({ [both]: [{ name: 'Kim', me: false }, me], [alone]: [me] });
  });

  it('is no page before its release (CODE-20), nor for anyone but a head', async () => {
    const alex = await adult();
    const home = await elmStreet(alex);
    const child = await mia(alex);
    const { locals, params } = home;
    const off = { params, locals: { ...locals, flags: { 'children-accounts': false } } };
    expect(await given(profilePage, off)).toMatchObject({ accountToLink: false });
    expect(await given(load, off)).toBe(404);
    expect(await given(link, off, { child })).toBe(404);
    const { householdId, member } = locals.membership;
    const asAdult = { ...member, role: 'adult' as const };
    const notHead = { params, locals: { ...locals, membership: { householdId, member: asAdult } } };
    expect(await given(load, notHead)).toBe(403);
    const outside = { params, locals: { ...locals, membership: null } };
    expect(await given(load, outside)).toBe(404);
    expect(await given(link, outside, { child })).toBe(404);
  });

  it('keeps the choice when it is refused, with what is in the way', async () => {
    const [alex, robin] = [await adult(), await adult()];
    const child = await mia(alex, robin);
    const home = await elmStreet(alex);
    const none = { status: 400, data: { child: '', problem: 'none' } };
    expect(await given(link, home)).toEqual(none);
    const younger = await elmStreet(alex, '2019-03-03');
    const otherDate = { status: 409, data: { child, problem: 'birth-date' } };
    expect(await given(link, younger, { child })).toEqual(otherDate);
    // Kim has a say over the profile, and guards no account of Mia's.
    const kim = await adult();
    const { household: householdId, member } = home.params;
    await alsoGuardian(context.db, { householdId, child: member, account: kim.accountId });
    expect(await given(link, home, { child })).toEqual({
      ...{ status: 409, data: { child, problem: 'guardians', guardians: [null] } },
    });
    // Without the reason, as on the other pages.
    await context.db.$client.query(
      `insert into auth.suspensions (account_id, reason, case_number, suspended_at)
       values ($1, 'lost-access', 'S-1', now())`,
      [child],
    );
    expect(await given(link, home, { child })).toEqual({
      ...{ status: 403, data: { child, problem: 'by-operator' } },
    });
  });

  it('opens again when the sign-in is an old one, or the account isn’t theirs to link', async () => {
    const [alex, robin] = [await adult(), await adult()];
    const child = await mia(alex);
    const others = await mia(robin);
    const home = await elmStreet(alex);
    const again = `/households/${home.params.household}/members/${home.params.member}/link-account`;
    expect(await given(link, home, { child: others })).toBe(again);
    later = 11;
    expect(await given(load, home)).toMatchObject({ confirm: true });
    expect(await given(link, home, { child })).toBe(again);
  });
});

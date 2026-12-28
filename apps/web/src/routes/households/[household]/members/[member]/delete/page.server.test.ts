import {
  acceptInvitation,
  addAdult,
  addChild,
  createHousehold,
  invite,
  membership,
  removeMember,
  unlinkAccount,
  viewHousehold,
} from '@householdr/application';
import { onlyGuardian, settableFlags } from '@householdr/application/testing';
import { currentSession, signInWithPassword } from '@householdr/auth';
import { createTestAccount, startTestQueue, testSignInContext } from '@householdr/auth/testing';
import { isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { actions, load } from './+page.server';

// The page where a head deletes a profile maps whose it is, and whether the head confirms it is
// them first, to the page, and the form to a redirect or a refusal (TEST-4), against a real
// database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let queue: Awaited<ReturnType<typeof startTestQueue>>;
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(test.context) }));
beforeAll(async () => {
  test = await testSignInContext();
  queue = await startTestQueue(test.context.db);
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await test.close();
});

const password = 'correct horse battery staple';

/**
 * Ash Lane, founded by Robin, signed in `minutesAgo` minutes ago by the test clock, as a head with
 * two factors, with Sam, a profile without an account, as the guard leaves them in the request.
 */
const founded = async (minutesAgo = 1) => {
  const email = `robin-${crypto.randomUUID()}@example.org`;
  const accountId = await createTestAccount(test.context.auth, { email, password });
  const signedIn = await signInWithPassword(
    test.context,
    { email, password },
    { address: '192.0.2.1', userAgent: 'Firefox' },
  );
  if (!signedIn.ok) throw new Error('Not signed in');
  const header = signedIn.cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`);
  const { session } = await currentSession(
    test.context.auth,
    new Headers({ cookie: header.join('; ') }),
  );
  if (!session) throw new Error('No session');
  const at = new Date(test.context.clock.now().subtract({ minutes: minutesAgo }).epochMilliseconds);
  await test.context.db.$client.query('update auth.sessions set created_at = $1 where id = $2', [
    at,
    session.id,
  ]);
  const created = await createHousehold(
    {
      db: test.context.db,
      actor: { account: accountId, twoFactor: true },
      account: { id: accountId, managed: false, guardians: [] },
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
  const member = await membership(test.context, accountId, householdId);
  if (!member) throw new Error('Not a member');
  const head = { ...member, twoFactor: true };
  const { db, clock } = test.context;
  const sam = await addAdult({ db, clock, householdId, member: head }, { name: 'Sam' });
  if (!sam.ok) throw new Error('No Sam');
  const locals = {
    session,
    flags: { 'children-accounts': false },
    membership: { householdId, member: head },
  };
  return { locals, householdId, sam: sam.memberId };
};

/** Makes another account the only guardian of child `child`, as if it had added them. */
const guardedByAnother = async (householdId: string, child: string) => {
  const account = await createTestAccount(test.context.auth, {
    email: `alex-${crypto.randomUUID()}@example.org`,
    password: 'correct horse battery staple',
  });
  await onlyGuardian(test.context.db, { householdId, child, account });
};

const opened = async (locals: object, member: string) => {
  try {
    return await load({ locals, params: { member } } as unknown as Parameters<typeof load>[0]);
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    throw thrown;
  }
};

/** Sends the deletion; a redirect comes back as where it goes. */
const deleted = async (locals: object, household: string, member: string, sent = {}) => {
  const request = new Request('https://householdr.example.org/', {
    method: 'POST',
    body: new URLSearchParams(sent),
  });
  const event = { locals, params: { household, member }, request };
  try {
    return await actions.default(event as unknown as Parameters<typeof actions.default>[0]);
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    if (isRedirect(thrown)) return { status: thrown.status, location: thrown.location };
    throw thrown;
  }
};

describe('deleting a profile (ADR-0012 §6)', () => {
  it('asks a head to confirm, then deletes, and goes back to the household', async () => {
    const { locals, householdId, sam } = await founded();
    expect(await opened(locals, sam)).toEqual({
      household: 'Ash Lane',
      name: 'Sam',
      consent: false,
      birthDate: false,
      guarded: false,
      confirm: false,
      logged: false,
      ...{ asks: false, asked: false },
    });
    expect(await deleted(locals, householdId, sam)).toEqual({
      status: 303,
      location: `/households/${householdId}?removed`,
    });
    expect(await opened(locals, sam)).toBe(404);
  });

  it('goes back to the balances after a former member’s, who isn’t named (§6, clarification)', async () => {
    const { locals, householdId } = await founded();
    const { db, clock, queue } = test.context;
    const context = { db, clock, queue, ...locals.membership, recentSignIn: true };
    const kim = await addChild(
      { ...context, consentText: { text: 'I agree.', language: 'en' } },
      { name: 'Kim', birthDate: '2016-03-01', consent: true },
    );
    if (!kim.ok) throw new Error('No Kim');
    // The consent record keeps them as a former member (ADR-0005 §4, clarification).
    expect(await removeMember(context, { member: kim.memberId })).toEqual({ ok: true });
    expect(await opened(locals, kim.memberId)).toMatchObject({ name: null, consent: true });
    expect(await deleted(locals, householdId, kim.memberId)).toEqual({
      status: 303,
      location: `/households/${householdId}/balances?deleted`,
    });
    expect(await opened(locals, kim.memberId)).toBe(404);
  });

  it('goes back to the household’s page after one of someone alone (ADR-0036 §2)', async () => {
    const { locals, householdId, sam } = await founded();
    const flags = settableFlags({ 'household-of-one': true });
    const alone = { ...locals, membership: { ...locals.membership, flags } };
    const { db, clock, queue } = test.context;
    const context = { db, clock, queue, ...alone.membership, recentSignIn: true };
    const kim = await addChild(
      { ...context, consentText: { text: 'I agree.', language: 'en' } },
      { name: 'Kim', birthDate: '2016-03-01', consent: true },
    );
    if (!kim.ok) throw new Error('No Kim');
    // The consent record keeps them as a former member; Sam leaves nothing.
    expect(await removeMember(context, { member: kim.memberId })).toEqual({ ok: true });
    expect(await deleted(alone, householdId, sam)).toMatchObject({ status: 303 });
    expect(await deleted(alone, householdId, kim.memberId)).toEqual({
      status: 303,
      location: `/households/${householdId}?deleted`,
    });
  });

  it('asks to confirm it’s them first after an old sign-in, and deletes nothing (ADR-0010 §6)', async () => {
    const { locals, householdId, sam } = await founded(11);
    expect(await opened(locals, sam)).toMatchObject({ confirm: true });
    expect(await deleted(locals, householdId, sam)).toEqual({
      status: 303,
      location: `/households/${householdId}/members/${sam}/delete`,
    });
    expect(await opened(locals, sam)).toMatchObject({ name: 'Sam' });
  });

  it('is only for heads, never on a member with an account, and not found outside a household', async () => {
    const { locals, householdId, sam } = await founded();
    const head = locals.membership.member;
    const adult = { ...locals, membership: { householdId, member: { ...head, role: 'adult' } } };
    expect(await opened(adult, sam)).toBe(403);
    expect(await deleted(adult, householdId, sam)).toBe(403);
    expect(await opened(locals, head.id)).toBe(403);
    expect(await opened(locals, crypto.randomUUID())).toBe(404);
    const outside = { ...locals, membership: null };
    expect(await opened(outside, sam)).toBe(404);
    expect(await deleted(outside, householdId, sam)).toBe(404);
  });

  it('refuses one that ever had an account, also when the form is sent directly (§6, clarification)', async () => {
    const { locals, householdId, sam } = await founded();
    const { db, clock, counterKey } = test.context;
    const context = { db, clock, ...locals.membership, recentSignIn: true };
    const link = await invite({ ...context, counterKey }, { member: sam });
    if (!link.ok) throw new Error('Not invited');
    const account = await createTestAccount(test.context.auth, {
      email: `sam-${crypto.randomUUID()}@example.org`,
      password,
    });
    await db.$client.query('update auth.accounts set email_verified = true where id = $1', [
      account,
    ]);
    expect(await acceptInvitation({ db, clock, queue }, account, link.token)).toMatchObject({
      ok: true,
    });
    expect(await unlinkAccount({ ...context, queue }, { member: sam })).toEqual({ ok: true });
    expect(await opened(locals, sam)).toBe(403);
    expect(await deleted(locals, householdId, sam)).toBe(403);
    const household = await viewHousehold(context);
    expect(household.ok && household.members.map(({ name }) => name)).toEqual(['Robin', 'Sam']);
  });

  it('says that another guardian has a say, and deletes nothing (ADR-0029)', async () => {
    const { locals, householdId } = await founded();
    const { db, clock } = test.context;
    const kim = await addChild(
      { db, clock, ...locals.membership, consentText: { text: 'I agree.', language: 'en' } },
      { name: 'Kim', birthDate: '2016-03-01', consent: true },
    );
    if (!kim.ok) throw new Error('No Kim');
    await guardedByAnother(householdId, kim.memberId);
    expect(await opened(locals, kim.memberId)).toMatchObject({ guarded: true });
    expect(await deleted(locals, householdId, kim.memberId)).toEqual({
      status: 303,
      location: `/households/${householdId}/members/${kim.memberId}/delete`,
    });
    expect(await opened(locals, kim.memberId)).toMatchObject({ name: 'Kim' });
    // Once released, they can be asked to agree.
    const released = { ...locals, flags: { 'children-accounts': true } };
    const page = { name: 'Kim', guarded: true, asks: true };
    expect(await opened(released, kim.memberId)).toMatchObject({ ...page, asked: false });
    expect(await deleted(released, householdId, kim.memberId, { ask: 'yes' })).toEqual({
      ...{ status: 303, location: '/children?changed=request-asked' },
    });
    expect(await opened(released, kim.memberId)).toMatchObject({ ...page, asked: true });
  });
});

import {
  acceptInvitation,
  addAdult as addProfile,
  addChild,
  createHousehold,
  invite,
  leaveHousehold,
  membership,
} from '@householdr/application';
import { startWithTask } from '@householdr/application/testing';
import { createAuth } from '@householdr/auth';
import {
  createTestAccount,
  startTestHousehold,
  testSignInContext,
  startTestQueue,
} from '@householdr/auth/testing';
import { isActionFailure, isHttpError } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { actions, load } from './+page.server';

// A household's page maps what its members see to the page, or to a status (TEST-4), against a
// real database (TEST-11).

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

/** A household and its founding head, as the guard leaves them in the request (ADR-0017 §2). */
const founded = async () => {
  const accountId = await createTestAccount(test.context.auth, {
    email: `robin-${crypto.randomUUID()}@example.org`,
    password: 'correct horse battery staple',
  });
  const result = await createHousehold(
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
  if (!result.ok) throw new Error(`No household: ${result.error}`);
  const member = await membership(test.context, accountId, result.householdId);
  if (!member) throw new Error('Not a member');
  return { householdId: result.householdId, member };
};

const opened = async (locals: object, address = 'https://householdr.example.org/households/x') => {
  try {
    const url = new URL(address);
    return await load({ locals, url } as unknown as Parameters<typeof load>[0]);
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    throw thrown;
  }
};

/** The library of an instance whose operator set no TOTP keys (ADR-0017 §7). */
const keylessAuth = () =>
  createAuth({
    db: test.context.db,
    baseUrl: 'https://householdr.example.org',
    secret: test.secret,
  });

/** A head signed in with two factors, as the guard finds them once their account has a passkey. */
const withTwoFactor = ({ householdId, member }: Awaited<ReturnType<typeof founded>>) => ({
  householdId,
  member: { ...member, twoFactor: true },
});

/** Adds Mia, a child, with `membership`'s head as their guardian. */
const addMia = async (membership: Awaited<ReturnType<typeof founded>>, birthDate: string) => {
  const consentText = { text: 'I agree.', language: 'en' as const };
  const child = { name: 'Mia', birthDate, consent: true };
  const added = await addChild({ ...test.context, ...membership, consentText }, child);
  if (!added.ok) throw new Error('No Mia');
};

describe('a household’s page (ADR-0007 §1)', () => {
  it('shows the household’s name and members, and which one is you', async () => {
    const membership = await founded();
    const flags = { onboarding: true, 'two-factor': false };
    expect(await opened({ flags, membership })).toEqual({
      live: ['household'],
      name: 'Ash Lane',
      members: [
        {
          id: membership.member.id,
          name: 'Robin',
          role: 'head',
          account: null,
          askedAsHead: false,
          invitable: false,
          invitationDaysLeft: null,
          openable: true,
        },
      ],
      former: [],
      mayAddMembers: false,
      mayLeave: true,
      mayChangeSettings: false,
      mayStart: false,
      hasTasks: false,
      namedHead: null,
      askedAsHead: null,
      deletion: null,
      mayStepDown: true,
      // Robin signs in with a password alone in this test (ADR-0010 §3).
      needsTwoFactors: true,
      waitDays: null,
      twoFactorOffered: false,
      started: null,
      removed: false,
      deleted: false,
      proposed: false,
      answered: false,
      steppedDown: false,
      restored: false,
      you: membership.member.id,
      firstRound: false,
    });
  });

  it('offers leaving to anyone but a child (ADR-0010 §10)', async () => {
    const { householdId, member } = await founded();
    const child = { householdId, member: { ...member, role: 'child' as const } };
    expect(await opened({ flags: { onboarding: true }, membership: child })).toMatchObject({
      mayLeave: false,
    });
  });

  it('lets a head with two factors add members (ADR-0001 §2, ADR-0010 §3)', async () => {
    const membership = withTwoFactor(await founded());
    expect(await opened({ flags: { onboarding: true }, membership })).toMatchObject({
      mayAddMembers: true,
    });
  });

  it('lets a head start it while in setup, then says when the first plan comes (ADR-0007 §3)', async () => {
    const membership = withTwoFactor(await founded());
    const locals = { flags: { onboarding: true }, membership };
    expect(await opened(locals)).toMatchObject({ mayStart: true, hasTasks: false, started: null });
    const { db, clock } = test.context;
    await startWithTask({ db, clock, ...membership }, 'week start');
    // The test clock reads Thursday 8 October 2026: the first plan is for the week of 12 October,
    // drafted on Saturday 10 October at 00:00 and published on Sunday 11 October at 12:00.
    expect(
      await opened(locals, 'https://householdr.example.org/households/x?started'),
    ).toMatchObject({
      mayStart: false,
      started: {
        week: '2026-10-12',
        draftAt: Date.parse('2026-10-09T22:00:00Z'),
        publishAt: Date.parse('2026-10-11T10:00:00Z'),
        timeZone: 'Europe/Brussels',
      },
    });
    // Only right after starting.
    expect(await opened(locals)).toMatchObject({ mayStart: false, started: null });
  });

  it('leads to the insights once released and started (ADR-0052 §1, CODE-20)', async () => {
    const membership = await founded();
    const flags = { onboarding: true, insights: true };
    expect(await opened({ flags, membership })).toMatchObject({ insights: false });
    // The clock reads 8 October 2026: before its first week, and in one.
    for (const week of ['2026-10-12', '2026-09-28']) {
      await startTestHousehold(test.context.db, membership.householdId, week);
      expect(await opened({ flags, membership })).toMatchObject({ insights: true });
    }
    const off = { ...flags, insights: false };
    expect(await opened({ flags: off, membership })).toMatchObject({ insights: false });
  });

  it('leads a head with two factors to approval, once released, started and with a child (ADR-0006 §4)', async () => {
    const membership = withTwoFactor(await founded());
    const flags = { onboarding: true, 'child-approval': true };
    expect(await opened({ flags, membership })).toMatchObject({ mayApprove: false });
    await addMia(membership, '2016-03-01');
    expect(await opened({ flags, membership })).toMatchObject({ mayApprove: false });
    await startTestHousehold(test.context.db, membership.householdId, '2026-10-12');
    expect(await opened({ flags, membership })).toMatchObject({ mayApprove: true });
    const off = { ...flags, 'child-approval': false };
    expect(await opened({ flags: off, membership })).toMatchObject({ mayApprove: false });
    const oneFactor = { ...membership, member: { ...membership.member, twoFactor: false } };
    expect(await opened({ flags, membership: oneFactor })).toMatchObject({ mayApprove: false });
  });

  it('is not found until onboarding’s flag is on (CODE-20), or outside a household', async () => {
    const membership = await founded();
    expect(await opened({ flags: { onboarding: false }, membership })).toBe(404);
    expect(await opened({ flags: { onboarding: true }, membership: null })).toBe(404);
  });

  it('is forbidden to a member who can’t view it', async () => {
    const { householdId, member } = await founded();
    const profile = { ...member, hasAccount: false };
    const locals = { flags: { onboarding: true }, membership: { householdId, member: profile } };
    expect(await opened(locals)).toBe(403);
  });
});

describe('who a household’s page offers to invite (ADR-0010 §5)', () => {
  it('is a member without an account, unless a link of theirs still works', async () => {
    const membership = withTwoFactor(await founded());
    const context = { ...test.context, ...membership };
    const kim = await addProfile(context, { name: 'Kim' });
    if (!kim.ok) throw new Error('No profile');
    const locals = { flags: { onboarding: true }, membership };
    const listed = async () => {
      const page = await opened(locals);
      return typeof page === 'object' ? page.members.find(({ id }) => id === kim.memberId) : page;
    };
    expect(await listed()).toMatchObject({ invitable: true, invitationDaysLeft: null });
    await invite(context, { member: kim.memberId });
    expect(await listed()).toMatchObject({ invitable: true, invitationDaysLeft: 7 });
  });

  it('is a child of the consent age only while children’s accounts are released (CODE-20)', async () => {
    const membership = withTwoFactor(await founded());
    const off = { flags: { onboarding: true, 'children-accounts': false }, membership };
    const on = { flags: { onboarding: true, 'children-accounts': true }, membership };
    // Belgium's age is 13, and the clock says 2026.
    await addMia(membership, '2012-03-01');
    expect(await opened(off)).toMatchObject({ members: [{}, { invitable: false }] });
    expect(await opened(on)).toMatchObject({ members: [{}, { invitable: true }] });
  });
});

/** Sends the form that answers the last head's naming with `answer`. */
const answerHeadRole = async (locals: object, answer: string) => {
  const body = new FormData();
  body.set('answer', answer);
  const request = new Request('https://householdr.example.org/', { method: 'POST', body });
  try {
    return await actions.answerHeadRole({ locals, request } as unknown as Parameters<
      typeof actions.answerHeadRole
    >[0]);
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    throw thrown;
  }
};

describe('a member the last head named head (ADR-0018 §2, clarification)', () => {
  /** Robin, the last head, leaves Ash Lane naming Alex, who accepted an invitation, head. */
  const named = async () => {
    const head = withTwoFactor(await founded());
    const context = { ...test.context, ...head };
    const profile = await addProfile(context, { name: 'Alex' });
    if (!profile.ok) throw new Error('No profile');
    const link = await invite(context, { member: profile.memberId });
    if (!link.ok) throw new Error('No link');
    const alex = await createTestAccount(test.context.auth, {
      email: `alex-${crypto.randomUUID()}@example.org`,
      password: 'correct horse battery staple',
    });
    await acceptInvitation({ ...test.context, queue }, alex, link.token);
    await leaveHousehold(context, { shownAs: 'name', successor: profile.memberId });
    const member = await membership(test.context, alex, head.householdId);
    if (!member) throw new Error('Not a member');
    return { householdId: head.householdId, member };
  };
  const flags = { onboarding: true, 'two-factor': false };

  it('asks them whether they take it on, and to set up two factors', async () => {
    const membership = await named();
    expect(await opened({ flags, membership })).toMatchObject({
      namedHead: { mayDecline: false },
      needsTwoFactors: true,
      waitDays: null,
    });
  });

  it('says so where two-factor isn’t offered, for want of keys (ADR-0010 §3)', async () => {
    const membership = await named();
    const { auth } = test.context;
    test.context.auth = keylessAuth();
    const on = { ...flags, 'two-factor': true };
    const keyless = await opened({ flags: on, membership }).finally(() => {
      test.context.auth = auth;
    });
    expect(await opened({ flags: on, membership })).toMatchObject({ twoFactorOffered: true });
    // Nor while its flag is off (CODE-20).
    expect(await opened({ flags, membership })).toMatchObject({ twoFactorOffered: false });
    expect(keyless).toMatchObject({ needsTwoFactors: true, twoFactorOffered: false });
  });

  it('takes it on, and says so', async () => {
    const membership = await named();
    // The only adult with an account can't decline it.
    const refused = await answerHeadRole({ flags, membership }, 'decline');
    expect(isActionFailure(refused) && refused).toMatchObject({
      status: 409,
      data: { headProblem: 'only-adult' },
    });
    expect(await answerHeadRole({ flags, membership }, 'take on')).toEqual({
      answered: 'took on',
    });
    expect(await opened({ flags, membership })).toMatchObject({ namedHead: null });
    // Asked once only.
    expect(await answerHeadRole({ flags, membership }, 'take on')).toBe(403);
  });

  it('refuses what isn’t an answer', async () => {
    const membership = await named();
    const refused = await answerHeadRole({ flags, membership }, 'maybe');
    expect(isActionFailure(refused) && refused).toMatchObject({
      status: 400,
      data: { headProblem: 'invalid' },
    });
  });
});

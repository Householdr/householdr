import { addAdult, addChild, createHousehold, membership } from '@householdr/application';
import { keptConsents, onlyGuardian, whileThey } from '@householdr/application/testing';
import {
  createTestAccount,
  passkeyInsteadOfPassword,
  testSignInContext,
} from '@householdr/auth/testing';
import { isActionFailure, isHttpError } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { m } from '#lib/paraglide/messages.js';
import { inLanguage } from '#lib/testing.js';
import { actions, load } from './+page.server';

// A member's page maps what may be done for them to the page, and its forms to the use cases and
// their problems (TEST-4), against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(test.context) }));
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

/** Ash Lane, founded by Robin, a head with two factors, with Sam, a profile without an account. */
const founded = async () => {
  const accountId = await createTestAccount(test.context.auth, {
    email: `robin-${crypto.randomUUID()}@example.org`,
    password: 'correct horse battery staple',
  });
  const { db, clock } = test.context;
  const created = await createHousehold(
    {
      db,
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
  const sam = await addAdult({ db, clock, householdId, member: head }, { name: 'Sam' });
  if (!sam.ok) throw new Error('No Sam');
  const locals = {
    flags: { onboarding: true, 'children-accounts': false },
    session: { accountId },
    membership: { householdId, member: head },
  };
  return { locals, householdId, robin: head.id, sam: sam.memberId };
};

/** Makes another account the only guardian of child `child`, as if it had added them. */
const guardedByAnother = async (householdId: string, child: string) => {
  const account = await createTestAccount(test.context.auth, {
    email: `alex-${crypto.randomUUID()}@example.org`,
    password: 'correct horse battery staple',
  });
  await onlyGuardian(test.context.db, { householdId, child, account });
};

/** What the route does, or the status it ends in. */
const outcome = async <T>(work: () => Promise<T>) => {
  try {
    const result = await work();
    return isActionFailure(result) ? { status: result.status, data: result.data } : result;
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    throw thrown;
  }
};

const opened = (locals: object, member: string, search = '') => {
  const url = new URL(`https://householdr.example.org/${search}`);
  const event = { locals, params: { member }, url };
  return outcome(() => load(event as unknown as Parameters<typeof load>[0]));
};

/** Sends the form of action `name` on the page of `member`. */
const send = (
  name: keyof typeof actions,
  locals: object,
  member: string,
  fields: Record<string, string> = {},
) => {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.set(key, value);
  const url = new URL('https://householdr.example.org/');
  const request = new Request(url, { method: 'POST', body });
  const event = { locals, params: { member }, request, url };
  return outcome<unknown>(() =>
    actions[name](event as unknown as Parameters<(typeof actions)['correct']>[0]),
  );
};

const sent = (locals: object, member: string, fields: Record<string, string>) =>
  send('correct', locals, member, fields);

describe('correcting a profile (ADR-0012 §6)', () => {
  it('shows a member their own name to correct, and saves it', async () => {
    const { locals, robin } = await founded();
    expect(await opened(locals, robin)).toEqual({
      household: 'Ash Lane',
      member: {
        ...{ name: 'Robin', role: 'head', account: null, askedAsHead: false },
        ...{ invitable: false, invitationDaysLeft: null },
      },
      correction: {
        profile: { name: 'Robin', role: 'head', birthDate: null, version: 1 },
        ...{ details: false, others: null },
      },
      own: true,
      usualDays: true,
      headProposal: null,
      proposable: false,
      removable: false,
      deletable: false,
      account: null,
      accountToLink: false,
      device: null,
      firstRound: null,
      ...{ unlinked: false, linked: false },
    });
    expect(await sent(locals, robin, { name: 'Rob', version: '1' })).toEqual({ saved: true });
    expect(await opened(locals, robin)).toMatchObject({
      correction: { profile: { name: 'Rob', version: 2 } },
    });
  });

  it('keeps the sentence shown with the consent when a head makes a profile a child’s (ADR-0010 §9)', async () => {
    const { locals, householdId, sam } = await founded();
    const fields = { name: 'Sam', role: 'child', birthDate: '2016-03-01', version: '1' };
    expect(
      await sent(locals, sam, { ...fields, consent: 'on', 'shown-in': 'en', text: 'Mine' }),
    ).toEqual({
      saved: true,
    });
    expect(await opened(locals, sam)).toMatchObject({
      correction: { profile: { role: 'child', birthDate: '2016-03-01' }, details: true },
      own: false,
      deletable: true,
    });
    expect(await keptConsents(test.context.db, householdId)).toMatchObject([
      {
        text: 'I have parental responsibility for this child, and I want them to have a child’s profile.',
        language: 'en',
      },
    ]);
  });

  it('keeps that sentence in the language the page was in, also once they read in another (ADR-0010 §9)', async () => {
    const { locals, householdId, sam } = await founded();
    const fields = { name: 'Sam', role: 'child', birthDate: '2016-03-01', version: '1' };
    const ticked = { ...fields, consent: 'on' };
    expect(await sent(locals, sam, ticked)).toBe(400);
    // They chose Dutch in another tab while this page was open in English.
    await inLanguage('nl', () => sent(locals, sam, { ...ticked, 'shown-in': 'en' }));
    expect(await keptConsents(test.context.db, householdId)).toMatchObject([
      { text: m['profile.child-consent']({}, { locale: 'en' }), language: 'en' },
    ]);
  });

  it('offers a guardian to set up the child’s own device, once released (ADR-0010 §7, CODE-20)', async () => {
    const { locals, householdId, sam } = await founded();
    const { db, clock } = test.context;
    // The second factor that a head needs: a passkey that no device holds.
    await passkeyInsteadOfPassword(test.context, locals.session.accountId);
    const kim = await addChild(
      { db, clock, ...locals.membership, consentText: { text: 'I agree.', language: 'en' } },
      { name: 'Kim', birthDate: '2016-03-01', consent: true },
    );
    if (!kim.ok) throw new Error('No Kim');
    const ofAge = clock
      .now()
      .toZonedDateTimeISO('UTC')
      .subtract({ years: 17 })
      .toPlainDate()
      .toString();
    const released = { ...locals, flags: { onboarding: true, 'children-accounts': true } };
    expect(await opened(released, kim.memberId)).toMatchObject({ device: 'set-up' });
    expect(await opened(released, sam)).toMatchObject({ device: null });
    // From the consent age, it says why not (§9).
    const lee = await addChild(
      { db, clock, ...locals.membership, consentText: { text: 'I agree.', language: 'en' } },
      { name: 'Lee', birthDate: ofAge, consent: true },
    );
    if (!lee.ok) throw new Error('No Lee');
    const nothingToSetUp = { device: 'consent-age' };
    expect(await opened(released, lee.memberId)).toMatchObject(nothingToSetUp);
    expect(await opened(locals, lee.memberId)).toMatchObject({ device: null });
    expect(await opened(locals, kim.memberId)).toMatchObject({ device: null });
    await guardedByAnother(householdId, kim.memberId);
    expect(await opened(released, kim.memberId)).toMatchObject({ device: null });
  });

  it('keeps what was entered when it is refused, with each problem', async () => {
    const { locals, sam } = await founded();
    expect(
      await sent(locals, sam, { name: ' ', role: 'child', birthDate: '', version: '1' }),
    ).toEqual({
      status: 400,
      data: {
        values: { name: ' ', role: 'child', birthDate: '', consent: false, version: 1 },
        problems: ['name', 'birthDate', 'consent'],
      },
    });
  });

  it('keeps what was entered at the current version, and shows the profile now, after a conflict', async () => {
    const { locals, sam } = await founded();
    await sent(locals, sam, { name: 'Samuel', role: 'adult', version: '1' });
    expect(await sent(locals, sam, { name: 'Sammy', role: 'adult', version: '1' })).toEqual({
      status: 409,
      data: {
        values: { name: 'Sammy', role: 'adult', birthDate: '', consent: false, version: 2 },
        current: { name: 'Samuel', role: 'adult', birthDate: null, version: 2 },
      },
    });
  });

  it('is refused to whoever may correct nothing of it, and not found outside a household', async () => {
    const { locals, householdId, robin, sam } = await founded();
    const fields = { name: 'X', role: 'adult', version: '1' };
    const adult = {
      ...locals,
      membership: { householdId, member: { ...locals.membership.member, role: 'adult' } },
    };
    await whileThey({ ...test.context, ...locals.membership }, { role: 'adult' }, async () => {
      expect(await opened(adult, sam)).toBe(403);
      expect(await sent(adult, sam, fields)).toBe(403);
    });
    expect(await opened(locals, crypto.randomUUID())).toBe(404);
    expect(await sent(locals, 'Sam', fields)).toBe(404);
    const outside = { ...locals, membership: null };
    expect(await opened(outside, robin)).toBe(404);
    expect(await sent(outside, robin, fields)).toBe(404);
  });

  it('says that another guardian has a say, and keeps what was entered (ADR-0029)', async () => {
    const { locals, householdId } = await founded();
    const { db, clock } = test.context;
    const kim = await addChild(
      { db, clock, ...locals.membership, consentText: { text: 'I agree.', language: 'en' } },
      { name: 'Kim', birthDate: '2016-03-01', consent: true },
    );
    if (!kim.ok) throw new Error('No Kim');
    await guardedByAnother(householdId, kim.memberId);
    const fields = { name: 'Kimi', role: 'child', birthDate: '2016-03-01' };
    expect(await sent(locals, kim.memberId, { ...fields, version: '1' })).toEqual({
      status: 403,
      data: { values: { ...fields, consent: false, version: 1 }, guarded: true },
    });
  });

  it('asks the other guardians once released, and says when something is asked (ADR-0029)', async () => {
    const { locals, householdId } = await founded();
    const { db, clock } = test.context;
    const kim = await addChild(
      { db, clock, ...locals.membership, consentText: { text: 'I consent.', language: 'en' } },
      { name: 'Kim', birthDate: '2016-03-01', consent: true },
    );
    if (!kim.ok) throw new Error('No Kim');
    await guardedByAnother(householdId, kim.memberId);
    const released = { ...locals, flags: { onboarding: true, 'children-accounts': true } };
    const fields = { name: 'Kimi', role: 'child', birthDate: '2016-03-01', version: '1' };
    // Not before (CODE-20), nor while it is only saved.
    const refused = { status: 403, data: { guarded: true } };
    expect(await opened(locals, kim.memberId)).toMatchObject({
      correction: { others: null },
    });
    expect(await sent(locals, kim.memberId, { ...fields, ask: 'yes' })).toMatchObject(refused);
    expect(await sent(released, kim.memberId, fields)).toMatchObject(refused);
    expect(await opened(released, kim.memberId)).toMatchObject({
      correction: { others: { asked: false } },
    });
    const asking = () => sent(released, kim.memberId, { ...fields, ask: 'yes' });
    await expect(asking()).rejects.toMatchObject({
      ...{ status: 303, location: '/children?changed=request-asked' },
    });
    expect(await opened(released, kim.memberId)).toMatchObject({
      correction: { profile: { name: 'Kim' }, others: { asked: true } },
    });
    // Without a change, nothing is asked or saved, so the page says neither.
    const unchanged = { ...fields, name: 'Kim', ask: 'yes' };
    expect(await sent(released, kim.memberId, unchanged)).toEqual({ saved: false });
    // Again: the page says that something is asked already.
    await expect(asking()).rejects.toMatchObject({ status: 303 });
  });
});

describe('invitation links on a member’s page (ADR-0010 §5)', () => {
  it('makes a link to show once, then says for how many days it works', async () => {
    const { locals, sam } = await founded();
    expect(await send('invite', locals, sam)).toEqual({
      link: expect.stringMatching(
        /^https:\/\/householdr\.example\.org\/invitations\/[\w-]{43}$/,
      ) as string,
      // The same link as a QR code, for a phone in the same room.
      qr: { size: expect.any(Number) as number, path: expect.stringMatching(/^M\d/) as string },
    });
    expect(await opened(locals, sam)).toMatchObject({
      member: { invitable: true, invitationDaysLeft: 7 },
    });
  });

  it('is for a child of the consent age only while children’s accounts are released (CODE-20)', async () => {
    const { locals } = await founded();
    const { db, clock } = test.context;
    // Belgium's age is 13, and the clock says 2026.
    const mia = await addChild(
      { db, clock, ...locals.membership, consentText: { text: 'I agree.', language: 'en' } },
      { name: 'Mia', birthDate: '2012-03-01', consent: true },
    );
    if (!mia.ok) throw new Error('No Mia');
    const released = {
      ...locals,
      flags: { onboarding: true, 'children-accounts': true },
    };
    expect(await send('invite', locals, mia.memberId)).toMatchObject({ status: 404 });
    expect(await send('invite', released, mia.memberId)).toHaveProperty('link');
  });

  it('revokes a link, and refuses both to anyone but a head', async () => {
    const { locals, householdId, sam } = await founded();
    await send('invite', locals, sam);
    expect(await send('revokeInvitation', locals, sam)).toEqual({ revoked: true });
    expect(await opened(locals, sam)).toMatchObject({ member: { invitationDaysLeft: null } });
    const adult = { ...locals.membership.member, role: 'adult' };
    const asAdult = { ...locals, membership: { householdId, member: adult } };
    await whileThey({ ...test.context, ...locals.membership }, { role: 'adult' }, async () => {
      expect(await send('invite', asAdult, sam)).toBe(403);
      expect(await send('revokeInvitation', asAdult, sam)).toBe(403);
    });
  });

  it('says when a profile can’t be invited', async () => {
    const { locals, robin } = await founded();
    expect(await send('invite', locals, robin)).toMatchObject({
      status: 404,
      data: { notInvited: 'not-found' },
    });
  });

  it('says when the household made too many links within 24 hours (ADR-0017 §5)', async () => {
    const { locals, sam } = await founded();
    for (let link = 0; link < 20; link += 1) {
      expect(await send('invite', locals, sam)).toHaveProperty('link');
    }
    expect(await send('invite', locals, sam)).toMatchObject({
      status: 429,
      data: { notInvited: 'later' },
    });
  });
});

describe('a member’s page (ADR-0049 §6)', () => {
  it('is no page before its release, for reading or for sending (CODE-20)', async () => {
    const { locals, sam } = await founded();
    const off = { ...locals, flags: { onboarding: false } };
    expect(await opened(off, sam)).toBe(404);
    expect(await send('invite', off, sam)).toBe(404);
  });

  it('says what was just done on a page that led back to it', async () => {
    const { locals, sam } = await founded();
    expect(await opened(locals, sam, '?unlinked')).toMatchObject({ unlinked: true });
    expect(await opened(locals, sam, '?linked')).toMatchObject({ linked: true });
  });

  it('sends the browser of someone who isn’t a head nothing of what heads see (SEC-11)', async () => {
    const { locals, householdId, robin } = await founded();
    const adult = { ...locals.membership.member, role: 'adult' };
    const asAdult = { ...locals, membership: { householdId, member: adult } };
    expect(await opened(asAdult, robin)).toMatchObject({
      member: { account: null, askedAsHead: false, invitable: false, invitationDaysLeft: null },
      ...{ headProposal: null, proposable: false, removable: false, account: null },
    });
  });
});

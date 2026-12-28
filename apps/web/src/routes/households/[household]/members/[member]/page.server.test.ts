import { addAdult, addChild, createHousehold, membership } from '@householdr/application';
import { keptConsents, onlyGuardian } from '@householdr/application/testing';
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

// The page where a profile is corrected maps what may be corrected to the page, and its form to
// the use case and its problems (TEST-4), against a real database (TEST-11).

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
    flags: { 'children-accounts': false },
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

const opened = (locals: object, member: string) =>
  outcome(() => load({ locals, params: { member } } as unknown as Parameters<typeof load>[0]));

const sent = (locals: object, member: string, fields: Record<string, string>) => {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.set(key, value);
  const request = new Request('https://householdr.example.org/', { method: 'POST', body });
  return outcome(() =>
    actions.default({ locals, params: { member }, request } as unknown as Parameters<
      typeof actions.default
    >[0]),
  );
};

describe('correcting a profile (ADR-0012 §6)', () => {
  it('shows a member their own name to correct, and saves it', async () => {
    const { locals, robin } = await founded();
    expect(await opened(locals, robin)).toEqual({
      household: 'Ash Lane',
      profile: { name: 'Robin', role: 'head', birthDate: null, version: 1 },
      details: false,
      own: true,
      deletable: false,
      accountToLink: false,
      deviceToSetUp: false,
      hasConsentAge: false,
      ...{ guarded: false, asked: false },
    });
    expect(await sent(locals, robin, { name: 'Rob', version: '1' })).toEqual({ saved: true });
    expect(await opened(locals, robin)).toMatchObject({ profile: { name: 'Rob', version: 2 } });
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
      profile: { role: 'child', birthDate: '2016-03-01' },
      details: true,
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
    const released = { ...locals, flags: { 'children-accounts': true } };
    expect(await opened(released, kim.memberId)).toMatchObject({ deviceToSetUp: true });
    expect(await opened(released, sam)).toMatchObject({ deviceToSetUp: false });
    // From the consent age, it says why not (§9).
    const lee = await addChild(
      { db, clock, ...locals.membership, consentText: { text: 'I agree.', language: 'en' } },
      { name: 'Lee', birthDate: ofAge, consent: true },
    );
    if (!lee.ok) throw new Error('No Lee');
    const nothingToSetUp = { deviceToSetUp: false, hasConsentAge: true };
    expect(await opened(released, lee.memberId)).toMatchObject(nothingToSetUp);
    expect(await opened(locals, lee.memberId)).toMatchObject({ hasConsentAge: false });
    expect(await opened(locals, kim.memberId)).toMatchObject({ deviceToSetUp: false });
    await guardedByAnother(householdId, kim.memberId);
    expect(await opened(released, kim.memberId)).toMatchObject({ deviceToSetUp: false });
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
    expect(await opened(adult, sam)).toBe(403);
    expect(await sent(adult, sam, fields)).toBe(403);
    expect(await opened(locals, crypto.randomUUID())).toBe(404);
    expect(await sent(locals, 'Sam', fields)).toBe(404);
    const outside = { membership: null };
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
    const released = { ...locals, flags: { 'children-accounts': true } };
    const fields = { name: 'Kimi', role: 'child', birthDate: '2016-03-01', version: '1' };
    // Not before (CODE-20), nor while it is only saved.
    const refused = { status: 403, data: { guarded: true } };
    expect(await opened(locals, kim.memberId)).toMatchObject({ guarded: false });
    expect(await sent(locals, kim.memberId, { ...fields, ask: 'yes' })).toMatchObject(refused);
    expect(await sent(released, kim.memberId, fields)).toMatchObject(refused);
    expect(await opened(released, kim.memberId)).toMatchObject({ guarded: true, asked: false });
    const asking = () => sent(released, kim.memberId, { ...fields, ask: 'yes' });
    await expect(asking()).rejects.toMatchObject({
      ...{ status: 303, location: '/children?changed=request-asked' },
    });
    expect(await opened(released, kim.memberId)).toMatchObject({
      profile: { name: 'Kim' },
      ...{ guarded: true, asked: true },
    });
    // Without a change, nothing is asked or saved, so the page says neither.
    const unchanged = { ...fields, name: 'Kim', ask: 'yes' };
    expect(await sent(released, kim.memberId, unchanged)).toEqual({ saved: false });
    // Again: the page says that something is asked already.
    await expect(asking()).rejects.toMatchObject({ status: 303 });
  });
});

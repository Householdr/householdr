import { createHousehold, membership, viewHousehold } from '@householdr/application';
import { keptConsents, whileThey } from '@householdr/application/testing';
import { createTestAccount, testSignInContext } from '@householdr/auth/testing';
import { isActionFailure, isHttpError } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { m } from '#lib/paraglide/messages.js';
import { inLanguage } from '#lib/testing.js';
import * as adult from './adult/+page.server';
import * as child from './child/+page.server';

// The pages where a head adds an adult or a child map their forms to the use cases and their problems
// (TEST-4), against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(test.context) }));
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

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

/** A head signed in with two factors, as the guard finds them once their account has a passkey. */
const withTwoFactor = ({ householdId, member }: Awaited<ReturnType<typeof founded>>) => ({
  householdId,
  member: { ...member, twoFactor: true },
});

type Membership = Awaited<ReturnType<typeof founded>>;

/** What a route gives, or the status it ends in. */
const outcome = async <T>(work: () => Promise<T>) => {
  try {
    return await work();
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    throw thrown;
  }
};

/** Either page, whose events differ only in their route. */
interface Page {
  load: (event: never) => Promise<unknown>;
  actions: { default: (event: never) => Promise<unknown> };
}

/** Sends `fields` to the form of `page`. */
const sent = (page: Page, locals: object, fields: Record<string, string>) => {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.set(key, value);
  const request = new Request('https://householdr.example.org/', { method: 'POST', body });
  return outcome(() => page.actions.default({ locals, request } as never));
};
const addAdult = (locals: object, name: string) => sent(adult, locals, { name });
const addChild = (locals: object, fields: Record<string, string>) => sent(child, locals, fields);

const members = async (of: Membership) => {
  const household = await viewHousehold({ ...test.context, ...of });
  return household.ok ? household.members : [];
};

const kim = { name: 'Kim', birthDate: '2016-03-01', consent: 'on', 'shown-in': 'en' };

describe('the pages to add someone (ADR-0049 §6)', () => {
  it.each<[string, Page]>([
    ['an adult', adult],
    ['a child', child],
  ])('open for a head with two factors only, to add %s', async (_, page) => {
    const opened = (locals: object) => outcome(() => page.load({ locals } as never));
    const oneFactor = await founded();
    const head = withTwoFactor(oneFactor);
    const flags = { onboarding: true };
    expect(await opened({ flags, membership: head })).toEqual({
      household: 'Ash Lane',
      privacy: null,
    });
    // The instance's own policy, where there is one, for the head to pass on (ADR-0012 §9).
    vi.stubEnv('PRIVACY_URL', 'https://householdr.example.org/privacy');
    expect(await opened({ flags, membership: head })).toMatchObject({
      privacy: 'https://householdr.example.org/privacy',
    });
    vi.unstubAllEnvs();
    expect(await opened({ flags, membership: oneFactor })).toBe(403);
    const notHead = { ...head, member: { ...head.member, role: 'adult' } };
    expect(await opened({ flags, membership: notHead })).toBe(403);
    expect(await opened({ flags, membership: null })).toBe(404);
    expect(await opened({ flags: { onboarding: false }, membership: head })).toBe(404);
  });
});

describe('adding an adult (ADR-0007 §1, §2)', () => {
  it('adds an adult, and says who was added (ADR-0012 §9)', async () => {
    const membership = withTwoFactor(await founded());
    const locals = { flags: { onboarding: true }, membership };
    expect(await addAdult(locals, ' Sam ')).toEqual({ added: 'Sam' });
    expect(await members(membership)).toMatchObject([
      { name: 'Robin' },
      { name: 'Sam', role: 'adult' },
    ]);
  });

  it('keeps a name that isn’t valid in the form, and refuses anyone but a head', async () => {
    const membership = withTwoFactor(await founded());
    const refused = await addAdult({ flags: { onboarding: true }, membership }, 'x'.repeat(101));
    expect(isActionFailure(refused) && refused).toMatchObject({
      status: 400,
      data: { invalid: true, name: 'x'.repeat(101) },
    });
    const adult = { ...membership, member: { ...membership.member, role: 'adult' } };
    await whileThey({ ...test.context, ...membership }, { role: 'adult' }, async () => {
      expect(await addAdult({ flags: { onboarding: true }, membership: adult }, 'Sam')).toBe(403);
    });
    expect(await addAdult({ flags: { onboarding: false }, membership }, 'Sam')).toBe(404);
  });
});

describe('adding a child (ADR-0007 §2, ADR-0039 §2)', () => {
  it('adds a child, keeping the consent in the words the page showed (ADR-0010 §9)', async () => {
    const membership = withTwoFactor(await founded());
    const locals = { flags: { onboarding: true }, membership };
    expect(await addChild(locals, { ...kim, name: ' Kim ' })).toEqual({ added: 'Kim' });
    expect(await members(membership)).toMatchObject([
      { name: 'Robin' },
      { name: 'Kim', role: 'child' },
    ]);
    // In the language the page was in, at the time the test's clock tells.
    expect(await keptConsents(test.context.db, membership.householdId)).toEqual([
      {
        givenAt: new Date('2026-10-08T08:00:00Z'),
        text: m['household.child-consent'](),
        language: 'en',
      },
    ]);
    expect(m['household.child-consent']()).toBe(
      'I have parental responsibility for this child, and I want to add a profile for them.',
    );
  });

  it('keeps the consent in the language the page was in, also once they read in another (ADR-0010 §9)', async () => {
    const membership = withTwoFactor(await founded());
    const locals = { flags: { onboarding: true }, membership };
    const kept = () => keptConsents(test.context.db, membership.householdId);
    // They chose Dutch in another tab while this page was open in English.
    await inLanguage('nl', () => addChild(locals, kim));
    const inEnglish = { language: 'en', text: m['household.child-consent']({}, { locale: 'en' }) };
    expect(await kept()).toMatchObject([inEnglish]);
    // And the other way round.
    await addChild(locals, { ...kim, name: 'Noor', 'shown-in': 'nl' });
    expect(await kept()).toContainEqual(
      expect.objectContaining({
        language: 'nl',
        text: m['household.child-consent']({}, { locale: 'nl' }),
      }),
    );
  });

  it('keeps no consent from a page that doesn’t say its language', async () => {
    const membership = withTwoFactor(await founded());
    const locals = { flags: { onboarding: true }, membership };
    for (const language of ['', 'xx']) {
      expect(await addChild(locals, { ...kim, 'shown-in': language })).toBe(400);
    }
    expect(await keptConsents(test.context.db, membership.householdId)).toEqual([]);
  });

  it('keeps what was entered for a child, and says what needs changing', async () => {
    const membership = withTwoFactor(await founded());
    const locals = { flags: { onboarding: true }, membership };
    // 18 today in Brussels, by the test's clock; the box left empty.
    const refused = await addChild(locals, { name: ' ', birthDate: '2008-10-08' });
    expect(isActionFailure(refused) && refused).toMatchObject({
      status: 400,
      data: {
        problems: ['name', 'adult', 'consent'],
        values: { name: ' ', birthDate: '2008-10-08', consent: false },
      },
    });
    // Only a checkbox's own value counts as ticking it.
    const other = await addChild(locals, { ...kim, consent: 'true' });
    expect(isActionFailure(other) && other.data).toMatchObject({
      problems: ['consent'],
    });
    expect(await keptConsents(test.context.db, membership.householdId)).toEqual([]);
  });

  it('lets only a head with two factors add a child', async () => {
    const membership = await founded();
    expect(await addChild({ flags: { onboarding: true }, membership }, kim)).toBe(403);
    const head = withTwoFactor(membership);
    const adult = { ...head, member: { ...head.member, role: 'adult' } };
    await whileThey({ ...test.context, ...head }, { role: 'adult' }, async () => {
      expect(await addChild({ flags: { onboarding: true }, membership: adult }, kim)).toBe(403);
    });
    expect(await addChild({ flags: { onboarding: false }, membership: head }, kim)).toBe(404);
    expect(await keptConsents(test.context.db, head.householdId)).toEqual([]);
  });
});

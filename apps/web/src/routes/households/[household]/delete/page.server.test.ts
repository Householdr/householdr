import { createHousehold, membership } from '@householdr/application';
import { currentSession, signInWithPassword } from '@householdr/auth';
import { createTestAccount, testSignInContext } from '@householdr/auth/testing';
import { isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { load as householdLoad } from '../+page.server';
import { actions as stepping, load as stepDownLoad } from '../step-down/+page.server';
import { actions, load } from './+page.server';

// The page to delete the household maps where that stands, and agreeing to it or cancelling it, to
// the page, a redirect or a refusal (TEST-4), against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(test.context) }));
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

const password = 'correct horse battery staple';

/**
 * Ash Lane, founded by Robin, signed in `minutesAgo` minutes ago by the test clock, as a head with
 * two factors, and the same for Alex, whom it made head too, as the guard leaves them in the request.
 */
const founded = async (minutesAgo = 1) => {
  const email = `robin-${crypto.randomUUID()}@example.org`;
  const { db, auth, clock } = test.context;
  const accountId = await createTestAccount(auth, { email, password });
  const device = { address: '192.0.2.1', userAgent: 'Firefox' };
  const signedIn = await signInWithPassword(test.context, { email, password }, device);
  if (!signedIn.ok) throw new Error('Not signed in');
  const cookie = signedIn.cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`);
  const { session } = await currentSession(auth, new Headers({ cookie: cookie.join('; ') }));
  if (!session) throw new Error('No session');
  const at = new Date(clock.now().subtract({ minutes: minutesAgo }).epochMilliseconds);
  const sql = 'update auth.sessions set created_at = $1 where id = $2';
  await db.$client.query(sql, [at, session.id]);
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
  const robin = await membership(test.context, accountId, householdId);
  if (!robin) throw new Error('Not a member');
  const alex = crypto.randomUUID();
  const client = await db.$client.connect();
  try {
    // Set for the transaction, as every household's data is reached (ADR-0008 §9).
    await client.query('begin');
    await client.query("select set_config('householdr.household_id', $1, true)", [householdId]);
    await client.query(
      "insert into members (id, household_id, name, role) values ($1, $2, 'Alex', 'head')",
      [alex, householdId],
    );
    await client.query('commit');
  } finally {
    client.release();
  }
  const localsOf = (id: string) => ({
    flags: { onboarding: true, 'household-deletion': true },
    session,
    membership: { householdId, member: { ...robin, id, twoFactor: true } },
  });
  return { householdId, robin: localsOf(robin.id), alex: localsOf(alex) };
};

/** What `answer` gives; a redirect as where it goes, and an error as its status. */
const result = async (answer: () => unknown) => {
  try {
    return await answer();
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    if (isRedirect(thrown)) return `→ ${thrown.location}`;
    throw thrown;
  }
};

type Locals = Awaited<ReturnType<typeof founded>>['robin'];

const event = (locals: object, fields: Record<string, string> = {}) => {
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) body.set(name, value);
  return {
    locals,
    params: { household: 'h-1' },
    request: new Request('https://householdr.example.org/', { method: 'POST', body }),
    url: new URL('https://householdr.example.org/households/h-1'),
    cookies: { get: () => undefined },
  };
};

const page = (locals: object) =>
  result(() => load(event(locals) as unknown as Parameters<typeof load>[0]));
const agree = (locals: object, step?: string) =>
  result(() =>
    actions.agree(
      event(locals, step === undefined ? {} : { step }) as unknown as Parameters<
        typeof actions.agree
      >[0],
    ),
  );
const cancel = (locals: object) =>
  result(() => actions.cancel(event(locals) as unknown as Parameters<typeof actions.cancel>[0]));

const without = (locals: Locals, member: Partial<Locals['membership']['member']>) => ({
  ...locals,
  membership: { ...locals.membership, member: { ...locals.membership.member, ...member } },
});

describe('the page to delete the household (ADR-0012 §6, clarification)', () => {
  it('starts it, which the household’s page then asks the other head, who can close it', async () => {
    const { robin, alex } = await founded();
    const before = {
      household: 'Ash Lane',
      started: false,
      agreed: false,
      waitsFor: ['Alex'],
      step: 'start',
      confirm: false,
    };
    expect(await page(robin)).toEqual(before);
    expect(await agree(robin, 'start-closes')).toMatchObject({
      status: 409,
      data: { changed: true },
    });
    expect(await agree(robin)).toMatchObject({ status: 400, data: { changed: true } });
    expect(await agree(robin, 'start')).toEqual({ done: 'agreed' });
    expect(await page(robin)).toMatchObject({ started: true, agreed: true });
    const asked = event(alex) as unknown as Parameters<typeof householdLoad>[0];
    expect(await householdLoad(asked)).toMatchObject({ deletion: { agreed: false, mayAct: true } });
    expect(await page(alex)).toMatchObject({ waitsFor: [], step: 'confirm-closes' });
    expect(await agree(alex, 'confirm-closes')).toBe('→ /?closed');
  });

  it('lets another head cancel it', async () => {
    const { robin, alex } = await founded();
    await agree(robin, 'start');
    expect(await cancel(alex)).toEqual({ done: 'cancelled' });
    expect(await page(robin)).toMatchObject({ started: false, agreed: false });
  });

  it('asks to confirm it’s them first after an old sign-in, but not to cancel (ADR-0010 §6)', async () => {
    const { robin } = await founded(11);
    expect(await page(robin)).toMatchObject({ confirm: true });
    expect(await agree(robin, 'start')).toBe('→ /households/h-1/delete');
    expect(await cancel(robin)).toEqual({ done: 'cancelled' });
  });

  it('is only for heads with two factors', async () => {
    const { robin } = await founded();
    for (const locals of [
      without(robin, { role: 'adult' }),
      without(robin, { role: 'child' }),
      without(robin, { twoFactor: false }),
    ]) {
      expect(await page(locals)).toBe(403);
      expect(await agree(locals, 'start')).toBe(403);
      expect(await cancel(locals)).toBe(403);
    }
  });

  it('is not found, nor shown on the household’s page, while its flag is off (CODE-20)', async () => {
    const { robin } = await founded();
    const off = { ...robin, flags: { ...robin.flags, 'household-deletion': false } };
    expect(await page(off)).toBe(404);
    expect(await agree(off, 'start')).toBe(404);
    expect(await cancel(off)).toBe(404);
    // As when the flag goes off again once a deletion has started.
    await agree(robin, 'start');
    const household = (locals: object) =>
      householdLoad(event(locals) as unknown as Parameters<typeof householdLoad>[0]);
    expect(await household(robin)).toMatchObject({ deletion: { agreed: true } });
    expect(await household(off)).toMatchObject({ deletion: null });
  });

  it('closes the household as the only head who hasn’t agreed steps down, who is told so', async () => {
    const { robin, alex } = await founded();
    await agree(robin, 'start');
    const stepsDown = event(alex, { expected: 'closes' });
    const shown = stepDownLoad(stepsDown as unknown as Parameters<typeof stepDownLoad>[0]);
    expect(await shown).toMatchObject({ expected: 'closes' });
    const answer = () =>
      stepping.default(stepsDown as unknown as Parameters<typeof stepping.default>[0]);
    expect(await result(answer)).toBe('→ /?closed');
  });
});

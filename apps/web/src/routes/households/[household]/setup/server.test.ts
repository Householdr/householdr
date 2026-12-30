import { addAdult, createHousehold, membership } from '@householdr/application';
import { startWithTask, whileThey } from '@householdr/application/testing';
import { createTestAccount, testSignInContext } from '@householdr/auth/testing';
import { isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { load } from '../+layout.server';
import { GET, POST } from './+server';

// Setting up resumes where the head left off (ADR-0007 §2, clarification): the endpoint that leads
// to its steps, and where it is, for their pages (TEST-4), against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(test.context) }));
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

/** What the guard leaves in the request of the head who founded a household (ADR-0017 §2). */
const inSetup = async () => {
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
  const { householdId } = result;
  const member = await membership(test.context, accountId, householdId);
  if (!member) throw new Error('Not a member');
  const head = { householdId, member: { ...member, twoFactor: true } };
  await addAdult({ ...test.context, ...head }, { name: 'Alex' });
  return { flags: { onboarding: true }, membership: head };
};
type Locals = Awaited<ReturnType<typeof inSetup>>;
const adult = ({ flags, membership: { householdId, member } }: Locals) => ({
  flags,
  membership: { householdId, member: { ...member, role: 'adult' as const } },
});

/** Where the endpoint leads within the household, or the status it refuses with. */
const outcome = async (respond: () => unknown) => {
  try {
    await respond();
  } catch (thrown) {
    if (isRedirect(thrown)) return thrown.location.replace(/^\/households\/[0-9a-f-]+/, '…');
    if (isHttpError(thrown)) return thrown.status;
    throw thrown;
  }
  throw new Error('It leads nowhere.');
};
const resumed = (locals: object) =>
  outcome(() => GET({ locals } as unknown as Parameters<typeof GET>[0]));
const finished = (locals: object, step?: string) => {
  const body = new FormData();
  if (step !== undefined) body.set('step', step);
  const request = new Request('https://householdr.example.org/', { method: 'POST', body });
  return outcome(() => POST({ locals, request } as unknown as Parameters<typeof POST>[0]));
};
const shown = (locals: object) => load({ locals } as unknown as Parameters<typeof load>[0]);

describe('setting up a household, step by step (ADR-0007 §2, clarification)', () => {
  it('leads to the page of the next step, and resumes there', async () => {
    const locals = await inSetup();
    expect(await resumed(locals)).toBe('…');
    for (const [step, page] of [
      ['2', '…/tasks/catalogue'],
      ['4', '…/shares'],
      ['6', '…/start'],
    ] as const) {
      expect(await finished(locals, step)).toBe(page);
      expect(await resumed(locals)).toBe(page);
    }
    expect(await shown(locals)).toEqual({
      alone: false,
      menu: false,
      setup: { next: 7, tasks: { calendar: false, alone: false } },
    });
  });

  it('is for heads: others are led to the household’s page, and finish nothing', async () => {
    const locals = await inSetup();
    await whileThey({ ...test.context, ...locals.membership }, { role: 'adult' }, async () => {
      expect(await resumed(adult(locals))).toBe('…');
      expect(await finished(adult(locals), '2')).toBe(403);
      expect(await shown(adult(locals))).toEqual({ alone: false, menu: true, setup: null });
    });
    for (const step of ['3', '7', 'two', undefined]) expect(await finished(locals, step)).toBe(400);
  });

  it('waits for a head without two factors, who has no menu either (ADR-0037 §1)', async () => {
    const locals = await inSetup();
    const { householdId, member } = locals.membership;
    const waiting = {
      ...locals,
      membership: { householdId, member: { ...member, twoFactor: false } },
    };
    expect(await shown(waiting)).toEqual({ alone: false, menu: false, setup: null });
    expect(await resumed(waiting)).toBe('…');
    expect(await finished(waiting, '2')).toBe(403);
    const { db, clock } = test.context;
    await startWithTask({ db, clock, ...locals.membership }, 'week start');
    expect(await shown(waiting)).toEqual({ alone: false, menu: true, setup: null });
  });

  it('is over once the household has started', async () => {
    const locals = await inSetup();
    const { db, clock } = test.context;
    await startWithTask({ db, clock, ...locals.membership }, 'week start');
    expect(await resumed(locals)).toBe('…');
    expect(await finished(locals, '4')).toBe('…');
    expect(await shown(locals)).toEqual({ alone: false, menu: true, setup: null });
  });

  it('is not there while onboarding is off, nor without a household (CODE-20)', async () => {
    const off = { ...(await inSetup()), flags: { onboarding: false } };
    const nowhere = { flags: { onboarding: true } };
    for (const locals of [off, nowhere]) {
      expect(await resumed(locals)).toBe(404);
      expect(await finished(locals, '2')).toBe(404);
      expect(await shown(locals)).toEqual({
        alone: false,
        menu: locals.flags.onboarding,
        setup: null,
      });
    }
  });
});

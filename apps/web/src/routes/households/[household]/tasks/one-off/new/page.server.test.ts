import { createHousehold, membership } from '@householdr/application';
import { whileThey } from '@householdr/application/testing';
import { createTestAccount, testSignInContext } from '@householdr/auth/testing';
import { isActionFailure, isHttpError } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { load as list } from '../../+page.server';
import { actions, load } from './+page.server';

// The page that adds a one-off task maps who may open it to a status, and its form to its result
// (TEST-4), against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(test.context) }));
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

/**
 * A household in Brussels and its founding head, as the guard leaves them in the request (ADR-0017
 * §2): with two factors, as after signing in with a passkey.
 */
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
  return { householdId: result.householdId, member: { ...member, twoFactor: true } };
};

type Membership = Awaited<ReturnType<typeof founded>>;
/** Opens the page, or gives the status it answers with. */
const opened = async (locals: object) => {
  try {
    return await load({ locals } as unknown as Parameters<typeof load>[0]);
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    throw thrown;
  }
};

/** The household's tasks, as its list has them. */
const listed = async (membership: Membership) => {
  const url = new URL('https://householdr.example.org/');
  return await list({
    locals: { membership, flags: { 'task-list-import': false } },
    url,
  } as unknown as Parameters<typeof list>[0]);
};

/** Sends the form that adds a one-off task, with `fields`. */
const add = async (locals: object, fields: Record<string, string>) => {
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) body.set(name, value);
  const request = new Request('https://householdr.example.org/', { method: 'POST', body });
  type Event = Parameters<typeof actions.add>[0];
  try {
    return await actions.add({ locals, request } as unknown as Event);
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    throw thrown;
  }
};

const shelf = {
  name: 'Fix the shelf',
  duration: '30',
  date: '2026-10-14',
  deadline: '',
  onMiss: 'roll over',
};

const asAdult = ({ householdId, member }: Membership) => ({
  householdId,
  member: { ...member, role: 'adult' },
});

describe('the page to add a one-off task (ADR-0049 §1, ADR-0004 §4, ADR-0006 §3)', () => {
  it('shows every member with an account the days it can be on', async () => {
    const head = await founded();
    for (const membership of [head, asAdult(head)]) {
      expect(await opened({ membership })).toEqual({
        household: 'Ash Lane',
        starts: { earliest: '2026-10-08', latest: '2027-10-08' },
        you: head.member.id,
      });
    }
  });

  it('lets every member with an account add one, which the list has by date', async () => {
    const head = await founded();
    const adult = asAdult(head);
    expect(await add({ membership: adult }, shelf)).toEqual({
      added: {
        name: 'Fix the shelf',
        from: '2026-10-12',
        to: '2026-10-18',
        place: { in: 'none' },
      },
    });
    expect(
      await add(
        { membership: head },
        { ...shelf, name: 'Post the parcel', date: '2026-10-09', deadline: '2026-10-16' },
      ),
    ).toMatchObject({
      added: { name: 'Post the parcel', from: '2026-10-08', to: '2026-10-16' },
    });
    expect(await listed(head)).toMatchObject({
      oneOffs: [
        {
          name: 'Post the parcel',
          date: '2026-10-09',
          deadline: '2026-10-16',
          done: false,
        },
        { name: 'Fix the shelf', date: '2026-10-14', deadline: undefined },
      ],
    });
  });

  it('keeps what was typed in the form, and names the fields that won’t do (UI-10)', async () => {
    const membership = await founded();
    const typed = { ...shelf, name: ' ', date: '2026-10-07', deadline: '2026-10-01' };
    const refused = await add({ membership }, typed);
    expect(isActionFailure(refused) && refused).toMatchObject({
      status: 400,
      data: { invalid: ['name', 'date', 'deadline'], values: typed },
    });
  });

  it('is forbidden to a profile without an account', async () => {
    const { householdId, member } = await founded();
    const membership = { householdId, member: { ...member, hasAccount: false } };
    await whileThey({ ...test.context, householdId, member }, { hasAccount: false }, async () => {
      expect(await opened({ membership })).toBe(403);
      expect(await add({ membership }, shelf)).toBe(403);
    });
  });

  it('is not found outside a household', async () => {
    expect(await opened({ membership: null })).toBe(404);
    expect(await add({ membership: null }, shelf)).toBe(404);
  });
});

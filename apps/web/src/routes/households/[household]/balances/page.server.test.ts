import {
  addAdult,
  addTask,
  createHousehold,
  draftPlan,
  membership,
  publishPlan,
  removeMember,
  settlePlanWeek,
} from '@householdr/application';
import { settableClock, settableFlags } from '@householdr/application/testing';
import {
  createTestAccount,
  idleQueue,
  startTestHousehold,
  testSignInContext,
} from '@householdr/auth/testing';
import { isHttpError } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { load } from './+page.server';

// The balances page maps every member's balance and its history to the page, or to a status
// (TEST-4), against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(test.context) }));
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

/**
 * Ash Lane in Brussels, founded by Robin, a head with two factors, with vacuuming on Wednesdays:
 * the week of Monday 12 October 2026 is published, and once it is over, settled with nobody having
 * vacuumed, by what was done if `owedByDone`. With `sam`, Sam is a member that week too, removed once it is settled.
 */
const settled = async ({ sam = false, owedByDone = false } = {}) => {
  const accountId = await createTestAccount(test.context.auth, {
    email: `robin-${crypto.randomUUID()}@example.org`,
    password: 'correct horse battery staple',
  });
  const { db } = test.context;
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
  if (!created.ok) throw new Error(`No household: ${created.error}`);
  const { householdId } = created;
  const member = await membership(test.context, accountId, householdId);
  if (!member) throw new Error('Not a member');
  const head = { householdId, member: { ...member, twoFactor: true } };
  // Thursday 8 October 2026.
  const clock = settableClock(Temporal.Instant.from('2026-10-08T08:00:00Z'));
  const added = sam ? await addAdult({ db, clock, ...head }, { name: 'Sam' }) : null;
  await addTask(
    { db, clock, ...head },
    { name: 'Vacuum', duration: 30, frequency: 'weekly', start: '2026-10-14', onMiss: 'roll over' },
  );
  await startTestHousehold(db, householdId, '2026-10-12');
  const scheduler = { db, clock, householdId, member: 'scheduler' as const };
  await draftPlan(scheduler, { week: '2026-10-12' });
  await publishPlan(scheduler, { week: '2026-10-12' });
  // Monday 19 October in Brussels: the week is over.
  clock.advance({ hours: 11 * 24 });
  const flags = settableFlags({ 'owed-by-done': owedByDone });
  await settlePlanWeek({ ...scheduler, flags }, { week: '2026-10-12' });
  if (added?.ok) {
    await removeMember(
      { db, clock, queue: idleQueue, ...head, recentSignIn: true },
      { member: added.memberId },
    );
  }
  return { ...head, sam: added?.ok ? added.memberId : null };
};

const opened = async (locals: object, { search = '', owedByDone = false } = {}) => {
  const url = new URL(`https://householdr.example.org/${search}`);
  try {
    return await load({
      locals: { flags: { 'owed-by-done': owedByDone }, ...locals },
      url,
    } as unknown as Parameters<typeof load>[0]);
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    throw thrown;
  }
};

describe('the balances page (ADR-0002 §6)', () => {
  it('shows every member’s balance and what each settled week changed it by, for any member', async () => {
    const head = await settled();
    const expected = {
      rebalance: 'normal',
      members: [
        {
          id: head.member.id,
          name: 'Robin',
          balance: -30,
          history: [{ kind: 'settlement', start: '2026-10-12', last: '2026-10-18', change: -30 }],
        },
      ],
      former: [],
      comeToZero: false,
      mayCorrect: true,
      you: head.member.id,
      deleted: false,
      corrected: false,
    };
    const membership = { householdId: head.householdId, member: head.member };
    expect(await opened({ membership })).toEqual(expected);
    const adult = { ...membership, member: { ...head.member, role: 'adult' as const } };
    expect(await opened({ membership: adult })).toEqual({ ...expected, mayCorrect: false });
  });

  it('says that the balances come to zero while they do, once released (ADR-0040 §2)', async () => {
    const before = await settled();
    const zero = await settled({ owedByDone: true });
    const on = { owedByDone: true };
    expect(await opened({ membership: before }, on)).toMatchObject({ comeToZero: false });
    expect(await opened({ membership: zero }, on)).toMatchObject({ comeToZero: true });
    expect(await opened({ membership: zero })).toMatchObject({ comeToZero: false });
  });

  it('shows a former member’s frozen balance after the members’ (ADR-0005 §4)', async () => {
    const head = await settled({ sam: true });
    expect(await opened({ membership: head })).toMatchObject({
      members: [{ name: 'Robin', balance: -15 }],
      former: [
        {
          id: null,
          name: null,
          balance: -15,
          history: [{ kind: 'settlement', start: '2026-10-12', last: '2026-10-18', change: -15 }],
        },
      ],
    });
  });

  it('has the id of a former member’s profile for a head who may delete it, never for another member (ADR-0012 §6)', async () => {
    // They never had an account, so a head may delete their profile.
    const { sam, ...head } = await settled({ sam: true });
    const former = (deletes: string | null) => ({ former: [{ id: null, name: null, deletes }] });
    expect(sam).not.toBeNull();
    expect(await opened({ membership: head })).toMatchObject(former(sam));
    const adult = { ...head, member: { ...head.member, role: 'adult' as const } };
    expect(await opened({ membership: adult })).toMatchObject(former(null));
    // Right after deleting it, the page says so.
    expect(await opened({ membership: head }, { search: '?deleted' })).toMatchObject({
      deleted: true,
    });
  });

  it('is not found outside a household', async () => {
    expect(await opened({ membership: null })).toBe(404);
  });

  it('is forbidden to a profile without an account (ADR-0018 §4)', async () => {
    const head = await settled();
    const profile = { ...head, member: { ...head.member, hasAccount: false } };
    expect(await opened({ membership: profile })).toBe(403);
  });
});

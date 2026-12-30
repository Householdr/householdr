import {
  activityLog,
  comparisons,
  invitations,
  members,
  type Database,
  type Transaction,
} from '@householdr/db';
import { startTestQueue, testDatabase } from '@householdr/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { answerFirstRound } from '../burdens/first-round';
import { planningOf } from '../plans/planning';
import { plannedHousehold } from '../plans/testing';
import { lockWaits } from '../testing';
import { correctProfile } from './correct-profile';
import { endMembership } from './end-membership';
import { becomeAdult } from './head-proposals';
import { invite } from './invitations';
import { removeMember } from './remove-member';
import { inviteAgain, unlinkAccount } from './unlink-account';

// What a head does to a member counts their role as it is when it happens, not as it was when their
// request came in (ADR-0017 §2, TEST-10), on a real database (TEST-11).

let db: Database;
let close: () => Promise<void>;
let queue: Awaited<ReturnType<typeof startTestQueue>>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
  queue = await startTestQueue(db);
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await close();
});

/** Robin and Sam, both heads, Alex with an account, and Kim and child Mo without one. */
const household = async () => {
  const h = await plannedHousehold(db, { started: '2026-10-05' });
  const tasks = [
    await h.task('Dishes', 20, 'daily', '2026-10-08'),
    await h.task('Windows', 30, 'daily', '2026-10-08'),
  ];
  const [, kim, mo] = await h.inIt((tx) =>
    tx
      .insert(members)
      .values([
        { householdId: h.householdId, name: 'Sam', role: 'head' },
        { householdId: h.householdId, name: 'Kim', role: 'adult' },
        { householdId: h.householdId, name: 'Mo', role: 'child', birthDate: '2018-03-01' },
      ])
      .returning({ id: members.id }),
  );
  if (!kim || !mo) throw new Error('No profiles');
  return { ...h, tasks, kim: kim.id, mo: mo.id };
};
type Household = Awaited<ReturnType<typeof household>>;

/** What Robin does, as the guard found them when the request came in: a head. */
const actions: [string, (h: Household) => Promise<unknown>][] = [
  [
    'correcting a profile',
    (h) =>
      correctProfile(
        { ...h.head, consentText: { text: 'I agree.', language: 'en' } },
        {
          member: h.kim,
          name: 'Kit',
          role: 'adult',
          birthDate: undefined,
          consent: undefined,
          version: 1,
        },
      ),
  ],
  ['inviting', (h) => invite(h.head, { member: h.kim })],
  ['inviting again', (h) => inviteAgain({ ...h.head, recentSignIn: true }, { member: h.alex })],
  [
    'removing a member',
    (h) => removeMember({ ...h.head, queue, recentSignIn: true }, { member: h.alex }),
  ],
  [
    'unlinking an account',
    (h) => unlinkAccount({ ...h.head, queue, recentSignIn: true }, { member: h.alex }),
  ],
  [
    'playing a child’s first round',
    (h) => answerFirstRound(h.head, { member: h.mo, tasks: h.tasks, harder: h.tasks[0] }),
  ],
];

const changes: [string, (tx: Transaction, h: Household) => Promise<unknown>][] = [
  ['stops being a head', (tx, h) => becomeAdult(tx, h.robin)],
  [
    'leaves',
    async (tx, h) =>
      endMembership(
        tx,
        { householdId: h.householdId, planning: await planningOf(tx), now: h.clock.now() },
        h.robin,
        { showsName: true },
      ),
  ],
];

/** Everything these actions change in the household. */
const state = async (tx: Transaction) => [
  await tx.select().from(members).orderBy(members.id),
  await tx.select().from(invitations).orderBy(invitations.memberId),
  await tx.select().from(comparisons).orderBy(comparisons.id),
  await tx.select().from(activityLog).orderBy(activityLog.id),
];

describe.each(actions)('%s (ADR-0017 §2)', (_, act) => {
  it('is done by a head', async () => {
    expect(await act(await household())).toMatchObject({ ok: true });
  });

  it.each(changes)('is refused if the head %s before it happens', async (_change, change) => {
    const h = await household();
    const { result, before } = await h.inIt(async (tx) => {
      await planningOf(tx, { lock: true });
      const acting = act(h);
      // It came in, and waits for the household.
      await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(1);
      await change(tx, h);
      return { result: { acting }, before: await state(tx) };
    });
    expect(await result.acting).toEqual({ ok: false, error: 'not-allowed' });
    expect(await h.inIt(state)).toEqual(before);
  });
});

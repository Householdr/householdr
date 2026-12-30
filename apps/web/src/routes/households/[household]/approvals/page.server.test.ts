import {
  addChild,
  addTask,
  completeOccurrence,
  createHousehold,
  draftPlan,
  membership,
  publishPlan,
  viewPlan,
} from '@householdr/application';
import { settableClock, whileThey } from '@householdr/application/testing';
import { createTestAccount, startTestHousehold, testSignInContext } from '@householdr/auth/testing';
import { isActionFailure, isHttpError } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { actions, load } from './+page.server';

// The page where heads approve what children did maps the use cases' results to the page or a status
// (TEST-4), against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let clock: ReturnType<typeof settableClock>;
vi.mock('#lib/server/auth.js', () => ({
  authContext: () => Promise.resolve({ ...test.context, clock }),
}));
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

/**
 * Ash Lane, which Robin, a head with two factors, founded, with Kim, a child, and the dishes to do
 * every day of the week it started in. The clock reads Wednesday 14 October 2026.
 */
const household = async () => {
  const { auth, db } = test.context;
  clock = settableClock(Temporal.Instant.from('2026-10-12T08:00:00Z'));
  const accountId = await createTestAccount(auth, {
    email: `robin-${crypto.randomUUID()}@example.org`,
    password: 'correct horse battery staple',
  });
  const created = await createHousehold(
    {
      db,
      actor: { account: accountId, twoFactor: true },
      account: { id: accountId, managed: false, guardians: [] },
    },
    {
      ...{ name: 'Ash Lane', headName: 'Robin', country: 'BE', timeZone: 'Europe/Brussels' },
      ...{ language: 'en', weekStartDay: 1, adult: true },
    },
  );
  if (!created.ok) throw new Error(`No household: ${created.error}`);
  const { householdId } = created;
  const member = await membership({ db, clock }, accountId, householdId);
  if (!member) throw new Error('Not a member');
  const head = { db, clock, householdId, member: { ...member, twoFactor: true } };
  const kim = await addChild(
    { ...head, consentText: { text: 'I agree.', language: 'en' } },
    { name: 'Kim', birthDate: '2016-03-01', consent: true },
  );
  if (!kim.ok) throw new Error('No Kim');
  await addTask(head, { name: 'Dishes', duration: 20, frequency: 'daily', onMiss: 'lapse' });
  await startTestHousehold(db, householdId, '2026-10-12');
  const scheduler = { db, clock, householdId, member: 'scheduler' as const };
  await draftPlan(scheduler, { week: '2026-10-12' });
  await publishPlan(scheduler, { week: '2026-10-12' });
  clock.advance({ hours: 48 });
  return { head, kim: kim.memberId };
};
type Household = Awaited<ReturnType<typeof household>>;

/** Someone who can't approve it marks a task done for Kim, so it waits. */
const doneByKim = async ({ head, kim }: Household) => {
  const plan = await viewPlan(head);
  const items = plan.ok ? (plan.thisWeek?.members.flatMap((m) => m.assignments) ?? []) : [];
  const occurrence = items.find((item) => item.completable)?.occurrence;
  const without = { ...head, member: { ...head.member, twoFactor: false } };
  const done = await completeOccurrence(without, { occurrence, doers: [kim] });
  if (!done.ok) throw new Error(`Not done: ${done.error}`);
  return done.completionId;
};

const event = (
  { head }: Household,
  fields: Record<string, string> = {},
  { on = true, ...member }: { on?: boolean; role?: string; twoFactor?: boolean } = {},
) => {
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) body.set(name, value);
  const { householdId } = head;
  return {
    locals: {
      flags: { 'child-approval': on },
      membership: { householdId, member: { ...head.member, ...member } },
    },
    request: new Request('https://householdr.example.org/', { method: 'POST', body }),
  };
};

/** What `work` returns, or the status it answers with. */
const answer = async (work: () => unknown): Promise<unknown> => {
  try {
    const result = await work();
    return isActionFailure(result) ? { status: result.status, data: result.data } : result;
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    throw thrown;
  }
};
const opened = (e: object) => answer(() => load(e as Parameters<typeof load>[0]));
const sent = (action: keyof typeof actions, e: object) => answer(() => actions[action](e as never));

describe('the page where heads approve what children did (ADR-0006 §4)', () => {
  it('turns approval on for a child, shows what waits by day, and approves it', async () => {
    const h = await household();
    const set = (approval: string) => sent('set', event(h, { member: h.kim, approval }));
    expect(await set('on')).toEqual({ set: h.kim });
    const completion = await doneByKim(h);
    expect(await opened(event(h))).toEqual({
      children: [{ id: h.kim, name: 'Kim', needsApproval: true }],
      waiting: [
        {
          ...{ id: completion, task: 'Dishes', day: '2026-10-14', when: 'today', mayUndo: true },
          doers: [{ id: h.kim, name: 'Kim' }],
        },
      ],
      you: h.head.member.id,
    });
    expect(await sent('approve', event(h, { completion }))).toEqual({ done: 'approved' });
    expect(await opened(event(h))).toMatchObject({ waiting: [] });
    await doneByKim(h);
    expect(await set('off')).toEqual({ set: h.kim });
    expect(await opened(event(h))).toMatchObject({
      children: [{ needsApproval: false }],
      waiting: [],
    });
  });

  it('opens a task again that wasn’t done, within its week', async () => {
    const h = await household();
    await sent('set', event(h, { member: h.kim, approval: 'on' }));
    const [one, two] = [await doneByKim(h), await doneByKim(h)];
    expect(await sent('notDone', event(h, { completion: one }))).toEqual({ done: 'reopened' });
    // Undone already: by them, or someone else a moment before.
    const gone = { status: 409, data: { problem: 'not-found' } };
    expect(await sent('notDone', event(h, { completion: one }))).toEqual(gone);
    expect(await sent('approve', event(h, { completion: one }))).toEqual(gone);
    clock.advance({ hours: 7 * 24 });
    expect(await sent('notDone', event(h, { completion: two }))).toEqual({
      status: 409,
      data: { problem: 'week-over' },
    });
    expect(await sent('approve', event(h, { completion: two }))).toEqual({ done: 'approved' });
  });

  it('is there for heads with two factors only, and while it is released (CODE-20)', async () => {
    const h = await household();
    const fields = { member: h.kim, approval: 'on' };
    const everything = ({
      on,
      ...are
    }: {
      on?: boolean;
      role?: 'adult' | 'child';
      twoFactor?: boolean;
    }) =>
      whileThey(h.head, are, async () => [
        await opened(event(h, {}, { on, ...are })),
        await sent('set', event(h, fields, { on, ...are })),
      ]);
    expect(await everything({ role: 'adult' })).toEqual([403, 403]);
    expect(await everything({ role: 'child' })).toEqual([403, 403]);
    expect(await everything({ twoFactor: false })).toEqual([403, 403]);
    expect(await everything({ on: false })).toEqual([404, 404]);
    await sent('set', event(h, fields));
    const completion = await doneByKim(h);
    for (const action of ['approve', 'notDone'] as const) {
      expect(await sent(action, event(h, { completion }, { on: false }))).toBe(404);
      expect(await sent(action, event(h, { completion: 'x' }))).toBe(400);
    }
    expect(await sent('approve', event(h, { completion }, { twoFactor: false }))).toBe(403);
    expect(await sent('set', event(h, { member: h.kim, approval: 'maybe' }))).toBe(400);
  });

  it('shows and changes nothing of another household (ADR-0017 §2)', async () => {
    const h = await household();
    await sent('set', event(h, { member: h.kim, approval: 'on' }));
    const completion = await doneByKim(h);
    const other = await household();
    expect(await opened(event(other))).toMatchObject({
      children: [{ id: other.kim }],
      waiting: [],
    });
    expect(await sent('set', event(other, { member: h.kim, approval: 'off' }))).toBe(404);
    expect(await sent('approve', event(other, { completion }))).toMatchObject({ status: 409 });
  });
});

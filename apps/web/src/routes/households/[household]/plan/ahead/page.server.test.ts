import {
  addTask,
  createHousehold,
  draftPlan,
  membership,
  publishPlan,
} from '@householdr/application';
import { settableClock } from '@householdr/application/testing';
import { createTestAccount, startTestHousehold, testSignInContext } from '@householdr/auth/testing';
import { isActionFailure, isHttpError } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { actions, load } from './+page.server';

// The page where a task of a later week is marked done maps the use cases' results to the page or a
// status (TEST-4), against a real database (TEST-11).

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
 * Ash Lane, which Robin founded, with dishes to do every day of the week it started in, whose plan
 * is published, and windows to clean from the next. The clock reads Monday 12 October 2026.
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
  await addTask(head, { name: 'Dishes', duration: 20, frequency: 'daily', onMiss: 'lapse' });
  const windows = await addTask(head, {
    ...{ name: 'Windows', duration: 60, frequency: 'weekly' },
    ...{ start: '2026-10-21', onMiss: 'roll over' },
  });
  if (!windows.ok) throw new Error('No windows');
  await startTestHousehold(db, householdId, '2026-10-12');
  const scheduler = { db, clock, householdId, member: 'scheduler' as const };
  await draftPlan(scheduler, { week: '2026-10-12' });
  await publishPlan(scheduler, { week: '2026-10-12' });
  return { head, windows: windows.taskId };
};
type Household = Awaited<ReturnType<typeof household>>;

const event = ({ head }: Household, fields: [string, string][] = [], on = true) => {
  const body = new FormData();
  for (const [name, value] of fields) body.append(name, value);
  const { householdId, member } = head;
  return {
    locals: { flags: { 'do-ahead': on }, membership: { householdId, member } },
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
const sent = (h: Household, fields: [string, string][], on = true) =>
  answer(() => actions.default(event(h, fields, on) as never));

describe('the page where a task is done ahead (ADR-0002 §4, clarification)', () => {
  it('shows what can be done ahead, and marks it done', async () => {
    const h = await household();
    const you = h.head.member.id;
    expect(await opened(event(h))).toMatchObject({
      planned: true,
      tasks: [{ id: h.windows, name: 'Windows', date: '2026-10-21' }],
      members: [{ id: you, name: 'Robin' }],
      you,
    });
    const time = `${h.windows}@2026-10-21`;
    const fields: [string, string][] = [
      ['choice', time],
      ['doer', you],
    ];
    expect(await sent(h, fields)).toEqual({ done: true });
    expect(await opened(event(h))).toMatchObject({ tasks: [{ date: '2026-10-28' }] });
  });

  it('says what needs changing, or why it can’t be', async () => {
    const h = await household();
    const doer = ['doer', h.head.member.id] as [string, string];
    const time = `${h.windows}@2026-10-21`;
    expect(await sent(h, [['choice', time]])).toEqual({
      status: 400,
      data: { problem: 'no-doers', chosen: time },
    });
    expect(await sent(h, [['choice', `${h.windows}@2026-10-28`], doer])).toEqual({
      status: 409,
      data: { problem: 'not-next' },
    });
    expect(await sent(h, [['choice', 'nothing'], doer])).toBe(400);
    expect(await sent(h, [doer])).toBe(400);
    expect(
      await sent(h, [
        ['choice', time],
        ['doer', crypto.randomUUID()],
      ]),
    ).toBe(404);
  });

  it('is not there while its flag is off', async () => {
    const h = await household();
    expect(await opened(event(h, [], false))).toBe(404);
    expect(await sent(h, [], false)).toBe(404);
  });
});

import {
  addAdult,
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

// The page where extra work is logged maps the use cases' results to the page or a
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
 * Ash Lane, which Robin founded and Sam lives in too, with dishes to do every day of the week it
 * started in, whose plan is published, and windows to clean from the next. The clock reads Monday
 * 12 October 2026.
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
  const sam = await addAdult(head, { name: 'Sam' });
  if (!sam.ok) throw new Error('No Sam');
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
    locals: { flags: { 'extra-work': on }, membership: { householdId, member } },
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

describe('the page where extra work is logged (ADR-0002 §4, clarification)', () => {
  it('shows the tasks it can be on, and logs it once for the same form', async () => {
    const h = await household();
    const you = h.head.member.id;
    const page = await opened(event(h));
    expect(page).toMatchObject({
      planned: true,
      tasks: [{ name: 'Dishes' }, { id: h.windows, name: 'Windows' }],
      members: [{ id: you, name: 'Robin' }, { name: 'Sam' }],
      you,
    });
    const { id } = page as { id: string };
    const fields: [string, string][] = [
      ['id', id],
      ['choice', h.windows],
      ['doer', you],
    ];
    expect(await sent(h, fields)).toEqual({ done: true });
    expect(await sent(h, fields)).toEqual({ done: true });
  });

  it('says what needs changing, or why it can’t be', async () => {
    const h = await household();
    const id = ['id', crypto.randomUUID()] as [string, string];
    const choice = ['choice', h.windows] as [string, string];
    const doer = ['doer', h.head.member.id] as [string, string];
    expect(await sent(h, [id, choice])).toEqual({
      status: 400,
      data: { problem: 'no-doers', chosen: h.windows },
    });
    expect(await sent(h, [id, ['choice', crypto.randomUUID()], doer])).toEqual({
      status: 409,
      data: { problem: 'not-offered' },
    });
    expect(await sent(h, [choice, doer])).toBe(400);
    expect(await sent(h, [id, doer])).toBe(400);
    expect(await sent(h, [id, choice, ['doer', crypto.randomUUID()]])).toBe(404);
  });

  it('is not there while its flag is off', async () => {
    const h = await household();
    expect(await opened(event(h, [], false))).toBe(404);
    expect(await sent(h, [], false)).toBe(404);
  });
});

import {
  acceptInvitation,
  addAdult,
  addTask,
  addTemplates,
  createHousehold,
  draftPlan,
  invite,
  leaveHousehold,
  membership,
  publishPlan,
  queueDueReminders,
  writeDueOverviews,
} from '@householdr/application';
import {
  recordingLogger,
  settableClock,
  settableFlags,
  startWithTask,
} from '@householdr/application/testing';
import { createTestAccount, startTestQueue, testSignInContext } from '@householdr/auth/testing';
import { isHttpError } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { catalogueAreaNames } from '#lib/template-names.js';
import { load } from './+page.server';

// The notifications page maps the member's own notifications to the page (TEST-4), against a real
// database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let queue: Awaited<ReturnType<typeof startTestQueue>>;
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(test.context) }));
beforeAll(async () => {
  test = await testSignInContext();
  queue = await startTestQueue(test.context.db);
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await test.close();
});

const opened = async (locals: object) => {
  try {
    return await load({ locals } as unknown as Parameters<typeof load>[0]);
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    throw thrown;
  }
};

/** Ash Lane, whose head is Robin, started from the week of 12 October. */
const household = async () => {
  const accountId = await createTestAccount(test.context.auth, {
    email: `robin-${crypto.randomUUID()}@example.org`,
    password: 'correct horse battery staple',
  });
  const created = await createHousehold(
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
  if (!created.ok) throw new Error('No household');
  const member = await membership(test.context, accountId, created.householdId);
  if (!member) throw new Error('Not a member');
  const head = { householdId: created.householdId, member: { ...member, twoFactor: true } };
  await startWithTask({ ...test.context, ...head }, 'week start');
  return head;
};

/** Alex, who accepts an invitation to their profile, made by Robin with two factors (ADR-0010 §5). */
const withAlex = async (head: Awaited<ReturnType<typeof household>>) => {
  const context = { ...test.context, ...head };
  const profile = await addAdult(context, { name: 'Alex' });
  if (!profile.ok) throw new Error('No profile');
  const link = await invite(context, { member: profile.memberId });
  if (!link.ok) throw new Error('No link');
  const alexAccount = await createTestAccount(test.context.auth, {
    email: `alex-${crypto.randomUUID()}@example.org`,
    password: 'correct horse battery staple',
  });
  expect(await acceptInvitation({ ...test.context, queue }, alexAccount, link.token)).toMatchObject(
    { ok: true },
  );
  return alexAccount;
};

describe('the notifications page (ADR-0014 §7, clarification)', () => {
  it('shows the member’s own notifications, with the day they came and the plan’s week', async () => {
    const head = await household();
    await addAdult({ ...test.context, ...head }, { name: 'Alex' });
    expect(await opened({ flags: {}, membership: head })).toEqual({
      household: 'Ash Lane',
      notifications: [],
    });
    // The scheduler drafts the first week, which Robin hears of (ADR-0014 §2).
    const scheduler = {
      ...test.context,
      householdId: head.householdId,
      member: 'scheduler' as const,
    };
    expect(await draftPlan(scheduler, { week: '2026-10-12' })).toMatchObject({ ok: true });
    expect(await opened({ flags: {}, membership: head })).toEqual({
      household: 'Ash Lane',
      notifications: [
        {
          id: expect.any(String) as string,
          day: '2026-10-08',
          when: 'today',
          about: { kind: 'plan.drafted', week: { first: '2026-10-12', last: '2026-10-18' } },
        },
      ],
    });
  });

  it('shows a reminder’s tasks, each with when its window closes on the household’s clock', async () => {
    const head = await household();
    const { db } = test.context;
    const clock = settableClock(Temporal.Instant.from('2026-10-08T08:00:00Z'));
    const cook = await addTask(
      { db, clock, ...head },
      {
        name: 'Cook',
        duration: 30,
        frequency: 'daily',
        start: '2026-10-12',
        onMiss: 'lapse',
        when: 'set',
        fromDay: 0,
        fromTime: '17:00',
        toDay: 0,
        toTime: '19:00',
      },
    );
    expect(cook).toMatchObject({ ok: true });
    const scheduler = { db, clock, householdId: head.householdId, member: 'scheduler' as const };
    await draftPlan(scheduler, { week: '2026-10-12' });
    await publishPlan(scheduler, { week: '2026-10-12' });
    // Monday 12 October 2026, 17:00 in Brussels.
    clock.advance(clock.now().until(Temporal.Instant.from('2026-10-12T15:00:00Z')));
    const flags = settableFlags();
    await queueDueReminders({
      db,
      clock,
      flags,
      pushOffered: false,
      queue,
      logger: recordingLogger(),
    });
    const loaded = await opened({
      flags: { reminders: true },
      membership: head,
    });
    if (typeof loaded !== 'object') throw new Error('Not shown');
    expect(loaded.notifications.map(({ about }) => about)).toContainEqual({
      kind: 'reminder.due',
      tasks: [{ name: 'Cook', until: '2026-10-12T19:00' }],
    });
  });

  it('shows a daily overview, with the last day of what can wait (ADR-0046)', async () => {
    const head = await household();
    const { db } = test.context;
    const clock = settableClock(Temporal.Instant.from('2026-10-08T08:00:00Z'));
    const vacuum = { name: 'Vacuum', duration: 30, frequency: 'weekly', start: '2026-10-14' };
    expect(await addTask({ db, clock, ...head }, { ...vacuum, onMiss: 'lapse' })).toMatchObject({
      ok: true,
    });
    const scheduler = { db, clock, householdId: head.householdId, member: 'scheduler' as const };
    await draftPlan(scheduler, { week: '2026-10-12' });
    await publishPlan(scheduler, { week: '2026-10-12' });
    // Friday 16 October 2026, 07:30 in Brussels.
    clock.advance(clock.now().until(Temporal.Instant.from('2026-10-16T05:30:00Z')));
    await writeDueOverviews({ db, clock, pushOffered: false, logger: recordingLogger() });
    const loaded = await opened({ flags: {}, membership: head });
    if (typeof loaded !== 'object') throw new Error('Not shown');
    const about = loaded.notifications.find((one) => one.about.kind === 'daily.overview')?.about;
    expect(about).toMatchObject({ later: { by: '2026-10-18', all: true, near: true } });
  });

  it('shows a reminder of a task that follows its template by it, for the page to say (ADR-0016 §6)', async () => {
    const head = await household();
    const { db } = test.context;
    const clock = settableClock(Temporal.Instant.from('2026-10-08T08:00:00Z'));
    const added = await addTemplates(
      { db, clock, ...head },
      { templates: [{ template: 'bin-general' }], areaNames: catalogueAreaNames() },
    );
    expect(added).toMatchObject({ ok: true });
    const scheduler = { db, clock, householdId: head.householdId, member: 'scheduler' as const };
    await draftPlan(scheduler, { week: '2026-10-12' });
    await publishPlan(scheduler, { week: '2026-10-12' });
    // Weekly from Thursday 8 October 2026: out from Wednesday 14 October, 18:00 in Brussels.
    clock.advance(clock.now().until(Temporal.Instant.from('2026-10-14T16:00:00Z')));
    await queueDueReminders({
      db,
      clock,
      flags: settableFlags(),
      pushOffered: false,
      queue,
      logger: recordingLogger(),
    });
    const loaded = await opened({
      flags: { reminders: true },
      membership: head,
    });
    if (typeof loaded !== 'object') throw new Error('Not shown');
    expect(loaded.notifications.map(({ about }) => about)).toContainEqual({
      kind: 'reminder.due',
      tasks: [{ template: 'bin-general', until: '2026-10-15T07:00' }],
    });
  });

  it('shows that a member is no longer in the household, about no plan', async () => {
    const head = await household();
    const alex = await membership(test.context, await withAlex(head), head.householdId);
    if (!alex) throw new Error('Not a member');
    const leaving = { ...test.context, householdId: head.householdId, member: alex };
    expect(await leaveHousehold(leaving, { shownAs: 'name' })).toEqual({ ok: true });
    // Alex had nothing to keep yet, so their profile went with them: "A former member".
    expect(await opened({ flags: {}, membership: head })).toEqual({
      household: 'Ash Lane',
      notifications: [
        {
          id: expect.any(String) as string,
          day: '2026-10-08',
          when: 'today',
          about: { kind: 'membership.ended', member: null },
        },
      ],
    });
  });

  it('shows an adult the last head named that they are head, about no plan', async () => {
    const head = await household();
    const alexAccount = await withAlex(head);
    const before = await membership(test.context, alexAccount, head.householdId);
    if (!before) throw new Error('Not a member');
    // Robin, the last head, leaves naming Alex head (ADR-0010 §3).
    const robin = { ...test.context, ...head };
    expect(await leaveHousehold(robin, { shownAs: 'name', successor: before.id })).toEqual({
      ok: true,
    });
    const alex = await membership(test.context, alexAccount, head.householdId);
    if (!alex) throw new Error('Not a member');
    const loaded = await opened({
      flags: {},
      membership: { ...head, member: alex },
    });
    if (typeof loaded !== 'object') throw new Error('Not shown');
    // Alex is told that Robin is no longer in the household too, at the same moment.
    const named = loaded.notifications.find(({ about }) => about.kind === 'head.named');
    expect(named).toStrictEqual({
      id: expect.any(String) as string,
      day: '2026-10-08',
      when: 'today',
      about: { kind: 'head.named' },
    });
  });

  it('isn’t there outside a household (ADR-0017 §2)', async () => {
    expect(await opened({ flags: {}, membership: null })).toBe(404);
  });

  it('is refused to a profile without an account (ADR-0017 §2)', async () => {
    const head = await household();
    const profile = { ...head, member: { ...head.member, hasAccount: false } };
    expect(await opened({ flags: {}, membership: profile })).toBe(403);
  });
});

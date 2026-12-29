import { createECDH, randomBytes } from 'node:crypto';
import {
  addAdult,
  addTask,
  createHousehold,
  draftPlan,
  editTask,
  householdNotifications,
  publishPlan,
  savePushSubscription,
  type Database,
} from '@householdr/application';
import {
  managedTestAccount,
  recordingMailer,
  recordingPush,
  releasedFor,
  settableClock,
  settableFlags,
} from '@householdr/application/testing';
import { currentSession, signInWithPassword } from '@householdr/auth';
import {
  createTestAccount,
  setTestTimeZone,
  startTestHousehold,
  testSignInContext,
} from '@householdr/auth/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { workQueues } from './index';
import { accountPushContent, deliverPush, pushContent } from './pushes';
import type { PreparedPush } from '@householdr/application';

// A notification's push, from the tick to the push port (ADR-0014 §6, §7), on a real database and
// queue (TEST-11), behind its flag (CODE-20). Invented households and endpoints (TEST-8).

let test: Awaited<ReturnType<typeof testSignInContext>>;
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

const password = 'correct horse battery staple';
/** A browser's P-256 public key and 16-byte secret, of the test's own, in base64url. */
const keys = {
  p256dh: createECDH('prime256v1').generateKeys().toString('base64url'),
  auth: randomBytes(16).toString('base64url'),
};

/**
 * Ash Lane, started from the week of 12 October 2026, whose head Robin has push on for a phone;
 * the scheduler then drafts that week, which Robin hears of, once `setUp` added any tasks. Alex, who
 * has no account, is there too: with someone else, a draft is there to check (ADR-0036 §3).
 */
const household = async (
  db: Database,
  clock: ReturnType<typeof settableClock>,
  setUp: (head: Parameters<typeof addTask>[0], alex: string) => Promise<void> = () =>
    Promise.resolve(),
) => {
  const email = `robin-${crypto.randomUUID()}@example.org`;
  const account = await createTestAccount(test.context.auth, { email, password });
  const created = await createHousehold(
    {
      db,
      actor: { account, twoFactor: true },
      account: { id: account, managed: false, guardians: [] },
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
  await startTestHousehold(db, created.householdId, '2026-10-12');
  const signedIn = await signInWithPassword(
    test.context,
    { email, password },
    { address: '192.0.2.1', userAgent: null },
  );
  if (!signedIn.ok) throw new Error('Not signed in');
  const cookie = signedIn.cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`);
  const { session } = await currentSession(
    test.context.auth,
    new Headers({ cookie: cookie.join('; ') }),
  );
  if (!session) throw new Error('No session');
  const endpoint = `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`;
  await savePushSubscription({ db, account, session: session.id }, { endpoint, keys });
  const householdId = created.householdId;
  const head = { id: created.memberId, role: 'head' as const, hasAccount: true, twoFactor: true };
  const alex = await addAdult({ db, clock, householdId, member: head }, { name: 'Alex' });
  if (!alex.ok) throw new Error('No Alex');
  await setUp({ db, clock, householdId, member: head }, alex.memberId);
  await draftPlan({ db, clock, householdId, member: 'scheduler' }, { week: '2026-10-12' });
  const [notification] = await notificationsOf({
    db,
    clock,
    householdId,
    member: head,
    flags: settableFlags(),
  });
  if (!notification) throw new Error('No notification');
  return { householdId, account, endpoint, notification };
};

const notificationsOf = async (context: Parameters<typeof householdNotifications>[0]) => {
  const result = await householdNotifications(context);
  return result.ok ? result.notifications : [];
};

describe('pushContent (ADR-0014 §6, clarification)', () => {
  it('names the household, says what its list says, and opens the plan', () => {
    const push = {
      account: 'a',
      culture: 'en-BE',
      targets: [],
      place: { id: null },
      household: 'Ash Lane',
    };
    const week = {
      first: Temporal.PlainDate.from('2026-10-12'),
      last: Temporal.PlainDate.from('2026-10-18'),
    };
    expect(pushContent({ ...push, about: { kind: 'plan.published', week } }, 'h-1')).toEqual({
      title: 'Ash Lane',
      body: 'Your plan for 12–18 October 2026 is published.',
      path: '/households/h-1/plan',
    });
    // Alone, nobody else sees it (ADR-0036 §2).
    const alone = { kind: 'plan.published', week, alone: true } as const;
    expect(pushContent({ ...push, about: alone }, 'h-1').body).toBe(
      'Your plan for 12–18 October 2026 is ready.',
    );
    // Where heads approve, without a number, a task or a child's name (§2, clarification).
    expect(pushContent({ ...push, about: { kind: 'completion.waiting' } }, 'h-1')).toEqual({
      title: 'Ash Lane',
      body: 'Completed tasks are waiting for your approval.',
      path: '/households/h-1/approvals',
    });
    // Only how many tasks there are, which may show on a lock screen (§2, clarification).
    const overview = { kind: 'daily.overview' as const, count: 3, later: null };
    expect(pushContent({ ...push, about: overview }, 'h-1')).toEqual({
      title: 'Ash Lane',
      body: '3 tasks for you today.',
      path: '/households/h-1/plan',
    });
    // With the conventions of the account's country (ADR-0008 §6, clarification).
    expect(
      pushContent({ ...push, about: { kind: 'plan.drafted', week }, culture: 'en-US' }, 'h-1').body,
    ).toMatch(/^The draft plan for October 12\s–\s18, 2026 is ready for you to check\.$/);
  });

  it('says who offers which task, or answered, naming a former member as the household does', () => {
    const push = {
      account: 'a',
      culture: 'en-BE',
      targets: [],
      place: { id: null },
      household: 'Ash Lane',
    };
    const week = {
      first: Temporal.PlainDate.from('2026-10-12'),
      last: Temporal.PlainDate.from('2026-10-18'),
    };
    const swap = { week, member: 'Alex', give: { name: 'Vacuum' }, take: null };
    const said = (about: PreparedPush['about']) => pushContent({ ...push, about }, 'h-1').body;
    const proposed = { kind: 'swap.proposed' as const, ...swap, applies: true };
    expect(said(proposed)).toBe('Alex offers you Vacuum, for nothing in return.');
    expect(said({ ...proposed, take: { name: 'Laundry' } })).toBe(
      'Alex offers you Vacuum, for your Laundry.',
    );
    expect(said({ ...proposed, take: { name: 'Laundry' }, applies: false })).toBe(
      'Alex offered you Vacuum, but the offer no longer applies.',
    );
    // To someone without an account, to whom the reader answers for (ADR-0047 §2).
    const toSam = { ...proposed, to: 'Sam' };
    expect(said(toSam)).toBe('Alex offers Sam: Vacuum, for nothing in return.');
    expect(said({ ...toSam, take: { name: 'Laundry' } })).toBe(
      'Alex offers Sam: Vacuum, for Laundry.',
    );
    expect(said({ ...toSam, answered: true })).toBe(
      'Alex offered Sam: Vacuum. That has been answered.',
    );
    expect(said({ ...toSam, applies: false })).toBe(
      'Alex offered Sam: Vacuum, but the offer no longer applies.',
    );
    expect(pushContent({ ...push, about: toSam, culture: 'nl-BE' }, 'h-1').body).toBe(
      'Alex biedt Sam aan: Vacuum, zonder iets terug te vragen.',
    );
    expect(said({ kind: 'swap.accepted', ...swap })).toBe('Alex accepted your offer of Vacuum.');
    expect(said({ kind: 'swap.declined', ...swap, member: null })).toBe(
      'A former member declined your offer of Vacuum.',
    );
    // Never why, nor who (ADR-0018 §8).
    expect(said({ kind: 'swap.closed', week, give: { name: 'Vacuum' } })).toBe(
      'Your offer of Vacuum no longer applies.',
    );
  });

  it('names a task that follows its template by it, until a head renames it (ADR-0016 §6)', () => {
    const week = {
      first: Temporal.PlainDate.from('2026-10-12'),
      last: Temporal.PlainDate.from('2026-10-18'),
    };
    const push = {
      account: 'a',
      culture: 'en-BE',
      targets: [],
      place: { id: null },
      household: 'Ash Lane',
    };
    const said = (about: PreparedPush['about']) => pushContent({ ...push, about }, 'h-1').body;
    const give = { template: 'vacuum' as const };
    const swap = { week, member: 'Alex', give, take: { template: 'cook-dinner' as const } };
    expect(said({ kind: 'swap.proposed', ...swap, applies: true })).toBe(
      'Alex offers you Vacuum the floors, for your Cook dinner.',
    );
    expect(said({ kind: 'swap.accepted', ...swap })).toBe(
      'Alex accepted your offer of Vacuum the floors.',
    );
    expect(said({ kind: 'swap.closed', week, give })).toBe(
      'Your offer of Vacuum the floors no longer applies.',
    );
    const until = Temporal.PlainDateTime.from('2026-10-13T19:30');
    expect(said({ kind: 'reminder.due', tasks: [{ template: 'cook-dinner', until }] })).toBe(
      'Time to do: Cook dinner (by Tuesday 19:30).',
    );
  });

  it('says a member is no longer in the household as the list does, though it is never pushed', () => {
    const push = {
      account: 'a',
      culture: 'en-BE',
      targets: [],
      place: { id: null },
      household: 'Ash Lane',
    };
    const said = (member: string | null) =>
      pushContent({ ...push, about: { kind: 'membership.ended', member } }, 'h-1').body;
    expect(said('Alex')).toBe('Alex is no longer in the household.');
    expect(said(null)).toBe('A former member is no longer in the household.');
    const ended = { kind: 'guardianship.ended' as const, member: 'Kim' };
    expect(pushContent({ ...push, about: ended }, 'h-1').body).toBe(
      'Kim’s profile is an adult’s now, so your parental responsibility no longer counts here.',
    );
  });

  it('says of a member who turned 18 only that their profile changed, not their age', () => {
    const push = {
      account: 'a',
      culture: 'en-BE',
      targets: [],
      place: { id: null },
      household: 'Ash Lane',
    };
    const about = { kind: 'member.came-of-age' as const, member: 'Kim' };
    expect(pushContent({ ...push, about }, 'h-1')).toEqual({
      title: 'Ash Lane',
      body: 'Kim’s profile changed.',
      path: '/households/h-1',
    });
  });

  it('tells an adult named head so, leading to the household’s page, where they are asked', () => {
    const push = {
      account: 'a',
      culture: 'en-BE',
      targets: [],
      place: { id: null },
      household: 'Ash Lane',
    };
    expect(pushContent({ ...push, about: { kind: 'head.named' } }, 'h-1')).toEqual({
      title: 'Ash Lane',
      body: 'You’re head now: the household’s last head named you when they left.',
      path: '/households/h-1',
    });
    // Asked to become head, never by whom.
    expect(pushContent({ ...push, about: { kind: 'head.proposed' } }, 'h-1')).toEqual({
      title: 'Ash Lane',
      body: 'You were asked to become head of the household.',
      path: '/households/h-1',
    });
    expect(pushContent({ ...push, about: { kind: 'deletion.restored' } }, 'h-1')).toEqual({
      title: 'Ash Lane',
      body: 'The household was restored. It is open again, as it was.',
      path: '/households/h-1',
    });
    // The household's deletion waits for them, whoever started it.
    expect(pushContent({ ...push, about: { kind: 'deletion.started' } }, 'h-1')).toEqual({
      title: 'Ash Lane',
      body: 'A head has started deleting the household. It closes only once every head has agreed, and any head can cancel it.',
      path: '/households/h-1',
    });
  });

  it('says how many of the member’s tasks changed, never why', () => {
    const push = {
      account: 'a',
      culture: 'en-BE',
      targets: [],
      place: { id: null },
      household: 'Ash Lane',
    };
    const week = {
      first: Temporal.PlainDate.from('2026-10-12'),
      last: Temporal.PlainDate.from('2026-10-18'),
    };
    const said = (count: number) =>
      pushContent({ ...push, about: { kind: 'plan.changed', week, count } }, 'h-1');
    expect(said(1)).toEqual({
      title: 'Ash Lane',
      body: '1 task in your plan changed.',
      path: '/households/h-1/plan',
    });
    expect(said(3).body).toBe('3 tasks in your plan changed.');
  });
});

/** When an account message was written. */
const at = Temporal.Instant.from('2026-10-08T10:00:00Z');

describe('accountPushContent (ADR-0014 §2, clarification)', () => {
  it('says what happened to a guardian’s child, not which child or household', () => {
    expect(accountPushContent({ kind: 'child-removed', at, culture: 'en-BE' })).toEqual({
      title: 'Householdr',
      body: 'Your child was removed from a household. We’ve sent you an e-mail about it.',
      path: '/',
    });
    expect(accountPushContent({ kind: 'child-took-over', at, culture: 'en-BE' })).toEqual({
      title: 'Householdr',
      body: 'Your child now runs their own account. We’ve sent you an e-mail about it.',
      path: '/',
    });
  });

  it('tells a child and their guardians of taking the account over, and when (ADR-0043 §4)', () => {
    const said = (kind: Parameters<typeof accountPushContent>[0]['kind']) =>
      accountPushContent({ kind, at, culture: 'en-BE' });
    expect(said('take-over-started')).toMatchObject({
      body: 'This account becomes your own on 15 October 2026. Didn’t you ask for that? Stop it in the app.',
      path: '/security#take-over',
    });
    expect(said('take-over-ended')).toMatchObject({ path: '/security' });
    expect(said('child-takes-over')).toMatchObject({
      body: 'Your child is taking over their account, on 15 October 2026. We’ve sent you an e-mail about it.',
      path: '/children',
    });
    expect(said('child-take-over-ended')).toMatchObject({ path: '/children' });
    // Neither says why (§3).
    for (const kind of ['take-over-checking', 'take-over-goes-ahead'] as const) {
      expect(said(kind)).toMatchObject({ path: '/security#take-over' });
      expect(said(`child-${kind}`)).toMatchObject({ path: '/children' });
    }
    expect(said('take-over-checking').body).toContain('being checked with you');
  });

  it('says it in the guardian’s language (ADR-0014 §6)', () => {
    const said = (kind: 'child-removed' | 'child-took-over') =>
      accountPushContent({ kind, at, culture: 'nl-BE' }).body;
    expect(said('child-removed')).toBe(
      'Je kind is verwijderd uit een huishouden. We hebben je er een e-mail over gestuurd.',
    );
    expect(said('child-took-over')).toBe(
      'Je kind beheert het eigen account nu zelf. We hebben je er een e-mail over gestuurd.',
    );
  });
});

describe('pushContent for a reminder (ADR-0014 §4, §6)', () => {
  it('names each task and by when, on the household’s clock, as its member’s account writes them', () => {
    const push = {
      account: 'a',
      culture: 'en-BE',
      targets: [],
      place: { id: null },
      household: 'Ash Lane',
    };
    const task = (name: string, until: string) => ({
      name,
      until: Temporal.PlainDateTime.from(until),
    });
    const tasks = [task('Bins', '2026-10-13T07:00'), task('Cook', '2026-10-13T19:30')];
    const about = { kind: 'reminder.due' as const, tasks };
    expect(pushContent({ ...push, about }, 'h-1')).toEqual({
      title: 'Ash Lane',
      body: 'Time to do: Bins (by Tuesday 07:00) and Cook (by Tuesday 19:30).',
      path: '/households/h-1/plan',
    });
    expect(pushContent({ ...push, about, culture: 'en-US' }, 'h-1').body).toMatch(
      /^Time to do: Bins \(by Tuesday 07:00\sAM\) and Cook \(by Tuesday 07:30\sPM\)\.$/,
    );
    // Of someone without an account, to their guardian or a head (§2, clarification).
    const sams = { ...push, about: { ...about, member: 'Sam' } };
    expect(pushContent(sams, 'h-1').body).toBe(
      'Sam has to do: Bins (by Tuesday 07:00) and Cook (by Tuesday 19:30).',
    );
    const longName = { ...push, about: { ...about, member: 'x'.repeat(200) } };
    expect(pushContent(longName, 'h-1').body).toMatch(/^x{49}… has to do: /);
    // Small enough for any push service (RFC 8030 §7.2), however many and however long.
    const long = Array.from({ length: 7 }, () => task('🧹'.repeat(200), '2026-10-13T07:00'));
    const { body } = pushContent({ ...push, about: { ...about, tasks: long } }, 'h-1');
    expect(body.match(/🧹/gu)).toHaveLength(5 * 49);
    expect(body).toMatch(/… \(by Tuesday 07:00\) and 2 more\.$/);
    expect(Buffer.byteLength(body)).toBeLessThan(3000);
  });
});

describe('forgetting when pushes were sent (ADR-0012 §2, clarification)', () => {
  it('is what the worker does with the scheduled job, two days on, and with those too late to send', async () => {
    const { db } = test.context;
    const clock = settableClock(Temporal.Instant.from('2026-10-08T08:00:00Z'));
    const account = await createTestAccount(test.context.auth, {
      email: `robin-${crypto.randomUUID()}@example.org`,
      password,
    });
    for (const at of ['2026-10-06T07:59:00Z', '2026-10-06T08:00:00Z']) {
      await db.$client.query('insert into auth.sent_pushes (account_id, sent_at) values ($1, $2)', [
        account,
        at,
      ]);
    }
    for (const at of ['2026-10-07T07:59:00Z', '2026-10-07T08:00:00Z']) {
      await db.$client.query(
        `insert into auth.account_pushes (kind, account_id, at) values ('child-removed', $1, $2)`,
        [account, at],
      );
    }
    const queue = await workQueues({
      ...test.context,
      clock,
      mailer: recordingMailer(),
      push: null,
      origin: 'https://householdr.example.org',
      flags: settableFlags(),
    });
    try {
      await queue.send('expired-pushes', {});
      expect(await queue.drain('expired-pushes')).toMatchObject({ failed: 0 });
    } finally {
      await queue.stop({ graceful: false });
    }
    const kept = async (table: string, column: string) => {
      const { rows } = await db.$client.query<{ at: Date }>(
        `select ${column} as at from auth.${table} where account_id = $1`,
        [account],
      );
      return rows.map(({ at }) => at.toISOString());
    };
    expect(await kept('sent_pushes', 'sent_at')).toEqual(['2026-10-06T08:00:00.000Z']);
    expect(await kept('account_pushes', 'at')).toEqual(['2026-10-07T08:00:00.000Z']);
  });
});

describe('the pushes’ jobs (ADR-0014 §7)', () => {
  it.each([
    // Another household's flag says nothing about theirs (ADR-0015 §3).
    { on: 'another', body: 'The draft plan for 12–18 October 2026 is ready for you to check.' },
    {
      on: 'theirs',
      body: 'Het concept van de planning voor 12–18 oktober 2026 staat klaar om na te kijken.',
    },
  ])(
    'send a due push to the member’s device, from the tick, once, released for $on: $body',
    async ({ on, body }) => {
      // Thursday 8 October 2026, 10:00 in Brussels.
      const clock = settableClock(Temporal.Instant.from('2026-10-08T08:00:00Z'));
      const push = recordingPush();
      const { householdId, endpoint } = await household(test.context.db, clock);
      const context = {
        ...test.context,
        clock,
        mailer: recordingMailer(),
        push,
        origin: 'https://householdr.example.org',
        // Their own language, behind its flag (ADR-0014 §6, CODE-20).
        flags: releasedFor(on === 'theirs' ? householdId : on, 'choose-language'),
      };
      await context.db.$client.query(
        `update auth.accounts set culture = 'nl-BE'
        where id = (select account_id from auth.push_subscriptions where endpoint = $1)`,
        [endpoint],
      );
      const queue = await workQueues(context);
      // The worker runs each tick, then the pushes it queues, as soon as they are queued: draining
      // doesn't wait out its polls, two seconds apart, and ends once both queues are empty. A tick
      // already running, as cron sends one every minute, ends first, or the queue would drop this one.
      const tick = async () => {
        await queue.drain('push-tick');
        await queue.send('push-tick', {});
        await queue.drain('push-tick');
        await queue.drain('notification-push');
      };
      // The pushes to this member's device, not those another test may have left due.
      const sent = () => push.sent.filter(({ to }) => to.endpoint === endpoint);
      try {
        await tick();
        expect(sent().length).toBe(1);
        expect(sent()).toEqual([
          {
            to: { endpoint, ...keys },
            content: {
              title: 'Ash Lane',
              body,
              path: `/households/${householdId}/plan`,
            },
          },
        ]);
        // A tick again sends nothing more.
        await tick();
        expect(sent()).toHaveLength(1);
      } finally {
        await queue.stop({ graceful: false });
      }
    },
    30_000,
  );

  it('send a reminder of a fixed task as its window opens, from the plans’ tick, once, whatever comes of the plans', async () => {
    const clock = settableClock(Temporal.Instant.from('2026-10-08T08:00:00Z'));
    const push = recordingPush();
    const context = {
      ...test.context,
      clock,
      mailer: recordingMailer(),
      push,
      origin: 'https://householdr.example.org',
      flags: settableFlags(),
    };
    const { householdId, endpoint } = await household(context.db, clock, async (head, alex) => {
      const cook = {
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
      };
      const added = await addTask(head, cook);
      if (!added.ok) throw new Error(`Not added: ${added.error}`);
      // Never Alex's: whose it is would otherwise differ with the members' ids.
      const constraints = [{ memberId: alex, constraint: 'excluded' }];
      const { taskId } = added;
      expect(await editTask(head, { ...cook, taskId, version: 1, constraints })).toEqual({
        ok: true,
      });
    });
    const scheduler = { db: context.db, clock, householdId, member: 'scheduler' as const };
    await publishPlan(scheduler, { week: '2026-10-12' });
    // The plans' part of the tick fails, on another household.
    const failing = await household(context.db, clock);
    const zone = (timeZone: string) => setTestTimeZone(context.db, failing.householdId, timeZone);
    await zone('No/Such_Zone');
    // Monday 12 October 2026, 17:00 in Brussels.
    clock.advance(clock.now().until(Temporal.Instant.from('2026-10-12T15:00:00Z')));
    const queue = await workQueues(context);
    const tick = async () => {
      await queue.drain('plan-tick');
      await queue.send('plan-tick', {});
      await queue.drain('plan-tick');
      await queue.drain('notification-push');
    };
    const reminders = () =>
      push.sent.filter(
        ({ to, content }) =>
          to.endpoint === endpoint && content.body === 'Time to do: Cook (by Monday 19:00).',
      );
    try {
      await tick();
      expect(reminders()).toHaveLength(1);
      await tick();
      expect(reminders()).toHaveLength(1);
      const failed = (await queue.findJobs('plan-tick')).filter(({ state }) => state === 'failed');
      expect(failed.map(({ output }) => output)).toContainEqual({ name: 'JobFailed' });
    } finally {
      await zone('Europe/Brussels');
      await queue.stop({ graceful: false });
    }
  }, 30_000);

  it.each([
    {
      on: false,
      culture: 'en-BE',
      subject: 'Your child was removed from a household in Householdr',
    },
    {
      on: true,
      culture: 'nl-BE',
      subject: 'Je kind is verwijderd uit een huishouden in Householdr',
    },
  ])(
    'push to a guardian that a child was removed, passed on with its e-mail, once: $culture',
    async (is) => {
      const clock = settableClock(Temporal.Instant.from('2026-10-08T08:00:00Z'));
      const [push, mailer] = [recordingPush(), recordingMailer()];
      const context = {
        ...{ ...test.context, clock, mailer, push },
        // Their own language, behind its flag (ADR-0014 §6, CODE-20).
        flags: settableFlags({ 'choose-language': is.on }),
        origin: 'https://householdr.example.org',
      };
      const { db } = context;
      const { account, endpoint } = await household(db, clock);
      await db.$client.query(`update auth.accounts set culture = 'nl-BE' where id = $1`, [account]);
      const child = await managedTestAccount(db, { guardians: [account] });
      const { rows } = await db.$client.query<{ id: string }>(
        `insert into auth.account_emails (kind, account_id) values ('child-removed', $1) returning id`,
        [child],
      );
      const queue = await workQueues(context);
      const tick = async () => {
        await queue.drain('push-tick');
        await queue.send('push-tick', {});
        await queue.drain('push-tick');
        await queue.drain('account-push');
      };
      const sent = () =>
        push.sent.filter(({ to, content }) => to.endpoint === endpoint && content.path === '/');
      try {
        await queue.send('account-email', { id: rows[0]?.id ?? '' });
        await queue.drain('account-email');
        await queue.drain('account-email');
        await tick();
        expect(mailer.sent.map(({ subject }) => subject)).toContain(is.subject);
        expect(sent().map(({ content }) => content)).toEqual([
          accountPushContent({ kind: 'child-removed', at, culture: is.culture }),
        ]);
        await tick();
        expect(sent()).toHaveLength(1);
      } finally {
        await queue.stop({ graceful: false });
      }
    },
    30_000,
  );

  it('send nothing on an instance without push, and nothing is left to send', async () => {
    const clock = settableClock(Temporal.Instant.from('2026-10-08T08:00:00Z'));
    const flags = settableFlags();
    const { householdId, notification } = await household(test.context.db, clock);
    const job = { household: householdId, notification: notification.id };
    await deliverPush({ db: test.context.db, clock, flags, push: null }, job);
    const push = recordingPush();
    await deliverPush({ db: test.context.db, clock, flags, push }, job);
    expect(push.sent).toEqual([]);
  });
});

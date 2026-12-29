import {
  addTask,
  createHousehold,
  draftPlan,
  householdNotifications,
  membership,
  publishPlan,
  type PreparedSameDayEmail,
} from '@householdr/application';
import {
  recordingMailer,
  releasedFor,
  settableClock,
  settableFlags,
} from '@householdr/application/testing';
import {
  createTestAccount,
  setTestTimeZone,
  startTestHousehold,
  testSignInContext,
} from '@householdr/auth/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { workQueues } from './index';
import { deliverSameDayEmail, sameDayEmail } from './same-day-emails';
import { tracks } from './testing';

// A notification that needs the same day, from the tick to the mailer (ADR-0014 §5–§7,
// clarifications), on a real database and queue (TEST-11), with invented
// households and addresses (TEST-8).

let test: Awaited<ReturnType<typeof testSignInContext>>;
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

const origin = 'https://householdr.example.org';
const week = '2026-10-12';
const days = { first: Temporal.PlainDate.from(week), last: Temporal.PlainDate.from('2026-10-18') };
const bins = {
  name: 'Put the bins out',
  start: Temporal.Instant.from('2026-10-13T16:00:00Z'),
  end: Temporal.Instant.from('2026-10-14T05:00:00Z'),
};
const prepared: PreparedSameDayEmail = {
  account: 'a-1',
  place: { id: null },
  to: 'robin@example.org',
  culture: 'en-BE',
  household: 'Ash Lane',
  timeZone: 'Europe/Brussels',
  about: { kind: 'plan.changed', week: days, count: 2 },
  tasks: [bins],
  summaries: [],
  unsubscribe: 'a-token',
};
const offer = {
  kind: 'swap.proposed' as const,
  week: days,
  member: 'Alex',
  give: { name: 'Dishes' },
  take: null,
  applies: true,
};

describe('sameDayEmail (ADR-0014 §5–§6, clarifications)', () => {
  it('says the notification as its list does, and each fixed task with its window', () => {
    const { to, subject, text, unsubscribe } = sameDayEmail(prepared, 'h-1', origin);
    expect(to).toBe('robin@example.org');
    expect(subject).toBe('Ash Lane: a task in your plan is coming up');
    expect(text).toBe(
      [
        'New for you in Ash Lane:',
        [
          '- 2 tasks in your plan changed.',
          '- Put the bins out: from Tuesday, 13 October at 18:00 until Wednesday, 14 October at 07:00.',
        ].join('\n'),
        `Open the plan:\n${origin}/households/h-1/plan`,
        'You get this e-mail because you chose e-mail for what it tells you, or because push notifications don’t reach you.',
        `Choose how you get notifications:\n${origin}/notification-settings`,
        `Stop these e-mails:\n${origin}/unsubscribe/a-token`,
      ].join('\n\n'),
    );
    // The same link goes in its List-Unsubscribe header (ADR-0014 §6, clarification).
    expect(unsubscribe).toBe(`${origin}/unsubscribe/a-token`);
  });

  it('is in the reader’s language (§6)', () => {
    const { subject, text } = sameDayEmail({ ...prepared, culture: 'nl-NL' }, 'h-1', origin);
    expect(subject).toBe('Ash Lane: binnenkort is er een taak uit je planning te doen');
    expect(text).toContain('dinsdag 13 oktober');
  });

  it('has the summary of the week too, for whoever chose it (§2, clarification)', () => {
    const { text } = sameDayEmail(
      {
        ...prepared,
        about: { kind: 'plan.published', week: days },
        summaries: [{ week: days, tasks: [{ task: { name: 'Windows' }, day: days.last }] }],
      },
      'h-1',
      origin,
    );
    expect(text).toContain(
      [
        'Your tasks in Ash Lane for 12–18 October 2026:',
        '- Windows: Sunday, 18 October.',
        `Open the plan:\n${origin}/households/h-1/plan`,
      ].join('\n\n'),
    );
  });

  it('asks for an answer to a swap, whose task may be at no set times', () => {
    const { subject, text } = sameDayEmail({ ...prepared, about: offer, tasks: [] }, 'h-1', origin);
    expect(subject).toBe('Ash Lane: a swap waits for your answer');
    expect(text).toContain('- Alex offers you Dishes, for nothing in return.\n\n');
  });

  it('names a task that follows its template by it (ADR-0016 §6)', () => {
    const { start, end } = bins;
    const { text } = sameDayEmail(
      {
        ...prepared,
        about: { ...offer, give: { template: 'bin-paper' } },
        tasks: [{ template: 'bin-paper', start, end }],
      },
      'h-1',
      origin,
    );
    expect(text).toContain(
      [
        '- Alex offers you Put out the paper and cardboard, for nothing in return.',
        '- Put out the paper and cardboard: from Tuesday, 13 October at 18:00 until Wednesday, 14 October at 07:00.',
      ].join('\n'),
    );
  });

  it('writes names as plain text, cut to 50 characters, with nothing that tracks (ADR-0017 §5)', () => {
    const name = `<b>Bins</b> & bags ${'x'.repeat(60)}`;
    const shown = `${name.slice(0, 49)}…`;
    const { subject, text, html } = sameDayEmail(
      {
        ...prepared,
        household: name,
        about: { ...offer, give: { name } },
        tasks: [{ ...bins, name }],
      },
      'h-1',
      origin,
    );
    expect(subject.startsWith(`${shown}:`)).toBe(true);
    expect(text).toContain(`- Alex offers you ${shown}, for nothing in return.`);
    expect(text).toContain(`- ${shown}: from Tuesday`);
    expect(html).toContain('&lt;b&gt;Bins&lt;/b&gt; &amp; bags');
    expect(html).not.toContain('<b>');
    expect(html).not.toMatch(tracks);
  });
});

/**
 * Ash Lane, whose head Robin, with no push, has cooking every day from 17:00 to 19:00. On Monday 12
 * October 2026 at 10:00 in Brussels, after the morning e-mail, that week's plan is published.
 */
const household = async () => {
  const { db, auth } = test.context;
  const clock = settableClock(Temporal.Instant.from('2026-10-08T08:00:00Z'));
  const email = `robin-${crypto.randomUUID()}@example.org`;
  const account = await createTestAccount(auth, {
    email,
    password: 'correct horse battery staple',
  });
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
  const { householdId } = created;
  await startTestHousehold(db, householdId, week);
  const member = await membership({ db, clock }, account, householdId);
  if (!member) throw new Error('Not a member');
  // Robin signs in with two factors, as a head must to add a task (ADR-0010 §3).
  const added = await addTask(
    { db, clock, householdId, member: { ...member, twoFactor: true } },
    {
      name: 'Cook',
      duration: 30,
      frequency: 'daily',
      start: week,
      onMiss: 'lapse',
      when: 'set',
      fromDay: 0,
      fromTime: '17:00',
      toDay: 0,
      toTime: '19:00',
    },
  );
  if (!added.ok) throw new Error('No task');
  const scheduler = { db, clock, householdId, member: 'scheduler' as const };
  await draftPlan(scheduler, { week });
  clock.advance(clock.now().until(Temporal.Instant.from('2026-10-12T08:00:00Z')));
  await publishPlan(scheduler, { week });
  return {
    householdId,
    email,
    member,
    context: { ...test.context, clock, flags: settableFlags(), push: null, origin },
  };
};

describe('the same-day e-mails’ jobs (ADR-0014 §5, §7)', () => {
  it('send one from the tick at once, and once', async () => {
    const { householdId, email, context } = await household();
    const mailer = recordingMailer();
    const queue = await workQueues({ ...context, mailer });
    // As the morning e-mails' tests do: draining doesn't wait out the worker's polls, and a tick
    // already running ends first, or the queue would drop this one.
    const tick = async () => {
      await queue.drain('email-tick');
      await queue.send('email-tick', {});
      await queue.drain('email-tick');
      await queue.drain('same-day-email');
    };
    const toMember = () => mailer.sent.filter(({ to }) => to === email);
    try {
      await tick();
      expect(toMember().map(({ subject }) => subject)).toEqual([
        'Ash Lane: a task in your plan is coming up',
      ]);
      const [sent] = toMember();
      expect(sent?.text).toContain('- Your plan for 12–18 October 2026 is ready.');
      expect(sent?.text).toContain('- Cook: Monday, 12 October, from 17:00 to 19:00.');
      expect(sent?.text).toContain(`${origin}/households/${householdId}/plan`);
      await tick();
      expect(toMember()).toHaveLength(1);
    } finally {
      await queue.stop({ graceful: false });
    }
  }, 30_000);

  it.each([
    { on: 'another', subject: 'Ash Lane: a task in your plan is coming up' },
    { on: 'theirs', subject: 'Ash Lane: binnenkort is er een taak uit je planning te doen' },
  ])(
    'follow the household’s own flags, on for $on (ADR-0015 §3)',
    async ({ on, subject }) => {
      const { householdId, email, context } = await household();
      await context.db.$client.query(
        `update auth.accounts set culture = 'nl-BE' where email = $1`,
        [email],
      );
      const flags = releasedFor(on === 'theirs' ? householdId : on, 'choose-language');
      const mailer = recordingMailer();
      const queue = await workQueues({ ...context, flags, mailer });
      try {
        await queue.drain('email-tick');
        await queue.send('email-tick', {});
        await queue.drain('email-tick');
        await queue.drain('same-day-email');
        const sent = mailer.sent.filter(({ to }) => to === email);
        expect(sent.map((one) => one.subject)).toEqual([subject]);
      } finally {
        await queue.stop({ graceful: false });
      }
    },
    30_000,
  );

  it('send one whatever comes of the morning e-mails, whose failure still fails the tick (CODE-3)', async () => {
    const { email, context } = await household();
    // Another household's morning e-mail can't be planned: its time zone doesn't exist.
    const { householdId: broken } = await household();
    await setTestTimeZone(context.db, broken, 'No/Such_Zone');
    const mailer = recordingMailer();
    const written = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const queue = await workQueues({ ...context, mailer });
    try {
      await queue.drain('email-tick');
      await queue.send('email-tick', {});
      await queue.drain('email-tick');
      await queue.drain('same-day-email');
      expect(mailer.sent.filter(({ to }) => to === email).map(({ subject }) => subject)).toEqual([
        'Ash Lane: a task in your plan is coming up',
      ]);
      const failed = (await queue.findJobs('email-tick')).filter(({ state }) => state === 'failed');
      // The job keeps no more than that it failed; the log says how many households did.
      expect(failed.map(({ output }) => output)).toContainEqual({ name: 'JobFailed' });
      expect(written.mock.calls.map(([line]) => String(line))).toContainEqual(
        expect.stringMatching(/"message":"morning-emails\.failed: 1 of .*"event":"job\.failed"/),
      );
    } finally {
      written.mockRestore();
      await queue.stop({ graceful: false });
      await setTestTimeZone(context.db, broken, 'Europe/Brussels');
    }
  }, 30_000);

  it('give a failed one back, for a later try', async () => {
    const { householdId, email, member, context } = await household();
    const listed = await householdNotifications({ ...context, householdId, member });
    // Newest first: the plan published, after the draft.
    const published = listed.ok ? listed.notifications[0] : undefined;
    if (!published) throw new Error('No notification');
    const job = { household: householdId, notification: published.id };
    const failing = { send: () => Promise.reject(new Error('The SMTP server is down.')) };
    await expect(deliverSameDayEmail({ ...context, mailer: failing }, job)).rejects.toThrow(
      'The SMTP server is down.',
    );
    const mailer = recordingMailer();
    await deliverSameDayEmail({ ...context, mailer }, job);
    expect(mailer.sent).toEqual([]);
    context.clock.advance({ minutes: 5 });
    await deliverSameDayEmail({ ...context, mailer }, job);
    expect(mailer.sent.map(({ to }) => to)).toEqual([email]);
  });
});

import {
  addTask,
  createHousehold,
  draftPlan,
  membership,
  publishPlan,
  type Database,
  type PreparedEmail,
} from '@householdr/application';
import {
  recordingMailer,
  releasedFor,
  settableClock,
  settableFlags,
} from '@householdr/application/testing';
import { createTestAccount, startTestHousehold, testSignInContext } from '@householdr/auth/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { workQueues } from './index';
import { deliverMorningEmail, morningEmail } from './morning-emails';
import { templateName } from './template-names';
import { linksIn, tracks } from './testing';

// A member's morning e-mail, from the tick to the mailer (ADR-0014 §5–§7, clarifications), on a
// real database and queue (TEST-11), behind its flag (CODE-20). Invented households and addresses
// (TEST-8).

let test: Awaited<ReturnType<typeof testSignInContext>>;
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

const origin = 'https://householdr.example.org';
const week = '2026-10-12';
/** Friday 9 October 2026, 07:30 in Brussels, as the default quiet hours end. */
const friday = Temporal.Instant.from('2026-10-09T05:30:00Z');

/**
 * Ash Lane, started from the week of 12 October 2026, whose head Robin has no push. On Thursday 8
 * October at 10:00 in Brussels, the scheduler drafts and publishes that week, with the dishes for
 * Robin to do, at set `times` if given.
 */
const household = async (
  db: Database,
  clock: ReturnType<typeof settableClock>,
  times: Record<string, unknown> = {},
) => {
  const email = `robin-${crypto.randomUUID()}@example.org`;
  const account = await createTestAccount(test.context.auth, {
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
  const householdId = created.householdId;
  await startTestHousehold(db, householdId, week);
  const member = await membership({ db, clock }, account, householdId);
  if (!member) throw new Error('Not a member');
  // Robin signs in with two factors, as a head must to add a task (ADR-0010 §3).
  const head = { db, clock, householdId, member: { ...member, twoFactor: true } };
  const dishes = { name: 'Dishes', duration: 20, frequency: 'daily', start: '2026-10-08' };
  const added = await addTask(head, { ...dishes, onMiss: 'roll over', ...times });
  const scheduler = { db, clock, householdId, member: 'scheduler' as const };
  if (!added.ok) throw new Error('No task');
  await draftPlan(scheduler, { week });
  await publishPlan(scheduler, { week });
  return { householdId, member: member.id, email };
};

const days = { first: Temporal.PlainDate.from(week), last: Temporal.PlainDate.from('2026-10-18') };
const prepared: PreparedEmail = {
  to: 'robin@example.org',
  culture: 'en-BE',
  household: 'Ash Lane',
  timeZone: 'Europe/Brussels',
  day: Temporal.PlainDate.from('2026-10-09'),
  reminders: [],
  summaries: [],
  notifications: [
    { kind: 'plan.drafted', week: days },
    { kind: 'plan.published', week: days },
  ],
  taken: ['n-1', 'n-2'],
  listed: [],
  overview: false,
  unsubscribe: 'a-token',
};

describe('morningEmail (ADR-0014 §5–§6, clarifications)', () => {
  it('names the household and the day, says each notification as its list does, and links to it', () => {
    const { to, subject, text, unsubscribe } = morningEmail(prepared, 'h-1', origin);
    expect(to).toBe('robin@example.org');
    expect(subject).toBe('Ash Lane: your morning e-mail for Friday, 9 October 2026');
    expect(text).toBe(
      [
        'New for you in Ash Lane:',
        [
          '- The draft plan for 12–18 October 2026 is ready for you to check.',
          '- Your plan for 12–18 October 2026 is published.',
        ].join('\n'),
        `See your notifications from this household:\n${origin}/households/h-1/notifications`,
        'You get this e-mail because you chose e-mail for what it tells you, or because push notifications don’t reach you.',
        `Choose how you get notifications:\n${origin}/notification-settings`,
        `Stop these e-mails:\n${origin}/unsubscribe/a-token`,
      ].join('\n\n'),
    );
    // The same link goes in its List-Unsubscribe header (ADR-0014 §6, clarification).
    expect(unsubscribe).toBe(`${origin}/unsubscribe/a-token`);
  });

  it('writes the first of a month as each language does', () => {
    const day = Temporal.PlainDate.from('2027-01-01');
    const subject = (culture: string) =>
      morningEmail({ ...prepared, culture, day }, 'h-1', origin).subject;
    expect(subject('fr-BE')).toContain('vendredi 1er janvier 2027');
    expect(subject('nl-BE')).toContain('vrijdag 1 januari 2027');
  });

  it('has an accessible HTML part with a list, and nothing that tracks', () => {
    const { html } = morningEmail(prepared, 'h-1', origin);
    expect(html).toContain('<html lang="en"');
    expect(html).toMatch(
      /<ul[^>]*><li[^>]*>The draft plan for 12–18 October 2026 is ready for you to check\.<\/li><li[^>]*>Your plan for 12–18 October 2026 is published\.<\/li><\/ul>/,
    );
    expect(linksIn(html)).toContainEqual({
      text: 'See your notifications from this household',
      link: `${origin}/households/h-1/notifications`,
    });
    expect(html).not.toMatch(tracks);
  });

  it('writes the household’s name as plain text, cut to 50 characters (ADR-0017 §5)', () => {
    const name = `<b>Ash</b> & Lane ${'x'.repeat(60)}`;
    const { subject, html } = morningEmail({ ...prepared, household: name }, 'h-1', origin);
    const shown = `${name.slice(0, 49)}…`;
    expect(subject.startsWith(`${shown}:`)).toBe(true);
    expect(html).toContain('&lt;b&gt;Ash&lt;/b&gt; &amp; Lane');
    expect(html).not.toContain('<b>');
  });

  it('writes the names of tasks and members as plain text, cut to 50 characters', () => {
    const long = (name: string) => `${name} ${'x'.repeat(60)}`;
    const shown = (name: string) => `${long(name).slice(0, 49)}…`;
    // Each of these is one character on screen, of several code points.
    const chef = '👩🏽‍🍳';
    const zoe = 'Zoe\u0301';
    const swap = {
      kind: 'swap.proposed' as const,
      week: days,
      member: `${zoe} ${chef.repeat(60)}`,
      give: { name: long('<i>Dishes</i> & pans') },
      take: { name: long('Bins') },
      applies: true,
    };
    const { text, html } = morningEmail({ ...prepared, notifications: [swap] }, 'h-1', origin);
    expect(text).toContain(
      `- ${zoe} ${chef.repeat(45)}… offers you ${shown('<i>Dishes</i> & pans')}, for your ${shown('Bins')}.`,
    );
    expect(html).toContain('&lt;i&gt;Dishes&lt;/i&gt; &amp; pans');
    expect(html).not.toContain('<i>');
    const toSam = { ...swap, member: 'Alex', to: long('<b>Sam</b>') };
    const theirs = morningEmail({ ...prepared, notifications: [toSam] }, 'h-1', origin);
    expect(theirs.text).toContain(`- Alex offers ${shown('<b>Sam</b>')}: `);
    expect(theirs.html).not.toContain('<b>');
  });

  it('says how many tasks the day has, in the reader’s language (§2, clarification)', () => {
    type Later = Extract<
      PreparedEmail['notifications'][number],
      { kind: 'daily.overview' }
    >['later'];
    const line = (count: number, culture: string, later: Later = null) => {
      const notifications = [{ kind: 'daily.overview' as const, count, later }];
      const { text } = morningEmail({ ...prepared, notifications, culture }, 'h-1', origin);
      return text.split('\n').find((said) => said.startsWith('- '));
    };
    expect(line(1, 'en-BE')).toBe('- 1 task for you today.');
    expect(line(3, 'en-BE')).toBe('- 3 tasks for you today.');
    expect(line(3, 'nl-BE')).toBe('- Vandaag 3 taken voor jou.');
    // What can wait, and by when (ADR-0046).
    const by = Temporal.PlainDate.from('2026-10-18');
    const one = { count: 1, by, all: true, said: 'weekday' as const };
    const more = { ...one, count: 3 };
    const differing = { ...more, all: false };
    expect(line(2, 'en-BE', more)).toBe('- 2 for you today, 3 to do by Sunday.');
    expect(line(2, 'nl-BE', more)).toBe('- Vandaag 2 voor jou, en nog 3 uiterlijk zondag.');
    expect(line(0, 'en-BE', one)).toBe('- 1 task for you to do by Sunday.');
    expect(line(0, 'nl-BE', one)).toBe('- 1 taak voor jou, uiterlijk zondag.');
    expect(line(0, 'en-BE', differing)).toBe('- 3 tasks for you to do, the first by Sunday.');
    expect(line(0, 'nl-BE', differing)).toBe('- 3 taken voor jou, de eerste uiterlijk zondag.');
    expect(line(2, 'en-BE', differing)).toBe(
      '- 2 for you today, 3 more to do, the first by Sunday.',
    );
    expect(line(2, 'nl-BE', differing)).toBe(
      '- Vandaag 2 voor jou, en nog 3, de eerste uiterlijk zondag.',
    );
    // On the last day itself, a weekday could be read as a week from now.
    const last = { ...more, said: 'today' as const };
    expect(line(0, 'en-BE', last)).toBe('- 3 tasks for you to do by the end of today.');
    expect(line(0, 'nl-BE', last)).toBe('- 3 taken voor jou, uiterlijk vandaag.');
    // Which says once that it is today.
    expect(line(2, 'en-BE', last)).toBe('- 2 for you today, 3 to do by the end of the day.');
    expect(line(2, 'nl-BE', last)).toBe(
      '- Vandaag 2 voor jou, en nog 3 uiterlijk aan het einde van de dag.',
    );
    // With its date, when it is a week away or more.
    expect(line(0, 'en-BE', { ...more, said: 'date' })).toMatch(/by Sunday,? 18 October\.$/);
  });

  it('says a changed plan and a swap that no longer applies, cutting the task’s name', () => {
    const give = `Dishes ${'x'.repeat(60)}`;
    const notifications: PreparedEmail['notifications'] = [
      { kind: 'plan.changed', week: days, count: 2 },
      { kind: 'swap.closed', week: days, give: { name: give } },
    ];
    const { text } = morningEmail({ ...prepared, notifications }, 'h-1', origin);
    expect(text).toContain(
      [
        '- 2 tasks in your plan changed.',
        `- Your offer of ${give.slice(0, 49)}… no longer applies.`,
      ].join('\n'),
    );
  });

  it('lists the day’s reminders first, each task with its window, its name cut and escaped', () => {
    const name = `<i>Cook</i> ${'x'.repeat(60)}`;
    const cook = {
      name,
      start: Temporal.Instant.from('2026-10-12T15:00:00Z'),
      end: Temporal.Instant.from('2026-10-12T17:00:00Z'),
    };
    const { text, html } = morningEmail({ ...prepared, reminders: [cook] }, 'h-1', origin);
    const line = `${name.slice(0, 49)}…: Monday, 12 October, from 17:00 to 19:00.`;
    expect(
      text.startsWith(`Your tasks at set times in Ash Lane:\n\n- ${line}\n\nNew for you`),
    ).toBe(true);
    expect(html).toMatch(/<li[^>]*>&lt;i&gt;Cook&lt;\/i&gt;/);
    expect(html).not.toContain('<i>');
    // With nothing else new, it says nothing of it.
    const alone = { ...prepared, reminders: [cook], notifications: [] };
    expect(morningEmail(alone, 'h-1', origin).text).not.toContain('New for you');
  });

  it('lists the tasks of someone without an account apart, with whose they are (§2, clarification)', () => {
    const cook = {
      name: 'Cook',
      start: Temporal.Instant.from('2026-10-12T15:00:00Z'),
      end: Temporal.Instant.from('2026-10-12T17:00:00Z'),
    };
    const sams = { ...cook, name: 'Bins', member: `<i>Sam</i> ${'x'.repeat(60)}` };
    const window = 'Monday, 12 October, from 17:00 to 19:00.';
    const { text, html } = morningEmail({ ...prepared, reminders: [sams, cook] }, 'h-1', origin);
    const others = [
      'Tasks at set times in Ash Lane of someone whose reminders you get:',
      `- ${sams.member.slice(0, 49)}… – Bins: ${window}`,
    ].join('\n\n');
    const own = `Your tasks at set times in Ash Lane:\n\n- Cook: ${window}`;
    expect(text.startsWith(`${own}\n\n${others}\n\nNew for you`)).toBe(true);
    expect(html).not.toContain('<i>');
    const alone = morningEmail({ ...prepared, reminders: [sams] }, 'h-1', origin).text;
    expect(alone.startsWith(others)).toBe(true);
  });

  const summary = {
    week: days,
    tasks: [
      {
        task: { name: `<i>Bins</i> ${'x'.repeat(60)}` },
        start: Temporal.Instant.from('2026-10-12T15:00:00Z'),
        end: Temporal.Instant.from('2026-10-12T17:00:00Z'),
      },
      { task: { template: 'bin-paper' as const }, day: Temporal.PlainDate.from('2026-10-14') },
      { task: { name: 'Laundry' }, dueFrom: Temporal.PlainDate.from('2026-10-15') },
      { task: { name: 'Attic' }, day: null },
    ],
  };

  it('has the summary of the week for whoever chose it, with a link to the plan (§2, clarification)', () => {
    const email = { ...prepared, notifications: [], summaries: [summary] };
    const { text, html } = morningEmail(email, 'h-1', origin);
    expect(text.split('\n\n').slice(0, 4)).toEqual([
      'Your tasks in Ash Lane for 12–18 October 2026:',
      [
        `- <i>Bins</i> ${'x'.repeat(37)}…: Monday, 12 October, from 17:00 to 19:00.`,
        '- Put out the paper and cardboard: Wednesday, 14 October.',
        '- Laundry: due from Thursday, 15 October.',
        '- Attic: any day.',
      ].join('\n'),
      `Open the plan:\n${origin}/households/h-1/plan`,
      `See your notifications from this household:\n${origin}/households/h-1/notifications`,
    ]);
    expect(html).not.toContain('<i>');
  });

  it('is in the reader’s language, catalogue names too (§6, ADR-0016 §6)', () => {
    const window = {
      start: Temporal.Instant.from('2026-10-12T15:00:00Z'),
      end: Temporal.Instant.from('2026-10-12T17:00:00Z'),
    };
    const late = { ...window, end: Temporal.Instant.from('2026-10-12T22:30:00Z') };
    const paper = { template: 'bin-paper' as const };
    const name = templateName('bin-paper', 'nl');
    const email: PreparedEmail = {
      ...prepared,
      culture: 'nl-BE',
      reminders: [
        { ...paper, ...window },
        { name: 'Ramen', ...late },
        { ...paper, ...window, member: 'Sam' },
        { name: 'Ramen', ...late, member: 'Sam' },
      ],
      summaries: [
        {
          week: days,
          tasks: [
            { task: paper, ...window },
            { task: paper, day: Temporal.PlainDate.from('2026-10-14') },
            { task: { name: 'Was' }, dueFrom: Temporal.PlainDate.from('2026-10-15') },
            { task: { name: 'Ramen' }, day: null },
          ],
        },
      ],
      notifications: [
        { kind: 'plan.published', week: days },
        { kind: 'swap.closed', week: days, give: paper },
        { kind: 'member.came-of-age', member: null },
      ],
    };
    const { subject, text, html } = morningEmail(email, 'h-1', origin);
    expect(subject).toBe('Ash Lane: je ochtendmail van vrijdag 9 oktober 2026');
    const sameDay = 'maandag 12 oktober, van 17:00 tot 19:00.';
    const overnight = 'van maandag 12 oktober om 17:00 tot dinsdag 13 oktober om 00:30.';
    expect(text.split('\n').filter((line) => line.startsWith('- '))).toEqual([
      `- ${name}: ${sameDay}`,
      `- Ramen: ${overnight}`,
      `- Sam – ${name}: ${sameDay}`,
      `- Sam – Ramen: ${overnight}`,
      `- ${name}: ${sameDay}`,
      `- ${name}: woensdag 14 oktober.`,
      '- Was: aan de beurt vanaf donderdag 15 oktober.',
      '- Ramen: een dag naar keuze.',
      '- Je planning voor 12–18 oktober 2026 is gepubliceerd.',
      `- Je aanbod van “${name}” geldt niet meer.`,
      '- Het profiel van een voormalig lid is gewijzigd.',
    ]);
    expect(html).toContain('<html lang="nl"');
  });

  it('names the day of a window within one day once, and both of one over two days', () => {
    const line = (start: string, end: string, culture = 'en-BE') => {
      const bins = {
        name: 'Bins',
        start: Temporal.Instant.from(start),
        end: Temporal.Instant.from(end),
      };
      const { text } = morningEmail({ ...prepared, culture, reminders: [bins] }, 'h-1', origin);
      return text.split('\n').find((said) => said.startsWith('- Bins'));
    };
    // The household's day, not the server's: it ends at midnight in Brussels, 22:00 in UTC.
    expect(line('2026-10-12T15:00:00Z', '2026-10-12T21:59:00Z')).toBe(
      '- Bins: Monday, 12 October, from 17:00 to 23:59.',
    );
    expect(line('2026-10-12T15:00:00Z', '2026-10-12T22:30:00Z')).toBe(
      '- Bins: from Monday, 12 October at 17:00 until Tuesday, 13 October at 00:30.',
    );
    expect(line('2026-10-12T15:00:00Z', '2026-10-12T17:00:00Z', 'en-US')).toBe(
      '- Bins: Monday, October 12, from 05:00 PM to 07:00 PM.',
    );
  });

  it('writes the day with the conventions of the account’s country', () => {
    const { subject } = morningEmail({ ...prepared, culture: 'en-US' }, 'h-1', origin);
    expect(subject).toBe('Ash Lane: your morning e-mail for Friday, October 9, 2026');
  });
});

describe('the morning e-mails’ jobs (ADR-0014 §5, §7)', () => {
  it.each([
    // Another household's flag says nothing about theirs (ADR-0015 §3).
    { on: 'another', said: '- Your plan for 12–18 October 2026 is ready.' },
    { on: 'theirs', said: '- Je planning voor 12–18 oktober 2026 staat klaar.' },
  ])(
    'send a member’s e-mail as their quiet hours end, once: $said',
    async ({ on, said }) => {
      const clock = settableClock(Temporal.Instant.from('2026-10-08T08:00:00Z'));
      const mailer = recordingMailer();
      const { householdId, email } = await household(test.context.db, clock);
      const context = {
        ...test.context,
        clock,
        mailer,
        push: null,
        origin,
        // Their own language, behind its flag (ADR-0014 §6, CODE-20).
        flags: releasedFor(on === 'theirs' ? householdId : on, 'choose-language'),
      };
      await context.db.$client.query(
        `update auth.accounts set culture = 'nl-BE' where email = $1`,
        [email],
      );
      clock.advance(clock.now().until(friday));
      const queue = await workQueues(context);
      // The worker runs each tick, then the e-mails it queues, as soon as they are queued: draining
      // doesn't wait out its polls, two seconds apart, and ends once both queues are empty. A tick
      // already running, as cron sends one every minute, ends first, or the queue would drop this one.
      const tick = async () => {
        await queue.drain('email-tick');
        await queue.send('email-tick', {});
        await queue.drain('email-tick');
        await queue.drain('morning-email');
      };
      // The e-mails to this member, not those another test may have left due.
      const toMember = () => mailer.sent.filter(({ to }) => to === email);
      try {
        await tick();
        expect(toMember().length).toBe(1);
        const [sent] = toMember();
        expect(sent?.to).toBe(email);
        expect(sent?.text).toContain(said);
        expect(sent?.text).toContain(`${origin}/households/${householdId}/notifications`);
        // A tick again sends nothing more.
        await tick();
        expect(toMember()).toHaveLength(1);
      } finally {
        await queue.stop({ graceful: false });
      }
    },
    30_000,
  );

  it('has the daily overview again after an e-mail that failed (§2)', async () => {
    const clock = settableClock(Temporal.Instant.from('2026-10-08T08:00:00Z'));
    const flags = settableFlags();
    const { email } = await household(test.context.db, clock);
    const { rowCount } = await test.context.db.$client.query(
      `insert into auth.notification_preferences
         (account_id, channels, quiet_start, quiet_end, email_fallback, version)
       select id, '{"daily-overview": "email"}', '21:30', '07:30', false, 1
       from auth.accounts where email = $1`,
      [email],
    );
    expect(rowCount).toBe(1);
    let isDown = true;
    const { sent, send } = recordingMailer();
    const mailer = {
      send: (mail: Parameters<typeof send>[0]) =>
        isDown ? Promise.reject(new Error('The SMTP server is down.')) : send(mail),
    };
    const queue = await workQueues({ ...test.context, clock, flags, push: null, origin, mailer });
    const tick = async () => {
      await queue.drain('email-tick');
      await queue.send('email-tick', {});
      await queue.drain('email-tick');
      await queue.drain('morning-email');
    };
    try {
      await tick();
      // Monday 12 October 2026, 07:30 in Brussels.
      clock.advance(clock.now().until(Temporal.Instant.from('2026-10-12T05:30:00Z')));
      await tick();
      expect(sent.filter(({ to }) => to === email)).toEqual([]);
      isDown = false;
      clock.advance({ minutes: 5 });
      await tick();
      await tick();
      const texts = sent.filter(({ to }) => to === email).map(({ text }) => text);
      expect(texts).toHaveLength(1);
      expect(texts[0]).toContain('- 1 task for you today.');
    } finally {
      await queue.stop({ graceful: false });
    }
  }, 30_000);

  it('list the day’s reminders, and give them back when the e-mail fails', async () => {
    const clock = settableClock(Temporal.Instant.from('2026-10-08T08:00:00Z'));
    const flags = settableFlags();
    const times = { when: 'set', fromDay: 0, fromTime: '17:00', toDay: 0, toTime: '19:00' };
    const { email } = await household(test.context.db, clock, { ...times, start: week });
    let isDown = true;
    const { sent, send } = recordingMailer();
    const mailer = {
      send: (mail: Parameters<typeof send>[0]) =>
        isDown ? Promise.reject(new Error('The SMTP server is down.')) : send(mail),
    };
    const base = { ...test.context, clock, flags, push: null, origin };
    const queue = await workQueues({ ...base, mailer });
    const tick = async () => {
      await queue.drain('email-tick');
      await queue.send('email-tick', {});
      await queue.drain('email-tick');
      await queue.drain('morning-email');
    };
    const texts = () => sent.filter(({ to }) => to === email).map(({ text }) => text);
    try {
      await tick();
      // Monday 12 October 2026, 07:30 in Brussels.
      clock.advance(clock.now().until(Temporal.Instant.from('2026-10-12T05:30:00Z')));
      await tick();
      isDown = false;
      await tick();
      expect(texts()).toEqual([]);
      clock.advance({ minutes: 5 });
      await tick();
      await tick();
      expect(texts()).toHaveLength(1);
      expect(texts()[0]).toContain('- Dishes: Monday, 12 October, from 17:00 to 19:00.');
    } finally {
      await queue.stop({ graceful: false });
    }
  }, 30_000);

  it('give a failed e-mail’s notifications back, for a later one', async () => {
    const clock = settableClock(Temporal.Instant.from('2026-10-08T08:00:00Z'));
    const flags = settableFlags();
    const { householdId, member } = await household(test.context.db, clock);
    clock.advance(clock.now().until(friday));
    const job = { household: householdId, member };
    const failing = {
      send: () => Promise.reject(new Error('The SMTP server is down.')),
    };
    const base = { db: test.context.db, clock, flags, push: null, origin };
    await expect(deliverMorningEmail({ ...base, mailer: failing }, job)).rejects.toThrow(
      'The SMTP server is down.',
    );
    const mailer = recordingMailer();
    await deliverMorningEmail({ ...base, mailer }, job);
    expect(mailer.sent).toEqual([]);
    clock.advance({ minutes: 5 });
    await deliverMorningEmail({ ...base, mailer }, job);
    expect(mailer.sent).toHaveLength(1);
  });
});

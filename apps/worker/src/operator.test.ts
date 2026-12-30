import { addChild, agreeToDeletion, createHousehold, membership } from '@householdr/application';
import { managedTestAccount, settableFlags } from '@householdr/application/testing';
import { signInWithPassword } from '@householdr/auth';
import { createTestAccount, testSignInContext } from '@householdr/auth/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { figureLines } from './figures';
import { operate } from './operator';

// The operator's commands as they are typed, and what they print (ADR-0018 §8, clarifications), on a
// real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

const run = (line: string) =>
  operate(
    {
      db: test.context.db,
      clock: test.context.clock,
      queue: test.context.queue,
      origin: 'https://householdr.example.org',
    },
    line.split(' '),
  );

let next = 0;
/** Robin, whose account heads Ash Lane alone. */
const head = async () => {
  const email = `robin-${String(++next)}@example.org`;
  const id = await createTestAccount(test.context.auth, { email, password: 'correct horse' });
  const made = await createHousehold(
    {
      db: test.context.db,
      actor: { account: id, twoFactor: true },
      account: { id, managed: false, guardians: [] },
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
  if (!made.ok) throw new Error(`No household: ${made.error}`);
  return { email, id, household: made.householdId };
};

/** Runs one statement under the row-level security of `household`. */
const inHousehold = async (household: string, statement: string, values: unknown[]) => {
  const client = await test.context.db.$client.connect();
  try {
    await client.query('begin');
    await client.query("select set_config('householdr.household_id', $1, true)", [household]);
    const { rows } = await client.query<{ kept: boolean }>(statement, values);
    await client.query('commit');
    return rows;
  } finally {
    client.release();
  }
};

describe('the operator’s commands', () => {
  it('show first what suspending does, in ids and counts, and do it once confirmed', async () => {
    const { email, id, household } = await head();
    const suspend = `suspend --email ${email} --reason taken-over --case 2026-1`;
    const effects = ['Households: 1, paused: 1', `- ${household}: paused`];
    expect(await run(suspend)).toEqual({
      ok: true,
      lines: [
        `Would suspend: account ${id}`,
        ...effects,
        'Nothing has changed. Add --confirm to do it.',
      ],
    });
    expect(await run(`lift --email ${email}`)).toEqual({
      ok: false,
      lines: ['Refused: not-suspended'],
    });
    expect(await run(`${suspend} --confirm`)).toEqual({
      ok: true,
      lines: [`Suspended: account ${id}`, ...effects],
    });
    expect(await run(suspend)).toMatchObject({ ok: false });
    expect(await run(`lift --email ${email}`)).toEqual({
      ok: true,
      lines: [`Lifted: account ${id}`],
    });
  });

  it('name the accounts of children nobody else guards when suspending (ADR-0018 §8)', async () => {
    const { email, id } = await head();
    const child = await managedTestAccount(test.context.db, { guardians: [id] });
    const { lines } = await run(`suspend --email ${email} --reason misuse --case 11`);
    expect(lines).toContain(`Only guardian of the accounts ${child}`);
  });

  it('get a child’s data only for a guardian of theirs (ADR-0012 §6)', async () => {
    const { id } = await head();
    const child = await managedTestAccount(test.context.db, { guardians: [id] });
    expect(await run(`data --account ${child}`)).toEqual({
      ok: false,
      lines: ['Refused: guardian-needed'],
    });
    const { lines } = await run(`data --account ${child} --guardian ${id}`);
    expect(JSON.parse(lines.join('\n'))).toMatchObject({ account: { managed: true } });
  });

  it('invite the head of a paused household again, and close one once confirmed (ADR-0030 §4)', async () => {
    const { email, household } = await head();
    const inviting = `invite-head --household ${household} --email ${email}`;
    expect(await run(inviting)).toEqual({ ok: false, lines: ['Refused: not-paused'] });
    await run(`suspend --email ${email} --reason lost-access --case 8 --confirm`);
    expect(await run(inviting)).toEqual({
      ok: true,
      lines: [
        expect.stringMatching(/^Link, once, until 2/) as string,
        expect.stringMatching(
          /^https:\/\/householdr\.example\.org\/invitations\/[\w-]{43}$/,
        ) as string,
      ],
    });
    const closing = `close --household ${household}`;
    const since = expect.stringMatching(/^Paused since 2/) as string;
    for (let i = 0; i < 2; i++) {
      expect(await run(closing)).toEqual({
        ok: true,
        lines: [since, expect.stringMatching(/^Nothing has changed/) as string],
      });
    }
    expect(await run(`${closing} --confirm`)).toEqual({
      ok: true,
      lines: [since, 'Closed. It is deleted in 14 days.'],
    });
    expect(await run(closing)).toEqual({ ok: false, lines: ['Refused: not-paused'] });
  });

  it('close for good a household its head deleted, once its 14 days stand still', async () => {
    const { email, id, household } = await head();
    const { db, clock, queue } = test.context;
    const member = await membership({ db, clock }, id, household);
    if (!member) throw new Error('No member.');
    const robin = {
      ...{ db, clock, queue, householdId: household, recentSignIn: true },
      member: { ...member, twoFactor: true },
    };
    expect(await agreeToDeletion(robin, { step: 'start-closes' })).toMatchObject({ closed: true });
    const closing = `close --household ${household}`;
    expect(await run(closing)).toEqual({ ok: false, lines: ['Refused: not-paused'] });
    await run(`suspend --email ${email} --reason lost-access --case 10 --confirm`);
    const since = expect.stringMatching(/^Closed, and its 14 days stand still since 2/) as string;
    expect(await run(closing)).toEqual({
      ok: true,
      lines: [
        since,
        'Nothing has changed. Add --confirm to close it for good: it is deleted 14 days later.',
      ],
    });
    expect(await run(`${closing} --confirm`)).toEqual({
      ok: true,
      lines: [since, 'Closed. It is deleted in 14 days.'],
    });
    expect(await run(closing)).toEqual({ ok: false, lines: ['Refused: not-paused'] });
  });

  it('sign everyone out once confirmed, and never for one account alone (ADR-0017 §11)', async () => {
    const { email, household } = await head();
    const signedIn = await signInWithPassword(
      test.context,
      { email, password: 'correct horse' },
      { address: '192.0.2.1', userAgent: null },
    );
    expect(signedIn).toMatchObject({ ok: true });
    const all = 'sign-out-everyone';
    const usage = { ok: false, lines: [expect.stringMatching(/^Usage:/) as string] };
    for (const one of [`--email ${email}`, `--household ${household}`, '--show-name', email]) {
      expect(await run(`${all} ${one} --confirm`)).toEqual(usage);
    }
    expect(await run(all)).toEqual({
      ok: true,
      lines: [
        'Would sign out: everyone',
        'Sessions: 1, requests to sign in a new device: 0',
        'Calendar addresses: 0, access keys: 0',
        'Nothing has changed. Add --confirm to do it.',
      ],
    });
    const ended = (count: number) => ({
      ok: true,
      lines: [
        'Signed out: everyone',
        `Sessions: ${String(count)}, requests to sign in a new device: 0`,
        'Calendar addresses: 0, access keys: 0',
      ],
    });
    expect(await run(`${all} --confirm`)).toEqual(ended(1));
    expect(await run(`${all} --confirm`)).toEqual(ended(0));
  });

  it('show what waits for a check with a child, and decide on it, never with the address (ADR-0043 §3)', async () => {
    const { db } = test.context;
    const child = await managedTestAccount(db);
    const own = 'mia-of-her-own@example.org';
    const none = { ok: true, lines: ['Reported, and not done yet: 0'] };
    expect(await run('take-over')).toEqual(none);
    await db.$client.query(
      `insert into auth.take_overs (account_id, email, started_at, reported_at)
       values ($1, $2, '2026-10-07T10:00:00Z', '2026-10-08T09:30:00Z')`,
      [child, own],
    );
    const line = `- account ${child}: reported 2026-10-08T09:30Z, 7 days over on 2026-10-14`;
    const open = (now: string) => ({
      ok: true,
      lines: ['Reported, and not done yet: 1', `${line}, ${now}`],
    });
    expect(await run('take-over')).toEqual(open('decide before 2026-10-22T09:30Z'));

    const yes = `take-over --account ${child} --decision yes --case 2026-1`;
    expect(await run(`${yes} --address other@example.org --confirm`)).toEqual({
      ...{ ok: false, lines: ['Refused: other-address'] },
    });
    const goesAhead = `account ${child}, it becomes the child's own on 2026-10-14`;
    expect(await run(`${yes} --address ${own}`)).toEqual({
      ok: true,
      lines: [`Would decide: ${goesAhead}`, 'Nothing has changed. Add --confirm to do it.'],
    });
    expect(await run(`${yes} --address ${own} --confirm`)).toEqual({
      ...{ ok: true, lines: [`Decided: ${goesAhead}`] },
    });
    expect(await run('take-over')).toEqual(open('yes was given'));

    expect(await run(`take-over --account ${child} --decision no --case 2026-1 --confirm`)).toEqual(
      {
        ok: true,
        lines: [`Decided: account ${child}, it ended, and the account stays as it was`],
      },
    );
    expect(await run('take-over')).toEqual(none);

    // Half a command, or one with what belongs to another, does nothing.
    for (const wrong of [
      'take-over --confirm',
      `take-over --account ${child}`,
      `take-over --account ${child} --decision no --case 1 --reason misuse`,
      `lift --account ${child} --decision no`,
    ]) {
      expect(await run(wrong), wrong).toEqual({
        ...{ ok: false, lines: [expect.stringMatching(/^Usage:/) as string] },
      });
    }
    expect(await run(`take-over --account ${child} --decision yes --case 1`)).toMatchObject({
      ...{ ok: false, lines: ['Refused: invalid', expect.stringMatching(/^Usage:/) as string] },
    });
  });

  it('say which consent ages keep a child who takes their account over waiting, before the yes (ADR-0043 §5)', async () => {
    const { db } = test.context;
    const child = await managedTestAccount(db, { birthDate: '2012-03-02' });
    const own = 'mia-with-two-homes@example.org';
    const households = [(await head()).household, (await head()).household].toSorted();
    const [first = '', second = ''] = households;
    for (const household of households) {
      await inHousehold(
        household,
        `insert into members (household_id, name, role, birth_date, account_id)
         values ($1, 'Mia', 'child', '2012-03-02', $2)`,
        [household, child],
      );
    }
    await db.$client.query(
      `insert into auth.take_overs (account_id, email, started_at, reported_at)
       values ($1, $2, '2026-10-07T10:00:00Z', '2026-10-08T09:30:00Z')`,
      [child, own],
    );
    const line = `- account ${child}: reported 2026-10-08T09:30Z, 7 days over on 2026-10-14`;
    const shows = async (now: string, ...ages: string[]) => {
      expect(await run('take-over')).toEqual({
        ok: true,
        lines: ['Reported, and not done yet: 1', `${line}, ${now}`, ...ages],
      });
    };
    // Old enough in Belgium, so only a guardian's report has it wait.
    await shows('decide before 2026-10-22T09:30Z');

    const moves = 'update households set country = $2 where id = $1';
    await inHousehold(second, moves, [second, 'FR']);
    const ages = [
      '  Younger than the consent age in the country of a household of theirs:',
      `  - household ${first}: from 13, old enough`,
      `  - household ${second}: from 15, the child is younger`,
    ];
    await shows('decide before 2026-10-22T09:30Z', ...ages);
    const yes = `take-over --account ${child} --decision yes --case 2026-1 --address ${own}`;
    const goesAhead = `account ${child}, it becomes the child's own on 2026-10-14`;
    expect(await run(yes)).toEqual({
      ok: true,
      lines: [
        ...[`Would decide: ${goesAhead}`, ...ages],
        'Nothing has changed. Add --confirm to do it.',
      ],
    });
    // It still counts, and after it no household's age matters any more.
    expect(await run(`${yes} --confirm`)).toEqual({
      ok: true,
      lines: [`Decided: ${goesAhead}`, ...ages],
    });
    await shows('yes was given');
    await inHousehold(first, moves, [first, 'NL']);
    await shows('yes was given');
    await run(`take-over --account ${child} --decision no --case 2026-1 --confirm`);
  });

  it('take an account by its id as by its address, but not by both', async () => {
    const { email, id, household } = await head();
    const why = '--reason lost-access --case 9 --confirm';
    const inviting = `invite-head --household ${household}`;
    const unknown = `--account ${crypto.randomUUID()}`;
    expect(await run(`suspend ${unknown} ${why}`)).toMatchObject({
      ok: false,
      lines: ['Refused: not-found', expect.any(String) as string],
    });
    expect(await run(`suspend --account ${id} ${why}`)).toEqual({
      ok: true,
      lines: [`Suspended: account ${id}`, 'Households: 1, paused: 1', `- ${household}: paused`],
    });
    expect(await run(`${inviting} ${unknown}`)).toEqual({
      ok: false,
      lines: ['Refused: not-head'],
    });
    expect(await run(`${inviting} --account ${id}`)).toMatchObject({ ok: true });
    for (const command of [`suspend ${why}`, 'lift', inviting]) {
      expect(await run(`${command} --account ${id} --email ${email}`)).toMatchObject({
        ok: false,
        lines: [expect.stringMatching(/^Usage:/) as string],
      });
    }
    expect(await run(`lift ${unknown}`)).toEqual({ ok: false, lines: ['Refused: not-found'] });
    expect(await run(`lift --account ${id}`)).toEqual({
      ok: true,
      lines: [`Lifted: account ${id}`],
    });
  });

  it('delete a child’s account once confirmed, and first name the guardians who have to agree (ADR-0033)', async () => {
    const guardians = [(await head()).id, (await head()).id];
    const child = await managedTestAccount(test.context.db, { guardians });
    const agreeing = `Guardians who have to agree: ${guardians.toSorted().join(' ')}`;
    expect(await run(`delete --account ${child}`)).toEqual({
      ok: true,
      lines: [
        `Would delete: account ${child}`,
        agreeing,
        'Nothing has changed. Add --confirm to do it.',
      ],
    });
    expect(await run(`delete --account ${child} --confirm`)).toEqual({
      ok: true,
      lines: [`Deleted: account ${child}`],
    });
    expect(await run(`delete --account ${child}`)).toEqual({
      ok: false,
      lines: ['Refused: not-found'],
    });
  });

  it.each(['--guardian', '--household', '--member', '--reason', '--case'])(
    'never delete an account with %s, which deleting doesn’t use',
    async (option) => {
      const { id } = await head();
      const child = await managedTestAccount(test.context.db, { guardians: [id] });
      const line = `delete --account ${child} ${option} ${id} --confirm`;
      expect(await run(line)).toEqual({
        ok: false,
        lines: [expect.stringContaining('Usage:') as string],
      });
      expect(await run(`delete --account ${child}`)).toMatchObject({ ok: true });
    },
  );

  it('leave, delete and get the data for a suspended account, in ids and counts (ADR-0018 §2)', async () => {
    const { email, id, household } = await head();
    const named = `--account ${id}`;
    const refusal = { ok: false, lines: ['Refused: not-suspended'] };
    const leave = `leave ${named} --household ${household}`;
    for (const line of [leave, `delete ${named}`, `data ${named}`]) {
      expect(await run(line)).toEqual(refusal);
    }
    await run(`suspend ${named} --reason taken-over --case 10 --confirm`);
    const data = await run(`data ${named}`);
    expect(JSON.parse(data.lines.join('\n'))).toMatchObject({ account: { email } });
    const nothing = 'Nothing has changed. Add --confirm to do it.';
    const closes = `- ${household}: closes`;
    expect(await run(`delete ${named}`)).toEqual({
      ok: true,
      lines: [`Would delete: account ${id}`, closes, nothing],
    });
    expect(await run(leave)).toEqual({
      ok: true,
      lines: [`Would leave: account ${id}`, closes, nothing],
    });
    expect(await run(`${leave} --show-name --confirm`)).toEqual({
      ok: true,
      lines: [`Left: account ${id}`, closes],
    });
    expect(await run(`delete ${named} --confirm`)).toEqual({
      ok: true,
      lines: [`Deleted: account ${id}`],
    });
  });

  it.each([
    ['leave shows them as a former member', '', false],
    ['leave --show-name keeps their name', ' --show-name', true],
  ])('%s in the household’s history (ADR-0012 §6)', async (_, flag, kept) => {
    const { id, household } = await head();
    const alex = await head();
    const inIt = (statement: string, values: unknown[]) =>
      inHousehold(household, statement, values);
    const [robin] = await inIt('select id, shows_name as kept from members', []);
    await inIt(
      "insert into members (household_id, account_id, name, role) values ($1, $2, 'Alex', 'head')",
      [household, alex.id],
    );
    // A published week with Robin in it, so the history keeps them when they leave.
    await inIt(
      `insert into plans (household_id, week_start, week_end, status, drafted_at, published_at)
        values ($1, '2026-10-05', '2026-10-11', 'published', now(), now())`,
      [household],
    );
    await run(`suspend --account ${id} --reason taken-over --case 10 --confirm`);
    expect(await run(`leave --account ${id} --household ${household}${flag} --confirm`)).toEqual({
      ok: true,
      lines: [`Left: account ${id}`, `- ${household}: goes on`],
    });
    expect(
      await inIt('select id, shows_name as kept from members where account_id is null', []),
    ).toEqual([{ ...robin, kept }]);
  });

  it('delete the profile of someone without an account, once confirmed (ADR-0012 §6)', async () => {
    const { id, household } = await head();
    const { db, clock } = test.context;
    const member = await membership({ db, clock }, id, household);
    if (!member) throw new Error('No member.');
    const robin = { db, clock, householdId: household, member: { ...member, twoFactor: true } };
    const consentText = { text: 'I consent.', language: 'en' };
    const added = await addChild(
      { ...robin, consentText },
      { name: 'Kim', birthDate: '2016-03-01', consent: true },
    );
    if (!added.ok) throw new Error(`No child: ${added.error}`);
    const kim = added.memberId;
    const deleting = `delete-profile --household ${household} --member ${kim}`;
    const what = [
      `- ${household}: current member`,
      'Consent records kept: 1',
      `Guardians with a say: ${id}`,
    ];
    for (let i = 0; i < 2; i++) {
      expect(await run(deleting)).toEqual({
        ok: true,
        lines: [
          `Would delete: profile ${kim}`,
          ...what,
          'Nothing has changed. Add --confirm to do it.',
        ],
      });
    }
    await inHousehold(household, 'update members set had_account = true where id = $1', [kim]);
    what[0] = `- ${household}: current member, had an account before`;
    expect(await run(`${deleting} --confirm`)).toEqual({
      ok: true,
      lines: [`Deleted: profile ${kim}`, ...what],
    });
    const linked = `delete-profile --household ${household} --member ${member.id} --confirm`;
    expect(await run(linked)).toEqual({ ok: false, lines: ['Refused: has-account'] });
    for (const line of ['delete-profile', `delete-profile --member ${member.id}`]) {
      expect(await run(line)).toEqual({ ok: false, lines: ['Refused: not-found'] });
    }
  });

  it('say how they are typed when they can’t be read', async () => {
    for (const line of ['', 'erase', 'suspend now', 'lift --everyone']) {
      expect(await run(line)).toMatchObject({
        ok: false,
        lines: [expect.stringMatching(/^Usage:/) as string],
      });
    }
  });
});

describe('the operator’s figures (ADR-0052)', () => {
  /** `line` in a later month, with the setting released and the privacy text in effect since September. */
  const made = (line: string, more = {}) =>
    operate(
      {
        db: test.context.db,
        clock: { now: () => Temporal.Instant.from('2026-11-05T10:00:00Z') },
        queue: test.context.queue,
        origin: 'https://householdr.example.org',
        flags: settableFlags({ 'operator-figures': true }),
        figuresSince: '2026-09-15',
        ...more,
      },
      line.split(' '),
    );

  it('refuses until every household can switch it off (§7)', async () => {
    expect(await run('figures')).toEqual({ ok: false, lines: ['Refused: not-released'] });
    expect(await made('figures', { figuresSince: undefined })).toEqual({
      ok: false,
      lines: ['Refused: no-day'],
    });
  });

  it('takes no option that could tell households apart (§4)', async () => {
    const { household } = await head();
    for (const more of [`--household ${household}`, '--confirm', '--show-name', '--case 1']) {
      const answer = await made(`figures ${more}`);
      expect(answer.ok).toBe(false);
      expect(answer.lines[0]).toContain('Usage:');
    }
  });

  it('prints every figure as too few while there are few households', async () => {
    const { ok, lines } = await made('figures');
    expect(ok).toBe(true);
    expect(lines[0]).toBe('Figures for 2026-10, in UTC, over the households that count');
    expect(lines).toContain('Active households: too few households');
    expect(lines).toContain(
      '- other countries: active too few households, done too few households, planned per week too few households',
    );
    expect(lines.filter((line) => line === '- any other: too few households')).toHaveLength(2);
  });

  it('names the kind of error when a household can’t be read, and no household (§4)', async () => {
    const { household } = await head();
    await inHousehold(
      household,
      "update households set first_plan_week = '2026-08-17', time_zone = 'Nowhere/Land'",
      [],
    );
    await expect(made('figures')).resolves.toEqual({
      ok: false,
      lines: ['Failed: a household couldn’t be read (RangeError), so there is no report.'],
    });
    await inHousehold(household, "update households set time_zone = 'Europe/Brussels'", []);
  });

  it('leaves a household out and counts it again, once confirmed (§5)', async () => {
    const { household } = await head();
    const nothing = 'Nothing has changed. Add --confirm to do it.';
    expect(await run(`figures-out --household ${household}`)).toEqual({
      ok: true,
      lines: [`Would be: household ${household}, left out from the next report on`, nothing],
    });
    expect(await run(`figures-out --household ${household} --confirm`)).toEqual({
      ok: true,
      lines: [`Done: household ${household}, left out from the next report on`],
    });
    expect(await run(`figures-out --household ${household} --confirm`)).toEqual({
      ok: true,
      lines: ['It was left out already.'],
    });
    expect(await run(`figures-in --household ${household} --confirm`)).toEqual({
      ok: true,
      lines: [`Done: household ${household}, counted from the next full month`],
    });
    expect(await run('figures-out')).toEqual({ ok: false, lines: ['Refused: no-household'] });
    const mixed = await run(`figures-out --household ${household} --case 1`);
    expect(mixed.ok).toBe(false);
  });
});

describe('figureLines', () => {
  it('writes each figure, rounded, by the catalogue’s names (ADR-0052 §3, §4)', () => {
    const lines = figureLines({
      month: Temporal.PlainYearMonth.from('2026-10'),
      figures: {
        active: 15,
        stayed: 'under 10',
        done: 65,
        byHand: 'over 90',
        countries: [{ country: 'BE', active: 10, done: 60, minutesPerWeek: 0 }],
        tasks: [
          { template: 'vacuum', households: 40, minutes: 30, timesInFourWeeks: 0, done: null },
        ],
        areas: [{ area: 'living-spaces', minutesPerWeek: 45, done: 70 }],
      },
    });
    expect(lines).toEqual(
      expect.arrayContaining([
        'Active households: 15',
        'Staying power, still active in the 8th week after their first: under 10%',
        'Plans followed, planned tasks done in their week: 65%',
        'Changed by hand, swapped or given by a head: over 90%',
        '- Belgium: active 10, done 60%, planned per week under 5 minutes',
        '- Vacuum the floors: in 40% of households, set to 30 minutes, planned less than once in 4 weeks, done too few households',
        '- Living spaces: planned per week 45 minutes, done 70%',
      ]),
    );
  });

  it.each([
    [1, 'planned once in 4 weeks'],
    [4, 'planned 4 times in 4 weeks'],
    [null, 'planned too few households'],
  ])('says a task that is planned %s times in 4 weeks', (timesInFourWeeks, said) => {
    const task = { template: 'vacuum', households: 40, minutes: 30, done: 60 } as const;
    const lines = figureLines({
      month: Temporal.PlainYearMonth.from('2026-10'),
      figures: {
        active: 15,
        stayed: 50,
        done: 65,
        byHand: 20,
        countries: [],
        tasks: [{ ...task, timesInFourWeeks }],
        areas: [],
      },
    });
    expect(lines).toContain(
      `- Vacuum the floors: in 40% of households, set to 30 minutes, ${said}, done 60%`,
    );
  });
});

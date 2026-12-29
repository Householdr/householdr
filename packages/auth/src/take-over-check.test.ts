import { mayTakeOver, openTakeOver } from '@householdr/application';
import { managedTestAccount, recordingLogger } from '@householdr/application/testing';
import {
  accountEmails,
  accountPushes,
  accounts,
  sessions,
  takeOverChecks,
  takeOvers,
  verifications,
  type JobQueue,
} from '@householdr/db';
import { startTestQueue } from '@householdr/db/testing';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prepareAccountEmail } from './account-emails';
import { deleteByOperator } from './suspended-rights';
import { suspendAccount } from './suspension';
import { finishTakeOvers, stopTakeOver, stopTakeOverByLink } from './take-over';
import {
  decideTakeOver,
  deleteOldTakeOverChecks,
  logOpenChecks,
  openChecks,
  reportTakeOver,
  tellOfChecks,
} from './take-over-check';
import { createTestAccount, testSessionOf, testSignInContext } from './testing';

// A guardian reports that they don't think their child asked to take the account over, and the
// operator checks it with the child (ADR-0043 §3), on a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let queue: JobQueue;
let context: Awaited<ReturnType<typeof testSignInContext>>['context'] & {
  logger: ReturnType<typeof recordingLogger>;
  terms: null;
};
beforeAll(async () => {
  test = await testSignInContext();
  queue = await startTestQueue(test.context.db);
  context = { ...test.context, queue, logger: recordingLogger(), terms: null };
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await test.close();
});

let next = 0;
const adult = () =>
  createTestAccount(context.auth, {
    email: `guardian-${String(++next)}@example.org`,
    password: 'correct horse',
  });

/** The context, that many days later. */
const later = (days: number, minutes = 0) => ({
  ...context,
  clock: { now: () => context.clock.now().add({ minutes: days * 24 * 60 + minutes }) },
});

/** A child of two guardians who confirmed their new address `daysAgo` days ago. */
const taking = async (daysAgo = 0) => {
  const { db, clock } = context;
  const guardians = [await adult(), await adult()] as const;
  const id = await managedTestAccount(db, { guardians, birthDate: '2011-03-02' });
  const { session } = await testSessionOf(context.auth, id);
  const email = `mia-${String(++next)}@example.org`;
  const startedAt = new Date(clock.now().subtract({ hours: daysAgo * 24 }).epochMilliseconds);
  await db.insert(takeOvers).values({ accountId: id, email, startedAt });
  const [sent] = await db
    .insert(accountEmails)
    .values({ kind: 'take-over-started', accountId: id, email })
    .returning({ id: accountEmails.id });
  const prepared = await prepareAccountEmail(context, sent?.id ?? '');
  if (prepared?.kind !== 'take-over-started') throw new Error('No link');
  await db.delete(accountEmails).where(eq(accountEmails.accountId, id));
  return { id, guardians, session, email, stop: prepared.link.split('/').at(-1) ?? '' };
};
type Taking = Awaited<ReturnType<typeof taking>>;

const report = ({ id, guardians }: Taking, guardian = guardians[0]) =>
  reportTakeOver(context, guardian, { child: id });

/** The operator says it was the child, or not. */
const decide = (
  { id, email }: Taking,
  decision: 'yes' | 'no',
  { as = context, address = email }: { as?: ReturnType<typeof later>; address?: string } = {},
) => {
  const input = { account: id, decision, caseNumber: '2026-1' };
  const typed = decision === 'yes' ? { ...input, address } : input;
  return decideTakeOver(as, typed, { preview: false });
};

/** What the operator was e-mailed about. */
const told: string[] = [];
const tell = (as: ReturnType<typeof later> = context) =>
  tellOfChecks({
    ...as,
    tellOperator: (account) => {
      told.push(account);
      return Promise.resolve();
    },
  });

/** The kinds of what `account` is e-mailed and pushed. */
const sentTo = async (account: string) => {
  const { db } = context;
  const emails = await db
    .select({ kind: accountEmails.kind })
    .from(accountEmails)
    .where(eq(accountEmails.accountId, account))
    .orderBy(accountEmails.createdAt);
  const pushes = await db
    .select({ kind: accountPushes.kind })
    .from(accountPushes)
    .where(eq(accountPushes.accountId, account))
    .orderBy(accountPushes.at);
  return { emails: emails.map(({ kind }) => kind), pushes: pushes.map(({ kind }) => kind) };
};

const stateOf = async (child: Pick<Taking, 'id'>) => {
  const { db } = context;
  const [account] = await db.select().from(accounts).where(eq(accounts.id, child.id));
  const links = await db.$count(
    verifications,
    and(eq(verifications.purpose, 'take-over-stop'), eq(verifications.value, child.id)),
  );
  return {
    managed: account?.managed,
    email: account?.email,
    links,
    state: (await openTakeOver(db, child.id))?.state ?? null,
  };
};

describe('a report (ADR-0043 §3)', () => {
  it('has the change wait for the operator, whatever guardian asks, once', async () => {
    const child = await taking();
    expect(await stateOf(child)).toMatchObject({ state: 'open' });
    expect(await report(child, child.guardians[1])).toEqual({ ok: true });
    expect(await report(child)).toEqual({ ok: true });
    expect(await stateOf(child)).toMatchObject({ state: 'checking', managed: true, links: 1 });
    await finishTakeOvers(later(8));
    expect(await stateOf(child)).toMatchObject({ state: 'checking', managed: true });
  });

  it('tells everyone alike, once, and neither who asked for it nor the address', async () => {
    const child = await taking();
    await report(child);
    await tell();
    await tell(later(0, 5));
    expect(await sentTo(child.id)).toEqual({
      ...{ emails: ['take-over-checking'], pushes: ['take-over-checking'] },
    });
    for (const guardian of child.guardians) {
      const kinds = ['child-take-over-checking'];
      expect(await sentTo(guardian)).toEqual({ emails: kinds, pushes: kinds });
    }
    const { db } = context;
    const [toChild] = await db
      .select({ id: accountEmails.id })
      .from(accountEmails)
      .where(eq(accountEmails.accountId, child.id));
    expect(await prepareAccountEmail(context, toChild?.id ?? '')).toMatchObject({
      ...{ kind: 'take-over-checking', to: child.email },
    });
    // By the moment kept with it, a push finds out whether it still holds.
    const [told] = await db
      .select()
      .from(accountPushes)
      .where(eq(accountPushes.accountId, child.id));
    const [kept] = await db.select().from(takeOvers).where(eq(takeOvers.accountId, child.id));
    expect(told?.at).toEqual(kept?.toldAt);
    // Nothing kept of it says who.
    const [row] = await db.select().from(takeOvers).where(eq(takeOvers.accountId, child.id));
    for (const guardian of child.guardians) expect(JSON.stringify(row)).not.toContain(guardian);
  });

  it('tells the operator at once, and once more after 7 days without a decision', async () => {
    const child = await taking();
    await report(child);
    const times = () => told.filter((account) => account === child.id).length;
    for (const [days, count] of [
      [0, 1],
      [6, 1],
      [7, 2],
      [8, 2],
      [13, 2],
    ] as const) {
      await tell(later(days, 1));
      expect(times(), `after ${String(days)} days`).toBe(count);
    }
    const decided = await taking();
    await report(decided);
    await decide(decided, 'yes');
    await tell(later(7, 1));
    expect(told).not.toContain(decided.id);
  });

  it('tries the operator again when their e-mail fails, but tells the others once (CODE-3)', async () => {
    const child = await taking();
    await report(child);
    const logger = recordingLogger();
    const failing = {
      ...{ ...context, logger },
      tellOperator: (account: string) =>
        account === child.id ? Promise.reject(new Error('No mail')) : Promise.resolve(),
    };
    await expect(tellOfChecks(failing)).rejects.toThrow('take-over.not-told: 1 accounts');
    expect(logger.lines).toEqual([
      { level: 'error', event: 'take-over.not-told', fields: { account: child.id } },
    ]);
    await tell();
    expect(told).toContain(child.id);
    expect((await sentTo(child.id)).emails).toEqual(['take-over-checking']);
  });

  it('is only for a guardian of theirs, while it is open and not checked yet (TEST-4)', async () => {
    const child = await taking();
    const { id, guardians } = child;
    for (const other of [await adult(), id]) {
      expect(await report(child, other)).toEqual({ ok: false, error: 'not-allowed' });
    }
    for (const input of [{}, { child: 'nobody' }, { child: guardians[0] }]) {
      expect(await reportTakeOver(context, guardians[0], input)).toEqual({
        ...{ ok: false, error: 'not-allowed' },
      });
    }
    expect(await stateOf(child)).toMatchObject({ state: 'open' });
    await report(child);
    await decide(child, 'yes');
    expect(await report(child)).toEqual({ ok: false, error: 'checked' });
    expect(await stateOf(child)).toMatchObject({ state: 'approved' });
    await stopTakeOverByLink(context, child.stop);
    expect(await report(child)).toEqual({ ok: false, error: 'not-open' });
  });

  it('ends it after 14 days without a decision, and not before', async () => {
    const child = await taking();
    await report(child);
    await finishTakeOvers(later(14, -1));
    expect(await stateOf(child)).toMatchObject({ state: 'checking' });
    // Too late for the operator, also before the worker ended it.
    expect(await decide(child, 'yes', { as: later(14) })).toEqual({ ok: false, error: 'lapsed' });
    await finishTakeOvers(later(14));
    expect(await stateOf(child)).toMatchObject({ state: null, managed: true, links: 0 });
    expect((await sentTo(child.id)).emails).toEqual(['take-over-ended']);
    for (const guardian of child.guardians) {
      expect((await sentTo(guardian)).emails).toEqual(['child-take-over-ended']);
    }
  });
});

describe('the operator’s decision (ADR-0043 §3)', () => {
  it('yes: goes ahead on its day, told to everyone, and only the link still stops it', async () => {
    const child = await taking();
    await report(child);
    const day = '2026-10-15';
    const outcome = { ok: true, accountId: child.id, outcome: 'goes-ahead', day, ages: [] };
    expect(await decide(child, 'yes')).toEqual(outcome);
    expect(await stateOf(child)).toMatchObject({ state: 'approved', managed: true, links: 1 });
    expect(await sentTo(child.id)).toEqual({
      ...{ emails: ['take-over-goes-ahead'], pushes: ['take-over-goes-ahead'] },
    });
    for (const guardian of child.guardians) {
      expect((await sentTo(guardian)).emails).toEqual(['child-take-over-goes-ahead']);
    }
    expect(await stopTakeOver(context, child.session)).toBe(false);
    expect(await stateOf(child)).toMatchObject({ state: 'approved', links: 1 });
    await finishTakeOvers(later(7, -1));
    expect(await stateOf(child)).toMatchObject({ managed: true });
    await finishTakeOvers(later(7));
    expect(await stateOf(child)).toMatchObject({ managed: false, email: child.email });

    const stopped = await taking();
    await report(stopped);
    await decide(stopped, 'yes');
    expect(await stopTakeOverByLink(context, stopped.stop)).toBe(true);
    expect(await stateOf(stopped)).toMatchObject({ state: null, managed: true });
  });

  it('yes: is done at once when the 7 days are over, and everyone is told that instead', async () => {
    const child = await taking(9);
    await report(child);
    expect(await decide(child, 'yes')).toMatchObject({ ok: true, outcome: 'done' });
    expect(await stateOf(child)).toMatchObject({ managed: false, email: child.email, links: 0 });
    expect((await sentTo(child.id)).emails).toEqual(['took-over']);
    for (const guardian of child.guardians) {
      expect((await sentTo(guardian)).emails).toEqual(['child-took-over']);
    }
    const taken = await taking(9);
    await report(taken);
    await createTestAccount(context.auth, { email: taken.email, password: 'correct horse' });
    expect(await decide(taken, 'yes')).toMatchObject({ ok: true, outcome: 'ended' });
    expect(await stateOf(taken)).toMatchObject({ state: null, managed: true });
  });

  it('yes: takes the address the child named, and says nothing of the right one', async () => {
    const child = await taking();
    await report(child);
    const other = await decide(child, 'yes', { address: 'other@example.org' });
    expect(other).toEqual({ ok: false, error: 'other-address' });
    expect(await stateOf(child)).toMatchObject({ state: 'checking' });
    // However it is typed.
    const typed = ` ${child.email.toUpperCase()} `;
    expect(await decide(child, 'yes', { address: typed })).toMatchObject({ ok: true });
    expect(await decide(child, 'yes')).toEqual({ ok: false, error: 'approved-already' });
  });

  it('no: ends it, also after a yes, or without a report', async () => {
    for (const before of ['reported', 'yes', 'nothing'] as const) {
      const child = await taking();
      if (before !== 'nothing') await report(child);
      if (before === 'yes') await decide(child, 'yes');
      expect(await decide(child, 'no'), before).toMatchObject({ ok: true, outcome: 'ended' });
      expect(await stateOf(child)).toMatchObject({ state: null, managed: true, links: 0 });
      // One written that it goes ahead isn't sent any more.
      expect((await sentTo(child.id)).emails).toEqual(['take-over-ended']);
      expect(await decide(child, 'no')).toEqual({ ok: false, error: 'not-open' });
    }
  });

  it('yes: says so when the account was deleted before it was done', async () => {
    const child = await taking(9);
    await report(child);
    const deleted = { shownAs: 'former member', preview: false } as const;
    const db = Object.assign(Object.create(context.db) as typeof context.db, {
      transaction: async (work: Parameters<typeof context.db.transaction>[0]) => {
        const decided = await context.db.transaction(work);
        await deleteByOperator(context, { account: child.id }, deleted);
        return decided;
      },
    });
    const yes = await decide(child, 'yes', { as: { ...context, db } });
    expect(yes).toMatchObject({ ok: true, outcome: 'deleted' });
    expect(await stateOf(child)).toMatchObject({ managed: undefined, state: null });
  });

  it('is refused without a report, an account, or all it takes, and a preview changes nothing', async () => {
    const child = await taking();
    expect(await decide(child, 'yes')).toEqual({ ok: false, error: 'not-reported' });
    await report(child);
    const good = { account: child.id, decision: 'yes', caseNumber: '1', address: child.email };
    const preview = (input: object) =>
      decideTakeOver(context, { ...good, ...input }, { preview: true });
    for (const wrong of [
      { account: undefined },
      { decision: 'maybe' },
      { caseNumber: undefined },
      { caseNumber: 'Mia 1' },
      { address: undefined },
      { decision: 'no' },
    ]) {
      expect(await preview(wrong)).toEqual({ ok: false, error: 'invalid' });
    }
    const nobody = { account: crypto.randomUUID() };
    expect(await preview(nobody)).toEqual({ ok: false, error: 'not-found' });
    expect(await preview({})).toMatchObject({ ok: true, outcome: 'goes-ahead' });
    const no = { decision: 'no', address: undefined };
    expect(await preview(no)).toMatchObject({ ok: true, outcome: 'ended' });
    expect(await stateOf(child)).toMatchObject({ state: 'checking', links: 1 });
    expect(await sentTo(child.id)).toEqual({ emails: [], pushes: [] });
    expect(await context.db.$count(takeOverChecks, eq(takeOverChecks.accountId, child.id))).toBe(0);
  });

  it('is kept a year with its case number, without the account once that is gone (§6)', async () => {
    const { db } = context;
    const [stays, goes] = [await taking(), await taking()];
    for (const child of [stays, goes]) await report(child);
    await decide(stays, 'yes');
    await decide(goes, 'no');
    const kept = await db
      .select({ decision: takeOverChecks.decision, caseNumber: takeOverChecks.caseNumber })
      .from(takeOverChecks)
      .where(eq(takeOverChecks.accountId, stays.id));
    expect(kept).toEqual([{ decision: 'yes', caseNumber: '2026-1' }]);
    const all = await db.$count(takeOverChecks);
    await db.delete(accounts).where(eq(accounts.id, goes.id));
    expect(await db.$count(takeOverChecks, eq(takeOverChecks.accountId, goes.id))).toBe(0);
    expect(await db.$count(takeOverChecks)).toBe(all);
    await deleteOldTakeOverChecks(later(365, -1));
    expect(await db.$count(takeOverChecks)).toBe(all);
    await deleteOldTakeOverChecks(later(365));
    expect(await db.$count(takeOverChecks)).toBe(0);
  });
});

describe('what the operator sees is open (ADR-0043 §3)', () => {
  it('is in ids and dates, the oldest first, and named in the log until decided', async () => {
    const [first, second, unreported] = [await taking(2), await taking(), await taking()];
    await reportTakeOver(later(0, -5), first.guardians[0], { child: first.id });
    await report(second);
    const mine = async () =>
      (await openChecks(context)).filter(({ account }) =>
        [first.id, second.id, unreported.id].includes(account),
      );
    const reported = context.clock.now();
    const open = [
      {
        ...{ account: first.id, reported: reported.subtract({ minutes: 5 }), day: '2026-10-13' },
        until: reported.subtract({ minutes: 5 }).add({ hours: 14 * 24 }),
        ages: [],
      },
      {
        ...{ account: second.id, reported, day: '2026-10-15' },
        until: reported.add({ hours: 14 * 24 }),
        ages: [],
      },
    ];
    expect(JSON.stringify(await mine())).toBe(JSON.stringify(open));
    const logged = async () => {
      const logger = recordingLogger();
      await logOpenChecks({ db: context.db, logger });
      return logger.lines;
    };
    const line = (account: string) => ({
      ...{ level: 'warn', event: 'take-over.to-check', fields: { account } },
    });
    expect(await logged()).toEqual(expect.arrayContaining([line(first.id), line(second.id)]));
    expect(await logged()).not.toContainEqual(line(unreported.id));
    await decide(first, 'yes');
    expect(await logged()).not.toContainEqual(line(first.id));
    // Still shown, as the operator can end it until it is done.
    expect((await mine())[0]).toMatchObject({ account: first.id, until: null });
  });
});

describe('a report and every way on or out, in every order (ADR-0043 §2, §3, §5; TEST-10)', () => {
  const ways = {
    'stopped in the app': ({ session }: Taking) => stopTakeOver(context, session),
    'stopped by the link': ({ stop }: Taking) => stopTakeOverByLink(context, stop),
    reported: (child: Taking) => report(child),
    'found to be the child': (child: Taking) => decide(child, 'yes'),
    'found not to be': (child: Taking) => decide(child, 'no'),
    'finished by the worker': () => finishTakeOvers(context),
    'told by the worker': () => tell(),
    suspended: ({ id }: Taking) =>
      suspendAccount(
        context,
        { account: id, reason: 'taken-over', caseNumber: '2026-1' },
        { preview: false },
      ),
  };
  type Way = keyof typeof ways;
  const names = Object.keys(ways) as Way[];
  const pairs = names.flatMap((first) => names.map((second) => [first, second] as const));

  /** The account is the child's own only without a report, or after a yes, and is told to be. */
  const fits = async (child: Taking) => {
    const { db } = context;
    const { managed, email, links, state } = await stateOf(child);
    const yes = await db.$count(
      takeOverChecks,
      and(eq(takeOverChecks.accountId, child.id), eq(takeOverChecks.decision, 'yes')),
    );
    const kinds = (await sentTo(child.guardians[0])).emails;
    expect((await sentTo(child.guardians[1])).emails.toSorted()).toEqual(kinds.toSorted());
    expect(kinds.filter((kind) => kind === 'child-took-over')).toHaveLength(managed ? 0 : 1);
    expect(new Set(kinds).size, 'told once of each').toBe(kinds.length);
    expect(links).toBe(state === null ? 0 : 1);
    if (managed) expect(email).not.toBe(child.email);
    else {
      expect({ email, state }).toEqual({ email: child.email, state: null });
      expect(await db.$count(sessions, eq(sessions.userId, child.id))).toBe(0);
    }
    return { managed, state, yes };
  };

  it.each(pairs)('reported, %s, then %s', async (first, second) => {
    // The 7 days are over, so a yes and the worker make it the child's own at once.
    const child = await taking(8);
    await report(child);
    for (const way of [first, second]) {
      await ways[way](child);
      const { managed, yes } = await fits(child);
      if (!managed) expect(yes).toBe(1);
    }
  });

  it.each(pairs.filter(([first, second]) => names.indexOf(first) <= names.indexOf(second)))(
    '%s and %s at the same moment',
    async (first, second) => {
      for (const reported of [true, false, true, false]) {
        const child = await taking(8);
        if (reported) await report(child);
        await Promise.all([ways[first](child), ways[second](child)]);
        const { managed, yes } = await fits(child);
        if (reported && !managed) expect(yes).toBe(1);
      }
    },
  );
});

describe('all at once, none waits for another in a circle (TEST-10)', () => {
  /** Waits, at most 4 seconds, until `count` connections to this database wait for a lock. */
  const blocked = async (count: number) => {
    for (const until = Date.now() + 4_000; Date.now() < until;) {
      const { rows } = await context.db.execute(
        sql`select pid from pg_stat_activity
        where datname = current_database() and cardinality(pg_blocking_pids(pid)) > 0`,
      );
      if (rows.length === count) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`Not ${String(count)} waiting for a lock.`);
  };
  const suspend = ({ id }: Taking) =>
    suspendAccount(
      context,
      { account: id, reason: 'taken-over', caseNumber: '2026-1' },
      { preview: false },
    );

  const erase = ({ id }: Taking) =>
    deleteByOperator(context, { account: id }, { shownAs: 'former member', preview: false });

  it.each([
    ['suspended', suspend, { ok: true }],
    // The link ended it first.
    ['found not to be', (child: Taking) => decide(child, 'no'), { ok: false, error: 'not-open' }],
  ] as const)('stopped by the link, a yes meanwhile, and %s', async (_, last, value) => {
    // The 7 days aren't over, so the yes has an e-mail written that it goes ahead.
    const child = await taking(1);
    await report(child);
    let stopped!: Promise<PromiseSettledResult<boolean>[]>;
    let other!: Promise<PromiseSettledResult<unknown>[]>;
    await context.db.transaction(async (tx) => {
      await tx.select().from(verifications).where(eq(verifications.value, child.id)).for('update');
      // Past the e-mails, it waits for the link; then another comes, past that new e-mail.
      stopped = Promise.allSettled([stopTakeOverByLink(context, child.stop)]);
      await blocked(1);
      expect(await decide(child, 'yes')).toMatchObject({ outcome: 'goes-ahead' });
      other = Promise.allSettled([last(child)]);
      await blocked(2);
    });
    expect(await stopped).toEqual([{ status: 'fulfilled', value: true }]);
    const [result] = await other;
    expect(result).toMatchObject({ status: 'fulfilled', value });
    expect(await stateOf(child)).toMatchObject({ managed: true, state: null, links: 0 });
  });

  it('a report, both decisions, every way to stop, the worker, a suspension and a deletion', async () => {
    for (let round = 0; round < 12; round += 1) {
      const child = await taking(round % 2 === 0 ? 1 : 8);
      if (round % 3 > 0) await report(child);
      const deletes = round % 4 === 3;
      const all = await Promise.allSettled([
        decide(child, 'yes'),
        report(child),
        tell(),
        stopTakeOverByLink(context, child.stop),
        decide(child, 'no'),
        stopTakeOver(context, child.session),
        finishTakeOvers(context),
        suspend(child),
        ...(deletes ? [erase(child)] : []),
      ]);
      expect(all.filter(({ status }) => status === 'rejected')).toEqual([]);
      expect(await stateOf(child)).toMatchObject({ state: null, links: 0 });
    }
  });
});

it('turning 18, or losing every guardian, changes nothing of a check under way (ADR-0043 §5)', async () => {
  const child = await taking(8);
  await report(child);
  const { db } = context;
  await db.update(accounts).set({ birthDate: null }).where(eq(accounts.id, child.id));
  await db.$client.query('delete from auth.account_guardians where child_id = $1', [child.id]);
  expect(await mayTakeOver(context, child.id)).toBe('adult');
  await finishTakeOvers(context);
  expect(await stateOf(child)).toMatchObject({ state: 'checking', managed: true });
  expect(await decide(child, 'yes')).toMatchObject({ outcome: 'done' });
  expect(await stateOf(child)).toMatchObject({ managed: false });
});

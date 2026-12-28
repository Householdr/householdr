import {
  accountEmails,
  accounts,
  comparisons,
  completions,
  feedback,
  headProposals,
  members,
  notifications,
  occurrences,
  profileGuardians,
  type Database,
} from '@householdr/db';
import { startTestQueue, testDatabase } from '@householdr/db/testing';
import { and, arrayContains, eq, isNotNull } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { accountExport } from '../accounts/export-account';
import { completeOccurrence } from '../completions/complete-occurrence';
import { draftPlan } from '../plans/draft-plan';
import { publishPlan } from '../plans/publish-plan';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { viewPlan } from '../plans/view-plan';
import { managedTestAccount } from '../testing';
import { householdActivity } from './activity';
import { addAdult } from './add-adult';
import { acceptInvitation, invite, openInvitation, type InvitingContext } from './invitations';
import { membership, viewHousehold, type HouseholdContext } from './membership';
import { accountToUnlink, inviteAgain, unlinkAccount } from './unlink-account';

// Unlinking an account from a profile, and inviting its person again (ADR-0010 §5, §8; ADR-0030
// §3), on a real database (TEST-11).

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

const thisWeek = '2026-10-05';

const recently = (context: HouseholdContext & InvitingContext, recentSignIn = true) => ({
  ...context,
  queue,
  recentSignIn,
});

const newAccount = async () => {
  const [row] = await db
    .insert(accounts)
    .values({
      name: 'alex again',
      email: `again-${crypto.randomUUID()}@example.org`,
      emailVerified: true,
      culture: 'en-BE',
    })
    .returning({ id: accounts.id });
  if (!row) throw new Error('No account');
  return row.id;
};

/** Gives Alex a managed account, as someone has who turned 18 before taking it over. */
const managedUntil18 = async (h: PlannedHousehold) => {
  const accountId = await managedTestAccount(db);
  await db.update(accounts).set({ birthDate: null }).where(eq(accounts.id, accountId));
  await h.inIt((tx) => tx.update(members).set({ accountId }).where(eq(members.id, h.alex)));
  return accountId;
};

const alexs = async (h: PlannedHousehold) => {
  const [row] = await h.inIt((tx) => tx.select().from(members).where(eq(members.id, h.alex)));
  if (!row) throw new Error('No Alex');
  return row;
};

/**
 * Robin and Alex, whose account guards a child, with a comparison answer, a notification, a
 * proposal to become head, and the dishes done on Thursday 8 October, at 10:00.
 */
const lived = async () => {
  const h = await plannedHousehold(db, { started: thisWeek, startedNow: true });
  const dishes = await h.task('Dishes', 20, 'daily', '2026-10-08');
  const windows = await h.task('Windows', 30, 'daily', '2026-10-08');
  const own = { householdId: h.householdId, memberId: h.alex };
  const at = new Date('2026-10-08T07:00:00Z');
  // Before the plan is drafted, so that its points tell what Alex answered.
  await h.inIt((tx) =>
    tx
      .insert(comparisons)
      .values({ ...own, harderTaskId: windows, easierTaskId: dishes, answeredAt: at }),
  );
  await h.inIt((tx) =>
    tx
      .update(members)
      .set({ firstRoundOver: true, weekSummaryOf: new Date('2026-10-09T08:00:00Z') })
      .where(eq(members.id, h.alex)),
  );
  await draftPlan(h.head, { week: thisWeek });
  await publishPlan(h.head, { week: thisWeek, version: (await h.plan(thisWeek))?.version });
  const { accountId } = await alexs(h);
  if (!accountId) throw new Error('No account');
  await h.inIt(async (tx) => {
    const [child] = await tx
      .insert(members)
      .values({
        ...{ householdId: h.householdId },
        name: 'Mo',
        role: 'child',
        birthDate: '2018-03-01',
      })
      .returning({ id: members.id });
    if (!child) throw new Error('No child');
    await tx
      .insert(profileGuardians)
      .values({ householdId: h.householdId, memberId: child.id, accountId });
    await tx.insert(headProposals).values({ ...own, proposedBy: h.robin, stepsDown: false });
  });
  const occurrence = await h.inIt(async (tx) => {
    const { rows } = await tx.execute<{ id: string }>(
      `select o.id from occurrences o where o.task_id = '${dishes}' and o.date = '2026-10-08'`,
    );
    return rows[0]?.id;
  });
  expect(await completeOccurrence(h.adult, { occurrence, doers: [h.alex] })).toMatchObject({
    ok: true,
  });
  await h.inIt(async (tx) => {
    const [done] = await tx.select({ id: completions.id }).from(completions);
    const said = { completionId: done?.id ?? '', answer: 'harder', estimate: 0 } as const;
    await tx.insert(feedback).values({ ...own, ...said, answeredAt: at });
  });
  // Listed, as in Alex's morning e-mail.
  await h.inIt((tx) =>
    tx
      .update(occurrences)
      .set({ listedTo: [h.alex] })
      .where(and(eq(occurrences.taskId, windows), eq(occurrences.date, '2026-10-08'))),
  );
  return { ...h, account: accountId };
};
type Lived = Awaited<ReturnType<typeof lived>>;

/** What of Alex's is only the account holder's, and the e-mails waiting for the account. */
const personal = async (h: Lived) => {
  const own = await h.inIt(async (tx) => ({
    answers: await tx.$count(comparisons, eq(comparisons.memberId, h.alex)),
    feedback: await tx.$count(feedback, eq(feedback.memberId, h.alex)),
    firstRoundsOver: await tx.$count(members, eq(members.firstRoundOver, true)),
    notifications: await tx.$count(notifications, eq(notifications.memberId, h.alex)),
    proposals: await tx.$count(headProposals),
    listed: await tx.$count(occurrences, arrayContains(occurrences.listedTo, [h.alex])),
    summaries: await tx.$count(members, isNotNull(members.weekSummaryOf)),
    guards: await tx.$count(profileGuardians, eq(profileGuardians.accountId, h.account)),
    completions: await tx.$count(completions),
  }));
  const mails = await db
    .select({ kind: accountEmails.kind })
    .from(accountEmails)
    .where(eq(accountEmails.accountId, h.account));
  return { ...own, mails: mails.map(({ kind }) => kind) };
};

const before = {
  ...{
    answers: 1,
    feedback: 1,
    firstRoundsOver: 1,
    notifications: 1,
    proposals: 1,
    listed: 1,
    summaries: 1,
    guards: 1,
    completions: 1,
  },
  mails: [],
};
const after = {
  ...{
    answers: 0,
    feedback: 0,
    firstRoundsOver: 0,
    notifications: 0,
    proposals: 0,
    listed: 0,
    summaries: 0,
    guards: 1,
    completions: 1,
  },
  mails: ['account-unlinked'],
};

const logged = async (h: PlannedHousehold) => {
  const log = await householdActivity(h.head);
  if (!log.ok) throw new Error('No log');
  return log.entries.map((entry) => [entry.action, entry.actor, entry.subject]);
};

/** The plan and the household in the export, as the account `id` sees them. */
const seenBy = async (h: Lived, id: string) => {
  const member = await membership({ db, clock: h.clock }, id, h.householdId);
  if (!member) throw new Error('Not a member');
  const { householdId, clock } = h;
  const view = await viewPlan({ db, clock, householdId, member });
  if (!view.ok) throw new Error('No plan');
  const file = await accountExport({ db, clock, templateName: String }, id);
  return { member, view, memberships: file?.households.flatMap((one) => one.memberships) ?? [] };
};

/** The exact times of the dishes done, as the account `id` sees them in the plan and its export. */
const exactTimes = async (h: Lived, id: string) => {
  const { view, memberships } = await seenBy(h, id);
  return {
    plan: JSON.stringify(view).match(/"at":"[^"]+"/g) ?? [],
    export: memberships.flatMap(({ completions: done }) =>
      done.map(({ at }) => (at instanceof Date ? at.toISOString() : at)),
    ),
  };
};

/** The points of Alex's tasks, as the account `id` sees them in the plan and its export. */
const points = async (h: Lived, id: string) => {
  const { member, view, memberships } = await seenBy(h, id);
  const own = view.thisWeek?.members.find((one) => one.id === member.id);
  return {
    plan: own?.assignments.map(({ cost }) => cost) ?? [],
    assignments: memberships.flatMap((one) => one.assignments.map((given) => given.points)),
    completions: memberships.flatMap((one) => one.completions.map((done) => done.points)),
  };
};

describe('unlinkAccount (ADR-0010 §5)', () => {
  it('ends the link only: the profile stays, and what was the account holder’s alone goes', async () => {
    const h = await lived();
    expect(await personal(h)).toEqual(before);
    expect(await unlinkAccount(recently(h.head), { member: h.alex })).toEqual({ ok: true });
    expect(await personal(h)).toEqual(after);
    expect(await alexs(h)).toMatchObject({
      name: 'Alex',
      role: 'adult',
      accountId: null,
      leftAt: null,
      // So once they have left, their profile isn't deleted as one that never had an account.
      hadAccount: true,
    });
    expect(await membership({ db, clock: h.clock }, h.account, h.householdId)).toBeNull();
    expect(await logged(h)).toContainEqual(['account.unlinked', 'Robin', 'Alex']);
    // It is a profile without an account now, which a head invites as any other.
    expect(await invite(h.head, { member: h.alex })).toMatchObject({ ok: true });
  });

  it('isn’t logged before the household starts, as nothing set for a member is', async () => {
    const h = await plannedHousehold(db, { started: null });
    expect(await unlinkAccount(recently(h.head), { member: h.alex })).toEqual({ ok: true });
    expect(await logged(h)).toEqual([]);
  });

  it('needs a recent sign-in, a head, and the account of someone who isn’t one', async () => {
    const h = await lived();
    const both = async (
      context: HouseholdContext & InvitingContext,
      member: string,
      recent = true,
    ) => [
      await unlinkAccount(recently(context, recent), { member }),
      await inviteAgain(recently(context, recent), { member }),
    ];
    const refused = (error: string) => [
      { ok: false, error },
      { ok: false, error },
    ];
    expect(await both(h.head, h.alex, false)).toEqual(refused('not-recent'));
    expect(await both(h.adult, h.robin)).toEqual(refused('not-allowed'));
    expect(await both(h.adult, h.alex)).toEqual(refused('not-allowed'));
    // A head's account, their own included, is never unlinked (ADR-0018 §4).
    expect(await both(h.head, h.robin)).toEqual(refused('not-allowed'));
    expect(await both(h.head, crypto.randomUUID())).toEqual(refused('not-found'));
    expect(await both(h.head, 'Alex')).toEqual(refused('not-found'));
    expect(await personal(h)).toEqual(before);
    await unlinkAccount(recently(h.head), { member: h.alex });
    expect(await both(h.head, h.alex)).toEqual(refused('not-found'));
  });
});

describe('accountToUnlink (ADR-0010 §7, §9)', () => {
  it('says how a child with a managed account gets one here again', async () => {
    const h = await plannedHousehold(db);
    const own = await newAccount();
    const managed = await managedTestAccount(db);
    const child = async (accountId: string, birthDate: string) => {
      await h.inIt((tx) =>
        tx
          .update(members)
          .set({ role: 'child', birthDate, accountId })
          .where(eq(members.id, h.alex)),
      );
      return accountToUnlink({ ...recently(h.head), children: true }, { member: h.alex });
    };
    expect(await accountToUnlink(recently(h.head), { member: h.alex })).toMatchObject({
      managedChild: null,
    });
    // The consent age is 13 in Belgium.
    expect(await child(managed, '2016-03-01')).toMatchObject({
      ...{ account: { email: null }, invitable: false, managedChild: 'device' },
    });
    expect(await child(managed, '2012-03-01')).toMatchObject({
      ...{ invitable: false, managedChild: 'link' },
    });
    expect(await child(own, '2012-03-01')).toMatchObject({ invitable: true, managedChild: null });
  });
});

describe('inviteAgain (ADR-0010 §8, ADR-0030 §3)', () => {
  const invitedAgain = async () => {
    const h = await lived();
    const made = await inviteAgain(recently(h.head), { member: h.alex });
    if (!made.ok) throw new Error(`Not invited: ${made.error}`);
    return { h, token: made.token, context: { db, clock: h.clock, queue } };
  };

  it('keeps the account linked until another accepts, which takes over the profile afresh', async () => {
    const { h, token, context } = await invitedAgain();
    expect(await personal(h)).toEqual(before);
    expect(await accountToUnlink(recently(h.head), { member: h.alex })).toMatchObject({
      invitationExpiresAt: Temporal.Instant.from('2026-10-15T08:00:00Z'),
    });

    const again = await newAccount();
    expect(await acceptInvitation(context, again, token)).toMatchObject({ ok: true });
    expect(await personal(h)).toEqual(after);
    expect(await alexs(h)).toMatchObject({ name: 'Alex', accountId: again });
    expect(await membership({ db, clock: h.clock }, h.account, h.householdId)).toBeNull();
    // As done by the head who invited them.
    expect(await logged(h)).toContainEqual(['account.unlinked', 'Robin', 'Alex']);
    expect(await acceptInvitation(context, await newAccount(), token)).toMatchObject({ ok: false });
  });

  it('is for someone who turned 18 with a managed account too, whom nobody signs in (ADR-0010 §7)', async () => {
    const h = await plannedHousehold(db);
    const managed = await managedUntil18(h);
    const member = { member: h.alex };
    expect(await accountToUnlink(recently(h.head), member)).toMatchObject({ invitable: true });
    const made = await inviteAgain(recently(h.head), member);
    if (!made.ok) throw new Error(made.error);
    const context = { db, clock: h.clock, queue };
    // The managed account itself joins nothing: it has no confirmed address.
    expect(await acceptInvitation(context, managed, made.token)).toMatchObject({ ok: false });
    const own = await newAccount();
    expect(await acceptInvitation(context, own, made.token)).toMatchObject({ ok: true });
    expect(await alexs(h)).toMatchObject({ accountId: own, role: 'adult' });
  });

  it('counts with the household’s other links, 20 within 24 hours (ADR-0017 §5)', async () => {
    const h = await lived();
    const again = (recent = true) => inviteAgain(recently(h.head, recent), { member: h.alex });
    expect(await again(false)).toEqual({ ok: false, error: 'not-recent' });
    const sam = await addAdult(h.head, { name: 'Sam' });
    if (!sam.ok) throw new Error('No Sam');
    for (let link = 0; link < 19; link += 1) {
      expect(await invite(h.head, { member: sam.memberId })).toMatchObject({ ok: true });
    }
    expect(await again()).toMatchObject({ ok: true });
    expect(await again()).toEqual({ ok: false, error: 'later' });
    expect(await invite(h.head, { member: sam.memberId })).toEqual({ ok: false, error: 'later' });
  });

  it('hides exact completion times from before, and shows those since', async () => {
    const { h, token, context } = await invitedAgain();
    const old = await exactTimes(h, h.account);
    expect(old.export).toEqual(['2026-10-08T08:00:00.000Z']);
    expect(old.plan).toHaveLength(1);
    h.clock.advance({ hours: 1 });
    const again = await newAccount();
    await acceptInvitation(context, again, token);
    expect(await exactTimes(h, again)).toEqual({ plan: [], export: ['2026-10-08'] });
  });

  it('hides the points of tasks from before, which tell the burdens learned, not those since', async () => {
    const { h, token, context } = await invitedAgain();
    const old = await points(h, h.account);
    expect(old.plan.length).toBeGreaterThan(0);
    expect(old.completions).toHaveLength(1);
    // The answer moved them: the dishes no longer cost their 20 minutes.
    expect(old.completions).not.toEqual([20]);
    const all = [...old.plan, ...old.assignments, ...old.completions];
    expect(all.every((one) => typeof one === 'number')).toBe(true);
    h.clock.advance({ hours: 1 });
    const again = await newAccount();
    await acceptInvitation(context, again, token);
    const hidden = (list: unknown[]) => list.map(() => null);
    expect(await points(h, again)).toEqual({
      plan: hidden(old.plan),
      assignments: hidden(old.assignments),
      completions: hidden(old.completions),
    });

    expect(await draftPlan(h.head, { week: '2026-10-12' })).toMatchObject({ ok: true });
    const version = (await h.plan('2026-10-12'))?.version;
    await publishPlan(h.head, { week: '2026-10-12', version });
    const since = (await points(h, again)).assignments.filter((one) => one !== null);
    expect(since.length).toBeGreaterThan(0);
  });

  it('no longer works once whoever invited them isn’t a head, who alone may end a link', async () => {
    const { h, token, context } = await invitedAgain();
    await h.inIt((tx) => tx.update(members).set({ role: 'adult' }).where(eq(members.id, h.robin)));
    expect(await acceptInvitation(context, await newAccount(), token)).toEqual({
      ok: false,
      error: 'expired',
    });
    expect(await personal(h)).toEqual(before);
  });

  it('isn’t for the account that is linked already, which stays', async () => {
    const { h, token, context } = await invitedAgain();
    await db.update(accounts).set({ emailVerified: true }).where(eq(accounts.id, h.account));
    expect(await acceptInvitation(context, h.account, token)).toEqual({
      ok: false,
      error: 'member',
    });
    expect(await personal(h)).toEqual(before);
  });

  it('no longer works once they are a head, whose account nobody replaces (ADR-0018 §4)', async () => {
    const { h, token, context } = await invitedAgain();
    await h.inIt((tx) => tx.update(members).set({ role: 'head' }).where(eq(members.id, h.alex)));
    expect(await acceptInvitation(context, await newAccount(), token)).toEqual({
      ok: false,
      error: 'expired',
    });
    expect((await alexs(h)).accountId).toBe(h.account);
  });

  it('still works after the account was unlinked, which then happens once', async () => {
    const { h, token, context } = await invitedAgain();
    await unlinkAccount(recently(h.head), { member: h.alex });
    expect(await openInvitation(context, token)).toMatchObject({ profile: 'Alex' });
    expect(await acceptInvitation(context, await newAccount(), token)).toMatchObject({ ok: true });
    expect(await personal(h)).toEqual(after);
  });
});

it('only heads see who can be unlinked, never a head', async () => {
  const h = await lived();
  const seen = async (context: HouseholdContext) => {
    const view = await viewHousehold(context);
    return view.ok && view.members.filter((m) => m.unlinkable).map(({ name }) => name);
  };
  expect(await seen(h.head)).toEqual(['Alex']);
  expect(await seen(h.adult)).toEqual([]);
});
